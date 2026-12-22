import { portalDimensions } from '../contracts/portal.js';
import { pearlGoal } from './pearlGoal.js';
import { pearlStopped } from '../contracts/pearl-navigation.js';
import { portalPassage } from './portalPassage.js';
import { catalogForPage } from '../contracts/tool-catalog-pages.js';
import { notificationNames, replaceRules, updateRules } from '../contracts/notification-rules.js';
import { createPlayerNotifications, NotificationRuleError } from './playerNotifications.js';
import { createEventStream, EventStreamError } from './eventStream.js';
import { conditionBranches, conditionMet, conditionParameters, validCondition } from '../contracts/game-condition.js';
import { waitForCondition } from './waitForCondition.js';
import { createMonotonicClock } from '../sessions/clock.js';
import { createItemRules } from '../rules/itemRules.js';
import { ItemRulesError } from '../contracts/item-rules.js';
import { blockStatePattern, parseBlockState } from '../contracts/block-work.js';
import { eatingComponentsSchema, eatingCountsMatch, fullAppleConfirmed, isGoldenApple, isSoupFood } from '../contracts/eating.js';
import { fishingRequest, fishingResult, matchesFishing, matchesRod, rodFacts, rodResult } from '../contracts/fishing.js';
import { defaultDefendMs, initialSustain, matchesSustain, sustainMessage } from '../contracts/sustain.js';
import { eatingMessage } from '../contracts/eating-reasons.js';
import { playerSlots,containerSlots,stockList,refillList,validateStock,stockId,stockMessage,matchesStock } from '../contracts/stock.js';
import { arrangementLayoutSchema, arrangementMessage, validateArrangementLayout } from '../contracts/arrangement.js';
import { recipeQueryParameters } from '../contracts/recipe-query.js';
import { crafterSlotsSchema,crafterGridSchema,disabledSlotsSchema,crafterModes,validCrafterMode,crafterRequest,
  validCrafterResult,crafterMessage } from '../contracts/crafter.js';
import { matchesCutResult } from '../contracts/stonecutting.js';
import { craftMaterialsSchema,validCraftMaterials,matchesCraftMaterials } from '../contracts/craft-materials.js';
import { materialsParameters,workstationParameters,workstationSource } from '../contracts/production-rules.js';
import { createAccessedOffers } from './accessedOffers.js';
import { initialMerchant, matchesMerchant, merchantResult, merchantItemSchema, offerRequest, tradeGoal, tradeRequest } from '../contracts/merchant.js';
import { createAccessedWorkstation } from './accessedWorkstation.js';
import { stationMessage,matchesStationAccess } from '../contracts/workstation-settings.js';
import { createAccessedPage } from './accessedPage.js';
import { matchesContents, contentsMessage } from '../contracts/container-contents.js';
import { createDirectRequests, directBudget } from './directRequests.js';
import { treatmentForItem, treatmentRequest, initialTreatment, matchesTreatment, treatmentResult } from '../contracts/treatment.js';
import { initialRest, matchesRest, restResult } from '../contracts/rest.js';
import { buildParameters,buildResult,matchesBuild,structureRequest } from '../contracts/build.js';
import { illuminationParameters,illuminationRequest,illuminationResult,lightingCraftRule,
  matchesIllumination,stationDependencies } from '../contracts/illumination.js';
import { bookParameters,bookResult,matchesBook,validBookInput } from '../contracts/book-writing.js';
import { foodSourceConditions,foodRequest,foodResult,matchesFood,maxFoodBatches,sourcesSchema,validFoodSources } from '../contracts/food-supply.js';
import { gatherLimit, validGather, gatherRequest, gatherResult, matchesGather } from '../contracts/gather.js';
import { pickupResult, matchesPickup } from '../contracts/pickup.js';
import { breedingResult } from '../contracts/breeding.js';
import { isRangedIntent, launcherParameters, launcherConditions, launcherError, rangedRequest, inheritCharge,
  initialRanged, matchesRanged, rangedResult } from '../contracts/ranged.js';
import { meleeRequest, initialMelee, matchesMelee, meleeResult, meleeSpecies, meleeWeapons, unarmed } from '../contracts/combat.js';
import { entityRequest, entityResult, initialEntity, entitySpecies, frameItems, tamingItems, matchesEntity } from '../contracts/entity-care.js';
import { mountKinds, mountResult, matchesMount } from '../contracts/mount.js';
import { defaultDismountTimeoutMs, dismountResult, matchesDismount } from '../contracts/dismount.js';
import { defaultWakeTimeoutMs, matchesWake, wakeResult } from '../contracts/wake.js';
import { chatMessageSchema, chatResult, matchesChat, validChatMessage, defaultChatTimeoutMs } from '../contracts/chat.js';
import { dropMessage, matchesDrop } from '../contracts/drop.js';
import { matchesCropResult } from '../contracts/crops.js';
import { stationObservation } from '../contracts/workstation-observation.js';
import { queryMaterials,workstationRules } from '../rules/productionRules.js';
import { classificationProperties,classificationSlotLimit } from '../contracts/inventory-classification.js';
import { resourceLocation } from '../contracts/resource-location.js';
import { followFields, followSelector, followTarget } from '../contracts/follow.js';
import { fleeFields, fleeSelector, fleeTarget, validFlee } from '../contracts/flee.js';
import { patrolFields, patrolTarget } from '../contracts/patrol.js';
import { walkingParameters, routeMode, atRailStop, atBoatStop, defaultWalkingDistance, isWalkingTarget, walkingHeightTolerance, matchesWalkingPreview } from '../contracts/walking.js';
import { observedRedstoneKind } from '../contracts/redstone-observation.js';
import { entitiesParameters, entityParameters, isEntitiesRequest, entityInRange, entityMatches,
  EntityObservationError, validEntity } from '../contracts/entity-observation.js';
import { buildFields, matchesPlacementRequest } from '../contracts/build-preview.js';
import { lightingFields, matchesLightingRequest } from '../contracts/lighting-preview.js';
import { regionFields, regionCenter, validRegionCenter, matchesRegionRequest } from '../contracts/region.js';
import { resolutionFields, resolutionScope, resolutionSelector } from '../contracts/target-resolution.js';
import { readDanger } from '../perception/danger.js';
import { resolveTarget } from '../perception/resolveTarget.js';
import { blockScanParameters, isBlockScanRequest, BlockScanError, blockScanContains, blockScanMatches } from '../contracts/block-scan.js';
import { redstoneParameters, redstoneConditions, redstoneResultMatches, validateRedstoneParameters } from '../contracts/redstone.js';
import { createActionResult } from '../contracts/action-result.js';
import { ActionQueueError } from '../contracts/player-queue.js';
import { requestAdmission } from '../contracts/request-admission.js';
import { randomUUID, createHash } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { chatParameters, bookSelection, documentParameters, documentSlotRule, matchesDocument, matchesHistory, matchesVisibleText, matchesScreen, screenParameters, signSide, textInputs } from '../contracts/player-content.js';
import { playerCatalog, findPlayerIntent } from '../contracts/player-catalog.js';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { playerFailure, playerOutputSchema } from '../contracts/player-results.js';
import { validateEatingComponents, validatePlayerResult } from './playerResults.js';
import { inventoryHotbarResult, inventoryTransferResult, inventorySwapResult } from './inventoryActions.js';
import { MotionControlError } from './motionActions.js';

/** @typedef {import('../contracts/player-application.js').OwnedPlayerBot} Bot */
/** @typedef {Pick<import('../contracts/eating.js').EatRequest,'item'|'hand'|'count'|'targetFood'|'allowWhenFull'>} EatingGoal */
/** @typedef {import('../contracts/player-application.js').PlayerResult} Result */
/** @typedef {import('../contracts/player-queue.js').PlayerQueueSnapshot} Operation */
/** @typedef {import('../contracts/walking.js').WalkingTarget} WalkingTarget */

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
const restFields={...workstationPosition,radius:{type:'integer',minimum:1,maximum:16},
  fixedPosition:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs};
const stockFields={playerSlots,containerSlots,windowRef:reference,...workstationPosition,
  fixedPosition:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs};
const blockWorkParameters = {
  ...workstationPosition,
  expectedState: { type: 'string', minLength: 1, maxLength: 200, pattern: blockStatePattern },
  face: { type: 'string', minLength: 2, maxLength: 5, enum: ['down','up','north','south','west','east'] },
  timeoutMs: inventoryParameters.timeoutMs
};
const treatmentFields={...blockWorkParameters,item:gearItem,operation:{type:'string',minLength:4,maxLength:9,enum:['till','path','fertilize','insert','light']},
  from:{type:'integer',minimum:9,maximum:45},hand:{type:'string',minLength:3,maxLength:4,enum:['main','off']},fixedPosition:{type:'boolean'}};
const cuttingMaterial={...craftMaterialsSchema,maxProperties:1,propertyNames:{pattern:'^0$'}};
const batchProduction={item:gearItem,recipeId:gearItem,recipeRef:reference,windowRef:reference,
  ...workstationPosition,fixedPosition:{type:'boolean'},
  craftBatches:{type:'integer',minimum:1,maximum:2147483647},minOutputCount:{type:'integer',minimum:1,maximum:2147483647},
  maxExtraOutput:{type:'integer',minimum:0,maximum:2147483647},timeoutMs:inventoryParameters.timeoutMs};
const furnaceParameters = {
  item:gearItem, workstation:{type:'string',minLength:6,maxLength:13,enum:['furnace','blast_furnace','smoker']},
  windowRef:reference, ...workstationPosition, fixedPosition:{type:'boolean'}, itemCount:inventoryQuantity, timeoutMs:inventoryParameters.timeoutMs
};
const pickupFields={...entityParameters.properties,radius:{type:'integer',minimum:1,maximum:16},
  count:{type:'integer',minimum:1,maximum:2147483647},fixedPosition:{type:'boolean'},strictQuantity:{type:'boolean'},
  timeoutMs:inventoryParameters.timeoutMs};
const structureFields=buildParameters(inventoryParameters.timeoutMs);
const writingFields=bookParameters(inventoryParameters.timeoutMs);
// 只有目标移动和持续导航可以显式接替正在运行的持续导航。
const holdingParameters={
  hand:{type:'string',minLength:3,maxLength:4,enum:['main','off']},from:{type:'integer',minimum:9,maximum:45},
  currentHand:{type:'boolean'},durationMs:{type:'integer',minimum:1,maximum:119999},timeoutMs:inventoryParameters.timeoutMs
};
/** @param {keyof typeof entitySpecies} kind */
function entityFields(kind){
  const values=entitySpecies[kind];
  return {...entityParameters.properties,nearest:{type:'string',minLength:3,maxLength:16,enum:values},
    radius:pickupFields.radius,hand:holdingParameters.hand,...(kind==='interact'?{}:{from:holdingParameters.from}),
    currentHand:holdingParameters.currentHand,
    fixedPosition:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs};
}
const meleeFields={...entityParameters.properties,nearest:{type:'string',minLength:3,maxLength:16,enum:meleeSpecies},
  radius:pickupFields.radius,weapon:{type:'string',minLength:3,maxLength:40,enum:[unarmed,...meleeWeapons.flatMap(s=>[s,s.slice(10)])]},
  hand:{const:'main'},from:holdingParameters.from,currentHand:holdingParameters.currentHand,
  fixedPosition:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs};
const fishingFields={...workstationPosition,hand:holdingParameters.hand,from:holdingParameters.from,
  currentHand:holdingParameters.currentHand,timeoutMs:inventoryParameters.timeoutMs};
const fishingLimit={type:'integer',minimum:1,maximum:64};
const navigationOptions={replaceOperationRef:reference,timeoutMs:inventoryParameters.timeoutMs};
const merchantTarget={...entityParameters.properties,nearest:{type:'string',minLength:8,maxLength:16,
  enum:['villager','wandering_trader']},radius:pickupFields.radius};
const exactTerms={...merchantTarget,item:merchantItemSchema,outputCount:inventoryQuantity,
  payment:merchantItemSchema,paymentCount:inventoryQuantity,secondPayment:merchantItemSchema,secondPaymentCount:inventoryQuantity};
const tradeSource=[
  {properties:{offerRef:true,...Object.fromEntries(Object.keys(exactTerms).map(key=>[key,false]))},required:['offerRef']},
  {properties:{offerRef:false,payment:true,item:true},required:['payment','item'],
    dependentRequired:{secondPaymentCount:['secondPayment']},
    dependentSchemas:{entityRef:{properties:{nearest:false,radius:false}}}}
];

const definitions = Object.freeze({
  'build.blueprint':structureFields.blueprint,'build.shelter':structureFields.shelter,'build.fence':structureFields.fence,
  'build.illuminate':illuminationParameters(inventoryParameters.timeoutMs),
  'write_content.edit':writingFields.edit,'write_content.sign':writingFields.sign,
  'query_rules.recipes': recipeQueryParameters,
  'query_rules.materials': materialsParameters,
  'query_rules.workstation': workstationParameters,
  'read_content.document': documentParameters,
  'read_content.chat': chatParameters,
  'read_content.visible_text': {properties:{...workstationPosition,side:signSide,...screenParameters}},
  'observe_world.block': { properties:workstationPosition, required:['x','y','z'] },
  'observe_world.workstation': { properties:workstationPosition, required:['x','y','z'] },
  'observe_world.resolve': {properties:resolutionFields},
  'observe_world.region': {properties:regionFields},
  'observe_world.build_preview': {properties:buildFields},
  'observe_world.lighting_preview': {properties:lightingFields},
  'observe_world.danger': {properties:{}},
  'observe_world.blocks': blockScanParameters,
  'observe_world.entities': entitiesParameters,
  'observe_world.entity': entityParameters,
  'observe_world.redstone': { properties:workstationPosition, required:['x','y','z'] },
  'observe_world.interaction': { properties:{...workstationPosition,face:blockWorkParameters.face}, required:['x','y','z'] },
  'observe_world.route_preview': { properties:{...walkingParameters,mode:routeMode}, required:['x','y','z'] },
  'navigate.follow': {properties:{...followFields,...navigationOptions}},
  'navigate.flee': {properties:{...fleeFields,...navigationOptions}},
  'navigate.patrol': {properties:{...patrolFields,...navigationOptions}},
  'navigate.pearl':{properties:{...walkingParameters,y:{type:'integer',minimum:-2048,maximum:2047},
    from:{type:'integer',minimum:9,maximum:45},hand:{type:'string',minLength:3,maxLength:4,enum:['main','off']},
    minHealth:{type:'integer',minimum:1,maximum:20},...navigationOptions},required:['x','y','z']},
  'navigate.portal': {properties:{...workstationPosition,
    dimension:{type:'string',enum:portalDimensions,minLength:1,maxLength:64},fixedPosition:{type:'boolean'},...navigationOptions}},
  'navigate.reach': { properties:{...walkingParameters,mode:routeMode,launch:{type:'boolean'},...navigationOptions}, required:['x','y','z'] },
  'operate_block.treat': {properties:treatmentFields,required:['x','y','z','operation']},
  'use_item.use': {properties:treatmentFields,required:['x','y','z']},
  'operate_block.sleep': {properties:{...restFields,goal:{type:'string',minLength:3,maxLength:5,enum:['sleep','day']}}},
  'operate_block.spawn_point': {properties:{...restFields,goal:{type:'string',minLength:3,maxLength:6,enum:['set','charge']}}},
  'collect_resources.food':{properties:{...workstationPosition,...pickupFields,item:gearItem,sources:sourcesSchema,
    targetCount:pickupFields.count,targetFood:{type:'integer',minimum:1,maximum:20},likeSlot:{type:'integer',minimum:9,maximum:45},
    hand:treatmentFields.hand,maxBatches:{type:'integer',minimum:1,maximum:maxFoodBatches}},required:['item']},
  'collect_resources.gather':{properties:{...workstationPosition,item:gearItem,blocks:blockScanParameters.properties.names,
    radius:blockScanParameters.properties.radius,count:pickupFields.count,targetCount:pickupFields.count,
    maxBlocks:{type:'integer',minimum:1,maximum:gatherLimit},likeSlot:{type:'integer',minimum:9,maximum:45},
    tool:gearItem,toolSlot:{type:'integer',minimum:9,maximum:45},fixedPosition:{type:'boolean'},
    strictQuantity:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs},required:['item','blocks']},
  'collect_resources.items':{properties:{...pickupFields,item:gearItem,likeSlot:{type:'integer',minimum:9,maximum:45},
    unit:{type:'string',minLength:5,maxLength:6,enum:['items','stacks']}}},
  'collect_resources.experience':{properties:{...pickupFields,unit:{type:'string',minLength:4,maxLength:6,enum:['orbs','points','levels']}}},
  'interact_entity.interact':{properties:{...entityFields('interact'),operation:{type:'string',
    minLength:3,maxLength:5,enum:['sit','stand']}},required:['operation']},
  'interact_entity.tame':{properties:{...entityFields('tame'),item:{...gearItem,enum:tamingItems.flatMap(id=>[id,id.slice(10)])}}},
  'interact_entity.breed':{properties:{...entityFields('breed'),mateRef:entityParameters.properties.entityRef}},
  'combat.load':launcherParameters.load,'combat.charge':launcherParameters.charge,
  'combat.release':launcherParameters.release,'combat.projectile':launcherParameters.projectile,
  'combat.attack':{properties:meleeFields},
  'combat.fight':{properties:{...meleeFields,count:{type:'integer',minimum:1,maximum:64},targetDamage:{type:'integer',minimum:1,maximum:2048}}},
  'interact_entity.care':{properties:entityFields('care')},
  'interact_entity.equipment':{properties:entityFields('equipment')},
  'interact_entity.display':{properties:{...entityFields('display'),item:{...gearItem,
    enum:frameItems.flatMap(key=>[key,'minecraft:'+key])}},required:['item']},
  'interact_entity.mount': {properties:{...entityParameters.properties,nearest:{type:'string',minLength:4,maxLength:14,enum:mountKinds},
    radius:{type:'integer',minimum:1,maximum:16},fixedPosition:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs}},
  'interact_entity.dismount': {properties:{timeoutMs:inventoryParameters.timeoutMs}},
  'operate_block.wake': {properties:{timeoutMs:inventoryParameters.timeoutMs}},
  'operate_block.redstone': { properties:{...workstationPosition,...redstoneParameters,timeoutMs:inventoryParameters.timeoutMs},
    required:['x','y','z','operation'] },
  'query_rules.items': { properties: { query: { type: 'string', minLength: 0, maxLength: 100 },
    limit: { type: 'integer', minimum: 1, maximum: 100 }, cursor: reference } },
  'query_rules.item': { properties: { item: { ...reference, pattern: '^(?:[a-z0-9_.-]*:)?[a-z0-9/._-]*$' } }, required: ['item'] },
  'get_game_context.capabilities': { properties: {} },
  'get_game_context.roles': { properties: {} },
  'get_game_context.notifications': { properties: {} },
  'set_notification_rules.update': updateRules,
  'set_notification_rules.replace': replaceRules,
  'get_game_context.connection': { properties: {} },
  'get_game_context.player': { properties: {} },
  'get_game_context.world': { properties: {} },
  'get_game_context.survival': { properties: {} },
  'get_game_context.death': { properties: {} },
  'inspect_inventory.inventory': { properties: {} },
  'inspect_inventory.classify': {properties:classificationProperties},
  'inspect_inventory.equipment': { properties: {} },
  'inspect_inventory.item': { properties: { slot: { type: 'integer', minimum: 0, maximum: 45 } }, required: ['slot'] },
  'trade.execute':{properties:{offerRef:entityParameters.properties.entityRef,...exactTerms,
    tradeExecutions:{type:'integer',minimum:1,maximum:64},maxInputCount:{type:'integer',minimum:1,maximum:8192},
    fixedPosition:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs}},
  'access_object.offers': {properties:{...merchantTarget,fixedPosition:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs}},
  'access_object.workstation': {properties:{...workstationPosition,fixedPosition:{type:'boolean'},
    workstation:{type:'string',enum:['beacon','crafter'],minLength:6,maxLength:7},timeoutMs:inventoryParameters.timeoutMs},required:['x','y','z']},
  'access_object.content': {properties:{...workstationPosition,...bookSelection,fixedPosition:{type:'boolean'},
    timeoutMs:inventoryParameters.timeoutMs},required:['x','y','z','slot']},
  'access_object.container': { properties:{...workstationPosition,fixedPosition:{type:'boolean'},
    timeoutMs:inventoryParameters.timeoutMs},required:['x','y','z'] },
  'access_object.open': { properties:{...workstationPosition,fixedPosition:{type:'boolean'},leaseMs:inventoryParameters.timeoutMs,
    timeoutMs:inventoryParameters.timeoutMs},required:['x','y','z'] },
  'access_object.close': { properties: { windowRef: reference } },
  'operate_workstation.craft': {properties:{...batchProduction,materials:craftMaterialsSchema},required:['item']},
  'operate_workstation.configure':{properties:{...workstationPosition,workstation:{type:'string',enum:['crafter'],minLength:7,maxLength:7},
    slots:crafterSlotsSchema,grid:crafterGridSchema,disabledSlots:disabledSlotsSchema,
    fixedPosition:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs},required:['x','y','z']},
  'operate_workstation.process': {properties:{...batchProduction,materials:cuttingMaterial,
    workstation:{type:'string',minLength:11,maxLength:11,enum:['stonecutter']}},required:['item']},
  'operate_workstation.smelt': {properties:{...furnaceParameters,input:gearItem,fuel:gearItem,fuelCount:inventoryQuantity,recipeId:gearItem,
    stage:{type:'string',minLength:4,maxLength:12,enum:['load','start','until_output']}},required:['item']},
  'operate_workstation.collect': {properties:{...furnaceParameters,amountMode:{type:'string',minLength:3,maxLength:3,const:'all'}},required:['item']},
  'operate_block.interact': { properties:{...workstationPosition,fixedPosition:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs},required:['x','y','z'] },
  'operate_block.dig': { properties:blockWorkParameters, required:['x','y','z'] },
  'operate_block.harvest': { properties:blockWorkParameters, required:['x','y','z'] },
  'operate_block.plant': { properties:{...blockWorkParameters,item:gearItem,face:{type:'string',minLength:2,maxLength:2,enum:['up']},
    desiredState:blockWorkParameters.expectedState}, required:['x','y','z','item'] },
  'operate_block.place': { properties:{...blockWorkParameters,item:gearItem,desiredState:blockWorkParameters.expectedState}, required:['x','y','z','item'] },
  'use_item.sustain': {properties:{...holdingParameters,
    item:{type:'string',minLength:6,maxLength:18,enum:['spyglass','minecraft:spyglass','shield','minecraft:shield']}
  },required:['item']},
  'use_item.defend': {properties:holdingParameters},
  'use_item.cast':{properties:fishingFields},
  'use_item.reel':{properties:{hand:holdingParameters.hand,timeoutMs:inventoryParameters.timeoutMs}},
  'collect_resources.fish':{properties:{...fishingFields,item:gearItem,count:fishingLimit,maxCasts:fishingLimit}},
  'use_item.eat': { properties:{
    item:gearItem, components:eatingComponentsSchema, from:{type:'integer',minimum:9,maximum:45},
    hand:{type:'string',minLength:3,maxLength:4,enum:['main','off']},
    count:inventoryQuantity, targetFood:{type:'integer',minimum:1,maximum:20},allowWhenFull:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs
  } },
  'inspect_inventory.window': { properties: { offset: { type: 'integer', minimum: 0, maximum: 32766 }, limit: { type: 'integer', minimum: 1, maximum: 45 } } },
  'manage_inventory.equip': { properties:{equipmentSlot:gearName,item:gearItem,from:storageIndex,timeoutMs:inventoryParameters.timeoutMs} },
  'manage_inventory.unequip': { properties:{equipmentSlot:gearName,item:gearItem,to:storageIndex,timeoutMs:inventoryParameters.timeoutMs},required:['equipmentSlot'] },
  'manage_inventory.drop': {properties:{from:storageIndex,item:gearItem,count:inventoryQuantity,
    amountMode:{type:'string',const:'all'},timeoutMs:inventoryParameters.timeoutMs},required:['from','item']},
  'manage_inventory.hotbar': { properties: { hotbarIndex: { type: 'integer', minimum: 0, maximum: 8 }, timeoutMs: inventoryParameters.timeoutMs }, required: ['hotbarIndex'] },
  'manage_inventory.transfer': { properties: { ...inventoryParameters, count: inventoryQuantity }, required: ['from', 'to'] },
  'manage_inventory.split': { properties: { ...inventoryParameters, count: inventoryQuantity }, required: ['from', 'to', 'count'] },
  'manage_inventory.swap': { properties: inventoryParameters, required: ['from', 'to'] },
  'manage_inventory.organize': {properties:{stock:stockList,...stockFields},required:['stock']},
  'manage_inventory.restock': {properties:{stock:refillList,...stockFields},required:['stock']},
  'manage_inventory.arrange': { properties: { layout: arrangementLayoutSchema, windowRef: reference, ...workstationPosition,
    fixedPosition:{type:'boolean'},timeoutMs: inventoryParameters.timeoutMs }, required: ['layout'] },
  'inspect_operations.list': { properties: { limit: { type: 'integer', minimum: 1, maximum: 100 },
    includeFinished: { type: 'boolean' }, cursor: reference } },
  'inspect_operations.status': { properties: { operationRef: reference, acknowledgeTerminal: { type: 'boolean' } }, required: ['operationRef'] },
  'control_session.connect': { properties: {} },
  'control_session.disconnect': { properties: {} },
  'control_session.respawn': { properties: {} },
  'control_operations.cancel': { properties: { operationRef: reference }, required: ['operationRef'] },
  'control_operations.stop_behavior': {properties:{operationRef:reference}},
  'control_operations.interrupt': { properties: { operationRef: reference } },
  'control_operations.release_item': { properties: { operationRef: reference, hand:{type:'string',minLength:3,maxLength:4,enum:['main','off']} } },
  'control_operations.clear_pending': { properties: {} },
  'control_operations.stop_motion': { properties: {} },
  'send_chat.send': {properties:{message:chatMessageSchema,channel:{type:'string',minLength:6,maxLength:6,enum:['public']},
    confirmEcho:{type:'boolean'},timeoutMs:inventoryParameters.timeoutMs},required:['message']},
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
  'wait_for.condition': conditionParameters,
  'wait_for.duration': {
    properties: { durationMs: { type: 'integer', minimum: 1, maximum: 119999 }, timeoutMs: { type: 'integer', minimum: 2, maximum: 120000 } },
    required: ['durationMs']
  }
});
const sessionIndependent = new Set([
  'query_rules.items', 'query_rules.item', 'query_rules.workstation',
  'get_game_context.capabilities', 'get_game_context.roles', 'get_game_context.connection',
  'get_game_context.notifications','set_notification_rules.update','set_notification_rules.replace',
  'control_session.connect', 'control_session.disconnect',
  'inspect_operations.list', 'inspect_operations.status',
  'control_operations.cancel', 'control_operations.interrupt', 'control_operations.stop_behavior', 'control_operations.clear_pending', 'control_operations.stop_motion', 'control_operations.release_item'
]);

