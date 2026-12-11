import { builtinDefaultComponentTypes, builtinDefaultComponentsSchema } from './item-rules.js';
import { playerCatalog } from './player-catalog.js';
import { snapshotBoundedJson } from './bounded-json.js';

/** @param {Record<string,any>} properties @param {readonly string[]} [required] */
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
/** @param {any} schema */
function nullable(schema) {
  const keys = Object.keys(schema);
  if (keys.length === 1 && Array.isArray(schema.enum)) return { enum: [...schema.enum, null] };
  if (keys.length === 1 && Object.hasOwn(schema, 'const')) return { enum: [schema.const, null] };
  if (['string','boolean','number','integer'].includes(schema.type) &&
      keys.every(key => ['type','minLength','maxLength','minimum','maximum'].includes(key))) {
    return { ...schema, type: [schema.type, 'null'] };
  }
  return { anyOf: [schema, { type: 'null' }] };
}
/** @param {string} name */ const ref = name => ({ $ref: '#/$defs/' + name });
/** @param {any} items @param {number} maximum @param {number} [minimum] */
const array = (items, maximum, minimum = 0) => ({ type: 'array', items, minItems: minimum, maxItems: maximum });
const string = { type: 'string' }, number = { type: 'number' }, boolean = { type: 'boolean' };
const reference = { type: 'string', minLength: 1, maxLength: 200 };
/** @param {number} minimum @param {number} maximum */ const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const blockPosition = object({x:integer(-30000000,29999999),y:integer(-2048,2047),z:integer(-30000000,29999999)});
const hitFace = {enum:['down','up','north','south','west','east']};
const blockFace = nullable(hitFace);
const blockWorkFacts = {
  position:ref('BlockPosition'), beforeBlock:nullable(reference), afterBlock:nullable(reference),
  face:blockFace, hitPoint:nullable(ref('Vector3')), hand:{const:'main'}, sentToServer:boolean, reason:nullable(string)
};
const confirmedBlockFacts = {sentToServer:{const:true},beforeBlock:reference,afterBlock:reference,face:hitFace,hitPoint:ref('Vector3'),reason:{type:'null'}};
const furnaceFacts = {
  item:string,workstation:nullable(ref('Vector3')),workstationType:nullable({enum:['minecraft:furnace','minecraft:blast_furnace','minecraft:smoker']}),
  windowRef:nullable(reference),windowClosed:nullable(boolean),reason:nullable(string)
};
const ruleOrigin = { scope: { const: 'builtin_defaults' }, gameVersion: { const: '1.21.1' }, serverOverrides: { const: 'unobserved' } };
const operationStates = ['queued', 'running', 'interrupting', 'completed', 'failed', 'cancelled', 'interrupted'];
const acceptanceStates = ['queued', 'running'];
const publicErrorCodes = Object.freeze({
  "unknownTool": "INVALID_ARGUMENT",
  "unknownIntent": "INVALID_ARGUMENT",
  "invalidParameters": "INVALID_ARGUMENT",
  "invalidRequest": "INVALID_ARGUMENT",
  "capabilityUnavailable": "UNSUPPORTED_CAPABILITY",
  "roleRequired": "ROLE_REQUIRED",
  "operationNotFound": "OPERATION_NOT_FOUND",
  "operationExpired": "OPERATION_EXPIRED",
  "cursorExpired": "CURSOR_EXPIRED",
  "invalidCursor": "INVALID_CURSOR",
  "sessionDisposed": "SESSION_DISPOSED",
  "sessionIsolated": "SESSION_ISOLATED",
  "sessionClosing": "SESSION_CLOSING",
  "sessionConflict": "SESSION_CONFLICT",
  "sessionUnavailable": "SESSION_UNAVAILABLE",
  "connectionFailed": "CONNECTION_FAILED",
  "operationAlreadyRunning": "OPERATION_ALREADY_RUNNING",
  "operationSettling": "OPERATION_SETTLING",
  "operationNotRunning": "OPERATION_NOT_RUNNING",
  "requestConflict": "REQUEST_CONFLICT",
  "sessionNotReady": "SESSION_NOT_READY",
  "actionUnavailable": "ACTION_UNAVAILABLE",
  "observationUnavailable": "OBSERVATION_UNAVAILABLE",
  "cancelled": "CANCELLED",
  "requestTimeout": "BUDGET_EXCEEDED",
  "invalidResult": "INVALID_RESULT",
  "effectUnconfirmed": "EFFECT_UNCONFIRMED",
  "actionFailed": "ACTION_FAILED",
  "actionTimedOut": "BUDGET_EXCEEDED"
});
export const playerErrorCodes = Object.freeze([...new Set(Object.values(publicErrorCodes))]);
/** @param {string} key @param {any} value @param {readonly string[]} [statuses] */
function observed(key, value, statuses = ['observed', 'partial']) {
  return { oneOf: [object({ status: { const: 'unobserved' }, [key]: { type: 'null' } }),
    object({ status: { enum: statuses }, [key]: value })] };
}
/** @param {boolean} indexed */
function slot(indexed,maximum=45) {
  const index = indexed ? { slot: integer(0, maximum) } : {};
  return { oneOf: [
    object({ ...index, status: { enum: ['unobserved', 'empty'] }, item: { type: 'null' } }),
    object({ ...index, status: { const: 'unresolved' }, item: { type: 'null' }, reason: { const: 'itemStackUnavailable' } }),
    object({ ...index, status: { const: 'resolved' }, item: ref('Item') })
  ] };
}
const operationProperties = {
  ref: reference, state: { enum: operationStates }, outcome: { enum: ['achieved', 'unmet', 'partial', 'unknown'] },
  error: ref('PlayerError'), message: string
};
/** @param {readonly string[]} states @param {boolean} ownWait */
function stateCondition(states, ownWait) {
  const condition = { properties: { state: { enum: states } } };
  return ownWait ? { properties: { operation: { type: 'object', ...condition } } } : condition;
}
/** 状态位于操作对象或动作结果的operation中，结果字段共用同一组终态条件。
 * @param {boolean} full @param {boolean} [ownWait] */
