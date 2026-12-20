import { builtinDefaultComponentTypes, builtinDefaultComponentsSchema } from './item-rules.js';
import { notificationSchema, ruleResultSchema } from './notification-rules.js';
import { merchantReportSchema } from './merchant.js';
import { beaconReportSchema,crafterReportSchema } from './workstation-settings.js';
import { chatResultSchema, documentResultSchema, visibleTextSchema, screenResultSchema } from './player-content.js';
import { eatingReasons } from './eating-reasons.js';
import { frameItems, tamingItems } from './entity-care.js';
import { dismountReasons } from './dismount.js';
import { wakeReasons } from './wake.js';
import { editableBook,signedBook } from './book-writing.js';
import { chatReasons } from './chat.js';
import { arrangementReasons, containerAccess } from './arrangement.js';
import { recipeQueryResultSchema } from './recipe-query.js';
import { materialsSchema,workstationSchema } from './production-rules.js';
import { visibleStations } from './workstation-observation.js';
import { blockObservationSchema } from './block-observation.js';
import { placementSchema } from './build-preview.js';
import { lightingSchema } from './lighting-preview.js';
import { regionSchema } from './region.js';
import { resolutionSchema } from './target-resolution.js';
import { blockScanSchema } from './block-scan.js';
import { entitySchema, entitiesSchema } from './entity-observation.js';
import { classificationSchema } from './inventory-classification.js';
import { redstoneDataSchema } from './redstone.js';
import { redstoneObservationSchema } from './redstone-observation.js';
import { interactionObservationSchema } from './interaction-observation.js';
import { walkingPreviewSchema } from './walking.js';
import { conditionDetailsSchema } from './game-condition.js';
import { soupItems } from './eating.js';
import { playerCatalog } from './player-catalog.js';
import { snapshotBoundedJson } from './bounded-json.js';

/** 封闭对象全部字段必填时，字段总数与逐项列出必填字段等价，避免在 MCP 目录帧中重复字段名。
 * @param {Record<string,any>} properties @param {readonly string[]} [required] */
const object = (properties, required) => ({
  type: 'object', properties, additionalProperties: false,
  ...(required ? {required} : {minProperties:Object.keys(properties).length})
});
/** @param {any} schema */
function nullable(schema) {
  const keys = Object.keys(schema);
  if (keys.length === 1 && Array.isArray(schema.enum)) return { enum: [...schema.enum, null] };
  if (keys.length === 1 && Object.hasOwn(schema, 'const')) return { enum: [schema.const, null] };
  if (['string','boolean','number','integer'].includes(schema.type) &&
      keys.every(key => ['type','minLength','maxLength','minimum','maximum','pattern'].includes(key))) {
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
const count=integer(0,2147483647);
const blockPosition = object({x:integer(-30000000,29999999),y:integer(-2048,2047),z:integer(-30000000,29999999)});
const hitFace = {enum:['down','up','north','south','west','east']};
const blockFace = nullable(hitFace);
const blockWorkFacts = {
  position:ref('BlockPosition'), beforeBlock:ref('MaybeRef'), afterBlock:ref('MaybeRef'),
  face:blockFace, hitPoint:ref('MaybePoint'), hand:{const:'main'}, sentToServer:boolean, reason:nullable(string)
};
const confirmedBlockFacts = {sentToServer:{const:true},beforeBlock:reference,afterBlock:reference,face:hitFace,hitPoint:ref('Vector3'),reason:{type:'null'}};
const eatingHand = {enum:['main','off']}, foodLevel = integer(0,20);
const eatingItem = {type:'string',maxLength:210,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$'};
const furnaceFacts = {
  item:string,workstation:ref('MaybePoint'),workstationType:ref('FurnaceType'),
  windowRef:ref('MaybeRef'),windowClosed:nullable(boolean),reason:nullable(string)
};
const ruleOrigin = { scope: { const: 'builtin_defaults' }, gameVersion: { const: '1.21.1' }, serverOverrides: { const: 'unobserved' } };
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
  "sessionChanged": "SESSION_CHANGED",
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
// 各条件的非空读数只列一次。操作状态决定该读数必须非空还是必须为 null，
// 并限定允许的等待状态。引用失效仍只适用于实体条件。
const {then:readings,else:inactive,properties:conditionFields}=conditionDetailsSchema;
const met=conditionDetailsSchema.if.properties.conditionStatus;
const otherStatuses={enum:conditionFields.conditionStatus.enum.filter(value=>value!==met.const)};
const conditionData={
  ...object({condition:{},conditionStatus:{},waitedMs:conditionFields.waitedMs,observed:{}}),
  oneOf:readings.oneOf.map(({properties:{condition,observed}})=>({properties:{condition,observed:nullable(observed)}})),
  if:inactive.if,then:inactive.then
};

/** 状态分支穷举允许的字段组合，动作回执中的状态位于 operation 内。
 * @param {boolean} full @param {boolean} [receipt] @param {boolean} [conditions] */
function operationOutcomeRules(full, receipt=false,conditions=full) {
  const noData=full?{data:false}:{};
  // 只在含条件等待的联合中约束 conditionStatus，普通动作和时长等待没有该字段。
  const completed=conditions?{type:'object',properties:{conditionStatus:met,observed:{not:inactive.properties.observed}}}:true;
  const failed=conditions?{data:{type:'object',properties:{conditionStatus:otherStatuses,...inactive.properties}}}:{};
  /** @param {object} state */
  const at=state=>receipt?{operation:{type:'object',properties:{state}}}:{state};
  return {
    oneOf:[
      ...receipt?[]:[{properties:{state:{enum:['queued','running','interrupting']},outcome:false,error:false,...noData}}],
      {properties:{...at({const:'completed'}),outcome:{const:'achieved'},error:false,...full?{data:completed}:{}},required:full?['outcome','data']:['outcome']},
      {properties:{...at({const:'cancelled'}),outcome:{const:'unmet'},error:false,...noData},required:['outcome']},
      {properties:{...at({enum:['failed','interrupted']}),outcome:true,...failed},required:['outcome'],
        oneOf:[{properties:{outcome:{enum:['unmet','partial']}}},
          {properties:{outcome:{const:'unknown'},error:ref('UnconfirmedError')},required:['error']}]}
    ]
  };
}
/** @param {boolean} full */
function operationSchema(full) {
  return { ...object({ref:reference,state:true,outcome:true,error:ref('PlayerError'),message:string,
    ...(full ? { data: ref('ActionData') } : {}) }, ['ref', 'state']), ...operationOutcomeRules(full) };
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
/** 只有发生过接近动作才附加移动结果，原有的工作站字段始终必填。
 * @param {Record<string,unknown>} fields */
function workstationResult(fields){
  return object({...fields,approach:ref('ReachData')},Object.keys(fields));
}
const stockCount=integer(0,36*99);
/** 排列、整理和补给可依次附加访问状态、接近动作。出现接近动作时两个字段都必须在，
 * 可选字段不能代替任何必填事实。
 * @param {Record<string,unknown>} fields */
function arrangementResult(fields){
  const required={...fields,sentToServer:nullable(boolean),reason:ref('ArrangeReason'),message:ref('ActionMessage')};
  const count=Object.keys(required).length;
  return {...object({...required,access:ref('ContainerAccess'),approach:ref('ReachData')}),
    minProperties:count,dependentSchemas:{access:{minProperties:count+1},approach:{minProperties:count+2}}};
}
/** 当前实现的完整公开字段；不接受调试字段或任意JSON业务对象。 */
const interactionRequired=['position','block','face','hitPoint','hand','sentToServer','windowRef','reason'];
const blockInteraction=object({position:ref('BlockPosition'),approach:ref('ReachData'),
    block:nullable(string),face:blockFace,hitPoint:ref('MaybePoint'),hand:{const:'main'},
    sentToServer:boolean,windowRef:ref('MaybeRef'),confirmation:nullable({enum:['targetBlockEventAndMenu','ownMenuAtValidTarget']}),reason:nullable(string)},
    interactionRequired);
const containerData=object({...blockInteraction.properties,access:ref('ContainerAccess'),
  contents:{type:'array',minItems:27,maxItems:54,not:{minItems:28,maxItems:53},
    items:{oneOf:[{enum:[null,'unresolved']},object({
      item:{type:'string',maxLength:210,pattern:'^[a-z0-9_.-]+:[a-z0-9/._-]+$'},count:integer(1,99),likeSlot:integer(0,53)
    })]}}
},[...interactionRequired,'access']);
const positiveCount={...ref('Count'),not:{const:0}};
/** @param {string[]} units */
const pickupData=units=>object({unit:{enum:units},requestedCount:positiveCount,
    confirmedCount:ref('Count'),storedCount:ref('MaybeCount'),extraCount:ref('MaybeCount'),remainingCount:ref('MaybeCount'),
    finalCount:ref('MaybeCount'),item:nullable(string),consumedCount:ref('MaybeCount'),craftedCount:ref('MaybeCount'),
    foodBefore:nullable(foodLevel),foodAfter:nullable(foodLevel),levelBefore:ref('MaybeCount'),levelAfter:ref('MaybeCount'),
    xpBefore:ref('MaybeCount'),xpAfter:ref('MaybeCount'),repairedCount:ref('MaybeCount'),
    sentToServer:boolean,message:ref('ActionMessage')});
const buildingFacts={item:nullable(string),position:ref('MaybePoint'),requestedCount:ref('Count'),
  confirmedCount:ref('Count'),placedCount:ref('Count'),remainingCount:ref('Count'),consumedCount:ref('MaybeCount'),
  sentToServer:nullable(boolean),message:ref('ActionMessage')};
const definitions = {
  Count: count,
  MaybeCount: nullable(count),
  MaybeRef: nullable(reference),
  MaybePoint: nullable(ref('Vector3')),
  FurnaceType: nullable({enum:['minecraft:furnace','minecraft:blast_furnace','minecraft:smoker']}),
  SlotIndex: integer(0,32766),
  ActionMessage: nullable({ type:'string',minLength:1,maxLength:400 }),
  ContainerAccess: {enum:containerAccess},
  ArrangeReason: nullable({enum:arrangementReasons}),
  ArrangeSlots: { type:['array','null'], items:ref('SlotIndex'), maxItems:90, uniqueItems:true },
  ArrangeData: arrangementResult({
    requestedSlots:integer(1,90), matchedSlots:nullable(integer(0,90)),
    remainingSlots:ref('ArrangeSlots'), changedSlots:ref('ArrangeSlots')
  }),
  StockData: arrangementResult({
    items:{...array(object({
      index:integer(0,35),item:{type:'string',maxLength:210,pattern:'^[a-z0-9_.-]+:[a-z0-9/._-]+$'},
      requestedCount:stockCount,plannedCount:nullable(stockCount),movedCount:nullable(stockCount),
      missingCount:nullable(stockCount),remainingCount:nullable(stockCount)
    }),36,1),uniqueItems:true}
  }),
  BlockPosition: blockPosition,
  TreatmentData:object({position:ref('BlockPosition'),beforeBlock:ref('MaybeRef'),afterBlock:ref('MaybeRef'),
    face:blockFace,hitPoint:ref('MaybePoint'),hand:{enum:['main','off',null]},sentToServer:nullable(boolean),reason:ref('MaybeRef'),
    item:ref('MaybeRef'),consumedCount:nullable(integer(0,1)),mature:nullable(boolean),changed:nullable(boolean),
    durabilityUsed:nullable(integer(0,1)),broken:nullable(boolean),operation:{enum:['till','path','fertilize','insert','light']},
    approach:nullable(ref('ReachData')),handStatus:{enum:['unchanged','restored','changed','unknown']}}),
  RestData:object({goal:{enum:['sleep','day','set','charge']},position:nullable(ref('BlockPosition')),block:ref('MaybeRef'),
    approach:nullable(ref('ReachData')),hand:{enum:['main','off',null]},face:blockFace,hitPoint:ref('MaybePoint'),
    sentToServer:nullable(boolean),slept:nullable(boolean),awake:nullable(boolean),daylight:nullable(boolean),
    spawnSet:nullable(boolean),chargesBefore:{enum:[0,1,2,3,4,null]},chargesAfter:{enum:[0,1,2,3,4,null]},
    consumedCount:{enum:[0,1,null]},reason:ref('MaybeRef')}),
  RedstoneData: redstoneDataSchema,
  RecipeQueryData: recipeQueryResultSchema,
  MaterialsData:materialsSchema,WorkstationData:{oneOf:[workstationSchema,beaconReportSchema,crafterReportSchema,merchantReportSchema]},
  BlockObservation: blockObservationSchema,
  BlockScan: blockScanSchema,
  EntityObservation: entitySchema, Entities: entitiesSchema,
  RedstoneObservation: redstoneObservationSchema,
  InteractionObservation: interactionObservationSchema,
  WalkingPreview: walkingPreviewSchema,
  ReachData: object({arrived:boolean,position:ref('MaybePoint'),sentToServer:boolean,message:ref('ActionMessage')}),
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
    // 输入最多 200 字符，未命中的短名会额外带上默认命名空间。
    object({ ...ruleOrigin, status: { const: 'not_found' }, requested: {anyOf:[reference,
      {type:'string',maxLength:210,pattern:'^minecraft:[a-z0-9_./-]+$(?![\\s\\S])'}]}, item: { type: 'null' } })] },
  PlayerError: { ...object({ code: { enum: playerErrorCodes }, message: { type: 'string', minLength: 1, maxLength: 1000 }, retry: { enum: ['safe', 'inspect_first', 'never'] } }),
    not:{properties:{code:{const:'EFFECT_UNCONFIRMED'},retry:{enum:['safe','never']}}} },
  UnconfirmedError: { ...ref('PlayerError'), type: 'object', properties: { retry: { const: 'inspect_first' } } },
  Rejected: object({ kind: { const: 'rejected' }, error: ref('PlayerError') }),
  UnknownFailure: object({ kind: { const: 'result' }, outcome: { const: 'unknown' }, error: ref('UnconfirmedError'), operation: ref('Handle') }, ['kind', 'outcome', 'error']),
  Handle: object({ ref: reference, state: { enum: acceptanceStates } }),
  WaitData: object({ waitedMs: integer(1, 119999) }),
  ConditionData: conditionData,
  PickupData:pickupData(['items','stacks','orbs','points','levels','gain','stock','food','reserve','hunger','fish']),
  BuildData:object(buildingFacts),
  IlluminationData:object({...buildingFacts,checkedCount:ref('Count'),darkCount:ref('Count'),unknownCount:ref('Count'),
    blockLight:nullable(integer(0,15)),craftedCount:ref('MaybeCount')}),
  BookData:object({item:nullable(string),fromSlot:ref('SlotIndex'),confirmedCount:ref('Count'),
    sentToServer:nullable(boolean),message:ref('ActionMessage')}),
  FishData:pickupData(['fish']),
  FoodData:pickupData(['food','reserve','hunger']),
  GatherData:pickupData(['gain','stock']),
  ItemPickupData:pickupData(['items','stacks']),ExperiencePickupData:pickupData(['orbs','points','levels']),
  CombatData:object({entityRef:ref('MaybeRef'),weapon:nullable(string),
    loaded:nullable(boolean),started:nullable(boolean),released:nullable(boolean),consumedCount:ref('MaybeCount'),
    item:nullable(string),hitPoint:ref('MaybePoint'),hand:nullable(eatingHand),charged:nullable(boolean),attackCount:ref('Count'),hitCount:ref('Count'),
    damage:nullable({type:'number',minimum:0}),dead:nullable(boolean),defeated:nullable(boolean),sentToServer:nullable(boolean),
    durabilityUsed:ref('MaybeCount'),handStatus:{enum:['unchanged','restored','changed','unknown']},
    approach:nullable(ref('ReachData')),reason:nullable(string),message:ref('ActionMessage')}),
  EntityData:object({entityRef:ref('MaybeRef'),item:nullable(string),changed:nullable(boolean),confirmedCount:ref('Count'),
    sentToServer:nullable(boolean),reason:nullable(string),message:ref('ActionMessage'),consumedCount:ref('MaybeCount'),
    hand:nullable(eatingHand),handStatus:{enum:['unchanged','restored','changed','unknown']},
    approach:nullable(ref('ReachData')),durabilityUsed:ref('MaybeCount')}),
  MountData:object({entityRef:ref('MaybeRef'),mounted:nullable(boolean),sentToServer:nullable(boolean),
    approach:nullable(ref('ReachData')),message:ref('ActionMessage')}),
  DismountData:object({wasRiding:nullable(boolean),dismounted:nullable(boolean),sentToServer:nullable(boolean),
    reason:nullable({enum:dismountReasons}),message:ref('ActionMessage')}),
  WakeData:object({wasSleeping:nullable(boolean),awake:nullable(boolean),sentToServer:nullable(boolean),
    reason:nullable({enum:wakeReasons}),message:ref('ActionMessage')}),
  SentChat:object({channel:{const:'public'},sentToServer:nullable(boolean),
    echo:{enum:['not_sent','observed','not_requested','unconfirmed']},reason:nullable({enum:chatReasons}),message:ref('ActionMessage')}),
  DropData: object({item:string,fromSlot:integer(9,44),requestedCount:nullable(integer(1,99)),confirmedCount:integer(0,99),
    droppedCount:nullable(integer(0,99)),sentToServer:nullable(boolean),inventoryConfirmed:boolean,statsConfirmed:boolean,reason:nullable(string)}),
  SustainData:object({item:nullable(string),hand:nullable(eatingHand),sentToServer:nullable(boolean),started:nullable(boolean),
    released:nullable(boolean),handStatus:{enum:['unchanged','restored','changed','unknown']},reason:nullable(string),
    message:ref('ActionMessage'),waitedMs:integer(0,120000)}),
  EatData: {
    ...object({
      item:nullable(eatingItem), hand:nullable(eatingHand), consumedCount:ref('MaybeCount'), confirmedCount:ref('Count'),
      foodBefore:nullable(foodLevel), foodAfter:nullable(foodLevel), inventoryConfirmed:boolean, foodConfirmed:boolean,
      sentToServer:boolean, reason:nullable({enum:eatingReasons}), message:ref('ActionMessage'),bowlCount:integer(1,99),effectsConfirmed:boolean
    },['item','hand','consumedCount','confirmedCount','foodBefore','foodAfter','inventoryConfirmed','foodConfirmed','sentToServer','reason','message']),
    dependentSchemas:{effectsConfirmed:{properties:{item:{enum:['minecraft:golden_apple','minecraft:enchanted_golden_apple']}}}},
    allOf:[
      { if:{properties:{inventoryConfirmed:{const:true}}}, then:{properties:{consumedCount:{not:{enum:[null,0]}},item:string,hand:string}} },
      { if:{properties:{foodConfirmed:{const:true}}}, then:{properties:{foodBefore:{type:'integer'},foodAfter:{type:'integer'},item:string,hand:string}} },
      // 金苹果在效果尚未确认时可以已有库存与饥饿回执。缺少效果字段不能引用这个例外。
      { if:{properties:{confirmedCount:{const:0}}},
        then:{not:{properties:{inventoryConfirmed:{const:true},foodConfirmed:{const:true},effectsConfirmed:{const:true}}}},
        else:{properties:{consumedCount:{not:{const:0}}}} },
      // 只有指定的汤且至少有一份消耗或确认时，才必须报告空碗。
      {if:{properties:{item:{enum:soupItems}},not:{properties:{consumedCount:{enum:[null,0]},confirmedCount:{const:0}}}},
        then:{properties:{bowlCount:true,effectsConfirmed:false},required:['bowlCount']},else:{properties:{bowlCount:false}}}
    ]
  },
  EquipmentActionData: object({equipmentSlot:nullable({enum:['main','off','head','torso','legs','feet']}), item:nullable(string),
    fromSlot:nullable(integer(5,45)),toSlot:nullable(integer(5,45)),displacedToSlot:nullable(integer(9,44)),
    movedCount:nullable(integer(0,99)),changed:nullable(boolean),message:ref('ActionMessage')}),
  InventoryHotbarData: object({ requestedHotbarSlot: integer(0,8), selectedHotbarSlot: nullable(integer(0,8)),
    sentToServer: boolean, serverCorrectionSlot: nullable(integer(0,8)), message: ref('ActionMessage') }),
  InventoryTransferData: object({ fromSlot: ref('SlotIndex'), toSlot: ref('SlotIndex'), requestedCount: ref('Count'),
    movedCount: ref('Count'), remainingCount: ref('MaybeCount'),
    message: ref('ActionMessage') }),
  InventorySwapData: object({ fromSlot: ref('SlotIndex'), toSlot: ref('SlotIndex'), fromCount: ref('Count'), toCount: ref('Count'),
    swapped: nullable(boolean), message: ref('ActionMessage') }),
  CraftQuantity: object({item:string,count:positiveCount}),
  CraftData: workstationResult({item:string,recipeId:nullable(string),recipeRef:ref('MaybeRef'),requestedBatches:ref('Count'),
    completedBatches:ref('Count'),craftedCount:ref('Count'),storedCount:ref('Count'),
    consumed:array(ref('CraftQuantity'),1333),remainders:array(ref('CraftQuantity'),1333),
    workstation:ref('MaybePoint'),windowRef:ref('MaybeRef'),windowClosed:nullable(boolean),reason:nullable(string)}),
  SmeltData: workstationResult({...furnaceFacts,requestedStage:{enum:['load','start','until_output']},
    stage:nullable({enum:['loaded','processing_started','output_ready']}),recipeId:nullable(string),input:nullable(string),fuel:nullable(string),
    loadedInput:ref('Count'),loadedFuel:ref('Count'),outputCount:ref('MaybeCount')}),
  CollectData: workstationResult({...furnaceFacts,stage:nullable({const:'output_collected'}),requestedCount:ref('MaybeCount'),
    takenCount:ref('Count'),storedCount:ref('Count')}),
  MotionPosition: object({ x: number, y: number, z: number, yaw: number, pitch: number }),
  Vector3: object({ x: number, y: number, z: number }),
  DigData: { type:'object',...ref('BlockWorkData'),properties:{dug:boolean},required:['dug'] },
  PlaceData: { type:'object',...ref('BlockWorkData'),properties:{placed:boolean},required:['placed'] },
  BlockInteractData:blockInteraction,ContainerData:containerData,
  MenuAccessData:{...containerData,properties:{...blockInteraction.properties,access:ref('ContainerAccess')}},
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
    positionReason: { const: 'not_synced' }, positionConfirmed: boolean, dead: boolean,
    pose:nullable(integer(0,17)),riding:nullable(boolean)
  }, ['gameMode', 'dimension', 'position', 'positionConfirmed', 'dead', 'pose', 'riding']))),
  SurvivalData: { type: 'object', ...observed('survival', qualifiedSurvival(object({ health: nullable(number), food: nullable(integer(-2147483648, 2147483647)), saturation: nullable(number),
    healthReason: { enum: ['not_synced', 'non_finite'] }, foodReason: { const: 'not_synced' }, saturationReason: { enum: ['not_synced', 'non_finite'] },
    healthObserved: boolean, foodObserved: boolean, dead: boolean, flying: boolean, invulnerable: boolean,
    airSupply:nullable(integer(-2147483648,2147483647)),
    experience:nullable(object({level:ref('Count'),progress:{type:'number',minimum:0,maximum:1},totalReported:ref('Count')})),
    activeEffects:array(object({effect:{type:'string',pattern:'^minecraft:[a-z0-9_./-]+$'},amplifier:integer(0,255),
      durationTicks:integer(-2147483648,2147483647)}),256) },
    ['health', 'food', 'saturation', 'healthObserved', 'foodObserved', 'dead', 'flying', 'invulnerable','airSupply','experience','activeEffects']))),
    allOf: [{ if: { properties: { status: { const: 'observed' } } }, then: { properties: { survival: {
      type: 'object', properties: { health: number, food: { type: 'integer' }, saturation: number, healthObserved: { const: true }, foodObserved: { const: true } }
    } } } }] },
  DeathData: observed('death', object({ dead: boolean, lastDeathLocation: nullable(object({ dimension: string,
    position: object({ x: integer(-33554432, 33554431), y: integer(-2048, 2047), z: integer(-33554432, 33554431) }) })) }), ['observed']),
  WorldData: observed('world', object({ dimension: string, dimensionType: string, minY: integer(-2147483648, 2147483647),
    height: integer(1, 2147483647), loadedColumns: ref('Count'),
    time:nullable(object({dayTick:integer(0,23999),daylightCycle:boolean})),
    weather:object({raining:nullable(boolean),rainLevel:nullable({type:'number',minimum:0,maximum:1}),
      thunderLevel:nullable({type:'number',minimum:0,maximum:1})}) }), ['observed']),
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
  ClassificationData:classificationSchema,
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
  OperationsData: object({ operations: array(ref('OperationSummary'), 100), nextCursor: ref('MaybeRef'), complete: boolean,
    replaceableRef:reference },['operations','nextCursor','complete']),
  OperationData: object({ operation: ref('Operation'), acknowledged: boolean }),
  ConnectionData: object({ connection: ref('Connection') }),
  TargetData: object({ targetOperation: nullable(ref('Operation')), changed: boolean }),
  ClearData: object({ requestedCount: ref('Count') })
};
// 开窗与读箱的命中事实相同。读箱同时返回访问状态，只有读到了窗口数据才返回槽位。
const blockVisit={...blockInteraction,properties:containerData.properties,dependentRequired:{contents:['access']}};
const actionData = {
  oneOf:[definitions.WaitData, definitions.ConditionData, definitions.EatData, definitions.DropData, definitions.EquipmentActionData, definitions.InventoryHotbarData,
    definitions.InventoryTransferData, definitions.InventorySwapData, definitions.ArrangeData, definitions.StockData,
    definitions.JumpData, blockVisit,
    definitions.BlockWorkData, definitions.RestData, definitions.RedstoneData, definitions.ReachData, definitions.CraftData, definitions.SmeltData, definitions.CollectData, definitions.TreatmentData, definitions.MountData, definitions.PickupData, definitions.BookData, definitions.BuildData, definitions.IlluminationData, definitions.SustainData, definitions.EntityData, definitions.CombatData]
};
const resultDefinitions = {...definitions,ActionData:actionData};