/** @param {string} key @param {Record<string,any>} args */
function navigationBehavior(key,args){
  if(key==='navigate.follow')return {kind:/** @type {const} */('follow'),goal:followTarget(args)};
  if(key==='navigate.flee')return {kind:/** @type {const} */('flee'),goal:fleeTarget(args)};
  if(key==='navigate.patrol')return {kind:/** @type {const} */('patrol'),goal:patrolTarget(args)};
  return undefined;
}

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
    ...(name==='operate_block'&&intent==='redstone'?{allOf:redstoneConditions}:{}),
    ...(name==='operate_block'&&(intent==='sleep'||intent==='spawn_point')?{dependentRequired:regionCenter,
      not:{properties:{x:true,radius:true},required:['x','radius']}}:{}),
    ...(name==='read_content'&&intent==='document'?documentSlotRule:{}),
    ...(name==='query_rules'&&intent==='workstation'?workstationSource:{}),
    ...(name==='trade'&&intent==='execute'?{oneOf:tradeSource}:{}),
    ...(name==='combat'&&isRangedIntent(intent)?launcherConditions(intent):{}),
    ...(name==='combat'&&(intent==='attack'||intent==='fight')?{
      oneOf:[{properties:{entityRef:true},required:['entityRef']},{properties:{nearest:true},required:['nearest']}],
      dependentSchemas:{from:{properties:{currentHand:{const:false},weapon:{not:{const:unarmed}}}},
        ...(intent==='fight'?{count:{properties:{targetDamage:false}}}:{})}
    }:{}),
    ...(name==='read_content'&&intent==='visible_text'?textInputs:{}),
    ...(name==='observe_world'&&intent==='region'?{dependentRequired:regionCenter}:{}),
    ...(name==='build'&&intent==='illuminate'?{dependentRequired:{...regionCenter,...stationDependencies},...lightingCraftRule}:{}),
    ...(name==='observe_world'&&intent==='resolve'?{oneOf:resolutionSelector}:{}),
    ...(name==='interact_entity'&&intent==='breed'?{dependentRequired:{entityRef:['mateRef'],mateRef:['entityRef']}}:{}),
    ...(name==='interact_entity'&&intent==='tame'?{allOf:[
      {if:{properties:{nearest:{const:'wolf'}},required:['nearest']},then:{properties:{item:{enum:['bone','minecraft:bone']}}}},
      {if:{properties:{nearest:{const:'parrot'}},required:['nearest']},then:{properties:{item:{enum:['wheat_seeds','minecraft:wheat_seeds']}}}}
    ]}:{}),
    ...(name==='interact_entity'&&Object.hasOwn(entitySpecies,intent)&&intent!=='interact'?
      {not:{properties:{currentHand:{const:true},from:true},required:['currentHand','from']}}:{}),
    ...(name==='access_object'&&intent==='offers'||name==='interact_entity'&&(intent==='mount'||Object.hasOwn(entitySpecies,intent))?{dependentSchemas:{entityRef:{properties:{nearest:false,radius:false}}}}:{}),
    ...(name==='navigate'&&intent==='reach'?{dependentSchemas:{launch:{properties:{mode:{const:'rail'}},required:['mode']}}}:{}),
    ...(name==='navigate'&&intent==='portal'?{dependentRequired:regionCenter}:{}),
    ...(name==='navigate'&&intent==='follow'?{oneOf:followSelector}:{}),
    ...(name==='navigate'&&intent==='flee'?{oneOf:fleeSelector}:{}),
    ...(name==='navigate'&&intent==='patrol'?{dependentRequired:{
      centerX:['centerY','centerZ'],centerY:['centerX','centerZ'],centerZ:['centerX','centerY']}}:{}),
    ...(name==='wait_for'&&intent==='condition'?{oneOf:conditionBranches}:{}),
    ...(name==='query_rules'&&intent==='materials'?{dependentRequired:{maxExtraOutput:['minOutputCount']}}:{}),
    ...(name==='operate_workstation'&&detail?{dependentRequired:{x:['y','z'],y:['x','z'],z:['x','y'],
      ...(intent==='craft'||intent==='process'?{maxExtraOutput:['minOutputCount']}:{})}}:{}),
    ...(name==='operate_workstation'&&intent==='configure'?{oneOf:crafterModes}:{}),
    ...(name==='operate_workstation'&&intent==='collect'?{not:{properties:{itemCount:true,amountMode:true},required:['itemCount','amountMode']}}:{}),
    ...(name==='use_item'&&intent==='use'?{anyOf:[{properties:{operation:true},required:['operation']},{properties:{item:true},required:['item']}]}:{}),
    ...(name==='collect_resources'&&intent==='food'?{dependentRequired:{...regionCenter,hand:['targetFood']},allOf:foodSourceConditions}:{}),
    ...(name==='collect_resources'&&intent==='gather'?{dependentRequired:regionCenter,
      not:{properties:{count:true,targetCount:true},required:['count','targetCount']}}:{}),
    ...(name==='use_item'&&intent==='cast'||name==='collect_resources'&&intent==='fish'?{dependentRequired:regionCenter}:{}),
    ...(name==='use_item'&&['sustain','defend','cast'].includes(intent)||name==='collect_resources'&&intent==='fish'?{not:{properties:{currentHand:{const:true},from:true},required:['currentHand','from']}}:{}),
    ...(name==='use_item'&&intent==='eat'?{
      not:{properties:{count:true,targetFood:true},required:['count','targetFood']},
      if:{properties:{allowWhenFull:{const:true}},required:['allowWhenFull']},
      then:{properties:{item:{enum:['golden_apple','minecraft:golden_apple','enchanted_golden_apple','minecraft:enchanted_golden_apple']},
        count:{const:1},targetFood:false},required:['item']}
    }:{}),
    ...(name==='manage_inventory'&&intent==='drop'?{oneOf:[
      {properties:{amountMode:true},required:['amountMode']},{properties:{count:true},required:['count']}
    ]}:{}),
    ...(name==='manage_inventory'&&(intent==='organize'||intent==='restock')?{
      dependentRequired:{x:['y','z'],y:['x'],z:['x'],fixedPosition:['x']},
      oneOf:[{properties:{windowRef:true},required:['windowRef']},{properties:{x:true},required:['x']}]}:{}),
    ...(name==='manage_inventory'&&intent==='arrange'?{
      dependentRequired:{x:['y','z'],y:['x','z'],z:['x','y'],fixedPosition:['x','y','z']},
      not:{properties:{x:true,windowRef:true},required:['x','windowRef']}}:{}),
    ...(name==='manage_inventory'&&intent==='equip'?{anyOf:[
      {properties:{item:true},required:['item']},{properties:{from:true},required:['from']}
    ]}:{})
  };
}
/** 单个字符类重复的规则可用量词表达码点数，名称前缀可选时仍单独限制总长。
 * @param {{type:string,minLength:number,maxLength:number,pattern:string}} field */
function boundedText(field){
  const {type,pattern,minLength,maxLength}=field;
  if(!pattern.startsWith('^[')||!pattern.includes(']+$'))return {type,pattern,maxLength};
  return {type,pattern:pattern.replace(']+$',']{'+minLength+','+maxLength+'}$')};
}

/** @param {typeof playerCatalog.tools[number]} tool */
function toolInputSchema(tool){
  const controls=tool.name==='control_operations',world=tool.name==='observe_world',rules=tool.name==='query_rules';
  const terrain=tool.name==='operate_block',inventory=tool.name==='manage_inventory';
  const sharedInventory={roleRef:reference,timeoutMs:inventoryParameters.timeoutMs,item:gearItem,count:inventoryQuantity,
    windowRef:reference,...workstationPosition};
  const shortRadius={enum:Array.from({length:blockScanParameters.properties.radius.maximum+1},(_,i)=>i)};
  const selector=resolutionSelector.map(({properties,required},index)=>({
    properties:{...properties,...Object.fromEntries(required.map(k=>[k,{}])),radius:index?{$ref:'#u'}:shortRadius},required
  }));
  const oneOf=tool.intents.map(entry=>{
    const branch=branchSchema(tool.name,entry.intent);
    const description=definition(tool.name,entry.intent)?'可调用':'尚未实现：UNSUPPORTED_CAPABILITY';
    if(inventory){
      /** @type {Record<string,any>} */const properties={...branch.properties};
      for(const [key,rule] of Object.entries(sharedInventory)){
        if(properties[key]===rule)properties[key]={type:rule.type};
      }
      return {...branch,properties,description};
    }
    if(!controls&&!world&&!rules&&!terrain)return {...branch,description};
    // 所有分支都要求 intent。公共引用只在外层定义范围，分支仍封闭各自允许的字段。
    /** @type {Record<string,any>} */
    const properties={...branch.properties,roleRef:true};
    if(terrain){
      // 分支保留可用字段、必填项及各自的条件，公开范围只在工具层声明一次。
      for(const key of ['x','y','z','timeoutMs'])if(key in properties)properties[key]={type:'integer'};
      for(const key of ['item','expectedState','desiredState'])if(key in properties)properties[key]=true;
      if('face' in properties)properties.face=entry.intent==='plant'?{const:'up'}:true;
    }
    if(controls){properties.roleRef={};if('operationRef' in properties)properties.operationRef={};}
    if(controls&&properties.hand?.enum)properties.hand={enum:properties.hand.enum};
    if(rules){
      if('cursor' in properties)properties.cursor=true;
      if('workstation' in properties)properties.workstation={enum:properties.workstation.enum};
    }
    if(world){
      // 方块坐标共用整格边界，路线预览则允许非整数目标。
      properties.roleRef={};
      for(const key of ['cursor','limit','name','species'])if(key in properties)properties[key]={};
      if(properties.x===workstationPosition.x||properties.x===blockScanParameters.properties.x)
        for(const axis of ['x','y','z'])properties[axis]={};
      if(entry.intent==='resolve'){
        properties.radius={};
        properties.block={...boundedText(properties.block),$dynamicAnchor:'b'};
      }
      if(entry.intent==='entity')properties.entityRef={$ref:'#c'};
      if(entry.intent==='entities')properties.radius={...properties.radius,$dynamicAnchor:'u'};
      if(entry.intent==='blocks'){
        properties.radius=properties.verticalRadius=shortRadius;
        properties.names={...properties.names,items:{$ref:'#b'}};
        properties.keyword=boundedText(properties.keyword);
      }
      if(entry.intent==='route_preview'){
        properties.x={...properties.x,$dynamicAnchor:'x'};
        properties.z={$ref:'#x'};
      }
      if('shape' in properties)properties.shape={};
      for(const key of ['category','face','mode','faceFilter'])if(properties[key]?.enum)properties[key]={enum:properties[key].enum};
    }
    const required=branch.required.filter(key=>key!=='intent');
    return {properties,additionalProperties:false,...(required.length?{required}:{}),description,
      ...(world&&entry.intent==='blocks'?{dependentSchemas:{names:{properties:{keyword:false}}}}:{}),
      ...(world&&entry.intent==='resolve'?{oneOf:selector}:{}),
      ...(rules&&entry.intent==='workstation'?workstationSource:{}),
      ...(terrain&&entry.intent==='redstone'?{allOf:redstoneConditions}:{}),
      ...(terrain&&branch.not?{not:branch.not}:{}),
      ...(branch.dependentRequired?{dependentRequired:branch.dependentRequired}:{})};
  });
  const schema={type:'object',oneOf};
  if(terrain)return {...schema,required:['intent'],properties:{intent:true,roleRef:reference,...blockWorkParameters,
    item:gearItem,desiredState:blockWorkParameters.expectedState}};
  if(inventory)return {...schema,properties:sharedInventory};
  if(controls)return {...schema,required:['intent'],properties:{intent:{}},patternProperties:{'Ref$':reference}};
  if(rules)return {...schema,required:['intent'],properties:{intent:true,roleRef:reference,cursor:reference}};
  // 球形或未指定形状与显式垂直半径恰好满足一项。路线预览单独使用可带小数的坐标。
  if(world)return {...schema,required:['intent'],properties:{intent:true,roleRef:reference,
    cursor:{...blockScanParameters.properties.cursor,$dynamicAnchor:'c'},limit:blockScanParameters.properties.limit,
    shape:{enum:blockScanParameters.properties.shape.enum},species:boundedText(entitiesParameters.properties.species),
    name:boundedText(entitiesParameters.properties.name)},
    if:{properties:{intent:{const:'route_preview'}}},else:{properties:{x:{...workstationPosition.x,$dynamicAnchor:'s'},
      y:workstationPosition.y,z:{$ref:'#s'}},oneOf:[
      {properties:{shape:{const:'sphere'}}},{properties:{verticalRadius:{}},required:['verticalRadius']} ]}};
  return schema;
}
/** 对外发布的目录只在首次读取时构造。处理单个角色的请求无需生成其他工具的发布 Schema。 */
function buildToolSpecs(){
  return Object.freeze(playerCatalog.tools.map(tool=>snapshotBoundedJson({
    name:tool.name,description:tool.summary,
    inputSchema:toolInputSchema(tool),
    annotations:{readOnlyHint:tool.name!=='inspect_operations'&&tool.intents.every(entry=>entry.execution==='directRead'),openWorldHint:true},
    outputSchema:playerOutputSchema(tool.name),_meta:{'craftbody/toolContractVersion':playerCatalog.contractVersion}
  })));
}
/** @type {ReturnType<typeof buildToolSpecs>|undefined} */let specs;
/** @param {{maxBytes?:number}} [options] */
export function getPlayerToolSpecs({maxBytes}={}){
  const full=specs??=buildToolSpecs();
  return maxBytes===undefined?full:catalogForPage(full,maxBytes);
}

