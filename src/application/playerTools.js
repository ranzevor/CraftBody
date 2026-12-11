import { createEventStream, EventStreamError } from './eventStream.js';
import { createMonotonicClock } from '../sessions/clock.js';
import { createItemRules } from '../rules/itemRules.js';
import { ItemRulesError } from '../contracts/item-rules.js';
import { blockStatePattern, parseBlockState } from '../contracts/block-work.js';
import { ActionQueueError } from '../contracts/player-queue.js';
import { requestAdmission } from '../contracts/request-admission.js';
import { randomUUID, createHash } from 'node:crypto';
import { playerCatalog, findPlayerIntent } from '../contracts/player-catalog.js';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { playerOutputSchema } from '../contracts/player-results.js';
import { validatePlayerResult } from './playerResults.js';
import { inventoryHotbarResult, inventoryTransferResult, inventorySwapResult } from './inventoryActions.js';
import { MotionControlError } from './motionActions.js';

/** @typedef {import('../contracts/player-application.js').OwnedPlayerBot} Bot */
/** @typedef {import('../contracts/player-application.js').PlayerResult} Result */
/** @typedef {import('../contracts/player-queue.js').PlayerQueueSnapshot} Operation */

export class PlayerToolError extends Error {
  /** @param {string} code @param {string} message @param {boolean} [uncertain] */
  constructor(code, message, uncertain = false) { super(message); this.name = 'PlayerToolError'; this.code = code; this.uncertain = uncertain; }
}

const reference = Object.freeze({ type: 'string', minLength: 1, maxLength: 200 });
const inventoryParameters = Object.freeze({ from: { type: 'integer', minimum: 0, maximum: 32766 }, to: { type: 'integer', minimum: 0, maximum: 32766 },
  timeoutMs: { type: 'integer', minimum: 2, maximum: 120000 } });