// 状态读取不启动队列、不改变连接，也不会取得写操作的受理凭据。操作检查仍有独立的目标和过期错误。
const stateReads=new Set(playerCatalog.tools.filter(tool=>tool.name!=='inspect_operations'&&
  tool.intents.every(item=>item.execution==='directRead')).map(tool=>tool.name));
const readCodes=/** @type {const} */(['invalidParameters','capabilityUnavailable','roleRequired','cursorExpired','invalidCursor',
  'sessionChanged','sessionUnavailable','requestConflict','sessionNotReady','actionUnavailable','observationUnavailable',
  'cancelled','requestTimeout','invalidResult']);
const readErrors=Object.freeze(readCodes.map(code=>publicErrorCodes[code]));
const readDefinitions={...resultDefinitions,
  ReadError:object({...definitions.PlayerError.properties,code:{enum:readErrors}}),
  ReadRejected:object({kind:{const:'rejected'},error:ref('ReadError')}),
  UnconfirmedRead:{...definitions.UnconfirmedError,...ref('ReadError')},
  UnknownRead:object({kind:{const:'result'},outcome:{const:'unknown'},error:ref('UnconfirmedRead')})
};

/** @param {string} name */
export const isStateRead=name=>stateReads.has(name);
/** @param {any} data @param {string} [outcome] */
const result = (data, outcome = 'achieved') => object({ kind: { const: 'result' }, outcome: { const: outcome }, data });
/** @param {any} data */
const acceptedControl = data => object({ kind: { const: 'accepted' }, data });
const waitAccepted = object({ kind: { const: 'accepted' }, operation: object({ ref: reference, state: { enum: ['queued', 'running'] } }) });
/** @type {Record<string,string>} */
const queuedData = {
  'wait_for.duration': 'WaitData', 'wait_for.condition':'ConditionData',
  'combat.attack':'CombatData','combat.fight':'CombatData','combat.load':'CombatData',
  'combat.charge':'CombatData','combat.release':'CombatData','combat.projectile':'CombatData',
  'trade.execute':'EntityData',
  'access_object.offers':'EntityData','access_object.open':'BlockInteractData','access_object.container':'ContainerData','access_object.content':'MenuAccessData','access_object.workstation':'MenuAccessData',
  'use_item.eat': 'EatData','use_item.sustain':'SustainData','use_item.defend':'SustainData',
  'use_item.cast':'SustainData','use_item.reel':'SustainData',
  'navigate.reach':'ReachData','navigate.portal':'ReachData','navigate.pearl':'ReachData','navigate.follow':'ReachData','navigate.patrol':'ReachData','navigate.flee':'ReachData',
  'manage_inventory.drop':'DropData',
  'manage_inventory.equip': 'EquipmentActionData', 'manage_inventory.unequip': 'EquipmentActionData',
  'manage_inventory.hotbar': 'InventoryHotbarData',
  'manage_inventory.arrange': 'ArrangeData',
  'manage_inventory.organize': 'StockData', 'manage_inventory.restock': 'StockData',
  'manage_inventory.transfer': 'InventoryTransferData', 'manage_inventory.split': 'InventoryTransferData',
  'manage_inventory.swap': 'InventorySwapData', 'control_motion.jump': 'JumpData', 'operate_block.interact': 'BlockInteractData',
  'collect_resources.items':'ItemPickupData','collect_resources.experience':'ExperiencePickupData','collect_resources.gather':'GatherData',
  'collect_resources.food':'FoodData','collect_resources.fish':'FishData',
  'build.blueprint':'BuildData','build.shelter':'BuildData','build.fence':'BuildData','build.illuminate':'IlluminationData',
  'write_content.edit':'BookData','write_content.sign':'BookData',
  'interact_entity.breed':'EntityData','interact_entity.interact':'EntityData','interact_entity.tame':'EntityData',
  'interact_entity.care':'EntityData','interact_entity.equipment':'EntityData','interact_entity.display':'EntityData',
  'interact_entity.mount':'MountData',
  'operate_block.treat':'TreatmentData','use_item.use':'TreatmentData',
  'operate_block.sleep':'RestData','operate_block.spawn_point':'RestData',
  'operate_block.harvest':'DigData','operate_block.plant':'PlaceData',
  'operate_block.dig': 'DigData', 'operate_block.place': 'PlaceData', 'operate_block.redstone':'RedstoneData', 'operate_workstation.craft': 'CraftData', 'operate_workstation.process':'CraftData', 'operate_workstation.configure':'ArrangeData',
  'operate_workstation.smelt': 'SmeltData', 'operate_workstation.collect': 'CollectData'
};
/** @type {Record<string,string>} */
const controlledData = {
  'control_operations.stop_behavior':'TargetData','control_operations.cancel':'TargetData', 'control_operations.interrupt':'TargetData', 'control_operations.release_item':'TargetData',
  'control_operations.clear_pending':'ClearData', 'control_operations.stop_motion':'StopMotionData'
};
/** 停止移动同步结束，其他队列控制可以先受理；各自均可返回不适用。 @param {string[]} names */
function controlResult(names) {
  const variants = [...new Set(names)], pending = variants.filter(name=>name!=='StopMotionData');
  if(pending.length&&pending.length<variants.length){
    // 目录按控制对象归并。仅选中分支的字段可出现，受理无 outcome，停止移动只返回同步结果。
    const asynchronous={
      properties:{data:{oneOf:pending.map(ref)}},
      oneOf:[{properties:{kind:{const:'accepted'}}},
        {properties:{kind:{const:'result'},outcome:{const:'not_applicable'}},minProperties:3}]
    };
    const synchronous={properties:{kind:{const:'result'},data:ref('StopMotionData'),outcome:{enum:['not_applicable','achieved']}},minProperties:3};
    return {oneOf:[asynchronous,synchronous],minProperties:2,unevaluatedProperties:false};
  }
  const branches = [result({oneOf:variants.map(ref)},'not_applicable')];
  if (pending.length) branches.push(acceptedControl({oneOf:pending.map(ref)}));
  if (variants.includes('StopMotionData')) branches.push(result(ref('StopMotionData')));
  return {oneOf:branches};
}
/** 同一工具只发布一次队列句柄和状态约束，终态业务数据按该工具的意图取并集。
 * @param {readonly string[]} dataNames @param {string} [intent] */