function operationOutcomeRules(full, ownWait = false) {
  return [
    { if: stateCondition(['queued', 'running', 'interrupting'], ownWait),
      then: { properties: { outcome: false, error: false, ...(full ? { data: false } : {}) } },
      else: { properties: { outcome: { enum: ['achieved', 'unmet', 'partial', 'unknown'] } }, required: ['outcome'] } },
    { if: stateCondition(['completed'], ownWait), then: {
      properties: { outcome: { const: 'achieved' }, error: false }, ...(full ? { required: ['data'] } : {})
    } },
    { if: stateCondition(['cancelled'], ownWait), then: { properties: { outcome: { const: 'unmet' }, error: false, ...(full ? { data: false } : {}) } } },
    { if: stateCondition(['failed', 'interrupted'], ownWait), then: { properties: { outcome: { enum: ['unmet', 'partial', 'unknown'] } } } },
    { if: { properties: { outcome: { const: 'unknown' } }, required: ['outcome'] },
      then: { properties: { error: ref('UnconfirmedError') }, required: ['error'] } }
  ];
}
/** @param {boolean} full */
function operationSchema(full) {
  return { ...object({ ...operationProperties, ...(full ? { data: ref('ActionData') } : {}) }, ['ref', 'state']), allOf: operationOutcomeRules(full) };
}
/** @param {any} schema */
function qualifiedPlayer(schema) {
  return { ...schema, allOf: [{
    if: { properties: { position: { const: null } } },
    then: { properties: { positionConfirmed: { const: false }, positionReason: { const: 'not_synced' } }, required: ['positionReason'] },
    else: { properties: { positionReason: false } }
  }] };
}
/** @param {string} field @param {string} source @param {boolean} allowNonFinite */
function numericFactRule(field, source, allowNonFinite) {
  const reason = field + 'Reason';
  return { if: { properties: { [source]: { const: false } } },
    then: { properties: { [field]: { type: 'null' }, [reason]: { const: 'not_synced' } }, required: [reason] },
    else: allowNonFinite ? {
      if: { properties: { [field]: { type: 'null' } } },
      then: { properties: { [reason]: { const: 'non_finite' } }, required: [reason] },
      else: { properties: { [reason]: false } }
    } : { properties: { [field]: { type: 'integer' }, [reason]: false } } };
}
/** @param {any} schema */
function qualifiedSurvival(schema) {
  return { ...schema, allOf: [
    numericFactRule('health', 'healthObserved', true), numericFactRule('food', 'foodObserved', false),
    numericFactRule('saturation', 'foodObserved', true)
  ] };
}
/** 当前实现的完整公开字段；不接受调试字段或任意JSON业务对象。 */
const definitions = {
  Count: integer(0, 2147483647),
  ActionMessage: nullable({ type:'string',minLength:1,maxLength:400 }),
  BlockPosition: blockPosition,
  BlockWorkData: {
    ...object({...blockWorkFacts, dug:boolean, item:string, placed:boolean, consumedCount:nullable(integer(0,1))},Object.keys(blockWorkFacts)),
    oneOf:[
      { required:['dug'],properties:{item:false,placed:false,consumedCount:false},
        if:{properties:{dug:{const:true}}},then:ref('ConfirmedBlockWork') },
      { required:['item','placed','consumedCount'],properties:{dug:false},
        if:{properties:{placed:{const:true}}},then:{...ref('ConfirmedBlockWork'),properties:{consumedCount:{const:1}}} }
    ]
  },
  ConfirmedBlockWork: { type:'object',properties:confirmedBlockFacts },
  RuleItemNames: object({ en_us: { type: 'string', minLength: 1, maxLength: 256 }, zh_cn: { type: 'string', minLength: 1, maxLength: 256 } }),
  RuleItemSummary: object({ id: reference, names: ref('RuleItemNames'), defaultMaxStackSize: { enum: [1, 16, 64] }, defaultMaxDamage: nullable(integer(1, 2147483647)),
    defaultRarity: { enum: ['common', 'uncommon', 'rare', 'epic'] }, componentTypes: array({ enum: builtinDefaultComponentTypes }, 30) }),
  RuleItemsData: { ...object({ ...ruleOrigin, query: { type: 'string', maxLength: 100 }, match: { enum: ['all', 'exact', 'suggestions', 'not_found'] }, truncated: boolean, total: { const: 1333 }, matched: integer(0, 1333),
    items: array(ref('RuleItemSummary'), 100), nextCursor: nullable(reference), complete: boolean }), allOf: [
      { if: { properties: { complete: { const: true } } }, then: { properties: { nextCursor: { type: 'null' }, truncated: { const: false } } },
        else: { properties: { nextCursor: reference, truncated: { const: true } } } },
      { if: { properties: { match: { const: 'not_found' } } }, then: { properties: { matched: { const: 0 }, items: { const: [] }, complete: { const: true } } },
        else: { properties: { matched: integer(1, 1333), items: { type: 'array', minItems: 1 } } } },
      { if: { properties: { match: { const: 'all' } } }, then: { properties: { matched: { const: 1333 } } } }
    ] },
  RuleItemData: { oneOf: [object({ ...ruleOrigin, status: { const: 'known' }, requested: reference,
    item: object({ id: reference, names: ref('RuleItemNames'), defaultMaxStackSize: { enum: [1, 16, 64] }, craftingRemainder: nullable(reference), defaultComponents: builtinDefaultComponentsSchema }) }),
    object({ ...ruleOrigin, status: { const: 'not_found' }, requested: reference, item: { type: 'null' } })] },
  PlayerError: { ...object({ code: { enum: playerErrorCodes }, message: { type: 'string', minLength: 1, maxLength: 1000 }, retry: { enum: ['safe', 'inspect_first', 'never'] } }),
    allOf: [{ if: { properties: { code: { const: 'EFFECT_UNCONFIRMED' } } }, then: { properties: { retry: { const: 'inspect_first' } } } }] },
  UnconfirmedError: { allOf: [ref('PlayerError'), { type: 'object', properties: { retry: { const: 'inspect_first' } }, required: ['retry'] }] },
  Rejected: object({ kind: { const: 'rejected' }, error: ref('PlayerError') }),
  UnknownFailure: object({ kind: { const: 'result' }, outcome: { const: 'unknown' }, error: ref('UnconfirmedError'), operation: ref('Handle') }, ['kind', 'outcome', 'error']),
  Handle: object({ ref: reference, state: { enum: acceptanceStates } }),
  WaitData: object({ waitedMs: integer(1, 119999) }),
  EquipmentActionData: object({equipmentSlot:nullable({enum:['main','off','head','torso','legs','feet']}), item:nullable(string),
    fromSlot:nullable(integer(5,45)),toSlot:nullable(integer(5,45)),displacedToSlot:nullable(integer(9,44)),
    movedCount:nullable(integer(0,99)),changed:nullable(boolean),message:ref('ActionMessage')}),
  InventoryHotbarData: object({ requestedHotbarSlot: integer(0,8), selectedHotbarSlot: nullable(integer(0,8)),
    sentToServer: boolean, serverCorrectionSlot: nullable(integer(0,8)), message: ref('ActionMessage') }),
  InventoryTransferData: object({ fromSlot: integer(0, 32766), toSlot: integer(0, 32766), requestedCount: ref('Count'),
    movedCount: ref('Count'), remainingCount: nullable(ref('Count')),
    message: ref('ActionMessage') }),
  InventorySwapData: object({ fromSlot: integer(0, 32766), toSlot: integer(0, 32766), fromCount: ref('Count'), toCount: ref('Count'),
    swapped: nullable(boolean), message: ref('ActionMessage') }),
  CraftQuantity: object({item:string,count:integer(1,2147483647)}),
  CraftData: object({item:string,recipeId:nullable(string),recipeRef:nullable(reference),requestedBatches:ref('Count'),
    completedBatches:ref('Count'),craftedCount:ref('Count'),storedCount:ref('Count'),
    consumed:array(ref('CraftQuantity'),1333),remainders:array(ref('CraftQuantity'),1333),
    workstation:nullable(ref('Vector3')),windowRef:nullable(reference),windowClosed:nullable(boolean),reason:nullable(string)}),
  SmeltData: object({...furnaceFacts,requestedStage:{enum:['load','start','until_output']},
    stage:nullable({enum:['loaded','processing_started','output_ready']}),recipeId:nullable(string),input:nullable(string),fuel:nullable(string),
    loadedInput:ref('Count'),loadedFuel:ref('Count'),outputCount:nullable(ref('Count'))}),
  CollectData: object({...furnaceFacts,stage:nullable({const:'output_collected'}),requestedCount:nullable(ref('Count')),
    takenCount:ref('Count'),storedCount:ref('Count')}),
  MotionPosition: object({ x: number, y: number, z: number, yaw: number, pitch: number }),
  Vector3: object({ x: number, y: number, z: number }),
  DigData: { type:'object',...ref('BlockWorkData'),properties:{dug:boolean},required:['dug'] },
  PlaceData: { type:'object',...ref('BlockWorkData'),properties:{placed:boolean},required:['placed'] },
  BlockInteractData: object({position:ref('BlockPosition'),
    block:nullable(string),face:blockFace,hitPoint:nullable(ref('Vector3')),hand:{const:'main'},
    sentToServer:boolean,windowRef:nullable(reference),confirmation:nullable({enum:['targetBlockEventAndMenu','ownMenuAtValidTarget']}),reason:nullable(string)},
    ['position','block','face','hitPoint','hand','sentToServer','windowRef','reason']),
  OrientData: object({ yaw: number, pitch: number, sentToServer: boolean, message: ref('ActionMessage') }),
  MotionInputData: object({ durationMs: integer(1, 3600000), elapsedMs: integer(0, 3600000), ticksStepped: integer(0, 100000),
    startPosition: ref('MotionPosition'), endPosition: ref('MotionPosition'), displacement: ref('Vector3'),
    onGround: nullable(boolean), sprinting: boolean, sneaking: boolean, pose: nullable(integer(0, 17)),
    inputReleased: boolean, sentToServer: boolean, message: ref('ActionMessage') }),
  JumpData: object({ startY: number, peakY: number, endY: number, heightGain: number, tookOff: boolean, landed: boolean,
    horizontalDisplacement: number, sentToServer: boolean, message: ref('ActionMessage') }),
  WindowCloseData: object({ closed: nullable(boolean), sentToServer: boolean, restoredCount: ref('Count'), message: nullable(string) }),
  StopMotionData: object({ stopped: boolean, stoppedDirectInput: boolean, cancelledQueuedCount: ref('Count'),
    interruptedOperation: nullable(ref('Operation')), message: ref('ActionMessage') }),
  ActionData: { oneOf: [ref('WaitData'), ref('EquipmentActionData'), ref('InventoryHotbarData'), ref('InventoryTransferData'), ref('InventorySwapData'), ref('JumpData'), ref('BlockInteractData'), ref('BlockWorkData'), ref('CraftData'), ref('SmeltData'), ref('CollectData')] },
  Operation: operationSchema(true),
  OperationSummary: operationSchema(false),
  Connection: object({ state: { enum: ['idle', 'connecting', 'synchronizing', 'waitingRespawn', 'ready', 'closing', 'isolated', 'disposed'] },
    gameVersion: { const: '1.21.1' }, dimension: nullable(string), ready: boolean }),
  Role: object({ roleRef: reference, name: string, username: string, state: { enum: ['idle', 'connecting', 'synchronizing', 'waitingRespawn', 'ready', 'closing', 'isolated', 'disposed'] },
    gameVersion: { const: '1.21.1' }, dimension: nullable(string), ready: boolean }),
  RolesData: object({ roles: array(ref('Role'), 256) }),
  CapabilitiesData: object({ gameVersions: { const: ['1.21.1'] }, tools: array(object({
    name: { enum: playerCatalog.tools.map(tool => tool.name) },
    intents: array(object({ intent: { enum: [...new Set(playerCatalog.tools.flatMap(tool => tool.intents.map(entry => entry.intent)))] },
      execution: { enum: [...new Set(playerCatalog.tools.flatMap(tool => tool.intents.map(entry => entry.execution)))] },
      implementation: { enum: ['implemented', 'unavailable'] }, gameVerification: { const: 'unverified' },
      availability: { enum: ['ready', 'blocked', 'requires_session'] } }), 32, 1)
  }), 24, 24), role: ref('Connection') }, ['gameVersions', 'tools']),
  PlayerData: observed('player', qualifiedPlayer(object({
    gameMode: { enum: ['survival', 'creative', 'adventure', 'spectator'] }, dimension: string,
    position: nullable(object({ x: number, y: number, z: number, yaw: nullable(number), pitch: nullable(number) })),
    positionReason: { const: 'not_synced' }, positionConfirmed: boolean, dead: boolean
  }, ['gameMode', 'dimension', 'position', 'positionConfirmed', 'dead']))),
  SurvivalData: { type: 'object', ...observed('survival', qualifiedSurvival(object({ health: nullable(number), food: nullable(integer(-2147483648, 2147483647)), saturation: nullable(number),
    healthReason: { enum: ['not_synced', 'non_finite'] }, foodReason: { const: 'not_synced' }, saturationReason: { enum: ['not_synced', 'non_finite'] },
    healthObserved: boolean, foodObserved: boolean, dead: boolean, flying: boolean, invulnerable: boolean },
    ['health', 'food', 'saturation', 'healthObserved', 'foodObserved', 'dead', 'flying', 'invulnerable']))),
    allOf: [{ if: { properties: { status: { const: 'observed' } } }, then: { properties: { survival: {
      type: 'object', properties: { health: number, food: { type: 'integer' }, saturation: number, healthObserved: { const: true }, foodObserved: { const: true } }
    } } } }] },
  DeathData: observed('death', object({ dead: boolean, lastDeathLocation: nullable(object({ dimension: string,
    position: object({ x: integer(-33554432, 33554431), y: integer(-2048, 2047), z: integer(-33554432, 33554431) }) })) }), ['observed']),
  WorldData: observed('world', object({ dimension: string, dimensionType: string, minY: integer(-2147483648, 2147483647),
    height: integer(1, 2147483647), loadedColumns: ref('Count') }), ['observed']),
  TextArgument: { oneOf: [ref('Text'), object({ type: { const: 'string' }, value: string }), object({ type: { const: 'boolean' }, value: boolean }),
    object({ type: { enum: ['byte', 'short', 'int', 'float', 'double'] }, value: number }),
    object({ type: { const: 'long' }, value: { type: 'string', pattern: '^-?[0-9]+$' } })] },
  Text: object({ content: { oneOf: [
    object({ type: { const: 'text' }, text: string }),
    object({ type: { const: 'translatable' }, key: string, fallback: nullable(string), arguments: array(ref('TextArgument'), 256) }),
    object({ type: { const: 'keybind' }, key: string }), object({ type: { const: 'score' }, name: string, objective: string }),
    object({ type: { const: 'selector' }, selector: string, separator: nullable(ref('Text')) }),
    object({ type: { const: 'nbt' }, path: string, interpret: boolean, separator: nullable(ref('Text')), source: { oneOf: [
      object({ type: { const: 'entity' }, entity: string }), object({ type: { const: 'block' }, block: string }), object({ type: { const: 'storage' }, storage: string })
    ] } })
  ] }, siblings: array(ref('Text'), 256) }),
  Item: object({ id: string, displayName:nullable(string), count: integer(1, 2147483647), componentTypes: array(string, 1024),
    maximumStackSize: nullable(integer(-2147483648, 2147483647)), repairCost: nullable(ref('Count')),
    customNameStatus: { enum: ['absent', 'observed', 'unavailable'] }, customName: nullable(ref('Text')) },
    ['id','count','componentTypes','maximumStackSize','repairCost','customNameStatus','customName']),
  Slot: slot(false), IndexedSlot: slot(true),
  InventoryData: observed('inventory', object({ selectedHotbarSlot: nullable(integer(0, 8)), externalWindowActive: boolean,
    slots: array(ref('IndexedSlot'), 46, 46), cursor: ref('Slot') })),
  WindowSlot: slot(true,32766),
  WindowData: {oneOf:[object({status:{enum:['closed','unobserved']},window:{type:'null'}}),
    ...observed('window',object({windowRef:reference,type:string,titleStatus:{enum:['absent','observed','unavailable']},title:nullable(ref('Text')),
      slotCount:integer(1,32767),offset:integer(0,32766),hasMore:boolean,slots:array(ref('WindowSlot'),45),cursor:ref('Slot')})).oneOf.slice(1)]},
  EquipmentData: { oneOf: [
    ...observed('equipment', object({main:{oneOf:[ref('IndexedSlot'),object({slot:{type:'null'},status:{const:'unobserved'},item:{type:'null'},reason:{const:'selectionUnknown'}})]},
      ...Object.fromEntries(['off', 'head', 'torso', 'legs', 'feet'].map(key => [key, ref('IndexedSlot')]))})).oneOf,
    object({ status: { const: 'unavailable' }, reason: { const: 'externalWindowActive' }, equipment: { type: 'null' } })
  ] },
  ItemData: { oneOf: [...slot(true).oneOf,
    object({ status: { const: 'unavailable' }, reason: { const: 'externalWindowActive' }, slot: integer(0, 45), item: { type: 'null' } })] },
  OperationsData: object({ operations: array(ref('OperationSummary'), 100), nextCursor: nullable(reference), complete: boolean }),
  OperationData: object({ operation: ref('Operation'), acknowledged: boolean }),
  ConnectionData: object({ connection: ref('Connection') }),
  TargetData: object({ targetOperation: nullable(ref('Operation')), changed: boolean }),
  ClearData: object({ requestedCount: ref('Count') })
};
/** @param {any} data @param {string} [outcome] */
const result = (data, outcome = 'achieved') => object({ kind: { const: 'result' }, outcome: { const: outcome }, data });
/** @param {any} data */
const acceptedControl = data => object({ kind: { const: 'accepted' }, data });
const waitAccepted = object({ kind: { const: 'accepted' }, operation: object({ ref: reference, state: { enum: ['queued', 'running'] } }) });
/** @type {Record<string,string>} */
const queuedData = {
  'wait_for.duration': 'WaitData',
  'manage_inventory.equip': 'EquipmentActionData', 'manage_inventory.unequip': 'EquipmentActionData',
  'manage_inventory.hotbar': 'InventoryHotbarData',
  'manage_inventory.transfer': 'InventoryTransferData', 'manage_inventory.split': 'InventoryTransferData',
  'manage_inventory.swap': 'InventorySwapData', 'control_motion.jump': 'JumpData', 'operate_block.interact': 'BlockInteractData',
  'operate_block.dig': 'DigData', 'operate_block.place': 'PlaceData', 'operate_workstation.craft': 'CraftData',
  'operate_workstation.smelt': 'SmeltData', 'operate_workstation.collect': 'CollectData'
};
/** 同一工具只发布一次队列句柄和状态约束，终态业务数据按该工具的意图取并集。
 * @param {readonly string[]} dataNames */