const gearName=Object.freeze({type:'string',minLength:3,maxLength:5,enum:['main','off','head','torso','legs','feet'],pattern:'^(main|off|head|torso|legs|feet)$'});
const gearItem=Object.freeze({type:'string',minLength:1,maxLength:200,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$'});
const storageIndex=Object.freeze({type:'integer',minimum:9,maximum:44});
const inventoryQuantity = Object.freeze({ type: 'integer', minimum: 1, maximum: 99 });
const workstationPosition = {x:{type:'integer',minimum:-30000000,maximum:29999999},y:{type:'integer',minimum:-2048,maximum:2047},z:{type:'integer',minimum:-30000000,maximum:29999999}};
const blockWorkParameters = {
  ...workstationPosition,
  expectedState: { type: 'string', minLength: 1, maxLength: 200, pattern: blockStatePattern },
  face: { type: 'string', minLength: 2, maxLength: 5, enum: ['down','up','north','south','west','east'] },
  timeoutMs: inventoryParameters.timeoutMs
};
const furnaceParameters = {
  item:gearItem, workstation:{type:'string',minLength:6,maxLength:13,enum:['furnace','blast_furnace','smoker']},
  windowRef:reference, ...workstationPosition, itemCount:inventoryQuantity, timeoutMs:inventoryParameters.timeoutMs
};
const definitions = Object.freeze({
  'query_rules.items': { properties: { query: { type: 'string', minLength: 0, maxLength: 100 },
    limit: { type: 'integer', minimum: 1, maximum: 100 }, cursor: reference } },
  'query_rules.item': { properties: { item: { ...reference, pattern: '^(?:[a-z0-9_.-]*:)?[a-z0-9/._-]*$' } }, required: ['item'] },
  'get_game_context.capabilities': { properties: {} },
  'get_game_context.roles': { properties: {} },
  'get_game_context.connection': { properties: {} },
  'get_game_context.player': { properties: {} },
  'get_game_context.world': { properties: {} },
  'get_game_context.survival': { properties: {} },
  'get_game_context.death': { properties: {} },
  'inspect_inventory.inventory': { properties: {} },
  'inspect_inventory.equipment': { properties: {} },
  'inspect_inventory.item': { properties: { slot: { type: 'integer', minimum: 0, maximum: 45 } }, required: ['slot'] },
  'access_object.close': { properties: { windowRef: reference } },
  'operate_workstation.craft': {properties:{item:gearItem,recipeId:gearItem,recipeRef:reference,windowRef:reference,
    ...workstationPosition,
    craftBatches:{type:'integer',minimum:1,maximum:2147483647},minOutputCount:{type:'integer',minimum:1,maximum:2147483647},
    maxExtraOutput:{type:'integer',minimum:0,maximum:2147483647},timeoutMs:inventoryParameters.timeoutMs},required:['item']},
  'operate_workstation.smelt': {properties:{...furnaceParameters,input:gearItem,fuel:gearItem,fuelCount:inventoryQuantity,recipeId:gearItem,
    stage:{type:'string',minLength:4,maxLength:12,enum:['load','start','until_output']}},required:['item']},
  'operate_workstation.collect': {properties:{...furnaceParameters,amountMode:{type:'string',minLength:3,maxLength:3,const:'all'}},required:['item']},
  'operate_block.interact': { properties:{...workstationPosition,timeoutMs:inventoryParameters.timeoutMs},required:['x','y','z'] },
  'operate_block.dig': { properties:blockWorkParameters, required:['x','y','z'] },
  'operate_block.place': { properties:{...blockWorkParameters,item:gearItem,desiredState:blockWorkParameters.expectedState}, required:['x','y','z','item'] },
  'inspect_inventory.window': { properties: { offset: { type: 'integer', minimum: 0, maximum: 32766 }, limit: { type: 'integer', minimum: 1, maximum: 45 } } },
  'manage_inventory.equip': { properties:{equipmentSlot:gearName,item:gearItem,from:storageIndex,timeoutMs:inventoryParameters.timeoutMs} },
  'manage_inventory.unequip': { properties:{equipmentSlot:gearName,item:gearItem,to:storageIndex,timeoutMs:inventoryParameters.timeoutMs},required:['equipmentSlot'] },
  'manage_inventory.hotbar': { properties: { hotbarIndex: { type: 'integer', minimum: 0, maximum: 8 }, timeoutMs: inventoryParameters.timeoutMs }, required: ['hotbarIndex'] },
  'manage_inventory.transfer': { properties: { ...inventoryParameters, count: inventoryQuantity }, required: ['from', 'to'] },
  'manage_inventory.split': { properties: { ...inventoryParameters, count: inventoryQuantity }, required: ['from', 'to', 'count'] },
  'manage_inventory.swap': { properties: inventoryParameters, required: ['from', 'to'] },
  'inspect_operations.list': { properties: { limit: { type: 'integer', minimum: 1, maximum: 100 },
    includeFinished: { type: 'boolean' }, cursor: reference } },
  'inspect_operations.status': { properties: { operationRef: reference, acknowledgeTerminal: { type: 'boolean' } }, required: ['operationRef'] },
  'control_session.connect': { properties: {} },
  'control_session.disconnect': { properties: {} },
  'control_session.respawn': { properties: {} },
  'control_operations.cancel': { properties: { operationRef: reference }, required: ['operationRef'] },
  'control_operations.interrupt': { properties: { operationRef: reference } },
  'control_operations.clear_pending': { properties: {} },
  'control_operations.stop_motion': { properties: {} },
  'control_motion.orient': {
    properties: {
      yaw: { type: 'number', minimum: -360, maximum: 360 },
      pitch: { type: 'number', minimum: -90, maximum: 90 },
      x: { type: 'number', minimum: -30000000, maximum: 30000000 },
      y: { type: 'number', minimum: -20000000, maximum: 20000000 },
      z: { type: 'number', minimum: -30000000, maximum: 30000000 }
    }
  },
  'control_motion.input': {
    properties: {
      forward: { type: 'boolean' }, back: { type: 'boolean' }, left: { type: 'boolean' }, right: { type: 'boolean' },
      jump: { type: 'boolean' }, sprint: { type: 'boolean' }, sneak: { type: 'boolean' },
      yaw: { type: 'number', minimum: -360, maximum: 360 }, pitch: { type: 'number', minimum: -90, maximum: 90 },
      durationMs: { type: 'integer', minimum: 1, maximum: 3600000 }
    },
    required: ['durationMs']
  },
  'control_motion.jump': {
    properties: {
      forward: { type: 'boolean' }, sprint: { type: 'boolean' },
      timeoutMs: { type: 'integer', minimum: 2, maximum: 120000 }
    }
  },
  'wait_for.duration': {
    properties: { durationMs: { type: 'integer', minimum: 1, maximum: 119999 }, timeoutMs: { type: 'integer', minimum: 2, maximum: 120000 } },
    required: ['durationMs']
  }
});
const sessionIndependent = new Set([
  'query_rules.items', 'query_rules.item',
  'get_game_context.capabilities', 'get_game_context.roles', 'get_game_context.connection',
  'control_session.connect', 'control_session.disconnect',
  'inspect_operations.list', 'inspect_operations.status',
  'control_operations.cancel', 'control_operations.interrupt', 'control_operations.clear_pending', 'control_operations.stop_motion'
]);

/** @param {string} name @param {string} intent */
function definition(name, intent) {
  return /** @type {{properties:Record<string,any>,required?:string[]}|undefined} */ (
    definitions[/** @type {keyof typeof definitions} */ (name + '.' + intent)]
  );
}
/** @param {string} name @param {string} intent */
function branchSchema(name, intent) {
  const detail = definition(name, intent);
  return {
    type: 'object', properties: { intent: { const: intent }, roleRef: reference, ...detail?.properties },
    required: ['intent', ...(detail?.required ?? [])], additionalProperties: false,
    ...(name==='operate_workstation'&&detail?{dependentRequired:{x:['y','z'],y:['x','z'],z:['x','y'],
      ...(intent==='craft'?{maxExtraOutput:['minOutputCount']}:{})}}:{}),
    ...(name==='operate_workstation'&&intent==='collect'?{not:{required:['itemCount','amountMode']}}:{}),
    ...(name==='manage_inventory'&&intent==='equip'?{anyOf:[{required:['item']},{required:['from']}]}:{})
  };
}
/** 此目录保留固定的24个名称；未实现意图在分支中明确标出，并由调用入口拒绝。 */
export const playerToolSpecs = Object.freeze(playerCatalog.tools.map(tool => snapshotBoundedJson({
  name: tool.name, description: tool.summary,
  inputSchema: { type: 'object', oneOf: tool.intents.map(entry => ({
    ...branchSchema(tool.name, entry.intent),
    description: definition(tool.name, entry.intent) ? '可调用；当前角色的状态决定可用性。' : '尚未实现，调用返回UNSUPPORTED_CAPABILITY。'
  })) },
  annotations: { readOnlyHint: tool.name !== 'inspect_operations' && tool.intents.every(entry => entry.execution === 'directRead'), openWorldHint: true },
  outputSchema: playerOutputSchema(tool.name), _meta: { 'craftbody/toolContractVersion': playerCatalog.contractVersion }
})));

/** @param {unknown} input @param {string} name */
export function validatePlayerParameters(input, name) {
  let value;
  try { value = snapshotBoundedJson(input); }
  catch { throw new PlayerToolError('invalidParameters', '参数必须是限额内的普通JSON对象。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PlayerToolError('invalidParameters', '工具参数必须是对象。');
  const args = /** @type {Record<string,any>} */ (value);
  if (typeof args.intent !== 'string' || !findPlayerIntent(name, args.intent)) throw new PlayerToolError('unknownIntent', '没有这个玩家工具或意图。');
  const detail = definition(name, args.intent);
  if (!detail) throw new PlayerToolError('capabilityUnavailable', '此意图的游戏执行尚不可用。');
  const schema = branchSchema(name, args.intent);
  for (const key of Object.keys(args)) {
    const rule = /** @type {Record<string,any>} */ (schema.properties)[key], v = args[key];
    if (!rule) throw new PlayerToolError('invalidParameters', '参数包含本意图不接受的字段。');
    const valid = rule.const !== undefined ? v === rule.const :
      rule.type === 'boolean' ? typeof v === 'boolean' :
      rule.type === 'number' ? typeof v === 'number' && Number.isFinite(v) && (rule.minimum === undefined || v >= rule.minimum) && (rule.maximum === undefined || v <= rule.maximum) :
      rule.type === 'string' ? typeof v === 'string' && [...v].length >= rule.minLength && [...v].length <= rule.maxLength && (rule.pattern === undefined || new RegExp(rule.pattern, 'u').test(v)) && (rule.enum === undefined || rule.enum.includes(v)) :
      rule.type === 'integer' && Number.isInteger(v) && v >= rule.minimum && v <= rule.maximum;
    if (!valid) throw new PlayerToolError('invalidParameters', rule.type === 'integer' ?
      '参数' + key + '必须是' + rule.minimum + '至' + rule.maximum + '的整数。' :
      rule.type === 'number' ? '参数' + key + '必须是' + rule.minimum + '至' + rule.maximum + '的有限数值。' :
      rule.type === 'boolean' ? '参数' + key + '必须是布尔值。' :
      '参数' + key + '必须是' + rule.minLength + '至' + rule.maxLength + '个字符的字符串。');
  }
  const missing = schema.required.find(key => !Object.hasOwn(args, key));
  if (missing) throw new PlayerToolError('invalidParameters', '参数缺少必要字段：' + missing + '。');
  const fullKey = name + '.' + args.intent;
  if(fullKey==='manage_inventory.equip' && args.from===undefined && args.item===undefined)throw new PlayerToolError('invalidParameters','穿戴需要提供来源槽 from 或物品名称 item。');
  if (name === 'operate_block') {
    for (const field of ['expectedState', 'desiredState']) {
      if (args[field] !== undefined && !parseBlockState(args[field])) throw new PlayerToolError('invalidParameters', '请提供有效的方块状态，属性名不能重复。');
    }
  }
  if (name === 'operate_workstation') {
    const coordinates = ['x','y','z'].filter(key => Object.hasOwn(args,key)).length;
    if (coordinates !== 0 && coordinates !== 3) throw new PlayerToolError('invalidParameters','锁定工作站位置需要完整的 x、y、z 坐标。');
    if (args.amountMode === 'all' && args.itemCount !== undefined) throw new PlayerToolError('invalidParameters','取回全部与指定取回件数不能同时使用。');
    if (args.maxExtraOutput !== undefined && args.minOutputCount === undefined) throw new PlayerToolError('invalidParameters','最多额外产出需要同时给出最少产量。');
  }
  if (fullKey === 'control_motion.orient') {
    const hasAngles = Object.hasOwn(args, 'yaw') || Object.hasOwn(args, 'pitch');
    const allAngles = Object.hasOwn(args, 'yaw') && Object.hasOwn(args, 'pitch');
    const hasPoint = Object.hasOwn(args, 'x') || Object.hasOwn(args, 'y') || Object.hasOwn(args, 'z');
    const allPoint = Object.hasOwn(args, 'x') && Object.hasOwn(args, 'y') && Object.hasOwn(args, 'z');
    if (hasAngles && hasPoint || !allAngles && !allPoint || hasAngles && !allAngles || hasPoint && !allPoint) {
      throw new PlayerToolError('invalidParameters', '转向参数必须成对提供yaw/pitch或完整的x/y/z坐标，不能混用。');
    }
  } else if (fullKey === 'control_motion.input') {
    const activeKey = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'].some(key => args[key] === true);
    const hasView = Object.hasOwn(args, 'yaw') || Object.hasOwn(args, 'pitch');
    if (!activeKey && !hasView) throw new PlayerToolError('invalidParameters', '方向控制至少需要一个启用的移动键或视角目标。');
  }
  return args;
}

/** @param {string} key @param {any} value @returns {Result} */
function finish(key, value) {
  /** @type {Record<string,unknown>} */ let projected = { kind: 'result', outcome: 'achieved', data: value };
  if (key === 'wait_for.duration' || key === 'control_motion.jump' || key.startsWith('operate_block.') || key.startsWith('operate_workstation.') || key.startsWith('manage_inventory.')) projected = value;
  else if (key === 'control_motion.orient' || key === 'control_motion.input' || key === 'access_object.close') {
    projected = value.outcome === 'unknown' ?
      { kind: 'result', outcome: 'unknown', data: value.data, error: { code: 'EFFECT_UNCONFIRMED', message: value.data?.message ?? '效果尚未确认，请先查询角色状态。', retry: 'inspect_first' } } :
      { kind: 'result', outcome: value.outcome, data: value.data };
  } else if (key === 'control_operations.stop_motion') {
    projected = { kind: 'result', outcome: value.stopped ? 'achieved' : 'not_applicable', data: value };
  } else if (key.startsWith('control_session.')) {
    const { accepted: _accepted, ...connection } = value;
    const pending = key === 'control_session.respawn' ? value.accepted === true : ['connecting', 'configuring', 'synchronizing', 'closing'].includes(connection.state);
    projected = pending ?
      { kind: 'accepted', data: { connection } } : { kind: 'result', outcome: 'not_applicable', data: { connection } };
  } else if (key === 'control_operations.cancel' || key === 'control_operations.interrupt') {
    const data = { targetOperation: value.targetOperation, changed: value.accepted };
    const pending = value.accepted && value.targetOperation && ['queued', 'running', 'interrupting'].includes(value.targetOperation.state);
    projected = pending ? { kind: 'accepted', data } : { kind: 'result', outcome: 'not_applicable', data };
  } else if (key === 'control_operations.clear_pending') {
    const data = { requestedCount: value.cancelled };
    projected = value.cancelled > 0 ? { kind: 'accepted', data } : { kind: 'result', outcome: 'not_applicable', data };
  }
  const [name, intent] = key.split('.');
  try { return /** @type {Result} */ (validatePlayerResult(name, projected, intent)); }
  catch { throw new PlayerToolError('invalidResult', '本次结果读取失败，请先查询对应角色或操作。', !key.startsWith('get_game_context.') && !key.startsWith('inspect_') && !key.startsWith('query_rules.')); }
}

/** 玩家入口只接收会话、只读投影与队列端口。权限来自装配，不能由工具参数指定。
 * @param {{bots:readonly Bot[],allowedBotNames:readonly string[],defaultBotName:string|null,maxTimeoutMs?:number,eventOptions?:{clock?:import('../contracts/kernel.js').ClockPort,maxRetained?:number,retentionMs?:number}}} options */
export function createPlayerApplication({ bots, allowedBotNames, defaultBotName, maxTimeoutMs = 120000, eventOptions = {} }) {
  if (!Number.isInteger(maxTimeoutMs) || maxTimeoutMs < 2 || maxTimeoutMs > 120000) throw new RangeError('玩家调用期限无效。');
  const itemRules = createItemRules();
  const names = new Map(bots.map(bot => [bot.name, bot]));
  if (names.size !== bots.length || new Set(allowedBotNames).size !== allowedBotNames.length ||
      allowedBotNames.some(name => !names.has(name)) || defaultBotName !== null && !allowedBotNames.includes(defaultBotName)) throw new TypeError('玩家角色配置或白名单无效。');
  /** @type {Map<string,Bot>} */ const roles = new Map();
  /** @type {Map<string,string>} */ const roleByName = new Map();
  for (const name of allowedBotNames) {
    const ref = randomUUID(), bot = /** @type {Bot} */ (names.get(name));
    if (bot.actionAuthorization.botRef !== bot.name) throw new TypeError('角色与动作权限归属不一致。');
    roles.set(ref, bot); roleByName.set(name, ref);
  }
  /** @type {Map<string,{bot:Bot,requestRef:string}>} */ const operationRefs = new Map();
  /** @type {Map<Bot,Map<string,string>>} */ const byBot = new Map();
  /** @type {Map<Bot,Set<string>>} */ const motionRequests = new Map();
  /** @type {Map<string,{bot:Bot,requestRef:string,fingerprint:string,receipt:Result|null,done:Promise<Operation|null>,stopRequested:boolean}>} */ const requests = new Map();

  let disposed = false;
  /** @type {Promise<Readonly<{status:'closed'|'failed'}>>|null} */ let disposal = null;

  /** @type {Map<string,Bot>} */ const expiredOperations = new Map();
  /** @type {Map<string,{bot:Bot,scope:string,offset:number,limit:number,includeFinished:boolean}>} */ const pages = new Map();
  /** @type {Map<string,Bot>} */ const expiredPages = new Map();

  const eventSubject = Object.freeze({});
  /** @type {ReturnType<typeof createEventStream>|null} */ let eventStream = null;
  /** @type {ReturnType<typeof createMonotonicClock>|null} */ let ownedEventClock = null;
  /** @type {(()=>void)[]} */ const eventReleases = [];
  /** @type {Map<string,Readonly<{sessionRef:string,epoch:number}>>} */ const eventSessions = new Map();
  /** @type {Map<string,'started'|'settled'>} */ const actionEvents = new Map();
  /** @param {Bot} bot */
  function eventRole(bot) { return Object.freeze({ roleRef: roleByName.get(bot.name), name: bot.name }); }
  /** @param {readonly string[]} selected */
  function recoverySnapshot(selected) {
    prune();
    const roleData = selected.map(name => {
      const bot = /** @type {Bot} */ (names.get(name));
      return { ...eventRole(bot), username: bot.username, ...connection(bot) };
    });
    const result = /** @type {any} */ (validatePlayerResult('get_game_context', { kind: 'result', outcome: 'achieved', data: { roles: roleData } }, 'roles'));
    const operations = selected.map(name => {
      const bot = /** @type {Bot} */ (names.get(name));
      const page = /** @type {any} */ (validatePlayerResult('inspect_operations', { kind: 'result', outcome: 'achieved', data: operationPage(bot, { limit: 100 }) }, 'list'));
      return Object.freeze({ roleRef: roleByName.get(name), ...page.data });
    });
    return Object.freeze({ roles: result.data.roles, operations: Object.freeze(operations) });
  }
  function getEventStream() {
    if (disposed) throw new EventStreamError('closed');
    if (eventStream) return eventStream;
    const selected = allowedBotNames.map(name => /** @type {Bot} */ (names.get(name)));
    if (selected.some(bot => !bot.queue.subscribeEvents || !bot.session.subscribeEvents)) throw new EventStreamError('unavailable');
    const limits = selected.map(bot => bot.eventConfiguration ?? { maxRetained: 4096, retentionMs: 900000 });
    const clock = eventOptions.clock ?? (ownedEventClock = createMonotonicClock());
    const stream = createEventStream({ clock, botNames: allowedBotNames, snapshot: recoverySnapshot,
      maxRetained: eventOptions.maxRetained ?? (limits.length ? Math.min(...limits.map(value => value.maxRetained)) : 4096),
      retentionMs: eventOptions.retentionMs ?? (limits.length ? Math.min(...limits.map(value => value.retentionMs)) : 900000) });
    eventStream = stream;
    try {
      for (const bot of selected) {
        const queueSource = randomUUID(), sessionSource = randomUUID();
        stream.registerSource(queueSource, bot.name); stream.registerSource(sessionSource, bot.name);
        eventReleases.push(/** @type {NonNullable<Bot['queue']['subscribeEvents']>} */ (bot.queue.subscribeEvents)(event => {
          if (!byBot.get(bot)?.has(event.snapshot.requestRef)) return;
          const previous = actionEvents.get(event.snapshot.requestRef);
          if (previous === 'settled' || previous === 'started' && event.type === 'ACTION_STARTED') return;
          try {
            const projected = /** @type {any} */ (validatePlayerResult('inspect_operations', { kind: 'result', outcome: 'achieved',
              data: { operation: projectOperation(bot, event.snapshot), acknowledged: false } }, 'status'));
            const state = event.session ?? eventSessions.get(event.snapshot.requestRef) ?? bot.session.inspect();
            const published = stream.publish({ sourceRef: queueSource, sourceSequence: event.sequence, sessionRef: state.sessionRef, epoch: state.epoch,
              type: event.type, data: { role: eventRole(bot), operation: projected.data.operation } });
            if (published.accepted) actionEvents.set(event.snapshot.requestRef, event.type === 'ACTION_SETTLED' ? 'settled' : 'started');
          } catch { stream.close('invalidProjection'); }
        }));
        eventReleases.push(/** @type {NonNullable<Bot['session']['subscribeEvents']>} */ (bot.session.subscribeEvents)(event => {
          if (!['connecting', 'ready', 'closing', 'disconnected', 'disposed', 'isolated', 'synchronizing', 'waitingRespawn'].includes(event.type)) return;
          try {
            const state = event.snapshot;
            const result = /** @type {any} */ (validatePlayerResult('get_game_context', { kind: 'result', outcome: 'achieved', data: {
              state: state.state, gameVersion: state.gameVersion, dimension: state.dimensionRef, ready: state.state === 'ready' && !state.isolated
            } }, 'connection'));
            stream.publish({ sourceRef: sessionSource, sourceSequence: event.sequence, sessionRef: state.sessionRef, epoch: state.epoch,
              type: 'BOT_LIFECYCLE', data: { role: eventRole(bot), phase: event.type, connection: result.data } });
          } catch { stream.close('invalidProjection'); }
        }));
      }
    } catch (error) { for (const release of eventReleases.splice(0)) release(); stream.close(); ownedEventClock?.dispose(); throw error; }
    return stream;
  }
  /** @type {import('../contracts/player-application.js').PlayerEventsPort} */
  const events = Object.freeze({
    open: ({ subject = eventSubject, botNames = allowedBotNames, ...options } = {}) => getEventStream().open({ subject, botNames }, options),
    snapshot: ({ subject = eventSubject, botNames = allowedBotNames } = {}) => getEventStream().snapshot({ subject, botNames })
  });

  /** @param {Record<string,any>} args */
  function resolve(args) {
    const ref = args.roleRef ?? (defaultBotName === null ? null : roleByName.get(defaultBotName));
    const bot = typeof ref === 'string' ? roles.get(ref) : null;
    if (!bot) throw new PlayerToolError('roleRequired', '请选择有权使用的角色。');
    return bot;
  }
  function prune() {
    for (const [key, request] of requests) if (request.receipt !== null && request.bot.queue.get(request.requestRef) === null) {
      requests.delete(key); actionEvents.delete(request.requestRef); eventSessions.delete(request.requestRef);
      motionRequests.get(request.bot)?.delete(request.requestRef);
      const ref = byBot.get(request.bot)?.get(request.requestRef);
      if (ref) { operationRefs.delete(ref); rememberExpired(expiredOperations, ref, request.bot, 4096); }
      byBot.get(request.bot)?.delete(request.requestRef);
    }
  }
  /** @param {Bot} bot @param {string} requestRef */
  function publicRef(bot, requestRef) {
    const entries = byBot.get(bot);
    const ref = entries?.get(requestRef);
    if (!ref) throw new PlayerToolError('operationNotFound', '没有可查询的此角色操作。');
    return ref;
  }
  /** @param {Bot} bot @param {Operation} item */
  function projectOperation(bot, item) {
    const started = item.startedMonoMs !== null, stopping = item.stopRequested;
    const uncertain = item.outcome === 'unknown' || item.status === 'uncertain' || Boolean(item.cleanup && (item.cleanup.unknownEffects === null || item.cleanup.unknownEffects.length > 0));
    const state = item.status === 'succeeded' || item.outcome === 'achieved' && ['cancelled', 'timedOut'].includes(item.status) ? uncertain ? 'failed' : 'completed' : ['timedOut', 'isolated', 'uncertain'].includes(item.status) ? 'failed' :
      item.status === 'cancelled' ? started ? 'interrupted' : uncertain ? 'failed' : 'cancelled' :
      ['running', 'settling'].includes(item.status) ? started && stopping ? 'interrupting' : started ? 'running' : 'queued' : item.status;
    const terminal = !['queued', 'running', 'settling'].includes(item.status);
    const outcome = uncertain || item.status === 'isolated' && item.outcome !== null && item.outcome !== undefined ? 'unknown' : item.outcome ?? (item.status === 'succeeded' ? 'achieved' : 'unmet');
    const error = uncertain ? { code: 'EFFECT_UNCONFIRMED', message: '部分效果未确认，不能自动重试。', retry: 'inspect_first' } :
      item.status === 'failed' ? { code: 'ACTION_FAILED', message: '动作未完成，请检查当前状态。', retry: 'inspect_first' } :
      item.status === 'isolated' ? { code: 'SESSION_ISOLATED', message: '角色执行已隔离，需要恢复连接。', retry: 'inspect_first' } :
      item.status === 'timedOut' && outcome !== 'achieved' ? { code: 'BUDGET_EXCEEDED', message: '动作已超过期限。', retry: 'inspect_first' } : null;
    return {
      ref: publicRef(bot, item.requestRef), state,
      ...(terminal ? { outcome, ...(item.result !== null && (item.outcome !== undefined && item.outcome !== null || item.status === 'succeeded' && !uncertain) ? { data: item.result } : {}), ...(error ? { error } : {}) } : {}),
      ...(!terminal && stopping ? { message: started ? '中断请求已登记，正在释放控制。' : '取消请求已登记，正在收尾。' } : {})
    };
  }
  /** @param {Bot} bot @param {string} ref */
  function operation(bot, ref) {
    const owned = operationRefs.get(ref), item = owned?.bot === bot ? bot.queue.get(owned.requestRef) : null;
    if (!item) throw new PlayerToolError(expiredOperations.get(ref) === bot ? 'operationExpired' : 'operationNotFound',
      expiredOperations.get(ref) === bot ? '此操作记录已释放，无法继续查询。' : '没有可查询的此角色操作。');
    return item;
  }
  /** @param {Map<string,Bot>} history @param {string} ref @param {Bot} bot @param {number} capacity */
  function rememberExpired(history, ref, bot, capacity) {
    history.set(ref, bot);
    while (history.size > capacity) history.delete(/** @type {string} */ (history.keys().next().value));
  }
  /** @param {string} token */
  function expirePage(token) {
    const page = pages.get(token);
    if (page) { pages.delete(token); rememberExpired(expiredPages, token, page.bot, 256); }
  }
  /** @param {Bot} bot */
  function pageScope(bot) {
    const state = bot.session.inspect();
    return createHash('sha256').update(JSON.stringify([
      state.sessionRef, state.epoch, state.dimensionEpoch, state.executionGeneration,
      state.state, state.dimensionRef, state.isolated, bot.queue.getRevision()
    ])).digest('hex');
  }
  /** 页仅包含摘要；结果由 status 单独读取，游标不消费终态。
   * @param {Bot} bot @param {Record<string,any>} args */
  function operationPage(bot, args) {
    const scope = pageScope(bot), previous = args.cursor === undefined ? null : pages.get(args.cursor);
    if (args.cursor !== undefined && (!previous || previous.bot !== bot)) {
      throw new PlayerToolError(expiredPages.get(args.cursor) === bot ? 'cursorExpired' : 'invalidCursor', '分页引用无效或已过期，请重新查询第一页。');
    }
    if (previous && previous.scope !== scope) {
      expirePage(args.cursor); throw new PlayerToolError('cursorExpired', '操作或角色状态已变化，请重新查询第一页。');
    }
    const limit = args.limit ?? previous?.limit ?? 50, includeFinished = args.includeFinished ?? previous?.includeFinished ?? true;
    if (previous && (previous.limit !== limit || previous.includeFinished !== includeFinished)) throw new PlayerToolError('invalidCursor', '分页条件与原查询不同，请重新查询第一页。');
    for (const [token, page] of pages) if (page.bot === bot && page.scope !== scope) expirePage(token);
    const offset = previous?.offset ?? 0;
    let matched = 0, more = false;
    /** @type {Omit<ReturnType<typeof projectOperation>,'data'>[]} */ const operations = [];
    /** @type {Record<string,number>} */ const priority = { running: 0, settling: 0, queued: 1 };
    const ordered = ownOperations(bot).reverse().sort((left, right) => (priority[left.status] ?? 2) - (priority[right.status] ?? 2));
    for (const item of ordered) {
      if (!includeFinished && !['queued', 'running', 'settling'].includes(item.status)) continue;
      if (matched++ < offset) continue;
      if (operations.length === limit) { more = true; break; }
      const { data: _data, ...summary } = projectOperation(bot, item);
      operations.push(summary);
    }
    if (pageScope(bot) !== scope) throw new PlayerToolError('cursorExpired', '操作或角色状态已变化，请重新查询第一页。');
    let nextCursor = null;
    if (more) {
      const nextOffset = offset + operations.length;
      for (const [token, page] of pages) if (page.bot === bot && page.scope === scope && page.offset === nextOffset &&
          page.limit === limit && page.includeFinished === includeFinished) { nextCursor = token; break; }
      if (nextCursor === null) {
        while (pages.size >= 128) expirePage(/** @type {string} */ (pages.keys().next().value));
        nextCursor = randomUUID(); pages.set(nextCursor, { bot, scope, offset: nextOffset, limit, includeFinished });
      }
    }
    return { operations, nextCursor, complete: !more };
  }
  /** @param {Bot} bot */
  function ownOperations(bot) { return bot.queue.list().filter(item => byBot.get(bot)?.has(item.requestRef)); }
  /** @param {Bot} bot */
  function connection(bot) {
    const state = bot.session.inspect();
    return { state: state.state, gameVersion: state.gameVersion, dimension: state.dimensionRef, ready: state.state === 'ready' && !state.isolated };
  }
  /** 生命周期拒绝属于本次请求错误，不把accepted=false当正常控制结果。
   * @param {Bot} bot @param {'connect'|'disconnect'|'respawn'} method */
  function sessionControl(bot, method) {
    const receipt = method === 'respawn' ? bot.session.respawn?.() : bot.session[method]();
    if (!receipt) throw new PlayerToolError('sessionUnavailable', '当前角色没有重生控制入口。');
    if (method === 'respawn' && receipt.status === 'not_applicable') return { accepted: false, ...connection(bot) };
    if (receipt.status !== 'accepted') {
      const failures = /** @type {Record<string,readonly [string,string]>} */ ({
        disposed: ['sessionDisposed', '角色会话已释放，需要重建会话后再连接。'],
        isolated: ['sessionIsolated', '角色会话已隔离，需要恢复服务后再连接。'],
        closing: ['sessionClosing', '角色仍在关闭，请等待断开完成后再连接。'],
        differentConnection: ['sessionConflict', '连接目标与当前角色会话不一致。'],
        respawnUnavailable: ['sessionUnavailable', '当前连接不能接收重生请求。'],
        connectionInvalidated: ['sessionUnavailable', '连接准备已经失效，请查询连接状态。'],
        connectFailed: ['connectionFailed', '未能开始连接，请核对服务器连接条件。']
      });
      const [code, message] = failures[receipt.reason] ?? ['sessionUnavailable', '会话控制未被接受，请查询连接状态。'];
      throw new PlayerToolError(code, message);
    }
    return { accepted: true, ...connection(bot) };
  }
  /** @param {string} name @param {unknown} input @param {import('../contracts/player-application.js').PlayerRequest} request @returns {Promise<Result>} */
  async function call(name, input, request) {
    const admission = requestAdmission(request, process.hrtime.bigint());
    if (disposed || admission) throw new PlayerToolError(admission ?? 'invalidRequest', admission === 'requestTimeout' ? '调用接纳期限已过，未开始新的操作。' : admission === 'cancelled' ? '调用已经取消。' : '调用上下文无效。');
    if (!playerCatalog.tools.some(tool => tool.name === name)) throw new PlayerToolError('unknownTool', '没有这个玩家工具。');
    const args = validatePlayerParameters(input, name), key = name + '.' + args.intent;
    prune();
    if (key === 'get_game_context.roles') {
      const entries = args.roleRef === undefined ? [...roles] : [[args.roleRef, resolve(args)]];
      return finish(key, { roles: entries.map(([roleRef, bot]) => ({
        roleRef, name: /** @type {Bot} */ (bot).name, username: /** @type {Bot} */ (bot).username, ...connection(/** @type {Bot} */ (bot))
      })) });
    }
    if (key === 'get_game_context.capabilities') {
      const ruleDataAvailable = itemRules.available();
      const bot = args.roleRef === undefined ? null : resolve(args);
      return finish(key, {
        gameVersions: ['1.21.1'], tools: playerCatalog.tools.map(tool => ({
          name: tool.name, intents: tool.intents.map(entry => {
            const path = tool.name + '.' + entry.intent, implemented = definition(tool.name, entry.intent) !== undefined;
            return { intent: entry.intent, execution: entry.execution, implementation: implemented ? 'implemented' : 'unavailable',
              gameVerification: 'unverified', availability: !implemented ||
              !ruleDataAvailable && ['query_rules.item','query_rules.items','control_session.connect'].includes(path) ? 'blocked' : sessionIndependent.has(path) ? 'ready' :
                path === 'control_session.respawn' ? bot && connection(bot).state === 'waitingRespawn' ? 'ready' : bot && connection(bot).ready ? 'blocked' : 'requires_session' :
                bot && connection(bot).ready ? 'ready' : 'requires_session' };
          })
        })), ...(bot ? { role: connection(bot) } : {})
      });
    }
    if (key === 'query_rules.items' || key === 'query_rules.item') {
      if (args.roleRef !== undefined) resolve(args);
      let data;
      try { data = key === 'query_rules.item' ? itemRules.get(args.item) :
        itemRules.list(Object.fromEntries(['query', 'limit', 'cursor'].filter(field => args[field] !== undefined).map(field => [field, args[field]]))); }
      catch (error) { if (error instanceof ItemRulesError) throw new PlayerToolError(error.code, error.message); throw error; }
      const finalAdmission = disposed ? 'cancelled' : requestAdmission(request, process.hrtime.bigint());
      if (finalAdmission) throw new PlayerToolError(finalAdmission, '调用已取消或过期，请重新查询。');
      return finish(key, data);
    }
    const bot = resolve(args);
    let result;
    try {
      switch (key) {
        case 'get_game_context.connection': result = connection(bot); break;
        case 'get_game_context.player': result = bot.observations.player(); break;
        case 'get_game_context.survival': result = bot.observations.survival(); break;
        case 'get_game_context.death': result = bot.observations.death(); break;
        case 'get_game_context.world': result = bot.observations.world(); break;
        case 'inspect_inventory.inventory': result = bot.observations.inventory(); break;
        case 'inspect_inventory.equipment': result = bot.observations.equipment(); break;
        case 'inspect_inventory.item': result = bot.observations.item(args.slot); break;
        case 'access_object.close': {
          if (!bot.windowControl) throw new PlayerToolError('capabilityUnavailable', '当前角色未启用窗口控制。');
          if (!connection(bot).ready) throw new PlayerToolError('sessionNotReady', '角色尚未完成游戏同步。');
          return finish(key, await bot.windowControl.close(args.windowRef, request.signal));
        }
        case 'inspect_inventory.window':
          if(!bot.observations.window)throw new PlayerToolError('observationUnavailable','当前角色没有窗口观察入口。');
          result=bot.observations.window(args.offset??0,args.limit??45);break;
        case 'inspect_operations.list': result = operationPage(bot, args); break;
        case 'inspect_operations.status': {
          const item = operation(bot, args.operationRef), projected = projectOperation(bot, item);
          const acknowledged = args.acknowledgeTerminal === true ? bot.queue.acknowledge(item.requestRef) : false;
          if (acknowledged) prune();
          result = { operation: projected, acknowledged }; break;
        }
        case 'control_session.connect': result = sessionControl(bot, 'connect'); break;
        case 'control_session.disconnect': result = sessionControl(bot, 'disconnect'); break;
        case 'control_session.respawn': result = sessionControl(bot, 'respawn'); break;
        case 'control_operations.cancel': {
          const item = operation(bot, args.operationRef);
          if (item.status === 'running') throw new PlayerToolError('operationAlreadyRunning', '此操作已经开始，请使用interrupt中断运行操作。');
          if (item.status === 'settling') throw new PlayerToolError('operationSettling', '此操作正在收尾，请查询终态。');
          result = { accepted: item.status === 'queued' && bot.queue.cancel(item.requestRef),
            targetOperation: projectOperation(bot, bot.queue.get(item.requestRef) ?? item) }; break;
        }
        case 'control_operations.interrupt': {
          const item = args.operationRef === undefined ? ownOperations(bot).find(item => ['running', 'settling'].includes(item.status)) : operation(bot, args.operationRef);
          if (item?.status === 'queued') throw new PlayerToolError('operationNotRunning', '此操作尚在排队，请使用cancel取消等待项。');
          result = { accepted: item?.status === 'running' ? bot.queue.cancel(item.requestRef) : false,
            targetOperation: item ? projectOperation(bot, bot.queue.get(item.requestRef) ?? item) : null }; break;
        }
        case 'control_operations.clear_pending': result = { cancelled: ownOperations(bot).filter(item => item.status === 'queued' && bot.queue.cancel(item.requestRef)).length }; break;
        case 'control_operations.stop_motion': {
          const direct = bot.motionControl?.stopMotion() ?? { stoppedDirectInput: false };
          const motionSet = motionRequests.get(bot);
          const activeMotion = ownOperations(bot).filter(item => motionSet?.has(item.requestRef));
          let cancelledQueuedCount = 0;
          /** @type {ReturnType<typeof projectOperation>|null} */ let interruptedOperation = null;
          for (const item of activeMotion) {
            if (item.status === 'queued') {
              if (bot.queue.cancel(item.requestRef)) cancelledQueuedCount++;
            } else if (item.status === 'running' || item.status === 'settling') {
              if (item.status === 'running') bot.queue.cancel(item.requestRef);
              interruptedOperation ??= projectOperation(bot, bot.queue.get(item.requestRef) ?? item);
            }
          }
          const stopped = direct.stoppedDirectInput || cancelledQueuedCount > 0 || interruptedOperation !== null;
          result = {
            stopped, stoppedDirectInput: direct.stoppedDirectInput, cancelledQueuedCount, interruptedOperation,
            message: stopped ? '已停止移动输入并取消相关移动操作。' : '当前没有活动中的移动输入或移动任务。'
          };
          break;
        }
        case 'control_motion.orient': {
          if (!bot.motionControl) throw new PlayerToolError('capabilityUnavailable', '当前角色未启用物理移动控制。');
          if (!connection(bot).ready) throw new PlayerToolError('sessionNotReady', '角色尚未完成游戏状态同步，请先连接并重新查询连接状态。');
          try { result = await bot.motionControl.orient(args, request.signal); }
          catch (error) { if (error instanceof MotionControlError) throw new PlayerToolError(error.code, error.message, error.uncertain); throw error; }
          break;
        }
        case 'control_motion.input': {
          if (!bot.motionControl) throw new PlayerToolError('capabilityUnavailable', '当前角色未启用物理移动控制。');
          if (!connection(bot).ready) throw new PlayerToolError('sessionNotReady', '角色尚未完成游戏状态同步，请先连接并重新查询连接状态。');
          if (args.durationMs > bot.motionControl.maxInputDurationMs) {
            throw new PlayerToolError('invalidParameters', '控制输入时长不能超过配置上限（' + bot.motionControl.maxInputDurationMs + '毫秒）。');
          }
          try { result = await bot.motionControl.input(/** @type {any} */ (args), request.signal); }
          catch (error) { if (error instanceof MotionControlError) throw new PlayerToolError(error.code, error.message, error.uncertain); throw error; }
          break;
        }
        case 'manage_inventory.equip':
        case 'manage_inventory.unequip':
        case 'manage_inventory.hotbar':
        case 'operate_block.interact':
        case 'operate_block.dig':
        case 'operate_block.place':
        case 'operate_workstation.craft':
        case 'operate_workstation.smelt':
        case 'operate_workstation.collect':
        case 'manage_inventory.transfer':
        case 'manage_inventory.split':
        case 'manage_inventory.swap':
        case 'control_motion.jump':
        case 'wait_for.duration': {
          const budgetMs = args.timeoutMs ?? maxTimeoutMs;
          if (budgetMs > maxTimeoutMs || key === 'wait_for.duration' && args.durationMs >= budgetMs) throw new PlayerToolError('invalidParameters', '目标时长必须小于本次动作期限。');
          if (name === 'operate_workstation' && (args.intent === 'craft' ? !bot.workstationActions?.craft :
              args.intent === 'smelt' ? !bot.workstationActions?.smelt : !bot.workstationActions?.collect)) {
            throw new PlayerToolError('actionUnavailable','当前角色没有对应的工作站操作入口。');
          }
          if (name === 'operate_block' && (!bot.blockActions || (args.intent === 'dig' && !bot.blockActions.dig) || (args.intent === 'place' && !bot.blockActions.place))) {
            throw new PlayerToolError('actionUnavailable', '当前角色没有对应的方块操作入口。');
          }
          if (key === 'control_motion.jump' && !bot.motionControl) throw new PlayerToolError('actionUnavailable', '当前角色没有跳跃控制入口。');
          if (key.startsWith('manage_inventory.') && (!bot.inventoryActions ||
            (key==='manage_inventory.equip'||key==='manage_inventory.unequip') && !bot.inventoryActions.equipment ||
            key === 'manage_inventory.hotbar' && !bot.inventoryActions.hotbar || key === 'manage_inventory.split' && !bot.inventoryActions.split || key === 'manage_inventory.swap' && !bot.inventoryActions.swap)) {
            throw new PlayerToolError('actionUnavailable', '当前角色没有对应库存操作入口。');
          }
          const normalized = Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b)));
          const fingerprint = createHash('sha256').update(JSON.stringify({ name, args: normalized })).digest('hex');
          const previous = requests.get(request.requestKey);
          if (previous && (previous.bot !== bot || previous.fingerprint !== fingerprint)) throw new PlayerToolError('requestConflict', '此请求标识已用于其他动作。');
          if (previous) { if (!previous.receipt) throw new PlayerToolError('actionUnavailable', '原请求仍在接纳，请查询原操作。', true); result = previous.receipt; break; }
          if (!connection(bot).ready) throw new PlayerToolError('sessionNotReady', '角色尚未完成游戏状态同步，请先连接并重新查询连接状态。');
          const requestRef = randomUUID();
          /** @type {(value:Operation|null)=>void} */ let resolveDone = () => {};
          /** @type {(error:unknown)=>void} */ let rejectDone = () => {};
          const done = new Promise(/** @param {(value:Operation|null)=>void} resolve */ (resolve,reject) => { resolveDone = resolve; rejectDone = reject; });
          void done.catch(() => {});
          const ownedRequest = { bot, requestRef, fingerprint, receipt: /** @type {Result|null} */ (null), done, stopRequested: false };
          requests.set(request.requestKey, ownedRequest);
          const ref = randomUUID(), entries = byBot.get(bot) ?? new Map();
          entries.set(requestRef, ref); byBot.set(bot, entries); operationRefs.set(ref, { bot, requestRef });
          if (key.startsWith('control_motion.')) {
            const set = motionRequests.get(bot) ?? new Set();
            set.add(requestRef); motionRequests.set(bot, set);
          }
          const admittedSession = bot.session.inspect(); eventSessions.set(requestRef, Object.freeze({ sessionRef: admittedSession.sessionRef, epoch: admittedSession.epoch }));
          let job;
          try {
            if (disposed || request.signal.aborted) throw new PlayerToolError('cancelled', '调用已经取消。');
            const windowScoped = name === 'operate_workstation' || ['manage_inventory.transfer', 'manage_inventory.split', 'manage_inventory.swap', 'manage_inventory.equip', 'manage_inventory.unequip'].includes(key);
            const submittedWindow = windowScoped ? bot.inventoryActions?.currentWindowRef?.() : undefined;
            job = bot.queue.enqueue({ requestRef, fingerprint, scope: bot.actionAuthorization, budgetMs, execute: async context => {
              if (submittedWindow !== undefined && bot.inventoryActions?.currentWindowRef?.() !== submittedWindow) {
                throw new PlayerToolError('actionUnavailable', name === 'operate_workstation' ? '排队期间工作站窗口已改变，请重新查看窗口。' : '排队期间窗口已改变，请重新选择槽位。');
              }
              if (key.startsWith('manage_inventory.')) {
                const actions = /** @type {NonNullable<Bot['inventoryActions']>} */(bot.inventoryActions);
                if(key==='manage_inventory.equip'||key==='manage_inventory.unequip'){
                  const {intent,roleRef,timeoutMs,...equipment}=args;
                  return /** @type {NonNullable<typeof actions.equipment>} */(actions.equipment)(key==='manage_inventory.equip'?'equip':'unequip',equipment,context);
                }
                if (key === 'manage_inventory.hotbar') {
                  const selected = await /** @type {NonNullable<typeof actions.hotbar>} */(actions.hotbar)(args.hotbarIndex,context);
                  return inventoryHotbarResult(args.hotbarIndex,selected);
                }
                const input = { from: args.from, to: args.to };
                if (key === 'manage_inventory.swap') {
                  const swapped = await /** @type {NonNullable<typeof actions.swap>} */(actions.swap)(input, context);
                  return inventorySwapResult(input, swapped, actions.readProgress ? () => actions.readProgress?.(swapped) ?? null : undefined);
                }
                const counted = { ...input, ...(args.count === undefined ? {} : { count: args.count }) };
                const moved = key === 'manage_inventory.split' ? await /** @type {NonNullable<typeof actions.split>} */(actions.split)({ ...input, count: args.count }, context) :
                  await actions.transfer(counted, context);
                return inventoryTransferResult(input, moved, actions.readProgress ? () => actions.readProgress?.(moved) ?? null : undefined);
              }
              if (name === 'operate_workstation') {
                const {intent,roleRef,timeoutMs,...input}=args;
                const actions=/** @type {NonNullable<Bot['workstationActions']>} */(bot.workstationActions);
                if (intent === 'smelt') return /** @type {NonNullable<typeof actions.smelt>} */(actions.smelt)(
                  /** @type {import('../contracts/player-application.js').SmeltActionRequest} */(input),context);
                if (intent === 'collect') return /** @type {NonNullable<typeof actions.collect>} */(actions.collect)(
                  /** @type {import('../contracts/player-application.js').CollectActionRequest} */(input),context);
                return actions.craft(/** @type {import('../contracts/player-application.js').CraftActionRequest} */(input),context);
              }
              if (name === 'operate_block') {
                const actions = /** @type {NonNullable<Bot['blockActions']>} */ (bot.blockActions);
                const {intent,roleRef,timeoutMs,...input} = args;
                if (intent === 'dig') return /** @type {NonNullable<typeof actions.dig>} */ (actions.dig)(/** @type {import('../contracts/block-work.js').DigRequest} */ (input),context);
                if (intent === 'place') return /** @type {NonNullable<typeof actions.place>} */ (actions.place)(/** @type {import('../contracts/block-work.js').PlaceRequest} */ (input),context);
                return actions.interact({x:args.x,y:args.y,z:args.z},context);
              }
              if (key === 'control_motion.jump') {
                return await /** @type {NonNullable<Bot['motionControl']>} */ (bot.motionControl).jump(args, context);
              }
              const until = context.clock.nowMonoMs() + args.durationMs;
              if (until >= context.deadlineMonoMs) throw new PlayerToolError('invalidParameters', '等待目标超过剩余期限。');
              await context.clock.waitUntil(until, context.signal);
              return { waitedMs: args.durationMs };
            } });
            void job.done.then(resolveDone,rejectDone);
          } catch (error) {
            const retained = bot.queue.get(requestRef);
            if (retained === null && requests.get(request.requestKey) === ownedRequest) {
              requests.delete(request.requestKey); entries.delete(requestRef); operationRefs.delete(ref); actionEvents.delete(requestRef); eventSessions.delete(requestRef);
              motionRequests.get(bot)?.delete(requestRef);
            }
            resolveDone(retained);
            if (error instanceof PlayerToolError) throw error;
            throw new PlayerToolError('actionUnavailable', '角色尚未就绪、队列已满或请求冲突；请先查询操作。', !(error instanceof ActionQueueError && error.admission === 'rejected'));
          }
          const operation = projectOperation(bot, job.snapshot());
          const receipt = finish(key, ['queued', 'running'].includes(operation.state) ?
            { kind: 'accepted', operation: { ref, state: operation.state } } :
            { kind: 'result', operation: { ref, state: operation.state }, outcome: operation.outcome,
              ...(operation.data === undefined ? {} : { data: operation.data }), ...(operation.error ? { error: operation.error } : {}) });
          ownedRequest.receipt = receipt;
          if (disposed || ownedRequest.stopRequested || request.signal.aborted) bot.queue.cancel(requestRef);
          result = receipt; break;
        }
        default: throw new PlayerToolError('capabilityUnavailable', '此意图的游戏执行尚不可用。');
      }
    } catch (error) {
      if (error instanceof PlayerToolError) throw error;
      if (error instanceof ItemRulesError) throw new PlayerToolError(error.code, error.message);
      throw new PlayerToolError('observationUnavailable', '角色当前没有可用的对应游戏状态。');
    }
    const finalAdmission = disposed ? 'cancelled' : requestAdmission(request, process.hrtime.bigint());
    if (finalAdmission) throw new PlayerToolError(finalAdmission, '调用已取消或过期，请查询当前操作。', true);
    return finish(key, result);
  }
  /** 仅传输层尚未交付结果时的取消；已受理操作另由control_operations控制。
   * @param {string} requestKey */
  function cancelRequest(requestKey) {
    const owned = requests.get(requestKey);
    if (!owned) return false;
    owned.stopRequested = true; return owned.bot.queue.cancel(owned.requestRef);
  }
  /** 仅返回当前调用方已受理请求的原始公开句柄；不重排队、不改变终态或续期。
   * @param {string} requestKey */
  function getAcceptedOperation(requestKey) {
    if (typeof requestKey !== 'string' || requestKey.length < 1 || requestKey.length > 200) return null;
    const receipt = requests.get(requestKey)?.receipt;
    return receipt?.kind === 'accepted' ? receipt.operation ?? null : null;
  }
  function dispose() {
    if (disposal) return disposal; disposed = true;
    /** @type {(value:Readonly<{status:'closed'|'failed'}>)=>void} */ let resolve = () => {};
    disposal = new Promise(done => { resolve = done; });
    itemRules.dispose();
    const owned = [...requests.values()]; let failed = false;
    for (const item of owned) {
      item.stopRequested = true;
      try { item.bot.queue.cancel(item.requestRef); } catch { failed = true; }
    }
    void Promise.allSettled(owned.map(item => item.done)).then(results => {
      for (const result of results) {
        if (result.status === 'rejected') { failed = true; continue; }
        const item = result.value;
        if (item && (['queued','running','settling','isolated','uncertain'].includes(item.status) || item.operationRef !== null && item.cleanup?.status !== 'settled' ||
            item.cleanup && (item.cleanup.unknownEffects === null || item.cleanup.unknownEffects.length > 0))) failed = true;
      }
      for (const release of eventReleases.splice(0)) { try { release(); } catch { failed = true; } }
      eventStream?.close(); ownedEventClock?.dispose(); actionEvents.clear(); eventSessions.clear();
      resolve(Object.freeze({ status: failed ? 'failed' : 'closed' }));
    });
    return disposal;
  }
  return Object.freeze({ listTools: () => playerToolSpecs, call, cancelRequest, getAcceptedOperation, events, dispose });
}