function queuedResult(dataNames,intent) {
  // 书页和设施访问只公开开窗和收尾事实，字段与读箱省略槽表时相同。工具级联合只声明一次。
  const shared=dataNames.includes('ContainerData')?dataNames.filter(name=>name!=='MenuAccessData'):dataNames;
  const variants = [...new Set(shared)].map(name=>name==='EntityData'&&intent?
    {...definitions.EntityData,properties:{...definitions.EntityData.properties,item:
      intent==='execute'?string:intent==='breed'?{const:'minecraft:wheat'}:intent==='interact'||intent==='offers'?{type:'null'}:intent==='tame'?{enum:[...tamingItems,null]}:intent==='display'?
      {enum:frameItems.map(key=>'minecraft:'+key)}:{const:intent==='care'?'minecraft:shears':'minecraft:saddle'}}}:
    name==='CombatData'&&intent&&intent!=='fight'?
    {...definitions.CombatData,properties:{...definitions.CombatData.properties,
      attackCount:integer(0,1),hitCount:integer(0,1),durabilityUsed:nullable(integer(0,2))}}:
    name==='SustainData'&&intent?
    {...definitions.SustainData,properties:{...definitions.SustainData.properties,
      item:intent==='sustain'?{enum:['minecraft:spyglass','minecraft:shield']}:{const:intent==='defend'?'minecraft:shield':'minecraft:fishing_rod'}}}:
    name==='BookData'?
    object({item:{enum:intent==='edit'?[null,editableBook]:intent==='sign'?[null,signedBook]:[null,editableBook,signedBook]},
      fromSlot:integer(9,45),confirmedCount:integer(0,100),sentToServer:nullable(boolean),message:ref('ActionMessage')}):ref(name));
  const data = variants.length === 1 ? variants[0] : { oneOf: variants };
  const terminal = { ...object({ kind: { const: 'result' }, operation: object({ ref: reference, state: { enum: ['completed', 'failed', 'cancelled', 'interrupted'] } }),
    outcome: { enum: ['achieved', 'unmet', 'partial', 'unknown'] }, data, error: ref('PlayerError') }, ['kind', 'operation', 'outcome']),
    ...operationOutcomeRules(true,true,dataNames.includes('ConditionData')) };
  return { oneOf: [waitAccepted, terminal] };
}
/** @param {any} dataRef */
const motionDirect = dataRef => ({ oneOf: [
  result(dataRef, 'achieved'),
  result(dataRef, 'partial'),
  result(dataRef, 'unmet'),
  object({ kind: { const: 'result' }, outcome: { const: 'unknown' }, data: dataRef, error: ref('UnconfirmedError') })
] });
/** @param {string} name */
const directWrite=name=>({oneOf:[
  ...['achieved','unmet'].map(outcome=>result(ref(name),outcome)),
  object({kind:{const:'result'},outcome:{const:'unknown'},data:ref(name),error:{allOf:[
    ref('UnconfirmedError'),{type:'object',properties:{code:{const:'EFFECT_UNCONFIRMED'}}}]}})
]});
/** @type {Record<string,any>} */
const bindings = {
  'send_chat.send':directWrite('SentChat'),
  'interact_entity.dismount':directWrite('DismountData'),
  'operate_block.wake':directWrite('WakeData'),
  'read_content.document':result(documentResultSchema),
  'read_content.chat':result(chatResultSchema),
  'read_content.visible_text':result({oneOf:[visibleTextSchema,screenResultSchema]}),
  'observe_world.route_preview':result(ref('WalkingPreview')),
  'observe_world.resolve':result(resolutionSchema),
  'observe_world.region':result(regionSchema),
  'observe_world.lighting_preview':result(lightingSchema),
  'observe_world.build_preview':result(placementSchema),
  'observe_world.danger':result(object({
    level:{enum:['critical','high','medium','low',null]},health:nullable(number),food:nullable(integer(-2147483648,2147483647)),
    center:entitiesSchema.properties.center,radius:{const:8},complete:boolean,feetBlock:blockObservationSchema.properties.block,
    supportBlock:blockObservationSchema.properties.block,onGround:nullable(boolean),groundError:blockObservationSchema.properties.reason,
    threats:entitiesSchema.properties.entities
  })),
  'observe_world.blocks':result(ref('BlockScan')),
  'observe_world.entity':result(ref('EntityObservation')),
  'observe_world.entities':result(ref('Entities')),
  'observe_world.redstone':result(ref('RedstoneObservation')),
  'observe_world.workstation':result({
    ...object({observation:ref('BlockObservation'),workstation:{enum:[...visibleStations,null]},
      lit:nullable(boolean),bottleCount:nullable(integer(0,3)),crafting:nullable(boolean),triggered:nullable(boolean)}),
    if:{properties:{observation:{type:'object',properties:{reason:{const:null}}}}},
    else:{patternProperties:{'^(?!observation$)':{const:null}}}
  }),
  'observe_world.interaction':result(ref('InteractionObservation')),
  'query_rules.recipes':result(ref('RecipeQueryData')), 'observe_world.block':result(ref('BlockObservation')),
  'query_rules.materials':result(ref('MaterialsData')),'query_rules.workstation':result(ref('WorkstationData')),
  'query_rules.items': result(ref('RuleItemsData')), 'query_rules.item': result(ref('RuleItemData')),
  'get_game_context.capabilities': result(ref('CapabilitiesData')), 'get_game_context.roles': result(ref('RolesData')),
  'get_game_context.notifications': result(notificationSchema),
  'set_notification_rules.update': result(ruleResultSchema),
  'set_notification_rules.replace': result(ruleResultSchema),
  'get_game_context.connection': result(ref('Connection')), 'get_game_context.player': result(ref('PlayerData')),
  'get_game_context.world': result(ref('WorldData')), 'get_game_context.survival': result(ref('SurvivalData')),
  'get_game_context.death': result(ref('DeathData')),
  'inspect_inventory.inventory': result(ref('InventoryData')), 'inspect_inventory.equipment': result(ref('EquipmentData')),
  'inspect_inventory.classify':result(ref('ClassificationData')),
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
  'control_motion.orient': motionDirect(ref('OrientData')),
  'control_motion.input': motionDirect(ref('MotionInputData'))
};
/** 只收集实际可达定义；所有引用与Schema自身都绑定到目录版本1。
 * @param {any[]} branches @param {string} name */