function queuedResult(dataNames) {
  const variants = [...new Set(dataNames)].map(ref);
  const data = variants.length === 1 ? variants[0] : { oneOf: variants };
  const terminal = { ...object({ kind: { const: 'result' }, operation: object({ ref: reference, state: { enum: ['completed', 'failed', 'cancelled', 'interrupted'] } }),
    outcome: { enum: ['achieved', 'unmet', 'partial', 'unknown'] }, data, error: ref('PlayerError') }, ['kind', 'operation', 'outcome']),
    allOf: operationOutcomeRules(true, true) };
  return { oneOf: [waitAccepted, terminal] };
}
/** @param {any} dataRef */
const motionDirect = dataRef => ({ oneOf: [
  result(dataRef, 'achieved'),
  result(dataRef, 'partial'),
  result(dataRef, 'unmet'),
  object({ kind: { const: 'result' }, outcome: { const: 'unknown' }, data: dataRef, error: ref('UnconfirmedError') })
] });
/** @type {Record<string,any>} */
const bindings = {
  'query_rules.items': result(ref('RuleItemsData')), 'query_rules.item': result(ref('RuleItemData')),
  'get_game_context.capabilities': result(ref('CapabilitiesData')), 'get_game_context.roles': result(ref('RolesData')),
  'get_game_context.connection': result(ref('Connection')), 'get_game_context.player': result(ref('PlayerData')),
  'get_game_context.world': result(ref('WorldData')), 'get_game_context.survival': result(ref('SurvivalData')),
  'get_game_context.death': result(ref('DeathData')),
  'inspect_inventory.inventory': result(ref('InventoryData')), 'inspect_inventory.equipment': result(ref('EquipmentData')),
  'inspect_inventory.item': result(ref('ItemData')), 'inspect_operations.list': result(ref('OperationsData')),
  'inspect_inventory.window': result(ref('WindowData')),
  'access_object.close': { oneOf: [
    ...['achieved', 'unmet', 'partial', 'not_applicable'].map(outcome => result(ref('WindowCloseData'), outcome)),
    object({ kind: { const: 'result' }, outcome: { const: 'unknown' }, data: ref('WindowCloseData'),
      error: { allOf: [ref('UnconfirmedError'), { type: 'object', properties: { code: { const: 'EFFECT_UNCONFIRMED' } } }] } })
  ] },
  'inspect_operations.status': result(ref('OperationData')),
  'control_session.connect': { oneOf: [acceptedControl(ref('ConnectionData')), result(ref('ConnectionData'), 'not_applicable')] },
  'control_session.disconnect': { oneOf: [acceptedControl(ref('ConnectionData')), result(ref('ConnectionData'), 'not_applicable')] },
  'control_session.respawn': { oneOf: [acceptedControl(ref('ConnectionData')), result(ref('ConnectionData'), 'not_applicable')] },
  'control_operations.cancel': { oneOf: [acceptedControl(ref('TargetData')), result(ref('TargetData'), 'not_applicable')] },
  'control_operations.interrupt': { oneOf: [acceptedControl(ref('TargetData')), result(ref('TargetData'), 'not_applicable')] },
  'control_operations.clear_pending': { oneOf: [acceptedControl(ref('ClearData')), result(ref('ClearData'), 'not_applicable')] },
  'control_motion.orient': motionDirect(ref('OrientData')),
  'control_motion.input': motionDirect(ref('MotionInputData')),
  'control_operations.stop_motion': { oneOf: [result(ref('StopMotionData'), 'achieved'), result(ref('StopMotionData'), 'not_applicable')] }
};
/** 只收集实际可达定义；所有引用与Schema自身都绑定到目录版本1。
 * @param {any[]} branches */