/** 嵌套参数的字段顺序不改变请求身份。 @param {any} value @returns {any} */
function orderedFields(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(orderedFields));
  if (value === null || typeof value !== 'object') return value;
  return Object.freeze(Object.fromEntries(Object.keys(value).sort().map(key => [key, orderedFields(value[key])])));
}

/** @param {unknown} input @param {string} name @returns {Record<string,any>} */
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
    if (!Object.hasOwn(schema.properties, key)) throw new PlayerToolError('invalidParameters', '参数包含本意图不接受的字段。');
    if(rule===blockScanParameters.properties.names||rule===replaceRules.properties.names||rule===updateRules.properties.names)continue;
    if(rule===sourcesSchema||rule===structureFields.blueprint.properties.blocks||rule===structureFields.blueprint.properties.protect)continue;
    if(rule===stockList||rule===refillList||rule===playerSlots||rule===containerSlots)continue;
    if(rule===fleeFields.entityRefs)continue;
    if(rule===crafterSlotsSchema||rule===crafterGridSchema||rule===disabledSlotsSchema)continue;
    if(rule===cuttingMaterial){
      if(!validCraftMaterials(v)||Object.keys(v).some(key=>key!=='0'))
        throw new PlayerToolError('invalidParameters','切石机只接受原料下标 0，可指定物品或样本槽 9 至 44。');
      continue;
    }
    if(rule===craftMaterialsSchema){
      if(!validCraftMaterials(v))throw new PlayerToolError('invalidParameters','请按配方中的原料下标 0 至 8 指定物品或样本槽 9 至 44。');
      continue;
    }
    if (rule === arrangementLayoutSchema) {
      if (!validateArrangementLayout(v)) throw new PlayerToolError('invalidParameters','请指定 1 至 90 个不重复的目标槽，空槽数量填 0，非空槽需填写物品及数量，样本槽须位于目标范围内。');
      continue;
    }
    if (rule === eatingComponentsSchema) {
      if (!validateEatingComponents(v)) throw new PlayerToolError('invalidParameters','请按组件的完整资源名和有效值指定食物条件。');
      continue;
    }
    const valid = rule.const !== undefined ? v === rule.const :
      rule.type === 'boolean' ? typeof v === 'boolean' :
      rule.type === 'number' ? typeof v === 'number' && Number.isFinite(v) && (rule.minimum === undefined || v >= rule.minimum) && (rule.maximum === undefined || v <= rule.maximum) :
      rule.type === 'string' ? typeof v === 'string' && [...v].length >= rule.minLength && [...v].length <= rule.maxLength && (rule.pattern === undefined || new RegExp(rule.pattern, 'u').test(v)) && (rule.enum === undefined || rule.enum.includes(v)) :
      rule.type === 'integer' && Number.isInteger(v) && v >= rule.minimum && v <= rule.maximum;
    if (!valid) throw new PlayerToolError('invalidParameters', rule.type === 'integer' ?
      '参数' + key + '必须是' + rule.minimum + '至' + rule.maximum + '的整数。' :
      rule.type === 'number' ? '参数' + key + '必须是' + rule.minimum + '至' + rule.maximum + '的有限数值。' :
      rule.type === 'boolean' ? '参数' + key + '必须是布尔值。' :
      key==='item'&&name==='use_item'&&args.intent==='sustain'?'持续使用支持普通望远镜 spyglass 和盾牌 shield。':
      key==='hand'&&name==='combat'?'此武器操作只能使用主手 main。':
      key==='weapon'&&name==='combat'&&isRangedIntent(args.intent)?'请选择本次操作支持的普通弓、弩或三叉戟。':
      key==='ammunition'&&name==='combat'?'请选择普通箭 arrow。':
      key==='nearest'&&name==='combat'?'请选择一种允许的目标生物，例如 zombie。':
      key==='weapon'&&name==='combat'?'请选择普通剑、斧或空手 empty_hand。':
      key === 'hand' ? '手部请选择主手 main 或副手 off。' :
      '参数' + key + '必须是' + rule.minLength + '至' + rule.maxLength + '个字符的字符串。');
  }
  const missing = schema.required.find(key => !Object.hasOwn(args, key));
  if (missing) throw new PlayerToolError('invalidParameters', '参数缺少必要字段：' + missing + '。');
  const fullKey = name + '.' + args.intent;
  if(fullKey==='build.illuminate'&&!illuminationRequest(args))
    throw new PlayerToolError('invalidParameters','请核对照明范围和保护格。中心和工作台坐标需各自填写完整，指定工作台或制作批数时需允许制作。');
  if(name==='build'&&args.intent!=='illuminate'&&!structureRequest(args))
    throw new PlayerToolError('invalidParameters','请检查蓝图的相对位置、方块状态、模板尺寸和保护格。普通蓝图支持完整方块和干燥的下半砖，围栏使用木栅栏。');
  if(name==='write_content'&&!validBookInput(args))
    throw new PlayerToolError('invalidParameters','书页最多 1024 个 UTF-16 码元，标题为 1 至 32 个，标题首尾不留空白。请使用普通文本。');
  if(fullKey==='collect_resources.food'&&!validFoodSources(args))
    throw new PlayerToolError('invalidParameters','请选择一个数量或饥饿目标，并核对食物来源。掉落物和工作台参数需要允许相应来源，制作仅支持面包。');
  if(fullKey==='collect_resources.gather'&&!validGather(args))
    throw new PlayerToolError('invalidParameters','请列出不重复的允许方块，区域中心需给出完整坐标，净增量和最终库存只能指定一个。');
  if(fullKey==='send_chat.send'&&!validChatMessage(args.message))
    throw new PlayerToolError('invalidParameters','请输入 1 至 256 个 UTF-16 码元的普通聊天消息。');
  if(name==='set_notification_rules'){
    const names=notificationNames(args.names,args.intent==='update');
    if(!names)throw new PlayerToolError('invalidParameters','请列出不重复的 1.21.1 名称。每类最多 64 项，增减时至少指定一项。');
    return Object.freeze({...args,names});
  }
  if(fullKey==='read_content.visible_text'){
    const branches=textInputs.oneOf;
    if(!branches.some(branch=>{
      const allowed=/** @type {Record<string,any>} */(branch.properties);
      return branch.required.every(k=>Object.hasOwn(args,k))&&Object.keys(args).every(k=>allowed[k]!==false)&&
        (!allowed.screen||allowed.screen.const===args.screen||allowed.screen.enum?.includes(args.screen));
    }))throw new PlayerToolError('invalidParameters','请填写完整告示牌坐标，或只指定所选界面的查询条件。');
  }
  if(fullKey==='query_rules.workstation'&&((args.workstation===undefined)===(args.operationRef===undefined)||
    args.cursor!==undefined&&args.operationRef===undefined))
    throw new PlayerToolError('invalidParameters','请选择一种工作站规则，或指定已取得设置的访问操作。');
  if(fullKey==='read_content.document'){
    if(args.operationRef!==undefined){
      if(args.windowRef!==undefined||args.slot!==undefined||args.page!==undefined)
        throw new PlayerToolError('invalidParameters','按访问操作读取时只指定操作引用和角色。');
    }else if(args.slot===undefined||args.windowRef===undefined&&args.slot>45)
      throw new PlayerToolError('invalidParameters','请指定书籍槽号。背包槽号为 0 至 45，窗口槽位需提供当前窗口引用。');
  }
  if(fullKey==='wait_for.condition'&&!validCondition(args))
    throw new PlayerToolError('invalidParameters','请按条件指定关联的游戏对象和目标值，移除其他条件的参数。');
  if(fullKey==='observe_world.region'&&!validRegionCenter(args))
    throw new PlayerToolError('invalidParameters','请完整填写区域中心坐标，或全部留空使用角色脚位。');
  if(fullKey==='observe_world.resolve'&&!resolutionScope(args))
    throw new PlayerToolError('invalidParameters','请填写种类 ID，或一起填写方块 ID 和三个坐标。实体半径为 1 至 32 格，方块半径为 0 至 4 格。');
  if (fullKey==='observe_world.blocks') {
    const {intent,roleRef,...input}=args;
    if(!isBlockScanRequest(input))throw new PlayerToolError('invalidParameters',
      '请按形状指定观察半径，名称列表与关键词只能选填一项，方块 ID 不能重复。');
  }
  if (fullKey==='observe_world.entities') {
    const {intent,roleRef,...input}=args;
    if(!isEntitiesRequest(input))throw new PlayerToolError('invalidParameters',
      '请填写观察半径。长方体和圆柱体须指定垂直半径，球体只需一个半径。');
  }
  if(fullKey==='navigate.flee'&&!validFlee(args))
    throw new PlayerToolError('invalidParameters','请填 1 至 16 个不重复的实体引用或一种实体 ID。选取范围须覆盖逃离距离。');
  if(fullKey==='navigate.patrol'){
    const coordinates=['centerX','centerY','centerZ'].filter(k=>Object.hasOwn(args,k)).length;
    if(coordinates&&(coordinates!==3||!Number.isInteger(args.centerY*2)))
      throw new PlayerToolError('invalidParameters','请完整填写巡逻中心坐标，高度以半格为单位。也可以省略整个中心。');
  }
  if(fullKey==='navigate.portal'&&!validRegionCenter(args))
    throw new PlayerToolError('invalidParameters','请同时指定传送门底格的 x、y、z，或全部留空。');
  if(fullKey==='navigate.follow'){
    if((args.entityRef===undefined)===(args.nearest===undefined)||args.name!==undefined&&args.nearest===undefined)
      throw new PlayerToolError('invalidParameters','请指定实体引用或明确选择最近的一种实体。');
    const target=followTarget(args);
    if(target.range<target.distance||target.holdMs!==undefined&&args.timeoutMs!==undefined&&target.holdMs>=args.timeoutMs)
      throw new PlayerToolError('invalidParameters','跟随范围须覆盖保持距离，保持时间须短于本次期限。');
  }
  if(fullKey==='navigate.reach'&&args.launch!==undefined&&args.mode!=='rail')
    throw new PlayerToolError('invalidParameters','发车按钮只适用于矿车轨道。');
  if ((fullKey==='navigate.reach'||fullKey==='observe_world.route_preview')&&!isWalkingTarget(walkingGoal(args))) {
    throw new PlayerToolError('invalidParameters','请指定目标脚位，高度 y 以半格为单位。');
  }
  if(name==='combat'&&isRangedIntent(args.intent)){
    const error=launcherError(args);
    if(error)throw new PlayerToolError('invalidParameters',error);
    return Object.freeze({...args,...(args.weapon?{weapon:rangedRequest(args).weapon}:{}),
      ...(args.ammunition?{ammunition:'minecraft:arrow'}:{})});
  }
  if(fullKey==='combat.attack'||fullKey==='combat.fight'){
    if((args.entityRef===undefined)===(args.nearest===undefined))
      throw new PlayerToolError('invalidParameters','请指定一个可见实体，或明确选择最近的一种生物。');
    if(args.from!==undefined&&(args.currentHand||args.weapon===unarmed))
      throw new PlayerToolError('invalidParameters','空手或只用当前手持时不能另选武器来源。');
    if(args.count!==undefined&&args.targetDamage!==undefined)
      throw new PlayerToolError('invalidParameters','请选择攻击次数或目标生命损失。省略两者时以击败原目标为止。');
    if(args.weapon!==undefined)return Object.freeze({...args,weapon:meleeRequest(args).weapon});
  }
  if(name==='interact_entity'&&Object.hasOwn(entitySpecies,args.intent)){
    if(args.entityRef!==undefined&&(args.nearest!==undefined||args.radius!==undefined))
      throw new PlayerToolError('invalidParameters','请指定一个可见实体，或按类型和半径选取最近目标。');
    if(args.currentHand&&args.from!==undefined)throw new PlayerToolError('invalidParameters','只用当前手持时不能另选来源槽。');
    if(args.intent==='breed'&&((args.entityRef===undefined)!==(args.mateRef===undefined)||
      args.entityRef!==undefined&&args.entityRef===args.mateRef))
      throw new PlayerToolError('invalidParameters','请提供两个不同亲本的引用，或省略引用自动选择一对。');
    if(args.intent==='tame'){
      const item=args.item?(args.item.includes(':')?args.item:'minecraft:'+args.item):
        args.nearest==='wolf'?tamingItems[0]:args.nearest==='parrot'?tamingItems[1]:undefined;
      if(args.nearest==='wolf'&&item!==tamingItems[0]||args.nearest==='parrot'&&item!==tamingItems[1])
        throw new PlayerToolError('invalidParameters','狼使用骨头，鹦鹉使用小麦种子。');
      return Object.freeze({...args,...(item?{item}:{})});
    }
    if(args.intent==='display')return Object.freeze({...args,item:args.item.includes(':')?args.item:'minecraft:'+args.item});
  }
  if((fullKey==='access_object.offers'||fullKey==='trade.execute')&&args.entityRef!==undefined&&(args.nearest!==undefined||args.radius!==undefined))
    throw new PlayerToolError('invalidParameters','指定商人引用后不能再指定最近种类或半径。');
  if(fullKey==='trade.execute'){
    const common={tradeExecutions:args.tradeExecutions??1,maxInputCount:args.maxInputCount??8192,fixedPosition:args.fixedPosition===true};
    if(args.offerRef!==undefined){
      if(Object.keys(exactTerms).some(field=>args[field]!==undefined))
        throw new PlayerToolError('invalidParameters','原报价已指定商人和条款，不能再指定目标或材料。');
      return Object.freeze({...args,...common});
    }else{
      if(!args.item||!args.payment||args.secondPaymentCount!==undefined&&!args.secondPayment)
        throw new PlayerToolError('invalidParameters','请提供原报价引用，或完整指定交易所得和每笔支付物。');
      const {first,second,output}=tradeGoal(args).terms;
      if(first.item===second?.item||first.item===output.item||second?.item===output.item)
        throw new PlayerToolError('invalidParameters','请指定已适配且互不相同的普通材料和产物。');
      return Object.freeze({...args,...common,item:output.item,outputCount:output.count,payment:first.item,paymentCount:first.count,
        ...(second?{secondPayment:second.item,secondPaymentCount:second.count}:{}),
        ...(args.entityRef===undefined?{radius:args.radius??8}:{})});
    }
  }
  if(fullKey==='interact_entity.mount'&&args.entityRef!==undefined&&(args.nearest!==undefined||args.radius!==undefined))
    throw new PlayerToolError('invalidParameters','已有实体引用时不再按种类或半径寻找载具。');
  if(fullKey==='operate_block.treat'||fullKey==='use_item.use'){
    const mode=args.item===undefined?null:treatmentForItem(args.item);
    if(args.item!==undefined&&!mode)throw new PlayerToolError('invalidParameters','请选择锄、锹、骨粉、末影之眼或打火石。');
    if(!args.operation&&!mode||args.operation&&mode&&args.operation!==mode)
      throw new PlayerToolError('invalidParameters','请选择与物品对应的开垦、修路、施肥、嵌眼或点燃操作。');
    if(args.expectedState!==undefined&&!parseBlockState(args.expectedState))
      throw new PlayerToolError('invalidParameters','方块状态格式不正确。');
  }
  if(fullKey==='operate_block.sleep'||fullKey==='operate_block.spawn_point'){
    const specified=['x','y','z'].filter(k=>args[k]!==undefined).length;
    if(specified&&(specified!==3||args.radius!==undefined))
      throw new PlayerToolError('invalidParameters','请指定完整的设施坐标，或只填写自动选择半径。');
  }
  if (fullKey === 'operate_block.redstone' && !validateRedstoneParameters(args)) {
    throw new PlayerToolError('invalidParameters','请按机关操作填写开关状态、延迟档位、比较模式或脉冲参数。');
  }
  if(fullKey==='use_item.cast'||fullKey==='collect_resources.fish'){
    const coordinates=['x','y','z'].filter(k=>Object.hasOwn(args,k)).length;
    if(coordinates!==0&&coordinates!==3)throw new PlayerToolError('invalidParameters','请完整填写水面方块坐标，或省略坐标自动选点。');
    if(args.currentHand===true&&args.from!==undefined)throw new PlayerToolError('invalidParameters','只用手持鱼竿时不能另选来源槽。');
    if(fullKey==='collect_resources.fish'){
      const count=args.count??1,maxCasts=args.maxCasts??count;
      return Object.freeze({...args,count,maxCasts,...(args.item===undefined?{}:{item:args.item.includes(':')?args.item:'minecraft:'+args.item})});
    }
  }
  if(fullKey==='use_item.sustain'||fullKey==='use_item.defend'){
    if(args.currentHand===true&&args.from!==undefined)throw new PlayerToolError('invalidParameters','只用手持物品时不能另选来源槽。');
    if(fullKey==='use_item.defend')return Object.freeze({...args,durationMs:args.durationMs??defaultDefendMs});
    return Object.freeze({...args,item:args.item.includes(':')?args.item:'minecraft:'+args.item});
  }
  if (fullKey === 'use_item.eat') {
    if(args.allowWhenFull&&(!isGoldenApple(args.item)||(args.count??1)!==1||args.targetFood!==undefined))
      throw new PlayerToolError('invalidParameters','允许饥饿值已满时进食须指定一种金苹果，只能吃一份且不设饥饿目标。');
    if (args.count !== undefined && args.targetFood !== undefined) throw new PlayerToolError('invalidParameters','进食份数 count 和饥饿目标 targetFood 只能指定一项。');
    if (args.components !== undefined) return Object.freeze({ ...args, components:orderedFields(args.components) });
  }
  if(fullKey==='manage_inventory.drop'&&(args.count===undefined)===(args.amountMode===undefined))
    throw new PlayerToolError('invalidParameters','请填写丢弃件数或明确选择原槽全部，两者只能选一项。');
  if(fullKey==='manage_inventory.organize'||fullKey==='manage_inventory.restock'){
    if((args.x===undefined&&(args.y!==undefined||args.z!==undefined||args.fixedPosition!==undefined))||
      !validateStock(stockRequest(args)))throw new PlayerToolError('invalidParameters',
      '请为每种物品指定目标数量，使用当前窗口引用或完整箱子坐标。两侧槽号不能重复。');
    const stock=orderedFields(args.stock.map(/** @param {import('../contracts/stock.js').StockRule} row */row=>{
      const id=stockId(row.item);
      return {...row,item:id.length<=200?id:row.item};
    }));
    const normalizedSlots=Object.fromEntries(['playerSlots','containerSlots'].filter(k=>args[k]).map(k=>[k,
      Object.freeze([...args[k]].sort((a,b)=>a-b))]));
    return Object.freeze({...args,stock,...normalizedSlots});
  }
  if (fullKey === 'manage_inventory.arrange') {
    const coordinates=['x','y','z'].filter(k=>Object.hasOwn(args,k)).length;
    if((coordinates!==0||args.fixedPosition!==undefined)&&(coordinates!==3||args.windowRef!==undefined))
      throw new PlayerToolError('invalidParameters','请用完整坐标自动访问箱子，或只指定已打开的窗口引用。');
    const layout = [...args.layout].sort((a,b) => a.slot - b.slot);
    return Object.freeze({ ...args, layout:orderedFields(layout) });
  }
  if(fullKey==='manage_inventory.equip' && args.from===undefined && args.item===undefined)throw new PlayerToolError('invalidParameters','穿戴需要提供来源槽 from 或物品名称 item。');
  if (name === 'operate_block') {
    for (const field of ['expectedState', 'desiredState']) {
      if (args[field] !== undefined && !parseBlockState(args[field])) throw new PlayerToolError('invalidParameters', '请提供有效的方块状态，属性名不能重复。');
    }
  }
  if (name === 'operate_workstation'||fullKey==='query_rules.materials') {
    const coordinates = ['x','y','z'].filter(key => Object.hasOwn(args,key)).length;
    if (coordinates !== 0 && coordinates !== 3) throw new PlayerToolError('invalidParameters','锁定工作站位置需要完整的 x、y、z 坐标。');
    if (args.amountMode === 'all' && args.itemCount !== undefined) throw new PlayerToolError('invalidParameters','取回全部与指定取回件数不能同时使用。');
    if (args.maxExtraOutput !== undefined && args.minOutputCount === undefined) throw new PlayerToolError('invalidParameters','最多额外产出需要同时给出最少产量。');
    if(fullKey==='operate_workstation.configure'){
      if(!validCrafterMode(args))throw new PlayerToolError('invalidParameters','请单独指定开关，或填写九格布局与停用格。停用格应为空，样本格范围为 0 至 44。');
      return orderedFields(args.disabledSlots?{...args,disabledSlots:[...args.disabledSlots].sort((a,b)=>a-b)}:args);
    }
    if((fullKey==='operate_workstation.craft'||fullKey==='operate_workstation.process')&&args.materials)return Object.freeze({...args,materials:orderedFields(args.materials)});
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

/** @param {Record<string,any>} args @returns {import('../contracts/stock.js').StockRequest} */
function stockRequest(args){
  return {kind:args.intent,stock:args.stock,...(args.playerSlots!==undefined?{playerSlots:args.playerSlots}:{}),
    ...(args.containerSlots!==undefined?{containerSlots:args.containerSlots}:{}),...(args.windowRef===undefined?{}:{windowRef:args.windowRef}),
    ...(args.x===undefined?{}:{container:{x:args.x,y:args.y,z:args.z},fixedPosition:args.fixedPosition===true})};
}

/** @param {Bot} bot @param {Record<string,any>} args @param {import('../contracts/stock.js').StockRequest} [stock] */
function prepareArrangement(bot, args,stock) {
  let execute;
  try {
    execute = stock?bot.inventoryActions?.prepareStock?.(stock):bot.inventoryActions?.prepareArrangement?.({
      layout:args.layout, ...(args.windowRef === undefined ? {} : {windowRef:args.windowRef}),
      ...(args.x===undefined?{}:{container:{x:args.x,y:args.y,z:args.z},fixedPosition:args.fixedPosition===true})
    });
  } catch { throw new PlayerToolError('actionUnavailable','无法取得排列前的库存状态。'); }
  if (typeof execute !== 'function') throw new PlayerToolError('actionUnavailable','当前角色无法排列库存。');
  return execute;
}

/** @param {Record<string,any>} args @returns {import('../contracts/sustain.js').SustainRequest} */
export function sustainRequest(args){
  const {intent,roleRef,timeoutMs,...input}=args;
  return Object.freeze({...input,item:intent==='defend'||input.item==='minecraft:shield'?'minecraft:shield':'minecraft:spyglass'});
}

/** @param {Bot} bot @param {Record<string,any>} args */
function prepareEat(bot,args) {
  const {intent,roleRef,timeoutMs,...input}=args;
  let execute;
  try { execute=bot.itemActions?.prepareEat(input); }
  catch { throw new PlayerToolError('actionUnavailable','无法核对进食前的手持物品和背包。'); }
  if (typeof execute!=='function') throw new PlayerToolError('actionUnavailable','当前角色无法进食。');
  return execute;
}

/** @param {Pick<import('../contracts/arrangement.js').ArrangeData,'access'|'approach'|'sentToServer'>} data
 * @param {string} outcome @param {boolean} [fixed] @param {string} [subject] */
function accessMessage(data,outcome,fixed,subject='箱子'){
  const step=data.approach,access=data.access;
  if((fixed!==undefined)!==(access!==undefined)||
    step&&(fixed!==false||step.arrived&&(!step.position||!step.sentToServer)||!step.arrived&&
      (access!=='not_sent'||data.sentToServer!==false)||step.sentToServer&&outcome==='unmet')||
    access&&(['out_of_reach','occluded','not_sent'].includes(access)&&data.sentToServer!==false||
      outcome==='achieved'&&access!=='closed'||access==='unconfirmed'&&outcome!=='unknown'))
    throw new PlayerToolError('invalidResult','访问结果与所选'+subject+'或站位不符，请查看角色位置和窗口。');
  if(access==='occluded')return subject+'被遮挡，请调整站位后重新查看。';
  if(access==='out_of_reach')return '当前位置够不到'+subject+'，请靠近或允许自动接近。';
  if(access==='unconfirmed')return subject+'访问未确认，请先查看当前窗口和原操作。';
  if(access==='open')return subject+'仍处于打开状态，请核对窗口和物品后关闭。';
  return null;
}

/** @param {import('../contracts/arrangement.js').ArrangeData} data
 * @param {ReadonlySet<number>|undefined} slots @param {string} outcome @param {boolean} [fixed] */
function arrangementResultMessage(data, slots, outcome, fixed) {
  const { requestedSlots, matchedSlots, remainingSlots, changedSlots, reason } = data;
  if (!slots || requestedSlots !== slots.size || remainingSlots?.some(slot => !slots.has(slot)) ||
      changedSlots?.some(slot => !slots.has(slot)) || data.sentToServer === false && changedSlots?.length ||
      matchedSlots !== null && (remainingSlots === null || matchedSlots + remainingSlots.length !== requestedSlots) ||
      outcome === 'achieved' && (matchedSlots !== requestedSlots || reason !== null)) {
    throw new PlayerToolError('invalidResult', '排列结果与所选槽位不符，请先查询原操作和当前库存。', true);
  }
  return accessMessage(data,outcome,fixed)??arrangementMessage(reason);
}

/** @param {import('../contracts/eating.js').EatData} data @param {EatingGoal|undefined} goal @param {string} outcome */
function eatingResultMessage(data,goal,outcome) {
  const {item,hand,confirmedCount,consumedCount,inventoryConfirmed,foodConfirmed,foodAfter,reason}=data;
  const canonical = (/** @type {string} */ value) => value.includes(':') ? value : 'minecraft:'+value;
  const bowlCount=isSoupFood(goal?.item)?consumedCount??confirmedCount:0;
  const attempted=confirmedCount>0||data.sentToServer||consumedCount!==0;
  const limit = goal?.targetFood===undefined ? goal?.count??1 : null;
  const full=goal?.allowWhenFull===true&&isGoldenApple(item)&&fullAppleConfirmed(data);
  const matched = goal?.targetFood!==undefined ? foodAfter!==null && foodAfter>=goal.targetFood : confirmedCount===limit;
  // 每次只允许一份在途。最后一份可能只有库存确认，也可能连消耗数都未知。
  if (!goal || goal.item!==undefined && (item===null || canonical(item)!==canonical(goal.item)) ||
      goal.hand!==undefined && hand!==goal.hand ||
      data.bowlCount!==(bowlCount||undefined)||isSoupFood(item)&&!isSoupFood(goal.item)&&attempted||
      isGoldenApple(item)&&!isGoldenApple(goal.item)&&attempted||
      !eatingCountsMatch(data,outcome)||
      isGoldenApple(item)&&data.foodBefore===20&&attempted&&!goal.allowWhenFull||
      isGoldenApple(item)&&foodConfirmed&&limit===1&&
        (data.foodBefore===null||data.foodBefore>=20||foodAfter!==Math.min(20,data.foodBefore+4))||
      limit!==null && (confirmedCount>limit || (consumedCount===null?confirmedCount>=limit:consumedCount>limit)) ||
      outcome==='achieved' && (!matched || reason!==null || consumedCount!==confirmedCount ||
        (confirmedCount>0 ? !inventoryConfirmed||!foodConfirmed&&!full : inventoryConfirmed||foodConfirmed||data.sentToServer))) {
    throw new PlayerToolError('invalidResult','进食结果与请求或消耗不符，请先核对背包和饥饿值。',true);
  }
  return eatingMessage(reason);
}

const queuedIntents=new Set(playerCatalog.tools.flatMap(tool=>tool.intents
  .filter(entry=>entry.execution==='queuedAction'||entry.execution==='persistentAction').map(entry=>tool.name+'.'+entry.intent)));

/** @param {string} key @param {any} value @returns {Result} */
function finish(key, value) {
  /** @type {Record<string,unknown>} */ let projected = { kind: 'result', outcome: 'achieved', data: value };
  if (queuedIntents.has(key)) projected = value;
  else if (key === 'interact_entity.dismount' || key === 'operate_block.wake' || key === 'send_chat.send' || key === 'control_motion.orient' || key === 'control_motion.input' || key === 'access_object.close') {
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
  } else if (key === 'control_operations.cancel' || key === 'control_operations.interrupt' || key === 'control_operations.stop_behavior' || key === 'control_operations.release_item') {
    const data = { targetOperation: value.targetOperation, changed: value.accepted };
    const pending = value.accepted && value.targetOperation && ['queued', 'running', 'interrupting'].includes(value.targetOperation.state);
    projected = pending ? { kind: 'accepted', data } : { kind: 'result', outcome: 'not_applicable', data };
  } else if (key === 'control_operations.clear_pending') {
    const data = { requestedCount: value.cancelled };
    projected = value.cancelled > 0 ? { kind: 'accepted', data } : { kind: 'result', outcome: 'not_applicable', data };
  }
  const [name, intent] = key.split('.');
  try { return /** @type {Result} */ (validatePlayerResult(name, projected, intent)); }
  catch { throw new PlayerToolError('invalidResult', '本次结果读取失败，请先查询对应角色或操作。', !key.startsWith('get_game_context.') && !key.startsWith('inspect_') && !key.startsWith('query_rules.') && !key.startsWith('observe_world.')); }
}

/** @param {Record<string,any>} args @returns {WalkingTarget} */
function walkingGoal({x,y,z,distance=defaultWalkingDistance,mode}){
  return Object.freeze({x,y,z,distance,...(mode===undefined||mode==='walk'?{}:{mode})});
}

/** @param {import('../contracts/inventory-classification.js').ClassificationRequest} request
 * @param {import('../contracts/inventory-classification.js').ClassificationData} value */
function matchesClassification(request,value){
  if(value?.status==='unavailable')return true;
  if(!value||value.windowRef!==(request.windowRef??null)||!Array.isArray(value.groups)||
      !Array.isArray(value.emptySlots)||!Array.isArray(value.unknownSlots))return false;
  const own=value.windowRef===null;
  const filter=request.item===undefined?null:resourceLocation(request.item);
  const slots=new Set();
  /** @param {number} slot */
  function take(slot){
    if(!Number.isInteger(slot)||slots.size>=classificationSlotLimit||slots.has(slot)||own&&(slot<9||slot>45))return false;
    slots.add(slot);
    return true;
  }
  if(!value.emptySlots.every(take)||!value.unknownSlots.every(take))return false;
  for(const group of value.groups){
    if(!group||filter!==null&&filter!==group.item||!Array.isArray(group.stacks))return false;
    let matched=group.likeSlot===null,total=0;
    for(const stack of group.stacks){
      if(!stack||!take(stack.slot))return false;
      if(stack.slot===group.likeSlot&&(!own||stack.slot!==45)&&stack.count<=Math.min(99,group.maxStackSize))matched=true;
      total+=stack.count;
    }
    if(!matched||total!==group.count)return false;
  }
  return !own||filter!==null||slots.size===37;
}

/** 续页可以没有新命中，但不能改变范围或把未观察的格子记成已排除。
 * @param {import('../contracts/block-scan.js').BlockScanRequest} scope
 * @param {import('../contracts/block-scan.js').BlockScanResult} page @param {string|null} dimension */
function matchesScan(scope,page,dimension){
  if(page?.center?.x!==scope.x||page.center.y!==scope.y||page.center.z!==scope.z||
    page.shape!==scope.shape||page.radius!==scope.radius||page.verticalRadius!==(scope.verticalRadius??scope.radius)||
    !Array.isArray(page.blocks)||page.blocks.length>(scope.limit??8)||!Array.isArray(page.coverage?.reasons))return false;
  const {complete,truncated,reasons}=page.coverage;
  if(page.dimension!==null&&page.dimension!==dimension||
    page.dimension===null&&(page.blocks.length||truncated||complete)||
    complete!==(reasons.length===0)||truncated!==reasons.includes('truncated')||truncated!==(page.nextCursor!==null)||
    page.status==='not_found'&&!complete||page.status==='inconclusive'&&complete||
    page.status==='found'&&!scope.cursor&&!page.blocks.length||page.nextCursor===scope.cursor)return false;
  const positions=new Set();
  for(const entry of page.blocks){
    if(!entry?.position||typeof entry.block!=='string'||!blockScanContains(scope,entry.position)||
       !blockScanMatches(scope,entry.block))return false;
    const {x,y,z}=entry.position;
    positions.add(x+','+y+','+z);
  }
  return positions.size===page.blocks.length;
}


/** @param {import('../contracts/entity-observation.js').EntitiesRequest} scope
 * @param {import('../contracts/entity-observation.js').EntitiesResult} page @param {string|null} dimension */
function matchesEntities(scope,page,dimension){
  if(!page||page.shape!==scope.shape||page.radius!==scope.radius||page.verticalRadius!==(scope.verticalRadius??scope.radius)||
    !Array.isArray(page.entities)||page.entities.length>(scope.limit??8)||!Array.isArray(page.coverage?.reasons))return false;
  const {complete,truncated,reasons}=page.coverage;
  if(page.dimension!==null&&page.dimension!==dimension||(page.dimension===null)!==(page.center===null)||
    page.center===null&&(page.entities.length||truncated||complete||page.status!=='inconclusive')||
    complete!==(reasons.length===0)||truncated!==reasons.includes('truncated')||truncated!==(page.nextCursor!==null)||
    page.status==='not_found'&&!complete||page.status==='inconclusive'&&complete||
    page.status==='found'&&!scope.cursor&&!page.entities.length||page.nextCursor===scope.cursor)return false;
  const refs=new Set();
  for(const row of page.entities){
    if(!page.center||!validEntity(row)||!entityInRange(scope,page.center,row.position)||!entityMatches(scope,row))return false;
    refs.add(row.entityRef);
  }
  return refs.size===page.entities.length;
}

/** 玩家入口只接收会话、只读投影与队列端口。权限来自装配，不能由工具参数指定。
 * @param {{bots:readonly Bot[],allowedBotNames:readonly string[],defaultBotName:string|null,maxTimeoutMs?:number,eventOptions?:{clock?:import('../contracts/kernel.js').ClockPort,maxRetained?:number,retentionMs?:number}}} options */
export function createPlayerApplication({ bots, allowedBotNames, defaultBotName, maxTimeoutMs = 120000, eventOptions = {} }) {
  if (!Number.isInteger(maxTimeoutMs) || maxTimeoutMs < 2 || maxTimeoutMs > 120000) throw new RangeError('玩家调用期限无效。');
  const itemRules = createItemRules();
  /** @type {Map<Bot,import('../contracts/recipe-query.js').RecipeQueryPort>} */
  const recipeQueries=new Map();
  /** @type {Map<Bot,import('../contracts/block-scan.js').BlockScanPort>} */
  const blockScans=new Map();
  /** @type {Map<Bot,import('../contracts/region.js').RegionPort>} */
  const regionQueries=new Map();
  /** @type {Map<Bot,import('../contracts/lighting-preview.js').LightingPort>} */
  const lightingQueries=new Map();
  /** @type {Map<Bot,import('../contracts/build-preview.js').PlacementPort>} */
  const placementQueries=new Map();
  /** @type {Map<Bot,import('../contracts/entity-observation.js').EntityObservationPort>} */
  const entityQueries=new Map();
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
  /** @type {Map<string,{bot:Bot,requestRef:string,key:string,slots?:ReadonlySet<number>,containerFixed?:boolean,goal?:EatingGoal,fishing?:import('../contracts/fishing.js').FishingRequest,sustain?:import('../contracts/sustain.js').SustainRequest,
   * merchant?:import('../contracts/merchant.js').MerchantRequest,offers?:ReturnType<typeof createAccessedOffers>,
   * passage?:ReturnType<typeof portalPassage>,pearl?:ReturnType<typeof pearlGoal>,behavior?:ReturnType<typeof navigationBehavior>,page?:ReturnType<typeof createAccessedPage>,menu?:ReturnType<typeof createAccessedWorkstation>,
   * contents?:import('../contracts/kernel.js').Position,stock?:import('../contracts/stock.js').StockRequest,walk?:WalkingTarget,launch?:boolean,drop?:import('../contracts/drop.js').DropInput,
   * crop?:import('../contracts/block-work.js').DigRequest|import('../contracts/block-work.js').PlaceRequest,
   * condition?:import('../contracts/game-condition.js').GameCondition,
   * station?:{configuration?:import('../contracts/crafter.js').CrafterRequest,cut?:import('../contracts/player-application.js').CraftActionRequest,target:import('../contracts/kernel.js').Position|null,fixed:boolean,materials?:import('../contracts/craft-materials.js').CraftMaterials,
   * sampleItems:import('../contracts/craft-materials.js').CraftSampleItems|null},
   * interaction?:{x:number,y:number,z:number,fixed:boolean},structure?:import('../contracts/build.js').BuildRequest,
   * lighting?:import('../contracts/illumination.js').IlluminationRequest,writing?:{slot:number,page?:number},supply?:import('../contracts/food-supply.js').FoodRequest,batch?:import('../contracts/gather.js').GatherRequest,pickup?:import('../contracts/pickup.js').PickupRequest,care?:import('../contracts/entity-care.js').EntityRequest,melee?:import('../contracts/combat.js').MeleeRequest,
   * ranged?:import('../contracts/ranged.js').RangedRequest,launcherOwner?:object,mount?:import('../contracts/mount.js').MountRequest,treatment?:import('../contracts/treatment.js').TreatmentRequest,rest?:import('../contracts/rest.js').RestRequest,redstone?:import('../contracts/redstone.js').RedstoneRequest}>} */ const operationRefs = new Map();
  /** @type {Map<Bot,{ref:string,owner:object,input:import('../contracts/ranged.js').RangedRequest}>} */const heldCharges=new Map();
  /** @type {Map<Bot,Map<string,string>>} */ const byBot = new Map();
  /** @type {Map<Bot,Set<string>>} */ const motionRequests = new Map();
  /** @type {Map<string,{bot:Bot,requestRef:string,fingerprint:string,receipt:Result|null,done:Promise<Operation|null>,stopRequested:boolean}>} */ const requests = new Map();

  let disposed = false;
  /** @type {Promise<Readonly<{status:'closed'|'failed'}>>|null} */ let disposal = null;

  /** @type {Map<string,Bot>} */ const expiredOperations = new Map();
  /** @type {Map<string,{bot:Bot,scope:string,offset:number,limit:number,includeFinished:boolean}>} */ const pages = new Map();
  /** @type {Map<string,Bot>} */ const expiredPages = new Map();

  /** @type {Map<Bot,{ref:string,sequence:number}>} */const noticeSources=new Map();
  const notifications=createPlayerNotifications((bot,notice)=>{
    const source=noticeSources.get(bot);
    if(!source||!eventStream||disposed)return;
    const {sessionRef,epoch}=bot.session.inspect();
    eventStream.publish({sourceRef:source.ref,sourceSequence:++source.sequence,sessionRef,epoch,type:'WORLD_NOTICE',
      data:{role:eventRole(bot),notice}});
  });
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
        const notices=randomUUID();
        stream.registerSource(notices,bot.name,true);
        noticeSources.set(bot,{ref:notices,sequence:0});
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
  const directRequests=createDirectRequests();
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
  /** @param {Bot} bot @param {Operation} item @param {'detail'|'summary'} [view] */
  function projectOperation(bot, item, view='detail') {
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
    const ref = publicRef(bot, item.requestRef);
    let data = item.result !== null && (item.outcome != null || item.status === 'succeeded' && !uncertain) ? item.result : undefined;
    const owner = operationRefs.get(ref);
    if (terminal && owner && (data !== undefined || state === 'completed')) {
      // 摘要也要核对本意图的结果，避免把错误数据标成已达成。详情和事件保持严格校验。
      try {
        const checked = finish(owner.key, {kind:'result',operation:{ref,state},outcome,data,...(error ? {error} : {})});
        const facts = checked.kind === 'result' ? checked.data : undefined;
        if(owner.condition){
          const value=/** @type {import('../contracts/game-condition.js').Reading} */(facts?.observed);
          if(!facts||facts.condition!==owner.condition.condition||
            (facts.conditionStatus==='met')!==(outcome==='achieved')||
            (facts.conditionStatus==='met'?!conditionMet(owner.condition,value):value!==null))
            throw new PlayerToolError('invalidResult','等待读数与请求条件不符，请重新查看游戏状态。');
        }
        if(owner.behavior){
          const behavior=owner.behavior,point=/** @type {import('../contracts/kernel.js').Position|null} */(facts?.position);
          const finite=behavior.kind==='follow'?behavior.goal.holdMs!==undefined:
            behavior.kind==='patrol'?behavior.goal.laps!==undefined&&facts?.sentToServer===true:true;
          if(facts?.arrived!==(outcome==='achieved')||facts.arrived&&(!finite||!point||!isWalkingTarget(point))||
            outcome==='partial'&&facts?.sentToServer!==true)
            throw new PlayerToolError('invalidResult','导航回执与本次持续行为的目标不符，请查看角色位置。',true);
        }
        if(owner.pearl&&!owner.pearl.matches(/** @type {import('../contracts/pearl-navigation.js').Travel} */(facts),outcome))
          throw new PlayerToolError('invalidResult','未确认原末影珍珠的消耗或落点，请重新查看位置与库存。',true);
        if(owner.passage&&!owner.passage.matches(/** @type {any} */(facts),outcome))
          throw new PlayerToolError('invalidResult','传送门出口和本次跨维度确认不一致，请检查角色维度与位置。',true);
        if(owner.walk){
          const target=owner.walk,position=/** @type {import('../contracts/kernel.js').Position|null} */(facts?.position);
          if((target.mode==='rail')!==(typeof facts?.message==='string'&&facts.message.startsWith('矿车行程 · '))||
             target.mode==='rail'&&!owner.launch&&facts?.sentToServer!==false)
            throw new PlayerToolError('invalidResult','发车结果与本次到达方式不符，请先核对矿车和车站。',true);
           if((target.mode==='horse'||target.mode==='camel')!==(typeof facts?.message==='string'&&/^骑(?:马|驴|骡|骷髅马|僵尸马|骆驼)行程 · /.test(facts.message))||
             (target.mode==='horse'||target.mode==='camel')&&facts?.arrived&&!Number.isInteger(target.y))
            throw new PlayerToolError('invalidResult','骑行回执与本次行程不符，请重新查看坐骑。',true);
          if((target.mode==='boat')!==(typeof facts?.message==='string'&&facts.message.startsWith('木船航行 · ')))
            throw new PlayerToolError('invalidResult','航行结果与本次到达方式不符，请核对所乘木船。',true);
          if(facts?.arrived!==(outcome==='achieved')||facts.arrived&&(!position||
            (target.mode==='boat'?!atBoatStop(position,target):target.mode==='rail'?!atRailStop(position,target):Math.abs(position.y-target.y)>walkingHeightTolerance||
              Math.hypot(position.x-target.x,position.z-target.z)>(target.distance??defaultWalkingDistance))))
            throw new PlayerToolError('invalidResult',target.mode==='boat'?'到达结果与目标水域不符，请核对船底位置。':'到达结果与请求的脚位不符，请先查看角色位置。',true);
        }
        if(owner.station?.cut&&(!facts||!matchesCutResult(facts,outcome,owner.station.cut)))
          throw new PlayerToolError('invalidResult','切石结果与目标、配方或加工数量不一致，请复查工作站和背包。',true);
        if(owner.station?.materials&&facts){
          const batch=/** @type {{completedBatches:number,craftedCount:number,storedCount:number,consumed:{item:string,count:number}[]}} */(facts);
          if(!batch.completedBatches&&(outcome==='achieved'||batch.craftedCount||batch.storedCount)||
             !matchesCraftMaterials(owner.station.materials,batch.completedBatches,batch.consumed,owner.station.sampleItems))
            throw new PlayerToolError('invalidResult','加工消耗与原料条件不一致，请核对工作站和背包。',true);
        }
        if(owner.station&&!owner.station.configuration&&facts?.approach){
          const {target,fixed}=owner.station;
          const point=/** @type {import('../contracts/kernel.js').Position|null} */(facts.workstation);
          const step=/** @type {{arrived:boolean,position:object|null,sentToServer:boolean}} */(facts.approach);
          if(fixed||!target||!point||target.x!==point.x||target.y!==point.y||target.z!==point.z||
            step.arrived&&(!step.sentToServer||!step.position)||!step.arrived&&(outcome==='achieved'||facts.windowRef||facts.windowClosed!==null)||
            step.sentToServer&&outcome==='unmet')
            throw new PlayerToolError('invalidResult','工作站结果与请求的目标或站位不符，请查看当前窗口。',true);
        }
        if(owner.interaction){
          const target=owner.interaction,coord=/** @type {import('../contracts/kernel.js').Position|undefined} */(facts?.position);
          const approach=/** @type {{arrived:boolean,position:object|null,sentToServer:boolean}|undefined} */(facts?.approach);
          if(!coord||coord.x!==target.x||coord.y!==target.y||coord.z!==target.z||
            approach&&(target.fixed||approach.arrived&&(!approach.sentToServer||!approach.position)||
              !approach.arrived&&(facts?.sentToServer||outcome==='achieved')||approach.sentToServer&&outcome==='unmet')||
            outcome==='achieved'&&(!facts?.sentToServer||!facts.block||!facts.face||!facts.hitPoint||!facts.windowRef||!facts.confirmation||facts.reason!==null))
            throw new PlayerToolError('invalidResult','交互回执与目标位置、站位或开窗状态不符，请重新查看当前窗口。',true);
        }
        if(owner.crop&&(!facts||!matchesCropResult(owner.crop,/** @type {import('../contracts/crops.js').CropOutcome} */(facts),outcome)))
          throw new PlayerToolError('invalidResult','作物回执与请求的地块、材料或生长阶段不符，请先核对现场。',true);
        if(owner.lighting&&(!facts||!matchesIllumination(/** @type {import('../contracts/illumination.js').IlluminationData} */(facts),outcome,owner.lighting)))
          throw new PlayerToolError('invalidResult','照明回执与原范围、光照或布设数量不符，请核对施工区域。',true);
        if(owner.structure&&(!facts||Object.hasOwn(facts,'darkCount')||!matchesBuild(/** @type {import('../contracts/build.js').BuildData} */(facts),outcome,owner.structure)))
          throw new PlayerToolError('invalidResult','施工回执与原范围、目标或数量不符，请查看现场和材料。',true);
        if(owner.writing&&!matchesBook(/** @type {import('../contracts/book-writing.js').BookData} */(facts),outcome,owner.writing))
          throw new PlayerToolError('invalidResult','书籍结果与指定槽位或页码不符，请重新读取原书。',true);
        if(owner.supply&&!matchesFood(/** @type {import('../contracts/food-supply.js').FoodData} */(facts),outcome,owner.supply))
          throw new PlayerToolError('invalidResult','食物回执与原物品、来源或目标不符，请核对背包和饥饿值。',true);
        if(owner.batch&&!matchesGather(/** @type {import('../contracts/gather.js').GatherData} */(facts),outcome,owner.batch))
          throw new PlayerToolError('invalidResult','采集回执与原请求的数量或挖掘上限不符，请查看现场和背包。',true);
        if(owner.pickup&&!matchesPickup(/** @type {import('../contracts/pickup.js').PickupData} */(facts),outcome,owner.pickup))
          throw new PlayerToolError('invalidResult','收集回执与原请求不符，请查看已有所得。',true);
        if(owner.merchant&&(!facts||!matchesMerchant(/** @type {import('../contracts/entity-care.js').EntityData} */(facts),outcome,owner.merchant)||
          owner.offers&&(owner.offers.count!==facts.confirmedCount||owner.offers.count&&owner.offers.entityRef!==facts.entityRef)))
          throw new PlayerToolError('invalidResult','商人回执与原对象或报价不符，请检查原操作。',true);
        if(owner.ranged&&!matchesRanged(/** @type {import('../contracts/combat.js').CombatData} */(facts),outcome,owner.ranged))
          throw new PlayerToolError('invalidResult','武器回执与原目标或指定阶段不符，请检查原操作。',true);
        if(owner.melee&&!matchesMelee(/** @type {import('../contracts/combat.js').MeleeData} */(facts),outcome,owner.melee))
          throw new PlayerToolError('invalidResult','战斗结果与指定的目标、次数或武器不符，请核对原操作。',true);
        if(owner.care&&!matchesEntity(/** @type {import('../contracts/entity-care.js').EntityData} */(facts),outcome,owner.care))
          throw new PlayerToolError('invalidResult','交互回执与原实体或手持条件不符，请检查目标和装备。',true);
        if(owner.mount&&!matchesMount(/** @type {import('../contracts/mount.js').MountData} */(facts),outcome,owner.mount))
          throw new PlayerToolError('invalidResult','乘坐回执与目标或站位不符，请查看角色乘坐状态。',true);
        if(owner.fishing&&(owner.fishing.intent==='fish'?
          !matchesFishing(/** @type {import('../contracts/fishing.js').CatchData} */(facts),outcome,owner.fishing):
          !matchesRod(/** @type {import('../contracts/fishing.js').RodData} */(facts),outcome,owner.fishing)))
          throw new PlayerToolError('invalidResult','钓鱼回执与原操作不符，请检查浮漂和背包。',true);
        if(owner.sustain&&!matchesSustain(/** @type {import('../contracts/sustain.js').SustainData} */(facts),outcome,owner.sustain))
          throw new PlayerToolError('invalidResult','使用结果与原物品、手或时长不符，请检查当前手持状态。',true);
        if(owner.treatment&&!matchesTreatment(/** @type {import('../contracts/treatment.js').TreatmentData} */(facts),outcome,owner.treatment))
          throw new PlayerToolError('invalidResult','方块处理回执与原操作不符，请查看目标方块和手持物品。',true);
        if(owner.rest&&!matchesRest(/** @type {import('../contracts/rest.js').RestData} */(facts),outcome,owner.rest))
          throw new PlayerToolError('invalidResult','床或重生锚的回执与原目标不符，请查看角色和设施状态。',true);
        if(owner.redstone&&!redstoneResultMatches(owner.redstone,/** @type {import('../contracts/redstone.js').RedstoneData} */(facts),outcome))
          throw new PlayerToolError('invalidResult','机关结果与原操作不符，请重新查看目标格。',true);
        if(owner.drop){
          const value=/** @type {import('../contracts/drop.js').DropData} */(facts);
          if(!value||!matchesDrop(value,outcome,owner.drop))throw new PlayerToolError('invalidResult','丢弃结果与原槽、物品或件数不符，请核对背包。',true);
          const detail=dropMessage(value.reason);
          if(detail&&error?.code==='ACTION_FAILED')error.message=detail;
          if(detail&&error?.code==='EFFECT_UNCONFIRMED')error.message+=detail;
          data=facts;
        }else if(owner.contents){
          const detail=/** @type {import('../contracts/container-contents.js').ContainerData} */(facts);
          if(!detail||!(owner.menu?matchesStationAccess(detail,outcome,owner.contents,owner.menu.recorded,owner.menu.station):
            matchesContents(detail,outcome,owner.contents,owner.page)))
            throw new PlayerToolError('invalidResult','目标位置、菜单或访问结果与请求不符，请重新查看。',true);
          const facility=owner.menu?.station;
          const subject=facility==='crafter'?'自动合成器':facility==='beacon'?'信标':owner.menu?'工作站':'箱子';
          const message=accessMessage(detail,outcome,owner.containerFixed,subject)??
            (owner.menu?stationMessage(detail.reason,owner.menu.station):contentsMessage(detail.reason));
          if(message&&error?.code==='ACTION_FAILED')error.message=message;
          if(message&&error?.code==='EFFECT_UNCONFIRMED')error.message+=message;
          data=facts;
        }else if(owner.stock){
          const detail=/** @type {import('../contracts/stock.js').StockData} */(facts);
          if(!matchesStock(detail,owner.stock,outcome))throw new PlayerToolError('invalidResult',
            '转移件数与原来的整理或补货请求不符，请核对背包和窗口。',true);
          const message=accessMessage(detail,outcome,owner.containerFixed)??stockMessage(detail.reason);
          if(view==='detail')data={...facts,message};
          if(error?.code==='ACTION_FAILED'&&message)error.message=message;
        }else if(owner.station?.configuration){
          const response=/** @type {import('../contracts/arrangement.js').ArrangeData} */(facts);
          if(!response||!validCrafterResult(response,owner.station.configuration,outcome))
            throw new PlayerToolError('invalidResult','配置结果与指定合成器槽位不一致，请查询当前窗口和原操作。',true);
          const message=accessMessage(response,outcome,owner.station.fixed,'自动合成器')??
            crafterMessage(response,owner.station.configuration);
          data={...facts,message};
          if(error?.code==='ACTION_FAILED')error.message=message;
        }else if(owner.key==='manage_inventory.arrange'||owner.key==='use_item.eat'){
          const message = owner.key === 'manage_inventory.arrange' ?
            arrangementResultMessage(/** @type {import('../contracts/arrangement.js').ArrangeData} */(facts),owner.slots,outcome,owner.containerFixed) :
            eatingResultMessage(/** @type {import('../contracts/eating.js').EatData} */(facts),owner.goal,outcome);
          if (view === 'detail') data = {...facts,message};
          if (error?.code === 'ACTION_FAILED' && message) error.message = message;
        }else data=facts;
      } catch (cause) {
        if (view !== 'summary' || !(cause instanceof PlayerToolError) || cause.code !== 'invalidResult') throw cause;
        const failure = playerFailure('invalidResult','无法核实此操作的结果，请先查看角色的当前状态。',true);
        return {ref,state:'failed',outcome:'unknown',error:failure.error};
      }
    }
    return {
      ref, state,
      ...(terminal ? { outcome, ...(view === 'detail' && data !== undefined ? {data} : {}), ...(error ? { error } : {}) } : {}),
      ...(outcome==='achieved'&&terminal&&data&&owner?.ranged?.intent==='charge'?
        {message:owner.ranged.weapon==='minecraft:trident'?'三叉戟蓄力已达标。':'弓蓄力已达标。'}:
        terminal&&data&&owner?.menu?.recorded?{message:owner.menu.station==='crafter'?'已取得合成器九格、开关和预览。':'已取得信标层数和效果设置。'}:
        terminal&&data&&owner?.page?.size?
        {message:'已取得箱内槽 '+owner.page.request.slot+' 的第 '+owner.page.request.page+' 页。'}:
        item.status==='cancelled'&&item.errorCode==='replacementUnconfirmed'?
        {message:'原行为的退出效果未确认，本次导航未启动。请先查询原操作。'}:
        item.status==='cancelled'&&item.errorCode==='replacementStale'?
        {message:'原行为已经变化，本次导航未启动。'}:
        state==='interrupted'&&item.errorCode==='replaced'&&!uncertain?
        {message:'已按后续导航请求停止当前行为。'}:{}),
      ...(!terminal && stopping ? { message: started ? '中断请求已登记，正在释放控制。' : '取消请求已登记，正在收尾。' } : {})
    };
  }
  /** 同一角色仍持有原报价，且访问已完成。释放原操作或切换连接后不能继续交易。
   * @param {Bot} bot @param {string} offerRef */
  function quoteFor(bot,offerRef){
    const session=bot.session.inspect();
    for(const owner of operationRefs.values()){
      if(owner.bot!==bot||!owner.offers)continue;
      const quote=owner.offers.resolve(session,offerRef);
      if(!quote)continue;
      const record=bot.queue.get(owner.requestRef);
      if(record&&record.status==='succeeded'&&projectOperation(bot,record).outcome==='achieved'){
        const ref=publicRef(bot,owner.requestRef);
        return {quote,current:()=>operationRefs.get(ref)===owner&&!!bot.queue.get(owner.requestRef)&&
          owner.offers?.resolve(bot.session.inspect(),offerRef)===quote};
      }
    }
    return null;
  }

  /** 只读当前连接中已完成访问时取得的数据，确认释放终态后不再保留。
   * @param {Bot} bot @param {string} ref @param {'menu'|'page'} kind @param {string} [cursor] */
  function acquired(bot,ref,kind,cursor){
    if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
    const owner=operationRefs.get(ref);
    const item=owner?.bot===bot?bot.queue.get(owner.requestRef):null;
    if(!item&&expiredOperations.get(ref)===bot)
      throw new PlayerToolError('observationUnavailable','原操作已释放，请重新访问目标。');
    const saved=item&&(kind==='menu'&&owner?.offers?owner.offers.read(bot.session.inspect(),cursor):
      cursor===undefined?owner?.[kind]?.read(bot.session.inspect()):null);
    const detail=item&&saved?projectOperation(bot,item):null;
    if(!saved||!detail||!('data' in detail)||!detail.data||owner?.offers&&(item?.status!=='succeeded'||detail.outcome!=='achieved'))
      throw new PlayerToolError('observationUnavailable','未取得可读的'+(kind==='menu'?'工作站设置或商人报价':'书页')+'，请核对当前角色、访问结果和操作引用。');
    return saved;
  }
  /** @param {Bot} bot @param {string} ref */
  function operation(bot, ref) {
    const owned = operationRefs.get(ref), item = owned?.bot === bot ? bot.queue.get(owned.requestRef) : null;
    if (!item) throw new PlayerToolError(expiredOperations.get(ref) === bot ? 'operationExpired' : 'operationNotFound',
      expiredOperations.get(ref) === bot ? '此操作记录已释放，无法继续查询。' : '没有可查询的此角色操作。');
    return item;
  }
  /** @param {Bot} bot @param {string} ref */
  function replacement(bot,ref){
    const item=operation(bot,ref),owner=operationRefs.get(ref);
    if(!owner?.behavior||item.status!=='running'&&item.status!=='settling')
      throw new PlayerToolError('operationNotRunning','请指定本角色正在运行的跟随、巡逻或逃离操作。');
    if(item.stopRequested||item.status==='settling'||!item.operationRef)
      throw new PlayerToolError('operationSettling','原行为正在停止，请查询原操作。');
    return {requestRef:item.requestRef,operationRef:item.operationRef};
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
    /** @type {string|undefined} */let replaceableRef;
    /** @type {Omit<ReturnType<typeof projectOperation>,'data'>[]} */ const operations = [];
    /** @type {Record<string,number>} */ const priority = { running: 0, settling: 0, queued: 1 };
    const ordered = ownOperations(bot).reverse().sort((left, right) => (priority[left.status] ?? 2) - (priority[right.status] ?? 2));
    for (const item of ordered) {
      if (!includeFinished && !['queued', 'running', 'settling'].includes(item.status)) continue;
      if (matched++ < offset) continue;
      if (operations.length === limit) { more = true; break; }
      const row=projectOperation(bot,item,'summary');
      if(item.status==='running'&&!item.stopRequested&&item.operationRef&&operationRefs.get(row.ref)?.behavior)
        replaceableRef=row.ref;
      operations.push(row);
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
    return { operations, nextCursor, complete: !more, ...(replaceableRef?{replaceableRef}:{}) };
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
  /** @param {Bot} bot */
  function entityQuery(bot){
    let query=entityQueries.get(bot);
    if(!query){
      if(!bot.openEntityObservation)throw new PlayerToolError('observationUnavailable','当前角色没有实体观察入口。');
      query=bot.openEntityObservation();entityQueries.set(bot,query);
    }
    return query;
  }
  /** @param {Bot} bot @param {import('../contracts/block-scan.js').BlockScanRequest} scope @param {AbortSignal} signal */
  function scanBlocks(bot,scope,signal){
    let query=blockScans.get(bot);
    if(!query){
      if(!bot.openBlockScan)throw new PlayerToolError('observationUnavailable','当前角色没有区域观察入口。');
      query=bot.openBlockScan();blockScans.set(bot,query);
    }
    const page=query.read(scope,signal);
    if(!matchesScan(scope,page,bot.session.inspect().dimensionRef))
      throw new PlayerToolError('invalidResult','返回的方块范围与原查询不一致，请重新查询。');
    return page;
  }
  /** @param {Bot} bot @param {import('../contracts/entity-observation.js').EntitiesRequest} scope @param {AbortSignal} signal */
  function scanEntities(bot,scope,signal){
    const page=entityQuery(bot).list(scope,signal);
    if(!matchesEntities(scope,page,bot.session.inspect().dimensionRef))
      throw new PlayerToolError('invalidResult','实体范围或筛选结果与原查询不一致，请重新观察。');
    return page;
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
    if (key === 'query_rules.workstation'&&args.operationRef===undefined) {
      if (args.roleRef !== undefined) resolve(args);
      return finish(key,workstationRules(args.workstation));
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
        case 'get_game_context.notifications': result=notifications.read(bot);break;
        case 'set_notification_rules.update':
        case 'set_notification_rules.replace':
          result=notifications.edit(bot,/** @type {import('../contracts/notification-rules.js').EditRules} */(args));break;
        case 'get_game_context.connection': result = connection(bot); break;
        case 'get_game_context.player': result = bot.observations.player(); break;
        case 'get_game_context.survival': result = bot.observations.survival(); break;
        case 'get_game_context.death': result = bot.observations.death(); break;
        case 'get_game_context.world': result = bot.observations.world(); break;
        case 'read_content.visible_text': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          if(args.screen!==undefined){
            const {intent,roleRef,...options}=args;
            const screen=/** @type {import('../contracts/player-content.js').ScreenRequest} */(options);
            const read=bot.observations.screen?.(screen);
            if(!read)throw new PlayerToolError('observationUnavailable','当前角色没有可用的界面文字。');
            const output=finish(key,read);
            if(output.kind!=='result'||!output.data||!matchesScreen(screen,
              /** @type {import('../contracts/player-content.js').ScreenResult} */(output.data)))
              throw new PlayerToolError('invalidResult','界面文字与指定的来源或范围不符。');
            return output;
          }
          if(!bot.observations.visibleText)throw new PlayerToolError('observationUnavailable','当前角色无法读取世界文字。');
          const {intent,roleRef,...fields}=args;
          const input=/** @type {import('../contracts/player-content.js').TextRequest} */(fields);
          const output=finish(key,bot.observations.visibleText(input,request.signal));
          if(output.kind!=='result'||!output.data||!matchesVisibleText(input,
            /** @type {import('../contracts/player-content.js').TextResult} */(output.data),bot.session.inspect().dimensionRef))
            throw new PlayerToolError('invalidResult','文字与所选位置或牌面不符，请重新查看。');
          return output;
        }
        case 'read_content.document':
        case 'read_content.chat': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          const {intent,roleRef,...input}=args;
          const document=key==='read_content.document';
          if(document&&input.operationRef!==undefined)return finish(key,acquired(bot,input.operationRef,'page'));
          const data=document?bot.observations.document?.(/** @type {import('../contracts/player-content.js').DocumentRequest} */(input)):
            bot.observations.chat?.(input);
          if(!data)throw new PlayerToolError('observationUnavailable','当前角色没有可用的游戏文本。');
          const output=finish(key,data);
          if(output.kind!=='result'||!output.data||!(document?
            matchesDocument(/** @type {import('../contracts/player-content.js').DocumentRequest} */(input),
              /** @type {import('../contracts/player-content.js').DocumentResult} */(output.data)):
            matchesHistory(input,/** @type {import('../contracts/player-content.js').ChatResult} */(output.data))))
            throw new PlayerToolError('invalidResult','游戏文本与指定的来源或范围不符。');
          return output;
        }
        case 'observe_world.build_preview': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          let query=placementQueries.get(bot);
          if(!query){
            if(!bot.openBuildPreview)throw new PlayerToolError('observationUnavailable','当前角色无法预览放置位置。');
            query=bot.openBuildPreview();placementQueries.set(bot,query);
          }
          const {intent,roleRef,...input}=args;
          result=query.read(input,request.signal);
          break;
        }
        case 'observe_world.lighting_preview': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          let query=lightingQueries.get(bot);
          if(!query){
            if(!bot.openLightingObservation)throw new PlayerToolError('observationUnavailable','当前角色无法预览照明。');
            query=bot.openLightingObservation();lightingQueries.set(bot,query);
          }
          const {intent,roleRef,...input}=args;
          result=await query.read(input,request.signal);
          break;
        }
        case 'observe_world.region': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          let query=regionQueries.get(bot);
          if(!query){
            if(!bot.openRegionObservation)throw new PlayerToolError('observationUnavailable','当前角色无法分析地形。');
            query=bot.openRegionObservation();regionQueries.set(bot,query);
          }
          const {intent,roleRef,...input}=args;
          result=await query.read(input,request.signal);
          break;
        }
        case 'observe_world.danger': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          const {ground,block,survival,equipment}=bot.observations;
          if(!ground||!block)throw new PlayerToolError('observationUnavailable','当前角色无法核对脚位和支撑方块。');
          const {list}=entityQuery(bot);
          result=readDanger({ground,block,survival,equipment,list},request.signal);
          break;
        }
        case 'observe_world.resolve': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          const initial=bot.session.inspect(),scope=resolutionScope(args);
          if(!scope)throw new PlayerToolError('invalidParameters','请核对目标与选取范围。');
          result=await resolveTarget(scope,input=>{
            const denied=disposed?'cancelled':requestAdmission(request,process.hrtime.bigint());
            if(denied)throw new PlayerToolError(denied,'本次目标查询已取消或过期。');
            const session=bot.session.inspect();
            if(session.state!=='ready'||session.isolated||initial.sessionRef!==session.sessionRef||
              initial.epoch!==session.epoch||initial.dimensionEpoch!==session.dimensionEpoch||
              initial.dimensionRef!==session.dimensionRef||initial.executionGeneration!==session.executionGeneration)
              throw new PlayerToolError('sessionNotReady','角色或维度已变化，请重新观察。');
            const page='x' in input?scanBlocks(bot,input,request.signal):scanEntities(bot,input,request.signal);
            finish('x' in input?'observe_world.blocks':'observe_world.entities',page);
            return page;
          },request.signal);
          break;
        }
        case 'observe_world.entities':
        case 'observe_world.entity': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          if(key==='observe_world.entity'){
            const seen=entityQuery(bot).read(args.entityRef,request.signal);
            if(!seen||seen.dimension!==null&&seen.dimension!==bot.session.inspect().dimensionRef||
              seen.status==='expired'&&seen.dimension!==null||seen.status==='not_visible'&&seen.dimension===null||
              seen.entity!==null&&(!validEntity(seen.entity)||seen.entity.entityRef!==args.entityRef))
              throw new PlayerToolError('invalidResult','实体信息与原引用不符，请重新观察。');
            result=seen;
          }else{
            const {intent,roleRef,...input}=args;
            const scope=/** @type {import('../contracts/entity-observation.js').EntitiesRequest} */(input);
            result=scanEntities(bot,scope,request.signal);
          }
          break;
        }
        case 'observe_world.blocks': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          const {intent,roleRef,...input}=args;
          const scope=/** @type {import('../contracts/block-scan.js').BlockScanRequest} */(input);
          result=scanBlocks(bot,scope,request.signal);
          break;
        }
        case 'observe_world.route_preview': {
          if(!bot.observations.routePreview)throw new PlayerToolError('observationUnavailable','当前角色没有路线预览入口。');
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          const goal=walkingGoal(args),preview=bot.observations.routePreview(goal,request.signal);
          if(!matchesWalkingPreview(goal,preview))
            throw new PlayerToolError('invalidResult',goal.mode==='boat'?'航线与目标水域不符，请重新查询。':'预览与目标脚位不符，请重新查询。');
          result=preview;
          break;
        }
        case 'observe_world.block':
        case 'observe_world.workstation':
        case 'observe_world.interaction':
        case 'observe_world.redstone': {
          const observe=key==='observe_world.interaction'?bot.observations.interaction:
            key==='observe_world.redstone'?bot.observations.redstone:bot.observations.block;
          if(!observe)throw new PlayerToolError('observationUnavailable','当前角色没有对应的方块观察入口。');
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待世界同步。');
          const position={x:args.x,y:args.y,z:args.z,...(args.face===undefined?{}:{face:args.face})};
          const seen=observe(position,request.signal);
          if(seen?.position?.x!==args.x||seen.position.y!==args.y||seen.position.z!==args.z)
            throw new PlayerToolError('invalidResult','此观测与目标位置不符，请重新查看。');
          if(key==='observe_world.redstone'&&'block' in seen&&seen.block&&(!('kind' in seen)||seen.kind!==observedRedstoneKind(seen.block)))
            throw new PlayerToolError('invalidResult','红石状态与目标方块不符，请重新查看。');
          if(key==='observe_world.interaction'&&
            (args.face!==undefined&&seen.face!==null&&seen.face!==args.face||args.face===undefined&&seen.reason==='face_unreachable'))
            throw new PlayerToolError('invalidResult','交互条件与指定面不符，请重新查看。');
          if(key==='observe_world.workstation'){
            const block=finish('observe_world.block',seen);
            if(block.kind!=='result'||!block.data)throw new PlayerToolError('invalidResult','未取得工作站所在格的观察结果。');
            const observation=/** @type {import('../contracts/block-observation.js').BlockObservation} */(block.data);
            if(observation.dimension!==null&&observation.dimension!==bot.session.inspect().dimensionRef)
              throw new PlayerToolError('invalidResult','工作站观察与当前维度不符。');
            try{result=stationObservation(observation);}
            catch{throw new PlayerToolError('invalidResult','工作站外观与方块状态不符，请重新观察。');}
          }else result=seen;
          break;
        }
        case 'query_rules.workstation':return finish(key,acquired(bot,args.operationRef,'menu',args.cursor));
        case 'query_rules.materials':
        case 'query_rules.recipes': {
          if(!connection(bot).ready)throw new PlayerToolError('sessionNotReady','请先连接角色并等待配方同步。');
          let query=recipeQueries.get(bot);
          if(!query){
            if(!bot.openRecipeQuery)throw new PlayerToolError('observationUnavailable','当前角色没有同步配方查询入口。');
            query=bot.openRecipeQuery();
            recipeQueries.set(bot,query);
          }
          const {intent,roleRef,...selection}=args;
          result=key==='query_rules.materials'?
            queryMaterials(/** @type {import('../contracts/production-rules.js').MaterialsRequest} */(selection),query):query.list(selection);
          break;
        }
        case 'inspect_inventory.inventory': result = bot.observations.inventory(); break;
        case 'inspect_inventory.classify': {
          if(!bot.observations.classify)throw new PlayerToolError('observationUnavailable','当前角色没有库存分类入口。');
          const {intent,roleRef,...selection}=args;
          const data=bot.observations.classify(selection);
          if(!matchesClassification(selection,data))throw new PlayerToolError('invalidResult','库存分类与筛选条件或实际槽位不一致，请重新查看。');
          result=data;
          break;
        }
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
          if(args.acknowledgeTerminal===true)finish(key,{operation:projected,acknowledged:true});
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
            targetOperation: item ? projectOperation(bot, bot.queue.get(item.requestRef) ?? item) : null };
          // 先保留接纳时的快照。原动作要在异步退出后才能释放手或光标，
          // 让这条路径先运行，避免首次编译回执的校验器占用释放期限。
          if(result.accepted)await nextTurn();
          break;
        }
        case 'control_operations.stop_behavior': {
          const item=args.operationRef===undefined?ownOperations(bot).find(row=>row.status==='running'):
            operation(bot,args.operationRef);
          const owner=item&&operationRefs.get(publicRef(bot,item.requestRef));
          const target=owner&&(owner.behavior||owner.melee?.intent==='fight')?item:null;
          const accepted=target?.status==='running'&&!target.stopRequested&&bot.queue.cancel(target.requestRef);
          result={accepted,targetOperation:target?projectOperation(bot,bot.queue.get(target.requestRef)??target):null};
          if(accepted)await nextTurn();
          break;
        }
        case 'control_operations.release_item': {
          const held=heldCharges.get(bot);
          if(held&&(!args.operationRef||args.operationRef===held.ref)&&bot.launcherActions?.holds(held.owner)){
            const accepted=await bot.launcherActions.stop(held.owner,args.hand);
            if(!bot.launcherActions.holds(held.owner))heldCharges.delete(bot);
            const owner=operationRefs.get(held.ref);
            const original=owner?.bot===bot?bot.queue.get(owner.requestRef):null;
            result={accepted,targetOperation:original?projectOperation(bot,original):null};
            break;
          }
          const item = args.operationRef === undefined ? ownOperations(bot).find(entry=>entry.status==='running') : operation(bot,args.operationRef);
          const owner=item?operationRefs.get(publicRef(bot,item.requestRef)):null;
          const target = item && (owner?.ranged||owner?.fishing?.intent==='fish'||owner?.sustain||owner?.key==='use_item.eat'||owner?.supply?.unit==='hunger') ? item : null;
          const accepted = target?.status==='running' && !target.stopRequested && target.operationRef!==null &&
            (owner?.ranged?bot.launcherActions?.canCancel(target.operationRef,args.hand)===true&&bot.queue.cancel(target.requestRef):
              owner?.fishing?bot.itemActions?.releaseFishing?.(target.operationRef,args.hand)===true:
              owner?.sustain?bot.itemActions?.releaseSustainedItem?.(target.operationRef,args.hand)===true:
              bot.itemActions?.canReleaseItem?.(target.operationRef,args.hand)===true && bot.queue.cancel(target.requestRef));
          result = {accepted,targetOperation:target?projectOperation(bot,bot.queue.get(target.requestRef)??target):null};
          if(accepted)await nextTurn();
          break;
        }
        case 'control_operations.clear_pending': result = { cancelled: ownOperations(bot).filter(item => item.status === 'queued' && bot.queue.cancel(item.requestRef)).length }; break;
        case 'control_operations.stop_motion': {
          const direct = bot.motionControl?.stopMotion() ?? { stoppedDirectInput: false };
          const motionSet = motionRequests.get(bot);
          const activeMotion = ownOperations(bot).filter(item => motionSet?.has(item.requestRef)||
            item.operationRef!==null&&direct.stoppedOperations?.includes(item.operationRef));
          let cancelledQueuedCount = 0;
          /** @type {ReturnType<typeof projectOperation>|null} */ let interruptedOperation = null;
          for (const item of activeMotion) {
            if (item.status === 'queued') {
              if (bot.queue.cancel(item.requestRef)) cancelledQueuedCount++;
            } else if (item.status === 'running' || item.status === 'settling') {
              const stoppedOwner=item.operationRef!==null&&direct.stoppedOperations?.includes(item.operationRef);
              const cancelled=item.status==='running'&&!item.stopRequested&&bot.queue.cancel(item.requestRef);
              if(stoppedOwner||cancelled)interruptedOperation ??= projectOperation(bot, bot.queue.get(item.requestRef) ?? item);
            }
          }
          const stopped = direct.stoppedDirectInput || !!direct.stoppedOperations?.length || cancelledQueuedCount > 0 || interruptedOperation !== null;
          result = {
            stopped, stoppedDirectInput: direct.stoppedDirectInput, cancelledQueuedCount, interruptedOperation,
            message: stopped ? '已停止移动输入并取消相关移动操作。' : '当前没有活动中的移动输入或移动任务。'
          };
          break;
        }
        case 'interact_entity.dismount':
        case 'operate_block.wake': {
          const wake=key==='operate_block.wake',label=wake?'起床':'下车';
          const timeoutMs=args.timeoutMs??Math.min(maxTimeoutMs,wake?defaultWakeTimeoutMs:defaultDismountTimeoutMs);
          if(timeoutMs>maxTimeoutMs)throw new PlayerToolError('invalidParameters',label+'期限超出当前允许范围。');
          if(requests.has(request.requestKey))throw new PlayerToolError('requestConflict','此请求标识已用于其他动作。');
          const admitted=bot.session.inspect();
          const reply=directRequests.submit(request.requestKey,bot,{intent:wake?'wake':'dismount',timeoutMs},request.signal,async signal=>{
            if(signal.aborted||disposed)return finish(key,wake?wakeResult('cancelled'):dismountResult('cancelled'));
            const current=bot.session.inspect();
            if(!connection(bot).ready||current.sessionRef!==admitted.sessionRef||current.epoch!==admitted.epoch||
              current.dimensionEpoch!==admitted.dimensionEpoch||current.executionGeneration!==admitted.executionGeneration)
              return finish(key,wake?wakeResult('wakeUnavailable'):dismountResult('ridingUnavailable'));
            const budget=directBudget(timeoutMs,request.deadlineNanos,process.hrtime.bigint());
            if(budget<2)return finish(key,wake?wakeResult('expired'):dismountResult('expired'));
            if(!wake){
              if(!bot.dismountControl)throw new PlayerToolError('actionUnavailable','当前角色没有下车入口。');
              const result=await bot.dismountControl.dismount(budget,signal);
              if(!matchesDismount(result))throw new PlayerToolError('invalidResult','下车回执不一致，请先查看角色状态。',true);
              return finish(key,result);
            }
            if(!bot.wakeControl)throw new PlayerToolError('actionUnavailable','当前角色没有起床入口。');
            const answer=await bot.wakeControl.wake(budget,signal);
            if(!matchesWake(answer))throw new PlayerToolError('invalidResult','起床回执不一致，请先查看角色状态。',true);
            return finish(key,answer);
          });
          if(reply==='conflict')throw new PlayerToolError('requestConflict','此请求标识已用于其他角色或动作。');
          if(reply==='full')throw new PlayerToolError('actionUnavailable','正在处理的请求过多，请稍后再试。');
          return await reply;
        }
        case 'send_chat.send': {
          const timeoutMs=args.timeoutMs??Math.min(maxTimeoutMs,defaultChatTimeoutMs);
          if(timeoutMs>maxTimeoutMs)throw new PlayerToolError('invalidParameters','聊天期限超出当前允许范围。');
          if(requests.has(request.requestKey))throw new PlayerToolError('requestConflict','此请求标识已用于其他动作。');
          const control=bot.chatControl;
          if(!control)throw new PlayerToolError('actionUnavailable','当前角色没有聊天入口。');
          const admitted=bot.session.inspect();
          const chat=Object.freeze({message:args.message,channel:/** @type {const} */('public'),
            confirmEcho:args.confirmEcho===true,timeoutMs});
          const reply=directRequests.submit(request.requestKey,bot,chat,request.signal,async signal=>{
            if(signal.aborted||disposed)return finish(key,chatResult('cancelled'));
            const current=bot.session.inspect();
            if(!connection(bot).ready||current.sessionRef!==admitted.sessionRef||current.epoch!==admitted.epoch||
              current.dimensionEpoch!==admitted.dimensionEpoch||current.executionGeneration!==admitted.executionGeneration)
              return finish(key,chatResult('chatUnavailable'));
            const budget=directBudget(timeoutMs,request.deadlineNanos,process.hrtime.bigint());
            if(budget<2)return finish(key,chatResult('expired'));
            const response=await control.send(Object.freeze({...chat,timeoutMs:budget}),signal);
            if(!matchesChat(response,chat.confirmEcho))throw new PlayerToolError('invalidResult','聊天回执不一致，请先查看消息记录。',true);
            return finish(key,response);
          });
          if(reply==='conflict')throw new PlayerToolError('requestConflict','此请求标识已用于其他角色或动作。');
          if(reply==='full')throw new PlayerToolError('actionUnavailable','正在处理的请求过多，请稍后再试。');
          return await reply;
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
        case 'manage_inventory.drop':
        case 'manage_inventory.hotbar':
        case 'trade.execute':
        case 'access_object.offers':
        case 'access_object.workstation':
        case 'access_object.content':
        case 'access_object.container':
        case 'access_object.open':
        case 'operate_block.interact':
        case 'operate_block.plant':
        case 'operate_block.harvest':
        case 'operate_block.dig':
        case 'operate_block.place':
        case 'operate_block.treat':
        case 'build.blueprint':
        case 'build.shelter':
        case 'build.fence':
        case 'build.illuminate':
        case 'write_content.edit':
        case 'write_content.sign':
        case 'collect_resources.food':
        case 'collect_resources.gather':
        case 'collect_resources.items':
        case 'collect_resources.experience':
        case 'combat.load':
        case 'combat.charge':
        case 'combat.release':
        case 'combat.projectile':
        case 'combat.attack':
        case 'combat.fight':
        case 'interact_entity.interact':
        case 'interact_entity.tame':
        case 'interact_entity.breed':
        case 'interact_entity.care':
        case 'interact_entity.equipment':
        case 'interact_entity.display':
        case 'interact_entity.mount':
        case 'use_item.use':
        case 'operate_block.sleep':
        case 'operate_block.spawn_point':
        case 'operate_block.redstone':
        case 'collect_resources.fish':
        case 'use_item.cast':
        case 'use_item.reel':
        case 'use_item.defend':
        case 'use_item.sustain':
        case 'use_item.eat':
        case 'operate_workstation.craft':
        case 'operate_workstation.configure':
        case 'operate_workstation.process':
        case 'operate_workstation.smelt':
        case 'operate_workstation.collect':
        case 'manage_inventory.transfer':
        case 'manage_inventory.split':
        case 'manage_inventory.swap':
        case 'manage_inventory.organize':
        case 'manage_inventory.restock':
        case 'manage_inventory.arrange':
        case 'navigate.follow':
        case 'navigate.flee':
        case 'navigate.patrol':
        case 'navigate.pearl':
        case 'navigate.portal':
        case 'navigate.reach':
        case 'control_motion.jump':
        case 'wait_for.condition':
        case 'wait_for.duration': {
          const budgetMs = args.timeoutMs ?? maxTimeoutMs;
          if (budgetMs > maxTimeoutMs || (key === 'wait_for.duration'||key==='use_item.sustain'||key==='use_item.defend') && args.durationMs >= budgetMs) throw new PlayerToolError('invalidParameters', '目标时长必须小于本次动作期限。');
          if (name === 'operate_workstation' && (args.intent === 'craft' ? !bot.workstationActions?.craft :
              args.intent === 'configure' ? !bot.workstationActions?.prepareConfiguration :
              args.intent === 'process' ? !bot.workstationActions?.prepareProcess :
              args.intent === 'smelt' ? !bot.workstationActions?.smelt : !bot.workstationActions?.collect)) {
            throw new PlayerToolError('actionUnavailable','当前角色没有对应的工作站操作入口。');
          }
          if((key==='access_object.offers'||key==='trade.execute')&&(!bot.merchantActions||!bot.openEntityObservation))
            throw new PlayerToolError('actionUnavailable','当前角色不能访问商人。');
          if(key==='access_object.workstation'&&!bot.windowControl?.prepareStation)
            throw new PlayerToolError('actionUnavailable','当前角色没有设施访问入口。');
          if((key==='access_object.container'||key==='access_object.content')&&!bot.windowControl?.prepareContainer)
            throw new PlayerToolError('actionUnavailable','当前角色没有箱子访问入口。');
          if (key==='access_object.open'&&!bot.windowControl?.open)
            throw new PlayerToolError('actionUnavailable','当前角色没有窗口持有入口。');
          if(name==='build'&&(!bot.buildControl||key==='build.illuminate'&&!bot.buildControl.illuminate))throw new PlayerToolError('actionUnavailable','当前角色尚不能施工。');
          if(name==='write_content'&&!bot.bookControl)throw new PlayerToolError('actionUnavailable','当前角色尚不能编辑书籍。');
          const fishing=key==='use_item.cast'||key==='use_item.reel'||key==='collect_resources.fish'?fishingRequest(args):undefined;
          if(fishing&&!bot.itemActions?.prepareFishing)throw new PlayerToolError('actionUnavailable','当前角色无法操作鱼竿。');
          if(name==='collect_resources'&&!fishing&&(!bot.pickupControl||!bot.openEntityObservation||args.intent==='gather'&&!bot.pickupControl.prepareGather||
            args.intent==='food'&&!bot.pickupControl.prepareFood))
            throw new PlayerToolError('actionUnavailable','当前角色没有收集入口。');
          let ranged=name==='combat'&&isRangedIntent(args.intent)?rangedRequest(args):undefined;
          if(ranged&&(!bot.launcherActions||!bot.openEntityObservation))
            throw new PlayerToolError('actionUnavailable','当前角色尚不能使用远程武器。');
          const melee=key==='combat.attack'||key==='combat.fight'?meleeRequest(args):undefined;
          if(melee&&(!bot.meleeActions||!bot.openEntityObservation))
            throw new PlayerToolError('actionUnavailable','当前角色尚不能进行近战。');
          const care=name==='interact_entity'&&Object.hasOwn(entitySpecies,args.intent)?entityRequest(args):undefined;
          if(care&&(!bot.entityActions||!bot.openEntityObservation))
            throw new PlayerToolError('actionUnavailable','当前角色没有相应实体交互入口。');
          if(key==='interact_entity.mount'&&(!bot.mountControl||!bot.openEntityObservation))
            throw new PlayerToolError('actionUnavailable','当前角色没有载具交互入口。');
          const treating=key==='operate_block.treat'||key==='use_item.use';
          if(treating&&!bot.blockActions?.prepareTreatment)throw new PlayerToolError('actionUnavailable','当前角色不能进行方块处理。');
          if (name === 'operate_block' && (!bot.blockActions || (args.intent === 'dig' && !bot.blockActions.dig) ||
              (args.intent === 'plant' && !bot.blockActions.plant) || (args.intent === 'harvest' && !bot.blockActions.harvest) ||
              (['sleep','spawn_point'].includes(args.intent)&&!bot.blockActions.rest)||
              (args.intent === 'place' && !bot.blockActions.place) || (args.intent === 'redstone' && !bot.blockActions.redstone))) {
            throw new PlayerToolError('actionUnavailable', '当前角色没有对应的方块操作入口。');
          }
          if(key==='wait_for.condition'&&(
            args.condition==='block_state'&&!bot.observations.block||
            args.condition==='entity_visible'&&!bot.openEntityObservation||
            args.condition==='inventory_count'&&!bot.observations.classify))
            throw new PlayerToolError('actionUnavailable','当前角色缺少等待该条件需要的观察能力。');
          if (key === 'control_motion.jump' && !bot.motionControl) throw new PlayerToolError('actionUnavailable', '当前角色没有跳跃控制入口。');
          if(key==='navigate.flee'&&(!bot.motionControl?.flee||!bot.openEntityObservation))
            throw new PlayerToolError('actionUnavailable','当前角色不能从可见实体身边逃离。');
          if(key==='navigate.patrol'&&!bot.motionControl?.patrol)
            throw new PlayerToolError('actionUnavailable','当前角色没有巡逻入口。');
          if(key==='navigate.follow'){
            if(!bot.motionControl?.follow||!bot.openEntityObservation)
              throw new PlayerToolError('actionUnavailable','当前角色不能进行可见实体跟随。');
            if(args.holdMs!==undefined&&args.holdMs>=budgetMs)
              throw new PlayerToolError('invalidParameters','保持时间必须短于本次动作期限。');
          }
          if(key==='navigate.pearl'&&!bot.motionControl?.preparePearl)throw new PlayerToolError('actionUnavailable','当前角色无法使用末影珍珠传送。');
          if(key==='navigate.portal'&&!bot.motionControl?.portal)throw new PlayerToolError('actionUnavailable','当前角色不能经传送门跨维度导航。');
          if(key==='navigate.reach'&&args.mode==='rail'&&!bot.motionControl?.prepareRail)
            throw new PlayerToolError('actionUnavailable','当前角色没有矿车导航入口。');
          if(key==='navigate.reach'&&args.mode==='horse'&&!bot.motionControl?.prepareHorse)
            throw new PlayerToolError('actionUnavailable','当前角色没有骑马导航入口。');
           if(key==='navigate.reach'&&args.mode==='camel'&&!bot.motionControl?.prepareCamel)
             throw new PlayerToolError('actionUnavailable','当前角色没有骑骆驼导航入口。');
          if(key==='navigate.reach'&&args.mode==='boat'&&!bot.motionControl?.prepareBoat)
            throw new PlayerToolError('actionUnavailable','当前角色没有木船驾驶入口。');
           if (key === 'navigate.reach' && args.mode !== 'rail' && args.mode !== 'boat' && args.mode !== 'horse' && args.mode !== 'camel' && !bot.motionControl?.reach) throw new PlayerToolError('actionUnavailable', '当前角色没有步行导航入口。');
          if((key==='use_item.sustain'||key==='use_item.defend')&&!bot.itemActions?.prepareSustain)
            throw new PlayerToolError('actionUnavailable','当前角色没有持续使用入口。');
          if (key === 'use_item.eat' && !bot.itemActions?.prepareEat) throw new PlayerToolError('actionUnavailable','当前角色没有进食操作入口。');
          if (key.startsWith('manage_inventory.') && (!bot.inventoryActions ||
            key === 'manage_inventory.drop' && !bot.inventoryActions.prepareDrop ||
            key === 'manage_inventory.arrange' && !bot.inventoryActions.prepareArrangement ||
            (key==='manage_inventory.organize'||key==='manage_inventory.restock')&&!bot.inventoryActions.prepareStock ||
            (key==='manage_inventory.equip'||key==='manage_inventory.unequip') && !bot.inventoryActions.equipment ||
            key === 'manage_inventory.hotbar' && !bot.inventoryActions.hotbar || key === 'manage_inventory.split' && !bot.inventoryActions.split || key === 'manage_inventory.swap' && !bot.inventoryActions.swap)) {
            throw new PlayerToolError('actionUnavailable', '当前角色没有对应库存操作入口。');
          }
          const normalized = Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b)));
          const fingerprint = createHash('sha256').update(JSON.stringify({ name, args: normalized })).digest('hex');
          if(directRequests.has(request.requestKey))throw new PlayerToolError('requestConflict','此请求标识已用于其他动作。');
          const previous = requests.get(request.requestKey);
          if (previous && (previous.bot !== bot || previous.fingerprint !== fingerprint)) throw new PlayerToolError('requestConflict', '此请求标识已用于其他动作。');
          if (previous) { if (!previous.receipt) throw new PlayerToolError('actionUnavailable', '原请求仍在接纳，请查询原操作。', true); result = previous.receipt; break; }
          if (!connection(bot).ready) throw new PlayerToolError('sessionNotReady', '角色尚未完成游戏状态同步，请先连接并重新查询连接状态。');
          // 同键重放只读原受理回执。新出手才解析尚可用的蓄力与角色归属。
          /** @type {object|undefined} */let launcherOwner=ranged?Object.freeze({}):undefined;
          if(ranged?.operationRef){
            const held=heldCharges.get(bot),origin=operationRefs.get(ranged.operationRef);
            const previous=held?.ref===ranged.operationRef?held:
              origin?.bot===bot&&origin.ranged?.intent==='charge'?{owner:origin.launcherOwner,input:origin.ranged}:null;
            if(!previous?.owner||!previous.input.weapon)throw new PlayerToolError('operationNotFound','请指定本角色的蓄力操作。');
            if(ranged.weapon&&ranged.weapon!==previous.input.weapon)throw new PlayerToolError('invalidParameters','武器须与原蓄力操作相同。');
            launcherOwner=previous.owner;
            ranged=inheritCharge(ranged,previous.input);
          }
          const pinned=key==='trade.execute'&&args.offerRef!==undefined;
          const original=pinned?quoteFor(bot,args.offerRef):null,quote=original?.quote;
          if(pinned&&!quote)
            throw new PlayerToolError('observationUnavailable','没有此角色可核实的原报价，请重新访问商人。');
          const prior=args.replaceOperationRef===undefined?null:replacement(bot,args.replaceOperationRef);
          const requestRef = randomUUID();
          /** @type {(value:Operation|null)=>void} */ let resolveDone = () => {};
          /** @type {(error:unknown)=>void} */ let rejectDone = () => {};
          const done = new Promise(/** @param {(value:Operation|null)=>void} resolve */ (resolve,reject) => { resolveDone = resolve; rejectDone = reject; });
          void done.catch(() => {});
          const ownedRequest = { bot, requestRef, fingerprint, receipt: /** @type {Result|null} */ (null), done, stopRequested: false };
          requests.set(request.requestKey, ownedRequest);
          const ref = randomUUID(), entries = byBot.get(bot) ?? new Map();
          /** @type {import('../contracts/drop.js').DropInput|undefined} */
          const drop=key==='manage_inventory.drop'?Object.freeze({item:args.item,from:args.from,
            ...(args.count===undefined?{amountMode:args.amountMode}:{count:args.count})}):undefined;
          const slots = key === 'manage_inventory.arrange' ? new Set(/** @type {import('../contracts/arrangement.js').ArrangeRequest} */(args).layout.map(target=>target.slot)) : undefined;
          const sustain=key==='use_item.sustain'||key==='use_item.defend'?sustainRequest(args):undefined;
          const goal = key === 'use_item.eat' ? {item:args.item,hand:args.hand,count:args.count,targetFood:args.targetFood,allowWhenFull:args.allowWhenFull} : undefined;
          /** @type {import('../contracts/book-writing.js').BookRequest|undefined} */
          const book=name!=='write_content'?undefined:args.intent==='edit'?
            Object.freeze({slot:args.slot,page:args.page??1,text:args.text}):Object.freeze({slot:args.slot,title:args.title});
          const lighting=key==='build.illuminate'?illuminationRequest(args)??undefined:undefined;
          const structure=name==='build'&&!lighting?structureRequest(args)??undefined:undefined;
          if(name==='build'&&!structure&&!lighting)throw new PlayerToolError('invalidParameters','施工范围或模板不完整。');
          const writing=book?{slot:book.slot,page:book.page}:undefined;
          const supply=key==='collect_resources.food'?foodRequest(args):undefined;
          const batch=key==='collect_resources.gather'?gatherRequest(args):undefined;
          const pickup=name==='collect_resources'&&!fishing&&!batch&&!supply?/** @type {import('../contracts/pickup.js').PickupRequest} */(Object.freeze({
            unit:args.unit??(args.intent==='items'?'items':'orbs'),count:args.count??1,radius:args.radius??8,
            entityRef:args.entityRef,likeSlot:args.likeSlot,fixedPosition:args.fixedPosition===true,strictQuantity:args.strictQuantity===true,
            ...(args.item===undefined?{}:{item:args.item.includes(':')?args.item:'minecraft:'+args.item})})):undefined;
          const mount=key==='interact_entity.mount'?/** @type {import('../contracts/mount.js').MountRequest} */(Object.freeze({
            ...(args.entityRef!==undefined?{entityRef:args.entityRef}:{nearest:args.nearest,radius:args.radius??8}),
            fixedPosition:args.fixedPosition===true})):undefined;
          const treatment=treating?treatmentRequest(args):undefined;
          const rest=key==='operate_block.sleep'||key==='operate_block.spawn_point'?
            /** @type {import('../contracts/rest.js').RestRequest} */(Object.freeze({goal:args.goal??(args.intent==='sleep'?'sleep':'set'),
              ...(args.x===undefined?{}:{x:args.x,y:args.y,z:args.z}),...(args.radius===undefined?{}:{radius:args.radius}),
              fixedPosition:args.fixedPosition===true})):undefined;
          const redstone=key==='operate_block.redstone'?/** @type {import('../contracts/redstone.js').RedstoneRequest} */(args):undefined;
          const condition=key==='wait_for.condition'?/** @type {import('../contracts/game-condition.js').GameCondition} */(args):undefined;
          const walk=key==='navigate.reach'?walkingGoal(args):undefined;
          const behavior=navigationBehavior(key,args);
          const station=name==='operate_workstation'?{materials:args.materials,
            configuration:key==='operate_workstation.configure'?crafterRequest(args):undefined,
            cut:key==='operate_workstation.process'?/** @type {import('../contracts/player-application.js').CraftActionRequest} */(args):undefined,target:args.x===undefined?null:{x:args.x,y:args.y,z:args.z},
            sampleItems:/** @type {import('../contracts/craft-materials.js').CraftSampleItems|null} */(null),
            fixed:args.fixedPosition===true||args.windowRef!==undefined}:undefined;
          const stock=key==='manage_inventory.organize'||key==='manage_inventory.restock'?stockRequest(args):undefined;
          const contents=key==='access_object.container'||key==='access_object.content'||key==='access_object.workstation'?Object.freeze({x:args.x,y:args.y,z:args.z}):undefined;
          const containerFixed=(slots||stock||contents)&&args.x!==undefined?args.fixedPosition===true:undefined;
          const opening=key==='access_object.open';
          const crop=key==='operate_block.plant'||key==='operate_block.harvest'?
            /** @type {import('../contracts/block-work.js').DigRequest|import('../contracts/block-work.js').PlaceRequest} */(args):undefined;
          const interaction=opening||key==='operate_block.interact'?{x:args.x,y:args.y,z:args.z,fixed:args.fixedPosition===true}:undefined;
          const admittedSession=bot.session.inspect();
          const pearl=key==='navigate.pearl'?pearlGoal(args):undefined;
          const passage=key==='navigate.portal'?portalPassage(args,admittedSession):undefined;
          const merchant=key==='access_object.offers'?offerRequest(args):key==='trade.execute'?
            (quote?tradeRequest(args,quote):tradeGoal(args)):undefined;
          const offers=merchant?.intent==='offers'?createAccessedOffers(ref,admittedSession,merchant):undefined;
          const menu=key==='access_object.workstation'?createAccessedWorkstation(ref,admittedSession,args.workstation):undefined;
          const page=key==='access_object.content'?createAccessedPage(ref,admittedSession,args.slot,args.page??1):undefined;
          entries.set(requestRef, ref); byBot.set(bot, entries); operationRefs.set(ref, { bot, requestRef, key, page, menu, merchant, offers, passage, pearl, slots, stock, containerFixed, goal, sustain, fishing, structure, lighting, writing, supply, batch, pickup, care, melee, ranged, launcherOwner, mount, treatment, rest, redstone, walk, launch:args.launch===true, behavior, interaction, condition, station, crop, drop, contents });
          if (key.startsWith('control_motion.')||walk||behavior||passage||pearl) {
            const set = motionRequests.get(bot) ?? new Set();
            set.add(requestRef); motionRequests.set(bot, set);
          }
          eventSessions.set(requestRef, Object.freeze({ sessionRef: admittedSession.sessionRef, epoch: admittedSession.epoch }));
          let job;
          try {
            if (disposed || request.signal.aborted) throw new PlayerToolError('cancelled', '调用已经取消。');
            const windowScoped = merchant || structure || lighting || book || supply || batch || pickup || care || melee || ranged || mount || treating || rest || opening || sustain || fishing || key === 'use_item.eat' || name === 'operate_workstation' || ['manage_inventory.transfer', 'manage_inventory.split', 'manage_inventory.swap', 'manage_inventory.equip', 'manage_inventory.unequip'].includes(key);
            const submittedWindow = windowScoped ? bot.inventoryActions?.currentWindowRef?.() : undefined;
            const submittedGeneration = merchant||fishing||sustain||key === 'use_item.eat'||station||opening||rest||care||melee||ranged||mount||structure||lighting||book||supply||batch||pickup||treating ? bot.itemActions?.currentWindowGeneration() : undefined;
            const build=structure?bot.buildControl?.prepare(structure):lighting?bot.buildControl?.illuminate?.(lighting):undefined;
            const writeBook=book?bot.bookControl?.prepare(book):undefined;
            const collect=supply?bot.pickupControl?.prepareFood?.(supply):batch?bot.pickupControl?.prepareGather?.(batch):
              pickup?bot.pickupControl?.prepare(pickup):undefined;
            /** @type {import('../contracts/player-application.js').PreparedCraft|undefined} */
            let preparedBatch;
            const configure=station?.configuration?bot.workstationActions?.prepareConfiguration?.(station.configuration):undefined;
            if(station?.configuration&&!configure)throw new PlayerToolError('actionUnavailable','无法准备自动合成器访问。');
            if(key==='operate_workstation.process'||key==='operate_workstation.craft'&&args.materials&&Object.values(args.materials).some(rule=>rule.likeSlot!==undefined)){
              const {intent,roleRef,timeoutMs,...input}=args;
              const request=/** @type {import('../contracts/player-application.js').CraftActionRequest} */(input);
              preparedBatch=intent==='process'?bot.workstationActions?.prepareProcess?.(request):bot.workstationActions?.prepareCraft?.(request);
              if(!preparedBatch)throw new PlayerToolError('actionUnavailable',intent==='process'?'当前角色无法准备切石加工。':'当前角色无法绑定合成原料样本。');
              if(station&&preparedBatch.sampleItems)station.sampleItems=Object.freeze({...preparedBatch.sampleItems});
            }
            const treat=treatment?bot.blockActions?.prepareTreatment?.(treatment):undefined;
            const rail=walk?.mode==='rail'?bot.motionControl?.prepareRail?.(walk,args.launch===true):undefined;
            const horse=walk?.mode==='horse'?bot.motionControl?.prepareHorse?.(walk):undefined;
             const camel=walk?.mode==='camel'?bot.motionControl?.prepareCamel?.(walk):undefined;
            const boat=walk?.mode==='boat'?bot.motionControl?.prepareBoat?.(walk):undefined;
            const travel=pearl?bot.motionControl?.preparePearl?.(pearl.request,pearl.receive):undefined;
            if(pearl&&typeof travel!=='function')throw new PlayerToolError('actionUnavailable','无法绑定末影珍珠的来源。');
            const visit=merchant?bot.merchantActions?.prepare(merchant,offers?.receive,original?.current):undefined;
            if(merchant&&typeof visit!=='function')throw new PlayerToolError('actionUnavailable','无法准备访问商人。');
            const launcher=ranged&&launcherOwner?bot.launcherActions?.prepare(ranged,launcherOwner):undefined;
            if(ranged&&typeof launcher!=='function')throw new PlayerToolError('actionUnavailable','未能绑定本次远程武器操作。');
            const attack=melee?bot.meleeActions?.prepare(melee):undefined;
            if(melee&&typeof attack!=='function')throw new PlayerToolError('actionUnavailable','未能绑定本次近战的目标和武器。');
            const actOnEntity=care?bot.entityActions?.prepare(care):undefined;
            if(care&&typeof actOnEntity!=='function')throw new PlayerToolError('actionUnavailable','无法准备实体交互。');
            const angling=fishing?bot.itemActions?.prepareFishing?.(fishing):undefined;
            if(fishing&&typeof angling!=='function')throw new PlayerToolError('actionUnavailable','无法准备钓鱼。');
            const hold=sustain?bot.itemActions?.prepareSustain?.(sustain):undefined;
            if(sustain&&typeof hold!=='function')throw new PlayerToolError('actionUnavailable','无法准备持续使用。');
            const eat = key === 'use_item.eat' ? prepareEat(bot,args) : undefined;
            const listContents=!contents?undefined:menu?bot.windowControl?.prepareStation?.(contents,args.fixedPosition===true,menu.receive,args.workstation):
              bot.windowControl?.prepareContainer?.(contents,args.fixedPosition===true,page?.request);
            if(contents&&typeof listContents!=='function')throw new PlayerToolError('actionUnavailable','当前无法绑定目标窗口。');
            const discard=drop?bot.inventoryActions?.prepareDrop?.(drop):undefined;
            if(drop&&typeof discard!=='function')throw new PlayerToolError('actionUnavailable','当前无法绑定丢弃来源。');
            const arrange = key === 'manage_inventory.arrange'||stock ? prepareArrangement(bot,args,stock) : undefined;
            const replace=prior?{...prior,permitted:()=>!disposed&&!ownedRequest.stopRequested&&
              !requestAdmission(request,process.hrtime.bigint())}:undefined;
            job = bot.queue.enqueue({ requestRef, fingerprint, scope: bot.actionAuthorization, budgetMs, replace, execute: async context => {
              if(travel){
                if(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration)
                  return pearlStopped('stale');
                return travel(context);
              }
              if (walk||behavior||passage) {
                if(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration)
                   return createActionResult('unmet',{arrived:false,position:null,sentToServer:false,message:(walk?.mode==='horse'?'骑马行程 · ':walk?.mode==='camel'?'骑骆驼行程 · ':walk?.mode==='boat'?'木船航行 · ':walk?.mode==='rail'?'矿车行程 · ':'')+'排队期间角色或维度已变化，请重新查看位置。'});
                if(passage){
                  const traverse=bot.motionControl?.portal;
                  if(!traverse)throw new PlayerToolError('actionUnavailable','当前角色无法通行传送门。');
                  return traverse(passage.request,context,passage.receive);
                }
                if(behavior?.kind==='patrol'){
                  const run=bot.motionControl?.patrol;
                  if(!run)throw new PlayerToolError('actionUnavailable','当前角色无法继续巡逻。');
                  return run(behavior.goal,context);
                }
                if(behavior){
                  const {list,read}=entityQuery(bot);
                  if(behavior.kind==='flee'&&bot.motionControl?.flee)return bot.motionControl.flee(behavior.goal,context,{list,read});
                  if(behavior.kind==='follow'&&bot.motionControl?.follow)return bot.motionControl.follow(behavior.goal,context,{list,read});
                  throw new PlayerToolError('actionUnavailable','当前角色无法继续移动。');
                }
                if(walk?.mode==='rail'){
                  if(!rail)throw new PlayerToolError('actionUnavailable','矿车乘坐状态未就绪。');
                  return rail(context);
                }
                if(walk?.mode==='horse'){
                  if(!horse)throw new PlayerToolError('actionUnavailable','骑马状态未就绪。');
                  return horse(context);
                }
                if(walk?.mode==='camel'){
                  if(!camel)throw new PlayerToolError('actionUnavailable','骑骆驼状态未就绪。');
                  return camel(context);
                }
                if(walk?.mode==='boat'){
                  if(!boat)throw new PlayerToolError('actionUnavailable','木船乘坐状态未就绪。');
                  return boat(context);
                }
                const reach=bot.motionControl?.reach;
                if(!walk||!reach)throw new PlayerToolError('actionUnavailable','当前角色没有步行导航入口。');
                return reach(walk,context);
              }
              if (listContents) return listContents(context);
              if (discard) return discard(context);
              if (arrange) return arrange(context);
              if(sustain&&hold||fishing&&angling){
                const stale=admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration||
                  submittedGeneration==null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration||
                  bot.inventoryActions?.currentWindowRef?.()!==submittedWindow;
                if(fishing&&angling){
                  if(stale)return fishing.intent==='fish'?fishingResult(fishing,'stale'):rodResult(rodFacts(fishing),'stale');
                  return angling(context);
                }
                if(!sustain||!hold)throw new PlayerToolError('actionUnavailable','持续使用入口不可用。');
                if(stale)return createActionResult('unmet',{...initialSustain(sustain),reason:'stale',message:sustainMessage('stale')});
                return hold(context);
              }
              if (eat) {
                const actions = /** @type {NonNullable<Bot['itemActions']>} */ (bot.itemActions);
                const reason = admittedSession.sessionRef !== context.sessionRef || admittedSession.epoch !== context.epoch ||
                  admittedSession.dimensionEpoch !== context.dimensionEpoch ? 'stale' :
                  submittedGeneration == null ? 'inventoryUnavailable' : actions.currentWindowGeneration() !== submittedGeneration ||
                  bot.inventoryActions?.currentWindowRef?.() !== submittedWindow ? 'windowChanged' : null;
                if (reason) {
                  return createActionResult('unmet', {
                    item:args.item ?? null, hand:args.hand ?? null, consumedCount:0, confirmedCount:0, foodBefore:null, foodAfter:null,
                    inventoryConfirmed:false, foodConfirmed:false, sentToServer:false, reason, message:eatingMessage(reason)
                  });
                }
                return eat(context);
              }
              if(structure||lighting||book||supply||batch||pickup){
                if(batch?.strictQuantity)return gatherResult(batch,'strict');
                if(pickup?.strictQuantity)return pickupResult(pickup,'strict');
                const changed=admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration;
                const busy=submittedWindow||submittedGeneration==null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration||
                  bot.inventoryActions?.currentWindowRef?.()!==submittedWindow;
                if(lighting){
                  if(changed||busy)return illuminationResult(lighting,'changed');
                  return build?build(context):illuminationResult(lighting,'unavailable');
                }
                if(structure){
                  if(changed||busy)return buildResult(structure,'changed');
                  return build?build(context):buildResult(structure,'unavailable');
                }
                if(book){
                  if(changed||busy)return bookResult(book,'changed');
                  return writeBook?writeBook(context):bookResult(book,'unavailable');
                }
                if(supply&&(changed||busy))return foodResult(supply,'changed');
                if(batch&&(changed||busy))return gatherResult(batch,'changed');
                if(pickup&&(changed||busy))return pickupResult(pickup,changed?'changed':'busy');
                const {list,read,resolveVisible}=entityQuery(bot);
                if(collect&&resolveVisible)return collect(context,{list,read,resolve:resolveVisible});
                if(pickup)return pickupResult(pickup,'unavailable');
                if(batch)return gatherResult(batch,'unavailable');
                if(supply)return foodResult(supply,'unavailable');
              }
              if(merchant&&visit){
                const data=initialMerchant(merchant);
                if(original&&!original.current())return merchantResult(data,'priceChanged');
                if(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration)
                  return merchantResult(data,'changed');
                if(submittedWindow||submittedGeneration==null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration||
                  bot.inventoryActions?.currentWindowRef?.()!==submittedWindow)return merchantResult(data,'windowChanged');
                const {list,resolveVisible}=entityQuery(bot);
                if(!resolveVisible)return merchantResult(data,'unavailable');
                return visit(context,{list,resolve:resolveVisible});
              }
              if(ranged&&launcher&&launcherOwner){
                const data=initialRanged(ranged);
                if(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration)
                  return rangedResult(data,'changed');
                if(submittedWindow||submittedGeneration==null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration||
                  bot.inventoryActions?.currentWindowRef?.()!==submittedWindow)return rangedResult(data,'windowChanged');
                const {list,resolveVisible}=entityQuery(bot);
                if(!resolveVisible)return rangedResult(data,'unavailable');
                const value=await launcher(context,{list,resolve:resolveVisible});
                if(ranged.intent==='charge'&&bot.launcherActions?.holds(launcherOwner)){
                  if(disposed||context.signal.aborted)await bot.launcherActions.stop(launcherOwner);
                  else if(ranged.weapon)heldCharges.set(bot,{ref,owner:launcherOwner,input:ranged});
                }else if(ranged.operationRef&&heldCharges.get(bot)?.owner===launcherOwner&&!bot.launcherActions?.holds(launcherOwner))
                  heldCharges.delete(bot);
                return value;
              }
              if(melee&&attack){
                const data=initialMelee(melee);
                if(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration)
                  return meleeResult(data,'changed');
                if(submittedWindow||submittedGeneration==null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration||
                  bot.inventoryActions?.currentWindowRef?.()!==submittedWindow)return meleeResult(data,'windowChanged');
                const {list,resolveVisible}=entityQuery(bot);
                if(!resolveVisible)return meleeResult(data,'unavailable');
                return attack(context,{list,resolve:resolveVisible});
              }
              if(care&&actOnEntity){
                const data=initialEntity(care);
                const refused=(/** @type {string} */ reason)=>care.intent==='breed'?breedingResult(data,reason):entityResult(data,reason);
                if(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration)
                  return refused('changed');
                if(submittedWindow||submittedGeneration==null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration||
                  bot.inventoryActions?.currentWindowRef?.()!==submittedWindow)return refused('windowChanged');
                const {list,resolveVisible}=entityQuery(bot);
                if(!resolveVisible)return refused('unavailable');
                return actOnEntity(context,{list,resolve:resolveVisible});
              }
              if(mount){
                const ref=mount.entityRef??null;
                if(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration)
                  return mountResult(ref,'changed');
                if(submittedWindow||submittedGeneration==null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration||
                  bot.inventoryActions?.currentWindowRef?.()!==submittedWindow)return mountResult(ref,'windowChanged');
                const {list,resolveVisible}=entityQuery(bot);
                if(!bot.mountControl||!resolveVisible)return mountResult(ref,'unavailable');
                return bot.mountControl.mount(mount,context,{list,resolve:resolveVisible});
              }
              if(treatment){
                const data=initialTreatment(treatment);
                if(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration)
                  return treatmentResult(data,'changed');
                if(submittedWindow||submittedGeneration!==undefined&&
                  (submittedGeneration===null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration)||
                  bot.inventoryActions?.currentWindowRef?.()!==submittedWindow)
                  return treatmentResult(data,'window_changed');
                if(!treat)return treatmentResult(data,'not_ready');
                return treat(context);
              }
              if(rest){
                const stale=admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration;
                if(stale)return restResult(initialRest(rest),'changed');
                if(submittedWindow||submittedGeneration!==undefined&&
                  (submittedGeneration===null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration)||
                  bot.inventoryActions?.currentWindowRef?.()!==submittedWindow)
                  return restResult(initialRest(rest),'window_changed');
                const run=bot.blockActions?.rest;
                if(!run)return restResult(initialRest(rest),'not_ready');
                return run(rest,context);
              }
              if(opening){
                const target={x:args.x,y:args.y,z:args.z};
                const stale=admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration;
                const changed=submittedGeneration!==undefined&&(submittedGeneration===null||
                  bot.itemActions?.currentWindowGeneration()!==submittedGeneration)||
                  submittedWindow!==undefined&&bot.inventoryActions?.currentWindowRef?.()!==submittedWindow;
                if(stale||changed||submittedWindow)return createActionResult('unmet',{position:target,block:null,face:null,hitPoint:null,hand:'main',
                  sentToServer:false,windowRef:null,confirmation:null,reason:stale?'stale':changed?'windowChanged':'windowInUse'});
                const open=bot.windowControl?.open;
                if(!open)throw new PlayerToolError('actionUnavailable','当前角色没有窗口持有入口。');
                return open(target,context,args.leaseMs??30000,args.fixedPosition);
              }
              if (station&&(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration||
                submittedGeneration!==undefined&&(submittedGeneration===null||bot.itemActions?.currentWindowGeneration()!==submittedGeneration)))
                throw new PlayerToolError('actionUnavailable','排队期间角色或工作站窗口已改变，请重新查看。');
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
                if(intent==='configure'){
                  if(!configure)throw new PlayerToolError('actionUnavailable','自动合成器访问已失效。');
                  return configure(context);
                }
                if(preparedBatch)return preparedBatch.run(context);
                return actions.craft(/** @type {import('../contracts/player-application.js').CraftActionRequest} */(input),context);
              }
              if (name === 'operate_block') {
                const actions = /** @type {NonNullable<Bot['blockActions']>} */ (bot.blockActions);
                const {intent,roleRef,timeoutMs,...input} = args;
                if (intent === 'redstone') return /** @type {NonNullable<typeof actions.redstone>} */ (actions.redstone)(/** @type {import('../contracts/redstone.js').RedstoneRequest} */ (input),context);
                if (intent === 'plant') return /** @type {NonNullable<typeof actions.plant>} */ (actions.plant)(/** @type {import('../contracts/block-work.js').PlaceRequest} */ (input),context);
                if (intent === 'harvest') return /** @type {NonNullable<typeof actions.harvest>} */ (actions.harvest)(/** @type {import('../contracts/block-work.js').DigRequest} */ (input),context);
                if (intent === 'dig') return /** @type {NonNullable<typeof actions.dig>} */ (actions.dig)(/** @type {import('../contracts/block-work.js').DigRequest} */ (input),context);
                if (intent === 'place') return /** @type {NonNullable<typeof actions.place>} */ (actions.place)(/** @type {import('../contracts/block-work.js').PlaceRequest} */ (input),context);
                const target={x:args.x,y:args.y,z:args.z};
                if(admittedSession.sessionRef!==context.sessionRef||admittedSession.epoch!==context.epoch||
                  admittedSession.dimensionEpoch!==context.dimensionEpoch||admittedSession.executionGeneration!==context.executionGeneration)
                  return createActionResult('unmet',{position:target,block:null,face:null,hitPoint:null,hand:'main',
                    sentToServer:false,windowRef:null,confirmation:null,reason:'stale'});
                return actions.interact(target,context,args.fixedPosition);
              }
              if (key === 'control_motion.jump') {
                return await /** @type {NonNullable<Bot['motionControl']>} */ (bot.motionControl).jump(args, context);
              }
              if(condition)return waitForCondition(condition,context,admittedSession,{
                getSession:bot.session.inspect,observations:bot.observations,
                entity:(ref,signal)=>entityQuery(bot).read(ref,signal),
                inventoryCount:item=>{
                  const result=bot.observations.classify?.({item});
                  if(result?.status!=='complete'||result.unknownSlots.length||!matchesClassification({item},result))return null;
                  return result.groups.reduce((count,group)=>count+group.count,0);
                }
              });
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
            if(error instanceof ActionQueueError&&error.code==='operationNotRunning'&&error.admission==='rejected')
              throw new PlayerToolError('operationNotRunning','原行为已经停止或发生变化。');
            throw new PlayerToolError('actionUnavailable', '角色尚未就绪、队列已满或请求冲突；请先查询操作。', !(error instanceof ActionQueueError && error.admission === 'rejected'));
          }
          const operation = projectOperation(bot, job.snapshot());
          const receipt = finish(key, ['queued', 'running'].includes(operation.state) ?
            { kind: 'accepted', operation: { ref, state: operation.state } } :
            { kind: 'result', operation: { ref, state: operation.state }, outcome: operation.outcome,
              ...('data' in operation ? { data: operation.data } : {}), ...(operation.error ? { error: operation.error } : {}) });
          ownedRequest.receipt = receipt;
          if (disposed || ownedRequest.stopRequested || request.signal.aborted) bot.queue.cancel(requestRef);
          result = receipt; break;
        }
        default: throw new PlayerToolError('capabilityUnavailable', '此意图的游戏执行尚不可用。');
      }
    } catch (error) {
      if (error instanceof PlayerToolError) throw error;
      if(error instanceof NotificationRuleError)throw new PlayerToolError('invalidParameters',error.message);
      if (error instanceof ItemRulesError||error instanceof BlockScanError||error instanceof EntityObservationError) throw new PlayerToolError(error.code, error.message);
      throw new PlayerToolError('observationUnavailable', '角色当前没有可用的对应游戏状态。');
    }
    const finalAdmission = disposed ? 'cancelled' : requestAdmission(request, process.hrtime.bigint());
    if (finalAdmission) throw new PlayerToolError(finalAdmission, '调用已取消或过期，请查询当前操作。', true);
    const projected=finish(key,result);
    if(key==='observe_world.build_preview'&&(projected.kind!=='result'||!projected.data||
      !matchesPlacementRequest(/** @type {import('../contracts/build-preview.js').PlacementPage} */(projected.data),
        args,bot.session.inspect().dimensionRef)))
      throw new PlayerToolError('invalidResult','放置候选与指定条件不符，请重新查询。');
    if(key==='observe_world.lighting_preview'&&(projected.kind!=='result'||!projected.data||
      !matchesLightingRequest(/** @type {import('../contracts/lighting-preview.js').LightingPage} */(projected.data),
        args,bot.session.inspect().dimensionRef)))
      throw new PlayerToolError('invalidResult','照明预览与所选区域或间距不符，请重新查询。');
    if(key==='observe_world.region'&&(projected.kind!=='result'||!projected.data||
      !matchesRegionRequest(/** @type {import('../contracts/region.js').RegionPage} */(projected.data),args,bot.session.inspect().dimensionRef)))
      throw new PlayerToolError('invalidResult','区域回执与指定范围不符，请重新查询。');
    return projected;
  }
  /** 仅传输层尚未交付结果时的取消；已受理操作另由control_operations控制。
   * @param {string} requestKey */
  function cancelRequest(requestKey) {
    if(directRequests.has(requestKey))return directRequests.cancel(requestKey);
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
    try{notifications.dispose();}catch{failed=true;}
    noticeSources.clear();
    for(const query of recipeQueries.values())try{query.dispose();}catch{failed=true;}
    recipeQueries.clear();
    for(const query of blockScans.values())try{query.dispose();}catch{failed=true;}
    blockScans.clear();
    for(const query of regionQueries.values())try{query.dispose();}catch{failed=true;}
    regionQueries.clear();
    for(const query of lightingQueries.values())try{query.dispose();}catch{failed=true;}
    lightingQueries.clear();
    for(const query of placementQueries.values())try{query.dispose();}catch{failed=true;}
    placementQueries.clear();
    for(const query of entityQueries.values())try{query.dispose();}catch{failed=true;}
    entityQueries.clear();
    for (const item of owned) {
      item.stopRequested = true;
      try { item.bot.queue.cancel(item.requestRef); } catch { failed = true; }
    }
    void Promise.allSettled([...owned.map(item=>item.done),directRequests.dispose()]).then(async results => {
      for(const [bot,held] of heldCharges){
        try{
          if(bot.launcherActions?.holds(held.owner)&&!await bot.launcherActions.stop(held.owner))failed=true;
        }catch{failed=true;}
      }
      heldCharges.clear();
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
  return Object.freeze({ listTools: getPlayerToolSpecs, call, cancelRequest, getAcceptedOperation, events, dispose });
}