function document(branches,name) {
  const reading=isStateRead(name);
  /** @type {Record<string,any>} */ const needed = {};
  /** @param {any} value */
  function collect(value) {
    if (!value || typeof value !== 'object') return;
    if (typeof value.$ref === 'string') {
      const name = value.$ref.slice('#/$defs/'.length);
      if (!Object.hasOwn(readDefinitions, name)) throw new TypeError('玩家结果Schema引用无效。');
      if (!Object.hasOwn(needed, name)) { needed[name] = readDefinitions[/** @type {keyof typeof readDefinitions} */ (name)]; collect(needed[name]); }
    }
    for (const child of Object.values(value)) collect(child);
  }
  const oneOf = [ref(reading?'ReadRejected':'Rejected'),ref(reading?'UnknownRead':'UnknownFailure'),
    ...new Map(branches.map(schema => [JSON.stringify(schema), schema])).values()];
  collect(oneOf);
  return snapshotBoundedJson({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', oneOf, $defs: needed });
}
/** 外层已逐个声明并封闭全部字段时，子条件只需在该有限集合中区分字段。
 * 只取不含正则元字符的片段，且须逐一排除集合中的其他字段。
 * @param {string[]} names @param {string[]} allowed @returns {string} */
function fieldSelector(names,allowed){
  const others=allowed.filter(key=>!names.includes(key));
  const first=names[0];
  for(let length=1;length<=first.length;length++){
    for(let i=0;i+length<=first.length;i++){
      const part=first.slice(i,i+length);
      if(names.every(k=>k.includes(part))&&!others.some(k=>k.includes(part)))return part;
    }
    const prefix=first.slice(0,length),suffix=first.slice(-length);
    if(names.every(k=>k.startsWith(prefix))&&!others.some(k=>k.startsWith(prefix)))return '^'+prefix;
    if(names.every(k=>k.endsWith(suffix))&&!others.some(k=>k.endsWith(suffix)))return suffix+'$';
  }
  // 同一规则也可由几个字段子集共同覆盖。只在小组中比较这些组合，避免大集合指数展开。
  if(names.length>1&&names.length<=21){
    const full=(1<<names.length)-1;
    /** @type {Map<number,string>} */const parts=new Map();
    for(const key of names)for(let i=0;i<key.length;i++)for(let j=i+1;j<=key.length;j++){
      const part=key.slice(i,j);
      for(const candidate of [part,...i===0?['^'+part]:[],...j===key.length?[part+'$']:[],...i===0&&j===key.length?['^'+part+'$']:[]]){
        const matches=(/** @type {string} */ name)=>candidate.startsWith('^')?
          candidate.endsWith('$')?name===part:name.startsWith(part):
          candidate.endsWith('$')?name.endsWith(part):name.includes(part);
        if(others.some(matches))continue;
        const mask=names.reduce((n,k,index)=>matches(k)?n|1<<index:n,0);
        if((parts.get(mask)?.length??Infinity)>candidate.length)parts.set(mask,candidate);
      }
    }
    // 只在已经按原字段名封闭的集合上比较带间隔的选择器。所有组外字段都必须不匹配。
    if(allowed.every(key=>/^[A-Za-z]+$/.test(key))){
      const tried=new Set();
      /** @param {string} pattern */
      function consider(pattern){
        if(tried.has(pattern))return;
        tried.add(pattern);
        const regex=new RegExp(pattern);
        if(others.some(k=>regex.test(k)))return;
        const mask=names.reduce((m,k,j)=>regex.test(k)?m|1<<j:m,0);
        if(mask&&(parts.get(mask)?.length??Infinity)>pattern.length)parts.set(mask,pattern);
      }
      for(const key of names){
        const word='^'+key+'$';
        for(let i=0;i<word.length-2;i++)for(let j=i+2;j<word.length;j++){
          const left=word[i],right=word[j];
          if(j-i<=6)consider(left+'.'.repeat(j-i-1)+right);
          if(j-i===2)consider(left+'.?'+right);
          consider(left+'.*'+right);
          consider(left+'.+'+right);
        }
      }
    }
    // 最短表达式必须包含覆盖首个未选字段的某个片段。只访问尚未覆盖的子集，
    // 不枚举每种片段排列，也不为每种字段组合分配空间。
    /** @type {Map<number,string|null>} */const memo=new Map([[0,'']]);
    /** @param {number} pending @returns {string|null} */
    function cover(pending){
      const known=memo.get(pending);
      if(known!==undefined)return known;
      const first=pending&-pending;
      let best=null;
      for(const [bits,part] of parts){
        if(!(bits&first))continue;
        const rest=cover(pending&~bits);
        if(rest===null)continue;
        const pattern=rest?part+'|'+rest:part;
        if(best===null||pattern.length<best.length)best=pattern;
      }
      memo.set(pending,best);
      return best;
    }
    const selected=cover(full);
    if(selected)return selected;
  }
  return names.length===1?'^'+first+'$':names.map(key=>fieldSelector([key],allowed)).join('|');
}
/** 同值约束只声明一次。字段白名单始终精确匹配，显式必填项仍留在 properties。
 * @param {Record<string,any>} value @param {string[]} [allowed] */
function groupFields(value,allowed){
  const fields=value.properties;
  if(!fields||value.patternProperties)return;
  if(allowed&&Object.keys(fields).some(key=>!allowed.includes(key)))return;
  /** @type {Map<string,string[]>} */const groups=new Map();
  for(const [key,field] of Object.entries(fields)){
    if(!/^[a-zA-Z][a-zA-Z0-9_:]*$/.test(key)||value.required?.includes(key))continue;
    const text=JSON.stringify(field),names=groups.get(text)??[];
    names.push(key);groups.set(text,names);
  }
  const properties={...fields};
  /** @type {Record<string,any>} */const patterns={};
  for(const names of groups.values()){
    if(!allowed&&names.length<2)continue;
    const prefix=names.every(name=>name.startsWith('minecraft:'))?'minecraft:':'';
    const keys=names.map(name=>name.slice(prefix.length));
    const pattern=keys.every(key=>/^[A-Za-z_]+$/.test(key))?fieldPattern(keys):'('+keys.join('|')+')';
    // 空约束可同时匹配本支已有的受限字段，但不能声明本支之外的额外名称。
    const scope=allowed&&sameRule(properties[names[0]],{})?
      allowed.filter(key=>!Object.hasOwn(fields,key)||names.includes(key)):allowed;
    const exact='^'+prefix+pattern+'$',short=scope?fieldSelector(names,scope):exact;
    patterns[short.length<exact.length?short:exact]=properties[names[0]];
    for(const name of names)delete properties[name];
  }
  if(!Object.keys(patterns).length)return;
  // 同时出现 properties 与 patternProperties 时，少量单独字段也可精确匹配。
  const rest=Object.keys(properties);
  if(rest.length*2<JSON.stringify({properties:{}}).length-1&&
     rest.every(name=>/^[a-zA-Z][a-zA-Z0-9_:]*$/.test(name)&&!value.required?.includes(name))){
    for(const name of rest){patterns['^'+name+'$']=properties[name];delete properties[name];}
  }
  const keep=Object.keys(properties).length>0;
  const candidate={...value,properties:keep?properties:undefined,patternProperties:patterns};
  if(JSON.stringify(candidate).length>=JSON.stringify(value).length)return;
  if(keep)value.properties=properties;
  else delete value.properties;
  value.patternProperties=patterns;
}

/** 只下探同一对象的逻辑条件，不跨属性、引用或新的封闭范围。
 * @param {Record<string,any>} value */
function groupFieldConditions(value){
  if(value.additionalProperties!==false||!value.properties||value.patternProperties)return;
  const keys=Object.keys(value.properties);
  /** @param {any} rule */
  function visit(rule){
    if(!rule||typeof rule!=='object'||rule.$ref||rule.additionalProperties!==undefined||rule.unevaluatedProperties!==undefined)return;
    groupFields(rule,keys);
    conditions(rule);
  }
  /** @param {any} rule */
  function conditions(rule){
    for(const child of [rule.if,rule.then,rule.else,rule.not,...rule.oneOf??[],...rule.allOf??[]])visit(child);
  }
  conditions(value);
}

/** 只识别可以直接判定的包含关系。共享可空约束时，非空分支仍须独立要求原类型。
 * @param {any} outer @param {any} inner @param {Record<string,any>} defs */
function coversField(outer,inner,defs){
  if(sameRule(outer,inner))return true;
  /** @param {any} value */
  const resolve=value=>value?.$ref?.startsWith('#/$defs/')&&Object.keys(value).length===1?defs[value.$ref.slice(8)]:value;
  const broad=resolve(outer),exact=resolve(inner);
  // 同一整数指标在个别动作中有更小的上限。只外提完整覆盖该区间的规则。
  if(broad?.type==='integer'&&exact?.type==='integer'&&Object.keys(broad).every(k=>['type','minimum','maximum'].includes(k))&&
    [broad.minimum,broad.maximum,exact.minimum,exact.maximum].every(Number.isSafeInteger)&&
    broad.minimum<=exact.minimum&&broad.maximum>=exact.maximum)return true;
  // 可空计数覆盖同一范围内的整数区间与数值枚举，较窄的分支仍保留原规则。
  if(sameRule(broad?.type,['integer','null'])&&Object.keys(broad).every(k=>['type','minimum','maximum'].includes(k))&&
     Number.isSafeInteger(broad.minimum)&&Number.isSafeInteger(broad.maximum)){
    /** @param {number|null} value */
    const covers=value=>value===null||Number.isSafeInteger(value)&&value>=broad.minimum&&value<=broad.maximum;
    if(Array.isArray(exact?.enum)&&exact.enum.every(covers))return true;
    if(exact?.$ref&&sameRule(exact.not,{const:0}))return coversField(outer,{$ref:exact.$ref},defs);
    if((exact?.type==='integer'||sameRule(exact?.type,broad.type))&&Number.isSafeInteger(exact.minimum)&&
       Number.isSafeInteger(exact.maximum)&&covers(exact.minimum)&&covers(exact.maximum))return true;
  }
  if(!broad||!exact||Object.keys(broad).length!==1)return false;
  if(broad.anyOf?.some((/** @type {unknown} */ choice)=>sameRule(choice,inner)))return true;
  if(broad.enum&&Object.hasOwn(exact,'const'))return broad.enum.includes(exact.const);
  if(!Array.isArray(broad.type)||broad.type.length!==2||broad.type[1]!=='null'||
     !['string','boolean'].includes(broad.type[0]))return false;
  const type=broad.type[0];
  if(exact.type)return exact.type===type||sameRule(exact.type,broad.type);
  return Array.isArray(exact.enum)&&exact.enum.every((/** @type {unknown} */ v)=>v===null||typeof v===type);
}

/** 封闭对象的联合可以把同名字段的共同值域提到外层。
 * 每个分支仍声明自身字段，维持白名单、必填条件和 oneOf 的互斥性。
 * @param {Record<string,any>} schema @param {Record<string,any>} defs @param {boolean} compactShared @param {boolean} [action] */
function groupObjectUnion(schema,defs,compactShared,action=false){
  const variants=/** @type {Record<string,any>[]} */(schema.oneOf);
  if(!variants?.length||schema.type&&schema.type!=='object'||Object.keys(schema).some(k=>!['oneOf','type'].includes(k)))return;
  const resolved=variants.map(v=>v.$ref&&Object.keys(v).length===1?defs[v.$ref.slice('#/$defs/'.length)]:v);
  if(!resolved.every(v=>v?.type==='object'))return;
  schema.type='object';
  for(const v of variants)delete v.type;
  if(!resolved.every(v=>v.properties&&v.additionalProperties===false&&!v.patternProperties))return;
  // 例如物品的已知和未找到结果：同一组字段均必填，只让值域有区别的字段进入联合。
  const first=variants[0],fields=Object.keys(first.properties??{});
  if(variants.length>1&&fields.length&&variants.every(v=>v.minProperties===fields.length&&
     Object.keys(v).length===3&&Object.keys(v.properties).length===fields.length&&fields.every(k=>Object.hasOwn(v.properties,k)))){
    const shared={...first.properties};
    const different=fields.filter(k=>variants.some(v=>JSON.stringify(v.properties[k])!==JSON.stringify(shared[k])));
    for(const k of different)shared[k]={};
    const oneOf=variants.map(v=>({properties:Object.fromEntries(different.map(k=>[k,v.properties[k]]))}));
    const smaller={...schema,...first,properties:shared,oneOf};
    if(JSON.stringify(smaller).length<JSON.stringify(schema).length){Object.assign(schema,smaller);return;}
  }
  /** @type {Record<string,any>} */const common={};
  // 新增一份公共 properties，每个原位置只保留空约束。
  let saving=1-JSON.stringify({properties:{}}).length;
  const keys=new Set(resolved.flatMap(v=>Object.keys(v.properties)));
  // 同一值定义的所有引用都在这个字段上时，合并后可以直接内联，省去整个锚点。
  const references=compactShared?localReferences(schema):null;
  for(const key of keys){
    const users=variants.filter(v=>!v.$ref&&Object.hasOwn(v.properties,key));
    if(users.length<2)continue;
    // 在所有使用者都满足的候选中，只合并完整相同的规则。范围更窄的使用者保留自己的检查。
    const all=resolved.filter(v=>Object.hasOwn(v.properties,key));
    let field=users[0].properties[key];
    let shared=users.length;
    if(!all.every(v=>sameRule(v.properties[key],field))){
      if(!compactShared)continue;
      const choice=users.find(candidate=>all.every(v=>coversField(candidate.properties[key],v.properties[key],defs)));
      if(!choice)continue;
      field=choice.properties[key];
      shared=users.filter(v=>sameRule(v.properties[key],field)).length;
      if(shared<2&&(!action||!Object.values(common).some(rule=>sameRule(rule,field))))continue;
      // 同一计数只有一种更窄的用法时，保留分支内的短引用。
      if(shared===1&&sameRule(defs[field.$ref?.slice(8)]?.type,['integer','null'])&&
         new Set(users.map(v=>JSON.stringify(v.properties[key]))).size<3)continue;
    }
    const text=JSON.stringify(field);
    const name=field.$ref?.slice('#/$defs/'.length);
    const inline=references?.get(name)?.length===shared&&defs[name]?.enum&&Object.keys(field).length===1;
    const saved=shared*(text.length-2)-(JSON.stringify({[key]:field}).length-1)+
      (inline?JSON.stringify({$dynamicAnchor:'a'}).length-1:0);
    if(saved<=0&&(!action||!Object.values(common).some(rule=>sameRule(rule,field))&&defs[name]?.type!=='boolean'))continue;
    common[key]=field;saving+=saved;
  }
  // 同一可空类型或同一对整数的规则已在动作联合中声明时，复用已有的值约束。
  // 分支保留空的键声明，仍由原白名单和字段数排除跨动作拼接。
  if(action)for(const key of keys){
    const users=resolved.filter(v=>Object.hasOwn(v.properties,key));
    if(users.length!==1||variants[resolved.indexOf(users[0])].$ref)continue;
    const field=users[0].properties[key],name=field?.$ref?.slice('#/$defs/'.length);
    const type=defs[name]?.type;
    if(!Object.values(common).some(value=>sameRule(value,field)))continue;
    if(type==='boolean'||Array.isArray(type)&&type.length===2&&type[1]==='null'&&['boolean','string'].includes(type[0]))common[key]=field;
    if(sameRule(type,['integer','null'])&&Object.values(users[0].properties).filter(v=>sameRule(v,field)).length===1)common[key]=field;
    if(type==='integer'){
      const pair=Object.keys(users[0].properties).filter(k=>sameRule(users[0].properties[k],field));
      if(pair.length===2&&pair.every(k=>resolved.filter(v=>Object.hasOwn(v.properties,k)).length===1))common[key]=field;
    }
  }
  if(saving<=0)return;
  schema.properties=common;
  for(const v of variants)if(!v.$ref){
    for(const [key,field] of Object.entries(common)){
      const rule=v.properties[key];
      if(sameRule(rule,field)){v.properties[key]={};continue;}
      // 公共整数区间已生效。仅两端各少一个合法值时，排除这两个端点即可。
      const range=field?.$ref&&Object.keys(field).length===1?defs[field.$ref.slice(8)]:field;
      if(action&&range?.type==='integer'&&Number.isSafeInteger(range.minimum)&&Number.isSafeInteger(range.maximum)&&
         sameRule(range,integer(range.minimum,range.maximum))&&sameRule(rule,integer(range.minimum+1,range.maximum-1)))
        v.properties[key]={not:{enum:[range.minimum,range.maximum]}};
    }
  }
  // 每个分支的字段仍各自封闭，外层共享的值约束只作用于这些已知字段。
  if(action)groupConstructionResults(variants);
  // 在动态选项联合外层保留显式引用，避免客户端汇集各分支错误时向未初始化的字段集写入。
  if(compactShared&&!action&&!keys.has('offers'))groupFields(schema,[...keys]);
}

/** 两种施工回执均为全必填的封闭对象。照明专有字段要么全部出现，要么全部不出现，
 * 不能用单个光照字段替补普通施工的数量。只在基础字段的约束逐一相同时合并。
 * @param {Record<string,any>[]} variants */
function groupConstructionResults(variants){
  const base=variants.find(v=>v.properties?.placedCount&&!v.properties.unknownCount);
  const lighting=variants.find(v=>v.properties?.placedCount&&v.properties.unknownCount);
  if(!base||!lighting||[base,lighting].some(v=>v.additionalProperties!==false||
    Object.keys(v).length!==3||v.minProperties!==Object.keys(v.properties).length))return;
  if(!Object.keys(base.properties).every(k=>Object.hasOwn(lighting.properties,k)&&
    sameRule(base.properties[k],lighting.properties[k])))return;
  const extra=Object.keys(lighting.properties).filter(k=>!Object.hasOwn(base.properties,k));
  if(!extra.length)return;
  lighting.if={properties:Object.fromEntries(extra.map(k=>[k,false]))};
  lighting.else={minProperties:lighting.minProperties};
  lighting.minProperties=base.minProperties;
  variants.splice(variants.indexOf(base),1);
}

/** 共用可选字段的终态，按同一顺序附加访问和接近事实。字段数相交时需要专有字段区分，
 * 只有选中的分支可以增加字段，不能从别的分支借字段凑数。
 * @param {Record<string,any>} schema @param {string} field @param {string[]} optional @param {string[]} [allowed] */
function groupOptionalResults(schema,field,optional,allowed){
  if(schema.type!=='object'||!Array.isArray(schema.oneOf))return;
  const variants=/** @type {Record<string,any>[]} */(schema.oneOf);
  const group=variants.filter(v=>v.properties?.[field]&&optional.every(key=>Object.hasOwn(v.properties,key)&&v.dependentSchemas?.[key]));
  if(group.length<2)return;
  for(const value of group){
    const count=Object.keys(value.properties).length-optional.length;
    const dependencies=Object.fromEntries(optional.map((key,index)=>[key,{minProperties:count+index+1}]));
    if(value.additionalProperties!==false||Object.keys(value).length!==4||value.minProperties!==count||
      !sameRule(value.dependentSchemas,dependencies))return;
  }
  const common=Object.fromEntries(Object.entries(group[0].properties).filter(([key,rule])=>
    group.every(v=>sameRule(v.properties[key],rule))));
  if(!optional.every(key=>Object.hasOwn(common,key)))return;
  // 满足本支全部必填字段时，其他分支仅靠字段数不足以排除。
  // 用其他分支必有、本支没有的字段作排斥；选中后仍由未求值字段检查封闭。
  const oneOf=[];
  for(const row of group){
    const {additionalProperties,properties,...counts}=row;
    const fields=Object.fromEntries(Object.entries(properties).filter(([key])=>!Object.hasOwn(common,key)));
    for(const other of group){
      if(row===other||other.minProperties<row.minProperties)continue;
      const candidates=Object.keys(other.properties).filter(k=>!Object.hasOwn(properties,k));
      if(!candidates.length)return;
      if(candidates.some(k=>fields[k]===false))continue;
      const shortest=candidates.map(k=>({k,length:allowed?fieldSelector([k],allowed).length:k.length}));
      fields[shortest.sort((a,b)=>a.length-b.length)[0].k]=false;
    }
    oneOf.push({...counts,properties:fields});
  }
  const merged={properties:common,oneOf,unevaluatedProperties:false};
  if(JSON.stringify(merged).length>=JSON.stringify(group).length)return;
  schema.oneOf=[...variants.filter(v=>!group.includes(v)),merged];
}

/** 开窗与挖放共享命中信息。开窗必须有 block，挖放不含 block，
 * 选中的分支只负责自己的字段和成功条件，外层拒绝未参与该分支的字段。
 * @param {Record<string,any>} schema @param {string[]} [allowed] */
function groupBlockTargets(schema,allowed){
  if(schema.type!=='object'||!Array.isArray(schema.oneOf))return;
  const variants=/** @type {Record<string,any>[]} */(schema.oneOf);
  const open=variants.find(v=>v.properties?.windowRef&&v.required?.includes('block'));
  const work=variants.find(v=>v.properties?.dug&&v.properties.placed);
  if(!open||!work||open.additionalProperties!==false||work.additionalProperties!==false||
     open.patternProperties||work.patternProperties||Object.hasOwn(work.properties,'block')||!work.oneOf?.length)return;
  const shared=Object.keys(open.properties).filter(key=>open.required.includes(key)&&
    Object.hasOwn(work.properties,key)&&sameRule(open.properties[key],work.properties[key]));
  // 挖掘和放置必须各自要求除禁用字段外的所有字段，才能把共享字段合并为一组必填项。
  for(const branch of work.oneOf){
    const denied=Object.keys(branch.properties??{});
    if(branch.minProperties+denied.length!==Object.keys(work.properties).length||
       denied.some(key=>branch.properties[key]!==false||!Object.hasOwn(work.properties,key)||shared.includes(key)))return;
  }
  /** @param {Record<string,any>} rule */
  function separate({additionalProperties,properties,...rest}){
    return {...rest,properties:Object.fromEntries(Object.entries(properties).filter(([key])=>!shared.includes(key)))};
  }
  if(open.dependentRequired?.block)return;
  // 只有开窗需列出共同必填字段。挖放已由封闭字段数和互斥条件保证这些键存在。
  const rest=open.required.filter((/** @type {string} */ key)=>key!=='block');
  const {required,...fields}=open;
  const opening={...separate(fields),dependentRequired:{...open.dependentRequired,block:rest}};
  const terrain=separate(work);
  const merged={properties:Object.fromEntries(shared.map(key=>[key,open.properties[key]])),
    if:{patternProperties:{[allowed?fieldSelector(['block'],allowed):'^block$']:false}},
    then:terrain,else:opening,unevaluatedProperties:false};
  if(JSON.stringify(merged).length>=JSON.stringify([open,work]).length)return;
  schema.oneOf=[...variants.filter(v=>v!==open&&v!==work),merged];
}

/** 只遍历约束，不把枚举或常量本身当作可改写的 Schema。
 * @param {any} value @param {(node:Record<string,any>)=>boolean|void} visit */
function walkConstraints(value,visit){
  if(!value||typeof value!=='object'||visit(value)===false)return;
  for(const [key,child] of Object.entries(value))if(key!=='enum'&&key!=='const')walkConstraints(child,visit);
}

/** @param {any} schema @param {Set<string>} [patterns] */
function localReferences(schema,patterns){
  /** @type {Map<string,Record<string,any>[]>} */const links=new Map();
  walkConstraints(schema,value=>{
    if(value.type==='string'&&value.pattern)patterns?.add(JSON.stringify(value));
    if(typeof value.$ref==='string'){
      const key=value.$ref.slice('#/$defs/'.length),list=links.get(key)??[];
      list.push(value);links.set(key,list);
    }
  });
  return links;
}

/** 已观察到的方块、机关和交互共用位置、命中面、视线覆盖以及未知时的字段约束。
 * @param {Record<string,any>} defs */
function shareVisibleBlock(defs){
  const {BlockObservation:block,RedstoneObservation:signal,InteractionObservation:hit}=defs;
  if(!block||!signal||!hit)return;
  const {position,dimension,face,coverage}=block.properties;
  const common={position,dimension,face,coverage};
  for(const other of [signal,hit])for(const [field,rule] of Object.entries(common))
    if(!sameRule(other.properties[field],rule))return;
  const missing={const:null};
  defs.VisibleBlock={type:'object',properties:common,
    if:{properties:{reason:{enum:[null,'not_redstone','face_unreachable','out_of_reach']}}},
    then:{properties:{...block.then.properties,withinReach:{type:'boolean'}}},
    else:{properties:{...block.else.properties,withinReach:missing}}};
  const names=[...new Set([...Object.keys(signal.properties),...Object.keys(hit.properties),...Object.keys(block.properties)])];
  groupFields(defs.VisibleBlock.then,names);
  groupFields(defs.VisibleBlock.else,names);
  const fields={position:{},dimension:{},face:{},coverage:{}};
  // 可见空气和缺失方块均没有命中面，其他可见方块恰好有一个面。
  const surface=ref('VisibleBlock');
  defs.BlockObservation={type:'object',minProperties:block.minProperties,additionalProperties:false,
    properties:{...block.properties,...fields},allOf:[surface],oneOf:[
      {properties:{block:{enum:[null,...block.then.if.properties.block.enum]}}},
      {properties:{face:{type:'string'}}}
    ]};
  const walk=defs.WalkingPreview;
  if(walk?.properties?.route&&walk.if&&walk.else){
    // 路线与失败原因中只有一项可以为空。
    defs.WalkingPreview={type:'object',properties:walk.properties,additionalProperties:false,
      minProperties:walk.minProperties,oneOf:[walk.if,walk.else]};
  }
  defs.RedstoneObservation={...signal,properties:{...signal.properties,...fields},
    allOf:[surface,signal.allOf[0],...signal.allOf.slice(2)]};
  const reason={anyOf:[block.properties.reason,{enum:['out_of_reach','face_unreachable']}]};
  defs.InteractionObservation={...hit,properties:{...hit.properties,...fields,withinReach:{},needsTurn:{},reason},allOf:[surface],
    then:{properties:{face:{type:'string'},needsTurn:{type:'boolean'}}},else:{properties:hit.else.properties},
    oneOf:[{properties:{reason:{const:'out_of_reach'}}},{properties:{withinReach:{enum:[true,null]}}}]};
}

/** 三种只读分析的五个公共字段完全相同，分支字段数分别为 9、8、6。
 * 只允许所选分支声明的字段，不能用另一个分支的字段填补缺项。
 * @param {any[]} values */
function areaAlternatives(values){
  const pages=/** @type {any[]} */([regionSchema,lightingSchema,placementSchema]);
  if(!pages.every(row=>values.includes(row)))return values;
  const keys=['center','dimension','complete','reason','nextCursor'];
  const properties=Object.fromEntries(keys.map(key=>[key,pages[0].properties[key]]));
  if(!pages.every((row,i)=>row.additionalProperties===false&&row.minProperties===Object.keys(row.properties).length&&
    row.minProperties===[9,8,6][i]&&keys.every(key=>sameRule(properties[key],row.properties[key]))))return values;
  const [region,lighting,placement]=pages.map((page,index)=>{
    const {type,additionalProperties,properties:all,...other}=page;
    const fields=Object.fromEntries(Object.entries(all).filter(([key])=>!keys.includes(key)));
    const {minProperties,...rules}=other;
    return {...rules,...(index===2?{minProperties}:{}),properties:fields};
  });
  // 前两种模式由 if 判定，最后一支必须显式限定为庇护分析。
  if(sameRule(region.properties.mode,{enum:['full','topography','shelter_analysis']})&&
    region.if.properties.mode.const==='full'&&region.else.if.properties.mode.const==='topography'){
    const shelter=region.else.else;
    region.properties.mode={};
    region.else={...region.else,else:{...shelter,properties:{...shelter.properties,mode:{const:'shelter_analysis'}}}};
  }
  // 先按字段数选择唯一分支，避免失败的地形条件把 columns 或 mode 标为已经验证。
  return [...values.filter(row=>!pages.includes(row)),{type:'object',properties,unevaluatedProperties:false,
    if:{minProperties:9},then:region,else:{if:{minProperties:8},then:lighting,else:placement}}];
}

/** 两种分页查询都要求 8 个公共字段和一个命中列表。封闭字段后，以列表区分中心、半径和覆盖缺口。
 * @param {any[]} values @returns {any[]} */
function scanAlternatives(values){
  const blocks=values.findIndex(v=>v.$ref==='#/$defs/BlockScan');
  const entities=values.findIndex(v=>v.$ref==='#/$defs/Entities');
  if(blocks<0||entities<0)return values;
  const b=blockScanSchema,e=entitiesSchema;
  const shared=b.allOf.filter(rule=>e.allOf.some(other=>sameRule(rule,other)));
  /** @type {Record<string,any>} */const common=b.properties;
  /** @type {Record<string,any>} */const fields=e.properties;
  if(shared.length!==2||b.minProperties!==9||e.minProperties!==9||
    !sameRule(common.dimension,fields.dimension)||!sameRule(common.status,fields.status)||
    !sameRule(common.nextCursor,fields.nextCursor)||!sameRule(common.shape.enum,fields.shape.enum))return values;
  // 两类原因都去重，方块集合是超集，实体额外排除只属于方块的原因。
  const reasons=common.coverage.properties.reasons,subset=fields.coverage.properties.reasons;
  if(!reasons.uniqueItems||!subset.uniqueItems||!subset.items.enum.every((/** @type {string} */ k)=>reasons.items.enum.includes(k)))return values;
  const exclude=reasons.items.enum.filter((/** @type {string} */ k)=>!subset.items.enum.includes(k));
  // 原因去重且项目数的上限恰好是枚举长度，省去不会收紧取值的重复上限。
  if(reasons.maxItems!==reasons.items.enum.length||subset.maxItems!==subset.items.enum.length)return values;
  const excluded={reasons:{type:'array',items:{not:{enum:exclude}}}};
  const {maxItems,...unique}=reasons;
  const coverage=common.coverage;
  const reason={type:'string',anyOf:[blockObservationSchema.properties.reason,{const:'truncated'}]};
  const result={...b,properties:{...common,shape:fields.shape,center:{},radius:{},verticalRadius:{},entities:fields.entities,
      coverage:{...coverage,properties:{...coverage.properties,reasons:{...unique,items:reason}}}},
    allOf:[...shared,{if:e.allOf[0].if,
      then:{if:{properties:{blocks:false}},then:e.allOf[0].then},
      else:{properties:{blocks:{const:[]},entities:{const:[]}}}}],
    if:{properties:{blocks:false}},
    then:{properties:{center:fields.center,radius:fields.radius,verticalRadius:fields.verticalRadius,
      coverage:{type:'object',properties:excluded}}},
    else:{properties:{center:common.center,radius:common.radius,verticalRadius:common.verticalRadius,entities:false}}};
  return values.map((v,i)=>i===blocks?result:v).filter((v,i)=>i!==entities);
}

/** 红石状态必填，且只在适用的方块类型上非空。
 * 字段保留完整值域，适用类型和空值两个条件必须恰好满足其中一个。
 * @param {Record<string,any>} schema */
function compactRedstoneStates(schema){
  const fields=/** @type {Map<string,{kinds:readonly string[],value:any}>} */(new Map());
  /** @type {any[]} */const allOf=[];
  for(const rule of schema.allOf){
    const kinds=rule.if?.properties?.kind?.enum;
    if(!kinds){allOf.push(rule);continue;}
    const [field]=Object.keys(rule.then?.properties??{});
    const value=rule.then.properties[field];
    if(!field||fields.has(field)||!sameRule(schema.properties[field],{})||
      !sameRule(rule,{if:{properties:{kind:{enum:kinds}}},then:{properties:{[field]:value}},else:{properties:{[field]:{const:null}}}}))
      return schema;
    fields.set(field,{kinds,value});
  }
  /** @type {Map<string,{kinds:(string|null)[],states:Record<string,any>}>} */const groups=new Map();
  for(const kind of schema.properties.kind.enum){
    const states=Object.fromEntries([...fields].map(([field,rule])=>[field,rule.kinds.includes(kind)?rule.value:{const:null}]));
    const key=JSON.stringify(states);
    const group=groups.get(key)??{kinds:[],states};
    group.kinds.push(kind);groups.set(key,group);
  }
  const oneOf=[...groups.values()].map(({kinds,states})=>({properties:{kind:{enum:kinds},...states}}));
  // 每项状态仅由适用的种类分支赋值，其余状态必须为空。公共字段另由外层的封闭契约校验。
  const names=Object.keys(schema.properties);
  const known=names.filter(k=>!fields.has(k)&&k!=='kind');
  const variants=oneOf.map(option=>{
    const properties=Object.fromEntries(Object.entries(option.properties).filter(([,value])=>!sameRule(value,{const:null})));
    const rule={properties};
    groupFields(rule,names);
    return rule;
  });
  const match={patternProperties:{[fieldSelector(known,names)]:{}},oneOf:variants,unevaluatedProperties:{const:null}};
  return {...schema,properties:{...schema.properties,kind:{}},allOf:[...allOf,match]};
}

/** @param {unknown} left @param {unknown} right */
const sameRule=(left,right)=>JSON.stringify(left)===JSON.stringify(right);

/** 摘要不能带动作详情。只有完整定义去掉 data 后与摘要一致，才共用其余状态约束。
 * @param {Record<string,any>} defs */
function shareOperationRules(defs){
  const {Operation:full,OperationSummary:summary}=defs;
  if(!summary||!full?.required?.includes('state')||!full.properties?.data||defs.OperationCore)return;
  const rules=/** @type {any[]} */(full.oneOf);
  if(!rules?.every(rule=>rule.properties?.state))return;
  const needsData=rules.filter(rule=>rule.required?.includes('data'));
  const state=needsData[0]?.properties.state.const;
  if(needsData.length!==1||typeof state!=='string'||rules.some(rule=>{
    const test=rule.properties.state;
    return rule!==needsData[0]&&(test.enum?test.enum.includes(state):typeof test.const!=='string'||test.const===state);
  }))return;
  const {data,...properties}=full.properties;
  const oneOf=rules.map(rule=>{
    const {data,...fields}=rule.properties;
    const required=rule.required?.filter((/** @type {string} */ key)=>key!=='data');
    return {...rule,properties:fields,...(required?{required}:{})};
  });
  if(!sameRule({...full,properties,oneOf},summary))return;
  defs.OperationCore={...full,properties:{...properties,data:{}},
    oneOf:rules.map((rule,i)=>rule===needsData[0]?{...rule,required:oneOf[i].required}:rule)};
  const common={type:'object',...ref('OperationCore')};
  defs.OperationSummary={...common,properties:{data:false}};
  defs.Operation={...common,properties:{data},if:{properties:{state:{const:state}}},then:{properties:{data:{}},required:['data']}};
}

/** 挖掘和放置各自禁用另一分支的字段。仅当每个允许字段都必填，才可用字段数限定终态。
 * @param {any} value @param {Record<string,any>} defs */
function compactBlockWork(value,defs){
  const success=defs.ConfirmedBlockWork;
  if(!success?.properties||!sameRule(success,{type:'object',properties:success.properties})||
     value.additionalProperties!==false||value.patternProperties||value.if||value.then||value.else||
     !value.required||value.oneOf?.length!==2)return value;
  const fields=Object.keys(value.properties);
  if(value.required.some((/** @type {string} */ key)=>!Object.hasOwn(value.properties,key)))return value;
  const optional=fields.filter(name=>!value.required.includes(name));
  /** @type {Record<string,any>} */const checks={};
  /** @type {Record<string,any>} */const confirmed={...success.properties};
  /** @type {{properties:Record<string,boolean>,minProperties:number}[]} */const oneOf=[];
  for(const rule of value.oneOf){
    if(!rule.required?.length||!rule.if?.properties)return value;
    const denied=Object.fromEntries(optional.filter(name=>!rule.required.includes(name)).map(name=>[name,false]));
    const extra=rule.then?.properties;
    const expected={required:rule.required,properties:denied,if:{properties:rule.if.properties},
      then:{...ref('ConfirmedBlockWork'),...(extra?{properties:extra}:{})}};
    if(!sameRule(rule,expected)||rule.required.some((/** @type {string} */ key)=>!optional.includes(key))||
       Object.keys(rule.if.properties).some(key=>!rule.required.includes(key))||
       Object.keys(extra??{}).some(key=>!rule.required.includes(key)||Object.hasOwn(confirmed,key)))return value;
    Object.assign(checks,rule.if.properties);Object.assign(confirmed,extra);
    oneOf.push({properties:denied,minProperties:fields.length-Object.keys(denied).length});
  }
  if(optional.some(name=>oneOf.filter(rule=>rule.properties[name]===false).length!==1))return value;
  // 原字段已检查可空的完整值域。成功时只需排除 null，再应用成功分支独有的条件。
  for(const [key,rule] of Object.entries(confirmed)){
    const base=value.properties[key],target=rule.$ref?defs[rule.$ref.slice('#/$defs/'.length)]:rule;
    if(!base||!sameRule(base.$ref?defs[base.$ref.slice('#/$defs/'.length)]:base,nullable(rule)))continue;
    if(target?.type==='object'||target?.type==='string')confirmed[key]={type:target.type};
    else if(rule.enum?.every((/** @type {unknown} */ entry)=>typeof entry==='string'))confirmed[key]=string;
  }
  const {required,...rest}=value;
  return {...rest,oneOf,if:{properties:checks},then:{properties:confirmed}};
}

/** 按必填的有限操作类型展开红石状态判断。其余交互次数和脉冲限制保持独立。
 * @param {any} value */
function compactOperationModes(value){
  const modes=value.properties?.operation?.enum;
  if(!Array.isArray(modes)||!value.allOf?.length||value.oneOf||value.additionalProperties!==false||
     value.patternProperties||value.minProperties!==Object.keys(value.properties).length||
     !sameRule(value.properties.operation,{enum:modes}))return value;
  const remaining=new Set(modes),oneOf=[];
  let current=value.allOf[0];
  while(current?.if){
    const mode=current.if.properties?.operation?.const,fields=current.then?.properties;
    if(!fields||Object.hasOwn(fields,'operation')||!remaining.delete(mode)||
       !sameRule(current,{if:{properties:{operation:{const:mode}}},then:{properties:fields},else:current.else}))return value;
    oneOf.push({properties:{operation:{const:mode},...fields}});
    current=current.else;
  }
  if(!oneOf.length||!remaining.size||!current?.properties||Object.hasOwn(current.properties,'operation')||
     !sameRule(current,{properties:current.properties}))return value;
  oneOf.push({properties:{operation:{enum:[...remaining]},...current.properties}});
  const {allOf,...base}=value;
  const properties={...base.properties,operation:{}};
  // 脉冲保留原始次数上限，其他模式共同要求复原状态为空且脉冲数为零。
  const [,pulse,clicks]=allOf;
  if(sameRule(value,redstoneDataSchema)&&pulse.if.properties.operation.const==='pulse'&&remaining.has('pulse')){
    const restricted=clicks.if.properties.operation.enum;
    const rest=[];
    for(const branch of oneOf){
      const {operation,...fields}=branch.properties;
      const names=(operation.enum??[operation.const]).filter((/** @type {string} */ name)=>name!=='pulse');
      if(!names.length)continue;
      const limited=names.every((/** @type {string} */ name)=>restricted.includes(name));
      if(!limited&&names.some((/** @type {string} */ name)=>restricted.includes(name)))return value;
      rest.push({properties:{operation:names.length===1?{const:names[0]}:{enum:names},...fields,
        ...(limited?clicks.then.properties:{})}});
    }
    const active={properties:{...pulse.if.properties,...current.properties}};
    return {...base,properties,oneOf:[active,{...pulse.else,oneOf:rest}],allOf:allOf.slice(3)};
  }
  return {...base,properties,oneOf,...(allOf.length>1?{allOf:allOf.slice(1)}:{})};
}

/** 枚举中每一个配方类型恰好对应一类工作站。分支只声明该类允许的附加字段；
 * 所有基础字段和本分支的附加字段仍必须同时存在。
 * @param {any} row */
function compactRecipeKinds(row){
  if(row?.allOf?.length!==7||!row.required?.includes('kind')||!row.required.includes('workstation')||!row.required.includes('recipeRef')||
     row.additionalProperties!==false||row.patternProperties||row.oneOf)return row;
  const {properties,required,allOf,...base}=row;
  const [result,special,grid,shape,heat,stone,smith]=allOf;
  /** @param {any} rule @returns {string[]} */
  const values=rule=>!rule||Object.keys(rule).length!==1?[]:typeof rule.const==='string'?[rule.const]:Array.isArray(rule.enum)?rule.enum:[];
  const kinds=values(properties.kind),stations=values(properties.workstation);
  const remaining=new Set(kinds);
  if(!sameRule(properties.kind,{enum:kinds})||!sameRule(properties.workstation,{enum:stations}))return row;
  for(const rule of [special,grid,heat,stone,smith]){
    const kind=rule.if?.properties?.kind,station=values(rule.then?.properties?.workstation);
    if(!sameRule(rule.if,{properties:{kind}})||!values(kind).length||values(kind).some(v=>!remaining.delete(v))||
       !station.length||station.some(v=>!stations.includes(v)))return row;
  }
  if(remaining.size||!values(shape.if?.properties?.kind).length||
     values(shape.if.properties.kind).some(v=>!values(grid.if.properties.kind).includes(v)))return row;
  // 确认网格、宽高、烧炼信息仍各自整组必填或整组禁止，没有未覆盖的可选字段。
  const fields=new Set(required);
  for(const rule of [grid,shape,heat]){
    const keys=rule.then?.required;
    if(!keys?.length||!rule.else?.properties)return row;
    for(const key of keys){
      if(fields.has(key)||rule.then.properties?.[key]!==true||rule.else.properties[key]!==false)return row;
      fields.add(key);
    }
    const allowed=keys.length+Number(rule!==shape)+Number(rule===heat);
    if(Object.keys(rule.then.properties).length!==allowed||Object.keys(rule.else.properties).length!==keys.length||
       Object.keys(rule).length!==3||Object.keys(rule.else).length!==1||rule!==grid&&Object.keys(rule.then).length!==2)return row;
  }
  if(fields.size!==Object.keys(properties).length||Object.keys(properties).some(key=>!fields.has(key))||
     !Object.hasOwn(heat.then.properties,'recipeRef')||[special,stone,smith].some(rule=>
       Object.keys(rule).length!==2||Object.keys(rule.then).length!==1||Object.hasOwn(rule.then.properties,'kind')))return row;
  const {properties:craft,required:gridFields,...gridRules}=grid.then;
  const count=required.length;
  const crafting={properties:{...grid.if.properties,workstation:craft.workstation,...heat.else.properties},
    if:shape.if,then:{minProperties:count+gridFields.length+shape.then.required.length},
    else:{...shape.else,minProperties:count+gridFields.length},allOf:[gridRules]};
  const cooking={properties:{...heat.if.properties,workstation:heat.then.properties.workstation,recipeRef:heat.then.properties.recipeRef},minProperties:count+heat.then.required.length};
  const other={...heat.else,minProperties:count,oneOf:[special,stone,smith].map(rule=>({
    properties:{...rule.if.properties,...rule.then.properties}
  }))};
  return {...base,properties:{...properties,kind:{},workstation:{}},allOf:[result],
    oneOf:[crafting,{properties:{...grid.else.properties,...shape.else.properties},oneOf:[cooking,other]}]};
}

/** 仅保留能缩短表达式的共同前后缀。子集不会增加匹配数，可直接沿用原集合的候选。
 * @param {string[]} codes */
function sharedAffixes(codes){
  return [true,false].map(suffix=>{
    /** @type {Map<string,number>} */const counts=new Map();
    const options=new Map(codes.map(code=>{
      const parts=[];
      for(let n=1;n<=code.length;n++){
        const part=suffix?code.slice(-n):code.slice(0,n);
        counts.set(part,(counts.get(part)??0)+1);parts.push(part);
      }
      return [code,parts];
    }));
    for(const [code,parts] of options)
      options.set(code,parts.filter(p=>((counts.get(p)??1)-1)*p.length>2));
    return {suffix,options};
  });
}

/** 只缓存完整的固定契约表达式。各子问题的临时映射在生成后释放。
 * @type {Map<string,string>} */
const codePatterns=new Map();

/** @param {string[]} codes @param {boolean} [wrap] @param {Map<string,string>} [memo]
 * @param {ReturnType<typeof sharedAffixes>} [affixes] @returns {string} */
function codeAlternatives(codes,wrap=true,memo,affixes){
  const key=Number(wrap)+codes.join('|'),known=(memo??codePatterns).get(key);
  if(known!==undefined)return known;
  const cache=memo??new Map();
  let best=wrap?'('+codes.join('|')+')':codes.join('|');
  // 仅由单字母组成的同级选择用字符组；空串和单字母的二选一等价于该字母可选。
  if(codes.length>=2&&codes.every(s=>/^[A-Za-z_]$/.test(s))){
    const set='['+codes.join('')+']';
    if(set.length<best.length)best=set;
  }
  if(codes.length===2&&codes.includes('')&&codes.some(s=>/^[a-zA-Z_]$/.test(s)))best=codes.join('')+'?';
  if(codes.length>1){
    affixes??=sharedAffixes(codes);
    for(const {suffix,options} of affixes){
      /** @type {Map<string,string[]>} */const groups=new Map();
      /** @type {string[]} */let group=[];
      let part='',saving=0;
      for(const code of codes)for(const text of options.get(code)??[]){
        const names=groups.get(text)??[];
        names.push(code);groups.set(text,names);
        const gain=(names.length-1)*text.length-2;
        if(gain>saving){saving=gain;group=names;part=text;}
      }
      if(!part)continue;
      const rest=codes.filter(name=>!group.includes(name));
      const fragments=group.map(name=>suffix?name.slice(0,-part.length):name.slice(part.length));
      const inner=codeAlternatives(fragments,true,cache);
      let choice=suffix?inner+part:part+inner;
      if(rest.length){
        choice+='|'+codeAlternatives(rest,false,cache,affixes);
        if(wrap)choice='('+choice+')';
      }
      if(choice.length<best.length)best=choice;
    }
  }
  (memo??codePatterns).set(key,best);
  return best;
}

/** 短区间可直接列出所有整数，附加约束或非整数边界不展开。
 * @param {Record<string,any>} rule */
function compactValues(rule){
  if(rule.type==='null'&&Object.keys(rule).length===1)return {const:null};
  if(Array.isArray(rule.enum)&&(rule.enum.length>=16||sameRule(rule.enum,readErrors))&&Object.keys(rule).length===1&&
     rule.enum.every((/** @type {unknown} */ code)=>code===null||typeof code==='string'&&/^[A-Za-z_]+$/.test(code))){
    const pattern='^'+codeAlternatives(rule.enum.filter(Boolean))+'$';
    const shorter={type:rule.enum.includes(null)?['string','null']:'string',pattern};
    if(JSON.stringify(shorter).length<JSON.stringify(rule).length)return shorter;
  }
  const {type,minimum,maximum}=rule;
  const optional=Array.isArray(type)&&type.length===2&&type[0]==='integer'&&type[1]==='null';
  if((type==='integer'||optional)&&Object.keys(rule).length===3&&
     Number.isSafeInteger(minimum)&&Number.isSafeInteger(maximum)&&minimum<=maximum){
    const count=maximum-minimum+1,length=JSON.stringify(rule).length;
    if(count*2<length){
      const values=Array.from({length:count},(_,i)=>minimum+i);
      const shorter={enum:optional?[...values,null]:values};
      if(JSON.stringify(shorter).length<length)return shorter;
    }
  }
  if(rule.properties)for(const [key,value] of Object.entries(rule.properties))if(value===true)rule.properties[key]={};
  if(rule.allOf?.length===1&&rule.allOf[0].if&&!rule.if&&!rule.then&&!rule.else&&
     Object.keys(rule.allOf[0]).every(key=>['if','then','else'].includes(key))){
    Object.assign(rule,rule.allOf[0]);delete rule.allOf;
  }
  return rule;
}

/** 从另一分支必填键中的纯字母片段取最短选择器。它必须命中每个待排除分支，且不能命中本支任何键。
 * @param {string[]} own @param {string[][]} others */
function disjointField(own,others){
  for(let n=1;n<=3;n++)for(const field of others[0])for(let i=0;i+n<=field.length;i++){
    const part=field.slice(i,i+n);
    if(!own.some(key=>key.includes(part))&&others.every(row=>row.some(key=>key.includes(part))))return part;
  }
  // 一个片段不足以区分所有候选时，按排除的分支数选择若干片段。
  const parts=[];
  let rows=others;
  while(rows.length){
    let chosen='',score=0;
    for(let n=1;n<=4;n++)for(const field of rows[0])for(let i=0;i+n<=field.length;i++){
      const part=field.slice(i,i+n);
      if(own.some(key=>key.includes(part)))continue;
      const benefit=rows.filter(row=>row.some(key=>key.includes(part))).length/(n+1);
      if(benefit>score){chosen=part;score=benefit;}
    }
    if(!chosen)return null;
    parts.push(chosen);
    if(parts.join('|').length>=19)return null;
    rows=rows.filter(row=>!row.some(key=>key.includes(chosen)));
  }
  return parts.join('|');
}

/** 多个指标同时含 Before/After 时仅合并完整的键对。单独出现的前缀仍在精确白名单内。
 * @param {string[]} keys */
function fieldPattern(keys){
  const full=codeAlternatives(keys);
  const names=new Set(keys);
  const paired=keys.filter(key=>key.endsWith('Before')&&names.has(key.slice(0,-6)+'After')).map(key=>key.slice(0,-6));
  if(paired.length<2)return full;
  for(const prefix of paired){names.delete(prefix+'Before');names.delete(prefix+'After');}
  let joined=codeAlternatives(paired)+'(Before|After)';
  const result=names.size?'('+joined+'|'+codeAlternatives([...names],false)+')':joined;
  return result.length<full.length?result:full;
}
/** 在已封闭的字段集合内，若别支某个必填键的公共类型与本支某值域没有交集，
 * 就能复用现有匹配器排除该键。无确切类型的字段仍须单独排除。
 * @param {Record<string,any>} branch @param {string[]} own @param {string[][]} others
 * @param {string[]} allowed @param {Record<string,any>} shared @param {Record<string,any>} defs */
function excludeByType(branch,own,others,allowed,shared,defs){
  const fields=branch.patternProperties;
  if(!fields)return false;
  /** @param {any} rule @returns {string[]} */
  function types(rule){
    if(rule?.$ref)return types(defs[rule.$ref.slice(8)]);
    if(rule?.type)return [rule.type].flat().map(t=>t==='integer'?'number':t);
    if(rule?.enum)return rule.enum.map((/** @type {unknown} */ v)=>v===null?'null':typeof v);
    if(rule?.const!==undefined)return [rule.const===null?'null':typeof rule.const];
    if(rule?.anyOf)return rule.anyOf.flatMap(types);
    return ['any'];
  }
  /** @type {{key:string,extra:string}|null} */let best=null;
  for(const [key,rule] of Object.entries(fields)){
    const domain=types(rule);
    if(!domain.length||domain.includes('any'))continue;
    const excluded=allowed.filter(k=>!own.includes(k)&&types(shared[k]).every(t=>t!=='any'&&!domain.includes(t)));
    const groups=others.map(row=>row.filter(k=>excluded.includes(k)));
    if(groups.some(row=>!row.length))continue;
    const extra=disjointField(allowed.filter(k=>!excluded.includes(k)),groups);
    if(extra&&!Object.hasOwn(fields,key+'|'+extra)&&(!best||extra.length<best.extra.length))best={key,extra};
  }
  if(!best)return false;
  fields[best.key+'|'+best.extra]=fields[best.key];
  delete fields[best.key];
  return true;
}

/** 在共同的可空字段范围内合并无交集的排除值。额外排除的值必须在该键的外层范围中本已不可能出现。
 * @param {Record<string,any>} value @param {Record<string,any>} common @param {Record<string,any>} defs */
function shareExclusions(value,common,defs){
  /** @param {any} rule */
  const expand=rule=>rule?.$ref?.startsWith('#/$defs/')&&Object.keys(rule).length===1?defs[rule.$ref.slice(8)]:rule;
  /** @param {any} rule @returns {string|null} */
  function kind(rule){
    if(!rule)return null;
    if(['string','integer','object','boolean'].includes(rule.type))return rule.type;
    return null;
  }
  /** @param {any} rule @returns {string|null} */
  function range(rule){
    if(!rule)return null;
    if(Array.isArray(rule.type)&&sameRule(rule.type,[rule.type[0],'null']))return rule.type[0];
    if(Array.isArray(rule.enum)&&rule.enum.includes(null)&&rule.enum.every((/** @type {any} */ v)=>v===null||typeof v==='string'))return 'string';
    if(rule.anyOf?.length===2&&sameRule(rule.anyOf[1],{const:null}))return kind(expand(rule.anyOf[0]));
    return null;
  }
  /** @param {any} rule */
  function visit(rule){
    if(!rule||rule.$ref)return;
    if(rule.properties){
      const extra=/** @type {(string|number)[]} */([]);
      const fields=[];
      for(const [key,pattern] of Object.entries(rule.properties)){
        const outer=expand(common[key]),inner=expand(pattern),type=range(outer);
        if(!type||!['integer','string','object','boolean'].includes(type)||!inner)continue;
        if(sameRule(inner,{type})||outer.anyOf?.length===2&&sameRule(outer.anyOf[0],pattern))fields.push({key,type});
        else if(sameRule(inner,{not:{enum:[null,0]}})){fields.push({key,type,omitted:0});extra.push(0);}
        else if(sameRule(inner,{const:'main'})&&sameRule(outer.enum,['main','off',null])){
          fields.push({key,type,omitted:'off'});extra.push('off');
        }
      }
      const names=fields.filter(f=>extra.every(v=>f.omitted===v||f.type!==(typeof v==='number'?'integer':'string')));
      if(new Set(names.map(f=>JSON.stringify(rule.properties[f.key]))).size>1){
        for(const {key} of names)rule.properties[key]=extra.length?{not:{enum:[null,...new Set(extra)]}}:{not:{const:null}};
      }
    }
    for(const child of [rule.if,rule.then,rule.else,rule.not,...rule.oneOf??[],...rule.allOf??[]])visit(child);
  }
  for(const branch of value.oneOf)visit(branch);
}

/** 仅在完整、封闭的动作联合内共享精确的字段名白名单。
 * 短选择器只区分该名单内的字段，不进入字段值或在别处复用的引用。
 * @param {Record<string,any>} action @param {Record<string,any>[]} variants @param {Record<string,any>} defs */
function compactActionFields(action,variants,defs){
  const shared=action.properties;
  if(!action.oneOf||!variants.every(v=>v.additionalProperties===false&&v.properties&&!v.patternProperties))return;
  const keys=[...new Set(variants.flatMap(v=>Object.keys(v.properties)))];
  if(!keys.every(key=>/^[a-zA-Z]+$/.test(key)))return;
  // 公共值域与其余字段一起声明完整键名，分支的短匹配只在这份封闭集合内生效。
  if(action.properties&&!action.patternProperties){
    action.additionalProperties=false;
    for(const key of keys)if(!Object.hasOwn(action.properties,key))action.properties[key]={};
    groupFields(action);
  }else action.propertyNames={pattern:'^'+fieldPattern(keys)+'(?![\\s\\S])'};
  /** @param {Record<string,any>} rule */
  function visit(rule){
    if(!rule||rule.$ref)return;
    groupFieldConditions(rule);
    groupFields(rule,keys);
    // 先独立计算公共字段。Ajv 收集全部错误时，不能沿用失败候选的动态命中集合。
    if(rule.oneOf&&rule.unevaluatedProperties===false&&rule.patternProperties){
      rule.anyOf=[{patternProperties:rule.patternProperties}];
      delete rule.patternProperties;
    }
    for(const child of [rule.if,rule.then,rule.else,rule.not,...rule.oneOf??[],...rule.allOf??[]])visit(child);
  }
  // 分支均为封闭、全必填的对象。对字段数更多或相等的每个其他分支，禁止其至少一个必填键。
  // 字段更少的分支已经被 minProperties 排除。键名无法区分时仍保留独立封闭。
  if(shared)shareExclusions(action,shared,defs);
  const sized=/** @type {Record<string,any>[]} */(action.oneOf).filter(branch=>branch.properties&&branch.additionalProperties===false&&
    branch.minProperties===Object.keys(branch.properties).length&&
    Object.keys(branch).every(key=>['minProperties','additionalProperties','properties'].includes(key)));
  const names=sized.map(v=>Object.keys(v.properties));
  // 动态匹配的联合从自身已封闭的分支开始。记录其可能出现的完整键集，供其他分支排斥。
  const leads=/** @type {Record<string,any>[]} */(action.oneOf).filter(row=>{
    if(sized.includes(row)||!row.properties||row.patternProperties||row.additionalProperties!==false)return false;
    const all=Object.keys(row.properties);
    if(row.minProperties===all.length){names.push(all);return true;}
    // 普通施工和照明共用一支，照明附加事实要么全部出现，要么全部省略。
    const extra=row.if?.properties;
    if(!extra||!sameRule(row.if,{properties:extra})||row.else?.minProperties!==all.length||
      !Object.keys(extra).every(key=>extra[key]===false&&Object.hasOwn(row.properties,key)))return false;
    const base=all.filter(key=>!Object.hasOwn(extra,key));
    if(base.length!==row.minProperties)return false;
    names.push(all,base);return true;
  });
  for(const variant of action.oneOf)visit(variant);
  if(sized.length>=5){
    for(const [i,branch] of sized.entries()){
      const own=names[i],others=names.filter(row=>row!==own&&row.length>=own.length);
      if(own.length===1&&others.every(row=>!row.includes(own[0]))&&branch.properties){
        branch.required=own;delete branch.minProperties;
      }else if(others.length){
        const pattern=branch.patternProperties&&disjointField(own,others);
        if(!shared||!excludeByType(branch,own,others,keys,shared,defs)){
          if(pattern)branch.patternProperties[pattern]=false;
          else if(others.every(row=>row.length>own.length))branch.maxProperties=own.length;
          else continue;
        }
      }
      delete branch.additionalProperties;
    }
    // 单字段对象单独限定必填字段和上限。余下分支在共同的字段数下限上再区分。
    const single=sized.filter(row=>row.maxProperties===1&&row.minProperties===1&&
      row.properties&&Object.keys(row.properties).length===1);
    for(const row of single){
      row.required=Object.keys(row.properties);
      delete row.minProperties;
    }
    const rest=sized.filter(row=>!single.includes(row));
    if(!rest.length)return keys;
    const minimum=Math.min(...rest.map(row=>row.minProperties??0));
    // 三个或更多相同下限可抵消增加一层联合的开销。
    const frequent=rest.find(row=>row.minProperties>minimum&&
      rest.filter(other=>other.minProperties===row.minProperties).length>=3)?.minProperties;
    /** @param {Record<string,any>[]} rows @param {number} lower */
    function group(rows,lower){
      const lead=leads.find(row=>row.minProperties>=lower&&!sized.includes(row));
      if(lead){rows.unshift(lead);sized.push(lead);}
      else rows[0].additionalProperties=false;
      if(!lower||rows.filter(row=>row.minProperties===lower).length<2)return {oneOf:rows};
      for(const row of rows)if(row.minProperties===lower)delete row.minProperties;
      return {minProperties:lower,oneOf:rows};
    }
    const merged=group(rest.filter(row=>!frequent||!(row.minProperties>=frequent)),minimum);
    if(frequent)merged.oneOf.push(group(rest.filter(row=>row.minProperties>=frequent),frequent));
    const outside=action.oneOf.filter((/** @type {any} */ row)=>!sized.includes(row));
    action.oneOf=[...outside,...single,{...merged,unevaluatedProperties:false}];
  }
  return keys;
}

/** 引用失效只允许实体条件。把该条件独立出来，其他读数共同排除失效状态。
 * @param {any} value */
function compactConditionReadings(value){
  const {if:expired,then:onlyEntity,oneOf,...base}=value;
  const entity=oneOf.find((/** @type {any} */ row)=>sameRule(row.properties.condition,onlyEntity.properties.condition));
  if(!entity)return value;
  return {...base,oneOf:[entity,{not:expired,oneOf:oneOf.filter((/** @type {any} */ row)=>row!==entity)}]};
}

/** 只有未进入终态的操作可以缺少 outcome。进入终态时仍逐一校验数据、错误和等待条件。
 * @param {Record<string,any>} value @param {string[]} fields */
function compactOutcome(value,fields){
  if(!value.properties?.state||!value.properties.ref||!value.oneOf||value.if||value.then||value.else||value.additionalProperties!==false)return;
  const [pending,...terminal]=value.oneOf;
  if(pending?.properties?.outcome!==false||!terminal.length||
    !terminal.every((/** @type {any} */ rule)=>rule.properties&&rule.required?.includes('outcome')))return;
  const {outcome,...active}=pending.properties;
  for(const rule of terminal){
    const required=rule.required.filter((/** @type {string} */ k)=>k!=='outcome');
    if(required.length)rule.required=required;
    else delete rule.required;
    if(sameRule(rule.properties.outcome,{}))delete rule.properties.outcome;
    const data=rule.properties.data;
    if(data?.properties)groupFields(data,fields);
  }
  delete value.oneOf;
  Object.assign(value,{if:{properties:{outcome:false}},then:{...pending,properties:active},else:{oneOf:terminal}});
}

/** 从同一文档中已有的可空范围排除 null 或零，保留原有上下限与锚点。
 * @param {Record<string,any>} schema */
function shareNullableBounds(schema){
  /** @type {Map<string,string>} */const aliases=new Map();
  /** @type {Record<string,any>[]} */const fields=[];
  walkConstraints(schema,field=>{
    const {$dynamicAnchor,...shape}=field;
    if(!['integer','string'].includes(Array.isArray(field.type)?field.type[0]:field.type)||
      !Object.keys(shape).every(k=>['type','minimum','maximum','minLength','maxLength'].includes(k)))return;
    if($dynamicAnchor&&Array.isArray(field.type))aliases.set(JSON.stringify(shape),$dynamicAnchor);
    fields.push(field);
  });
  for(const field of fields){
    const {$dynamicAnchor,...shape}=field;
    const exclude=[];
    if(!Array.isArray(shape.type)){shape.type=[shape.type,'null'];exclude.push(null);}
    if(shape.minimum===1){shape.minimum=0;exclude.push(0);}
    const parent=aliases.get(JSON.stringify(shape));
    if(!parent||!exclude.length)continue;
    const rule={$ref:'#'+parent,...(exclude.length===1&&exclude[0]===null?{type:field.type}:{not:exclude.length===1?{const:exclude[0]}:{enum:exclude}}),
      ...($dynamicAnchor?{$dynamicAnchor}:{})};
    if(JSON.stringify(rule).length>=JSON.stringify(field).length)continue;
    for(const key of Object.keys(field))delete field[key];
    Object.assign(field,rule);
  }
}

/** 在同一文档中复用操作约束。只有无结果的运行中或排队中二字段操作才能用作受理凭据。
 * @param {Record<string,any>} schema */
function compactOperationReferences(schema){
  /** @type {Map<string,Record<string,any>>} */const anchors=new Map();
  /** @type {Map<string,Record<string,any>[]>} */const links=new Map();
  walkConstraints(schema,row=>{
    if(row.$dynamicAnchor)anchors.set('#'+row.$dynamicAnchor,row);
    if(row.$ref){
      const group=links.get(row.$ref)??[];
      group.push(row);links.set(row.$ref,group);
    }
  });
  // 值域合并后只用两次的短约束，内联有时比保留锚点更小。
  for(const [name,anchor] of anchors){
    const uses=links.get(name),link=uses?.[0];
    if(!uses||uses.length!==1||!link||Object.keys(link).length!==1)continue;
    const {$dynamicAnchor,...value}=anchor;
    if(JSON.stringify(value).length*2>=JSON.stringify(anchor).length+JSON.stringify(link).length)continue;
    if(JSON.stringify(value).includes('$dynamicAnchor'))continue;
    delete anchor.$dynamicAnchor;delete link.$ref;Object.assign(link,value);
    anchors.delete(name);
  }
  // 方块格与命中点均为封闭的三轴对象。命中点先限定三个轴为数值，方块格再排除 null 并逐轴限定整数范围。
  const point=[...anchors.values()].find(v=>sameRule({...v,$dynamicAnchor:undefined},{
    type:['object','null'],additionalProperties:false,minProperties:3,patternProperties:{'^[xyz]$':{type:'number'}}
  }));
  if(point)for(const block of anchors.values()){
    const fields=block.patternProperties;
    if(block.type!=='object'||block.minProperties!==3||block.additionalProperties!==false||
       !fields||Object.keys(fields).length!==2||fields['^[xz]$']?.type!=='integer'||fields['^y$']?.type!=='integer')continue;
    delete block.minProperties;delete block.additionalProperties;
    block.$ref='#'+point.$dynamicAnchor;
    block.patternProperties={'[xz]':fields['^[xz]$'],y:fields['^y$']};
  }
  // 相同长度上限的物品名只在命名空间是否必填上有别。限定为字符串且含冒号后，沿用带可选前缀的模式。
  /** @type {Record<string,any>[]} */const atoms=[];
  walkConstraints(schema,row=>{if(row.pattern||row.maximum!==undefined)atoms.push(row);});
  const local=atoms.find(row=>sameRule(row,{type:['string','null'],maxLength:210,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$'}));
  if(local)for(const row of atoms){
    const {$dynamicAnchor,...fields}=row;
    if(!sameRule(fields,{type:'string',maxLength:210,pattern:'^[a-z0-9_.-]+:[a-z0-9/._-]+$'}))continue;
    local.$dynamicAnchor='N';
    local.pattern='^([a-z0-9_.-]+:)?[a-z0-9/._-]+$';
    delete row.maxLength;row.pattern=':';row.$ref='#N';
  }
  // 同一明细的总数不可空，其余数量允许未决。
  const amount=atoms.find(row=>sameRule(row,{type:['integer','null'],minimum:0,maximum:3564}));
  if(amount)for(const row of atoms)if(sameRule(row,{type:'integer',minimum:0,maximum:3564})){
    amount.$dynamicAnchor='P';delete row.minimum;delete row.maximum;row.$ref='#P';
  }
  const failed=schema.oneOf.find((/** @type {any} */ option)=>option.properties?.operation&&option.properties.outcome?.const==='unknown');
  const control=schema.oneOf.find((/** @type {any} */ option)=>option.properties?.data?.oneOf);
  const row=control?.properties.data.properties?.targetOperation,operation=row?.anyOf?.[0]??row,handle=failed?.properties.operation;
  if(!operation||!handle||!row.$dynamicAnchor||operation.additionalProperties!==false||
     !sameRule(operation.required,['ref','state'])||!sameRule(operation.properties.ref,handle.properties?.ref)||
     !sameRule(handle,{type:'object',properties:handle.properties,additionalProperties:false,minProperties:2})||
     !sameRule(Object.keys(handle.properties),['ref','state'])||
     !sameRule(handle.properties.state,{enum:['queued','running']}))return;
  const pending=operation.then?.patternProperties;
  if(!pending||!Object.values(pending).some(rule=>sameRule(rule,{enum:['queued','running','interrupting']})))return;
  failed.properties.operation={$ref:'#'+row.$dynamicAnchor,type:'object',maxProperties:2,properties:{state:handle.properties.state}};
}

/** 操作详情和控制回执共用同一批动作结果。每个工具发布独立的 2020-12 复合文档。
 * 子资源在同一目录中由短名标识。每个引用必须在当前工具内恰有一个定义。
 * @param {Record<string,any>} schema @param {string} name */
function bundleOperationResources(schema,name){
  const root='craftbody:/v'+playerCatalog.contractVersion+'/'+name+'/';
  /** @type {Map<string,string>} */const targets=new Map();
  /** @type {Set<string>} */const ids=new Set();
  /** @type {Record<string,any>[]} */const links=[];
  /** @param {Record<string,any>} row @param {string} id */
  function identify(row,id){
    if(!/^[a-zA-Z0-9]+$/.test(id)||ids.has(id))throw new TypeError('操作结果定义重名或无效。');
    row.$id=id;ids.add(id);
  }
  walkConstraints(schema,row=>{
    if(row.$id!==undefined||row.$dynamicRef!==undefined||row.$anchor!==undefined)
      throw new TypeError('操作结果定义含已有的资源作用域。');
    if(row.$dynamicAnchor){
      const id=row.$dynamicAnchor;
      identify(row,id);targets.set('#'+id,id);
      delete row.$dynamicAnchor;
    }
    if(row.$ref!==undefined)links.push(row);
  });
  for(const [key,value] of Object.entries(/** @type {Record<string,any>} */(schema.$defs))){
    if(!value.$id)identify(value,key);
    targets.set('#/$defs/'+key,value.$id);
  }
  for(const link of links){
    const id=targets.get(link.$ref);
    if(!id)throw new TypeError('操作结果引用缺少本工具内的定义。');
    link.$ref=id;
  }
  const definitions=/** @type {Record<string,any>} */(schema.$defs);
  const boolean=Object.values(definitions).find(rule=>rule.type==='boolean'&&rule.$id&&Object.keys(rule).length===2);
  if(boolean)walkConstraints(schema,row=>{
    if(row.type==='boolean'&&Object.keys(row).length===1){delete row.type;row.$ref=boolean.$id;}
  });
  /** @type {Map<string,Record<string,any>[]>} */const positives=new Map();
  /** @type {Record<string,any>[]} */const bounds=[];
  walkConstraints(schema,rule=>{
    if(!rule.$id&&rule.$ref&&sameRule(rule.not,{const:0})&&Object.keys(rule).length===2){
      const group=positives.get(rule.$ref)??[];
      group.push(rule);positives.set(rule.$ref,group);
    }
    if(rule.minimum===0&&Number.isSafeInteger(rule.maximum)&&
       Object.keys(rule).every(key=>['type','minimum','maximum','$id'].includes(key)))bounds.push(rule);
  });
  // 同一正数限制只签发一个定义。
  for(const group of positives.values())if(group.length>1&&!ids.has('Q')){
    identify(group[0],'Q');
    for(const rule of group.slice(1)){delete rule.not;rule.$ref='Q';}
  }
  // 可空计数提供非负整数约束，各使用处独立保留上限和是否允许 null。
  const count=bounds.find(rule=>rule.$id&&sameRule(rule.type,['integer','null'])&&rule.maximum===2147483647);
  if(count)for(const rule of bounds){
    if(rule===count||rule.maximum>=count.maximum)continue;
    const optional=sameRule(rule.type,['integer','null']);
    if(!optional&&rule.type!=='integer')continue;
    delete rule.minimum;
    rule.type=optional?['number','null']:'number';
    rule.$ref=count.$id;
  }
  walkConstraints(schema,rule=>{
    if(rule.$ref&&!ids.has(rule.$ref))throw new TypeError('操作结果引用缺少本工具内的定义。');
  });
  // 已由同一资源约束的多个字段可共用剩余的非空、单件上限等短约束。
  const simple=[{not:{const:null}},{enum:[0,1,null]},{type:'string'},{const:'result'}];
  for(const rule of simple){
    /** @type {Record<string,any>[]} */const matches=[];
    walkConstraints(schema,row=>{if(sameRule(row,rule))matches.push(row);});
    const id=[...'RSTUVWXYZ0123456789'].find(c=>!ids.has(c));
    if(!id||!matches.length||(matches.length-1)*(JSON.stringify(rule).length-JSON.stringify({$ref:id}).length)<=10)continue;
    identify(matches[0],id);
    for(const copy of matches.slice(1)){
      for(const key of Object.keys(copy))delete copy[key];
      copy.$ref=id;
    }
  }
  walkConstraints(schema,row=>{
    if(!Array.isArray(row.enum)||row.enum.length<2||Object.keys(row).some(k=>k!=='enum'&&k!=='$id'))return;
    const codes=/** @type {string[]} */(row.enum.filter((/** @type {unknown} */ v)=>v!==null));
    if(codes.length<2||!codes.every(c=>typeof c==='string'&&/^minecraft:[a-z_]+$/.test(c)))return;
    const pattern='^minecraft:'+codeAlternatives(codes.map(c=>c.slice(10)))+'$';
    const type=row.enum.includes(null)?['string','null']:'string';
    if(JSON.stringify({type,pattern}).length>=JSON.stringify({enum:row.enum}).length)return;
    delete row.enum;Object.assign(row,{type,pattern});
  });
  schema.$id=root;
}

/** 合并相同值约束，保留所有公开字段和条件，使单个工具能装入最小目录页。
 * @param {any} schema @param {string} name */
function compactDocument(schema,name){
  const defs={...schema.$defs};
  const compactFields=!!defs.ActionData||!!defs.RecipeQueryData||!!defs.RedstoneObservation&&!!defs.BlockObservation;
  shareOperationRules(defs);
  shareVisibleBlock(defs);
  if(defs.ActionData?.oneOf)defs.ActionData={...defs.ActionData,oneOf:defs.ActionData.oneOf.map(
    (/** @type {any} */ value)=>value.properties?.conditionStatus&&sameRule(value,conditionData)?compactConditionReadings(value):
      value.properties?.dug?compactBlockWork(value,defs):compactOperationModes(value))};
  const query=defs.RecipeQueryData,recipes=query?.properties?.recipes;
  if(recipes?.items)defs.RecipeQueryData={...query,properties:{...query.properties,
    recipes:{...recipes,items:compactRecipeKinds(recipes.items)}}};
  if(defs.RedstoneObservation)defs.RedstoneObservation=compactRedstoneStates(defs.RedstoneObservation);
  schema={...schema,$defs:defs};
  /** @type {Set<string>} */const stringPatterns=new Set();
  /** @type {Map<string,string>} */const names=new Map();
  /** @type {Record<string,any>} */const definitions={};
  /** @type {Record<string,any>|null} */let action=null;
  let next=0;
  for(const [key,links] of localReferences(schema,stringPatterns)){
    // 同一节点还有其他约束时，展开引用可能覆盖同名字段。
    if(links.length>1||Object.keys(links[0]).length>1)names.set(key,(next++).toString(36));
  }
  /** @param {any} value @returns {any} */
  function expand(value){
    if(!value||typeof value!=='object')return value;
    if(Array.isArray(value))return value.map(expand);
    if(typeof value.$ref==='string'){
      const name=value.$ref.slice('#/$defs/'.length);
      if(!names.has(name))return expand(schema.$defs[name]);
      const {$ref,...other}=value;
      return {...expand(other),...ref(/** @type {string} */(names.get(name)))};
    }
    const result=Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==='const'||k==='enum'?v:expand(v)]));
    if(value===defs.ActionData)action=result;
    if(result.minItems===0)delete result.minItems;
    // 相同字符串模式在可空和不可空两处共享时，保留独立的 null 分支。
    if(result.pattern&&Array.isArray(result.type)&&result.type.length===2&&result.type[0]==='string'&&result.type[1]==='null'&&
       Object.keys(result).every(k=>['type','pattern','minLength','maxLength'].includes(k))){
      const text={...result,type:'string'};
      if(stringPatterns.has(JSON.stringify(text)))return {anyOf:[text,{type:'null'}]};
    }
    if(Array.isArray(result.required)&&!result.minProperties&&result.additionalProperties===false&&result.properties&&!result.patternProperties&&
        Object.keys(result.properties).length===result.required.length&&result.required.every((/** @type {string} */ key)=>Object.hasOwn(result.properties,key))){
      result.minProperties=result.required.length;delete result.required;
    }
    // 条件命中时须有且仅有其必填项，否则禁止该项。互斥的另一可选项出现也须提高下限。
    if(Array.isArray(result.required)&&result.additionalProperties===false&&result.properties&&
      !result.minProperties&&!result.patternProperties){
      const allowed=Object.keys(result.properties);
      const optional=allowed.filter(name=>!result.required.includes(name));
      if(optional.length>=1&&optional.length<=2&&result.required.length===allowed.length-optional.length){
        for(const key of optional){
          const extra=optional.find(name=>name!==key);
          const dependency=extra?result.dependentSchemas?.[extra]:undefined;
          if(extra&&(!dependency?.properties||dependency.minProperties!==undefined))continue;
          const denied=extra?{properties:{[extra]:false}}:{};
          const rule=result.allOf?.find((/** @type {any} */ r)=>
            r.if&&sameRule(r.then,{properties:{[key]:{},...denied.properties},required:[key]})&&sameRule(r.else,{properties:{[key]:false}}));
          if(!rule)continue;
          result.minProperties=result.required.length;delete result.required;
          // 汤类返碗和金苹果状态的物品集合互斥。显式要求物品存在，避免缺少物品时两个条件同时成立。
          const items=rule.if.properties?.item?.enum,restricted=dependency?.properties.item?.enum;
          if(extra&&allowed.includes('item')&&key!=='item'&&extra!=='item'&&Array.isArray(items)&&Array.isArray(restricted)&&
             !rule.if.required&&items.every((/** @type {unknown} */ code)=>typeof code==='string'&&!restricted.includes(code))){
            rule.if.required=['item'];
            rule.then={minProperties:result.minProperties+1};
          }else rule.then={...denied,minProperties:result.minProperties+1};
          if(dependency)dependency.minProperties=result.minProperties+1;
          return compactValues(result);
        }
      }
      if(optional.length===1&&!result.dependentSchemas&&result.required.length===allowed.length-1){
        const count={minProperties:allowed.length-1,dependentSchemas:{[optional[0]]:{minProperties:allowed.length}}};
        if(JSON.stringify(count).length<JSON.stringify({required:result.required}).length){
          Object.assign(result,count);delete result.required;
        }
      }
    }
    return compactValues(result);
  }
  for(const [key,name] of names)definitions[name]=expand(schema.$defs[key]);
  const result={...schema,oneOf:expand(schema.oneOf),$defs:definitions};
  // 控制回执的拒绝、未知、受理和同步结果互斥，共用最外层字段封闭及两个字段的下限。
  if(defs.StopMotionData&&defs.TargetData&&result.oneOf.length===3){
    const [rejected,unknown,control]=result.oneOf;
    if(control.unevaluatedProperties===false&&control.minProperties===rejected.minProperties&&
        rejected.additionalProperties===false&&unknown.additionalProperties===false){
      delete rejected.additionalProperties;delete rejected.minProperties;delete unknown.additionalProperties;
      Object.assign(result,control,{oneOf:[rejected,unknown,...control.oneOf]});
    }
  }
  // 重复的父对象只统计一次内部约束。只有节省的总长度超过局部定义开销时才改成引用。
  /** @type {Map<string,Record<string,any>[]>} */const constraints=new Map();
  walkConstraints(result,value=>{
    if(typeof value.type==='string'||Array.isArray(value.type)||Array.isArray(value.enum)||Array.isArray(value.anyOf)){
      const text=JSON.stringify(value);
      if(text.length>24||defs.ActionData&&text.length>=17||defs.VisibleBlock&&value.type==='boolean'){
        const list=constraints.get(text)??[];
        list.push(value);constraints.set(text,list);
        if(list.length>1)return false;
      }
    }
  });
  const existing=new Map(Object.entries(definitions).map(([name,value])=>[JSON.stringify(value),name]));
  for(const [text,values] of constraints){
    if(values.length===1)continue;
    const name=existing.get(text)??next.toString(36);
    const cost=compactFields&&name.length===1?JSON.stringify({$ref:'#a'}).length:JSON.stringify(ref(name)).length;
    if(!definitions[name]){
      if((values.length-1)*(text.length-cost)<=cost+name.length+4)continue;
      definitions[name]={...values[0]};next++;
    }
    for(const value of values){
      if(value===definitions[name])continue;
      for(const key of Object.keys(value))delete value[key];
      Object.assign(value,ref(name));
    }
  }
  walkConstraints(result,value=>{
    if(value.oneOf){
      groupObjectUnion(value,definitions,compactFields,value===action);
      const variants=/** @type {Record<string,any>[]} */(defs.ActionData?.oneOf);
      const allowed=value===action&&variants?.every(row=>row.properties&&row.additionalProperties===false&&!row.patternProperties)?
        [...new Set(variants.flatMap(row=>Object.keys(row.properties)))]:undefined;
      groupOptionalResults(value,'workstation',['approach'],allowed);
      groupOptionalResults(value,'access',['access','approach'],allowed);
      groupBlockTargets(value,allowed);
    }
  });
  if(defs.StopMotionData&&defs.TargetData){
    const data=result.oneOf.find((/** @type {any} */ row)=>row.properties?.data?.oneOf)?.properties.data;
    const variants=/** @type {Record<string,any>[]} */(data?.oneOf??[]);
    const single=variants.find(row=>row.minProperties===1);
    // 封闭三字段下，缺少计数和至多一个字段恰好成立一项，即仅有计数，或另外两个字段都在。
    if(single&&variants.length===2&&variants.every(row=>row.additionalProperties===false&&
        row.minProperties===Object.keys(row.properties).length&&Object.keys(row).length===3)&&
        single.properties.requestedCount&&variants.some(row=>row.minProperties===2&&!row.properties.requestedCount)){
      data.properties=Object.assign({},...variants.map(row=>row.properties));
      data.additionalProperties=false;
      data.oneOf=[{properties:{requestedCount:false}},{maxProperties:1}];
    }
  }
  const actionKeys=action&&compactActionFields(action,defs.ActionData.oneOf,definitions);
  for(const value of result.oneOf)if(value.type==='object')delete value.type;
  walkConstraints(result,value=>{
    if(actionKeys)compactOutcome(value,actionKeys);
    if(compactFields&&!value.properties?.nextCursor)groupFieldConditions(value);
    // 扫描条件内同时含禁用列表和两个半径。保留显式字段，避免客户端在 else 内记录正则命中时失败。
    if(value.properties?.foundation===false&&value.properties?.roofY===false)
      groupFields(value,Object.keys(regionSchema.properties.columns.items.properties));
    if(value.properties?.entities!==false||!value.properties.verticalRadius)groupFields(value);
  });
  // 合并同值字段后，局部定义的实际复用次数会下降。仅在仍节省字节时保留引用。
  for(const [key,list] of localReferences(result)){
    const target=definitions[key];
    if(!target||target.$ref||list.some(link=>Object.keys(link).length!==1))continue;
    const saving=(list.length-1)*JSON.stringify(target).length;
    const cost=compactFields&&key.length===1?(list.length-1)*JSON.stringify({$ref:'#a'}).length+JSON.stringify({$dynamicAnchor:'a'}).length-1:
      list.length*JSON.stringify(list[0]).length+key.length+4;
    if(saving>=cost)continue;
    for(const link of list){delete link.$ref;Object.assign(link,target);}
    delete definitions[key];
  }
  // 展开单次引用后，纯对象约束对 null 不生效，可直接并入类型。
  for(const [key,rule] of Object.entries(definitions)){
    if(Object.keys(rule).length!==1||rule.anyOf?.length!==2||!sameRule(rule.anyOf[1],{const:null}))continue;
    const value=rule.anyOf[0];
    if(value.type!=='object')continue;
    // 操作的 if 只检查 outcome 字段。null 总进入 then，该分支也只约束对象的属性。
    const pending=sameRule(value.if,{properties:{outcome:false}})&&value.then?.patternProperties&&
      Object.keys(value.then).length===1;
    if(Object.keys(value).every(k=>['type','properties','patternProperties','additionalProperties','required',
      'minProperties','maxProperties'].includes(k)||pending&&['if','then','else'].includes(k)))
      definitions[key]={...value,type:['object','null']};
  }
  // 操作回执只在同一 2020-12 资源内使用静态引用。将定义放在首次独立使用处，
  // 其余 $ref 指向同一局部锚点。带兄弟约束的引用不能被定义覆盖。
  for(const [key,list] of localReferences(result)){
    if(key.length!==1||list.length<2)continue;
    const target=definitions[key];
    // 世界观察和规则查询的拒绝与未知结果共同引用错误定义，单独保留在目录的 $defs 中。
    // 控制回执单独发布共享布尔定义，操作对象和接近结果都可引用。
    const separate=(defs.VisibleBlock||defs.RecipeQueryData)&&target.properties?.code||defs.StopMotionData&&sameRule(target,{type:'boolean'});
    const inline=compactFields&&(!target.$ref||defs.ActionData)&&!separate?
      list.find(link=>Object.keys(link).length===1):undefined;
    if(!inline&&list.length<4)continue;
    const anchor='abcdefghijklmnopqrstuvwxyzABCDEFGHIJ'[parseInt(key,36)];
    target.$dynamicAnchor=anchor;
    for(const link of list)link.$ref='#'+anchor;
    if(inline){
      delete inline.$ref;Object.assign(inline,target);
      delete definitions[key];
    }
  }
  const world=defs.RedstoneObservation&&defs.BlockObservation;
  if(world||defs.OperationsData&&defs.OperationSummary){
    if(world)walkConstraints(result,rule=>{
      if(rule.minLength===1&&rule.pattern&&!new RegExp(rule.pattern,'u').test(''))delete rule.minLength;
    });
    if(result.oneOf.every((/** @type {any} */ branch)=>branch.additionalProperties===false&&
       (branch.minProperties>=2||branch.required?.length>=2))){
      result.unevaluatedProperties=false;
      result.minProperties=2;
      for(const branch of result.oneOf){
        delete branch.additionalProperties;
        if(branch.minProperties===2)delete branch.minProperties;
      }
    }
  }
  if(defs.ActionData||defs.VisibleBlock)shareNullableBounds(result);
  if(defs.ActionData){
    compactOperationReferences(result);
    bundleOperationResources(result,name);
    if(!Object.keys(result.$defs).length)throw new TypeError('操作目录缺少共享结果定义。');
  }
  return snapshotBoundedJson(result);
}

const compactTools=new Set(['inspect_operations','control_operations','query_rules','observe_world']);
/** @type {Map<string,ReturnType<typeof compactDocument>>} */const compactSchemas=new Map();
/** 相同读取结果合并数据联合，避免在工具目录重复整个公共外壳。
 * @param {string} name */
export function playerOutputSchema(name) {
  const cached=compactSchemas.get(name);
  if(cached)return cached;
  const entries = Object.entries(bindings).filter(([key]) => key.startsWith(name + '.')).map(([, schema]) => schema);
  const reads = entries.filter(schema => schema.properties?.kind.const === 'result' && schema.properties.outcome.const === 'achieved');
  const other = entries.filter(schema => !reads.includes(schema));
  // 更新和替换等意图复用同一份数据契约，重复分支会让 oneOf 拒绝合法回执。
  if(reads.length){
    const values=[...new Set(reads.map(schema=>schema.properties.data))];
    other.unshift(result({oneOf:name==='observe_world'?areaAlternatives(scanAlternatives(values)):values}));
  }
  const queued = Object.entries(queuedData).filter(([key]) => key.startsWith(name + '.')).map(([, value]) => value);
  if (queued.length) other.push(queuedResult(queued));
  const controlled = Object.entries(controlledData).filter(([key]) => key.startsWith(name + '.')).map(([, value]) => value);
  if (controlled.length) other.push(controlResult(controlled));
  const published=document(other,name);
  if(!compactTools.has(name))return published;
  const schema=compactDocument(published,name);
  compactSchemas.set(name,schema);
  return schema;
}
/** @param {string} name @param {string} intent */
export function playerIntentOutputSchema(name, intent) {
  const key = name + '.' + intent, data = queuedData[key], controlled = controlledData[key];
  const schema = data !== undefined ? queuedResult([data],intent) : controlled !== undefined ? controlResult([controlled]) : bindings[key];
  return document(schema === undefined ? [] : [schema],name);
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
/** @param {string} code @param {string} message @param {boolean} [uncertain] @param {unknown} [acceptedOperation] @param {string} [name] */
export function playerFailure(code, message, uncertain = false, acceptedOperation = null, name = '') {
  const reading=isStateRead(name);
  let published = publicErrorCodes[/** @type {keyof typeof publicErrorCodes} */ (code)];
  if (published === undefined) { code = 'actionUnavailable'; message = '玩家调用未完成。'; uncertain = true; }
  if(reading&&published!==undefined&&!readErrors.includes(/** @type {typeof readErrors[number]} */(published))){
    published=publicErrorCodes.invalidResult;
    code='invalidResult';
    message='本次观察没有取得有效结果，请重新查询。';
  }
  const operation = uncertain&&!reading ? copyAcceptedOperation(acceptedOperation) : null;
  return snapshotBoundedJson({ kind: uncertain ? 'result' : 'rejected', ...(uncertain ? { outcome: 'unknown' } : {}), ...(operation ? { operation } : {}),
    error: { code: published ?? publicErrorCodes.actionUnavailable, message, retry: uncertain || code === 'effectUnconfirmed' ? 'inspect_first' : ['requestConflict', 'invalidParameters', 'unknownTool', 'unknownIntent', 'invalidRequest', 'capabilityUnavailable'].includes(code) ? 'never' : 'safe' } });
}