function document(branches) {
  /** @type {Record<string,any>} */ const needed = {};
  /** @param {any} value */
  function collect(value) {
    if (!value || typeof value !== 'object') return;
    if (typeof value.$ref === 'string') {
      const name = value.$ref.slice('#/$defs/'.length);
      if (!Object.hasOwn(definitions, name)) throw new TypeError('玩家结果Schema引用无效。');
      if (!Object.hasOwn(needed, name)) { needed[name] = definitions[/** @type {keyof typeof definitions} */ (name)]; collect(needed[name]); }
    }
    for (const child of Object.values(value)) collect(child);
  }
  const oneOf = [ref('Rejected'), ref('UnknownFailure'), ...new Map(branches.map(schema => [JSON.stringify(schema), schema])).values()];
  collect(oneOf);
  return snapshotBoundedJson({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', oneOf, $defs: needed });
}
/** 相同读取结果合并数据联合，避免在工具目录重复整个公共外壳。
 * @param {string} name */
export function playerOutputSchema(name) {
  const entries = Object.entries(bindings).filter(([key]) => key.startsWith(name + '.')).map(([, schema]) => schema);
  const reads = entries.filter(schema => schema.properties?.kind.const === 'result' && schema.properties.outcome.const === 'achieved');
  const other = entries.filter(schema => !reads.includes(schema));
  if (reads.length) other.unshift(result({ oneOf: reads.map(schema => schema.properties.data) }));
  const queued = Object.entries(queuedData).filter(([key]) => key.startsWith(name + '.')).map(([, value]) => value);
  if (queued.length) other.push(queuedResult(queued));
  return document(other);
}
/** @param {string} name @param {string} intent */
export function playerIntentOutputSchema(name, intent) {
  const key = name + '.' + intent, data = queuedData[key];
  const schema = data === undefined ? bindings[key] : queuedResult([data]);
  return document(schema === undefined ? [] : [schema]);
}
/** 复制已知接受句柄；无效候选不能通过错误恢复路径泄露任意字段。
 * @param {unknown} value @returns {import('./player-application.js').PlayerOperation|null} */
export function copyAcceptedOperation(value) {
  try {
    const result = snapshotBoundedJson(value, { maxNodes: 3, maxDepth: 1, maxBytes: 1024 });
    if (!result || Array.isArray(result) || typeof result !== 'object' || Object.keys(result).length !== 2 || !Object.hasOwn(result, 'ref') || !Object.hasOwn(result, 'state') ||
        typeof result.ref !== 'string' || result.ref.length < 1 || result.ref.length > 200 ||
        typeof result.state !== 'string' || !acceptanceStates.includes(result.state)) return null;
    return /** @type {import('./player-application.js').PlayerOperation} */ (result);
  } catch { return null; }
}
/** @param {string} code @param {string} message @param {boolean} [uncertain] @param {unknown} [acceptedOperation] */
export function playerFailure(code, message, uncertain = false, acceptedOperation = null) {
  const published = publicErrorCodes[/** @type {keyof typeof publicErrorCodes} */ (code)];
  if (published === undefined) { code = 'actionUnavailable'; message = '玩家调用未完成。'; uncertain = true; }
  const operation = uncertain ? copyAcceptedOperation(acceptedOperation) : null;
  return snapshotBoundedJson({ kind: uncertain ? 'result' : 'rejected', ...(uncertain ? { outcome: 'unknown' } : {}), ...(operation ? { operation } : {}),
    error: { code: published ?? publicErrorCodes.actionUnavailable, message, retry: uncertain || code === 'effectUnconfirmed' ? 'inspect_first' : ['requestConflict', 'invalidParameters', 'unknownTool', 'unknownIntent', 'invalidRequest', 'capabilityUnavailable'].includes(code) ? 'never' : 'safe' } });
}
