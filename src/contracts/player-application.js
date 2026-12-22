/** @typedef {Readonly<{schemaVersion:number,sequence:number,type:string,snapshot:import('./kernel.js').SessionSnapshot,reason:string}>} PlayerLifecycleEvent */
/** @typedef {Readonly<{requestKey:string,signal:AbortSignal,deadlineNanos?:bigint}>} PlayerRequest */
/** @typedef {Readonly<Record<string,unknown>>} PlayerData */
/** @typedef {Readonly<{ref:string,state:string}>} PlayerOperation */
/** @typedef {Readonly<{code:string,message:string,retry:'safe'|'inspect_first'|'never'}>} PlayerError */
/** @typedef {Readonly<{kind:'accepted',operation?:PlayerOperation,data?:PlayerData}>} PlayerAccepted */
/** @typedef {Readonly<{kind:'result',outcome:'achieved'|'partial'|'unmet'|'unknown'|'not_applicable',operation?:PlayerOperation,data?:PlayerData,error?:PlayerError}>} PlayerOutcome */
/** @typedef {Readonly<{kind:'rejected',error:PlayerError}>} PlayerRejected */
/** 具体data结构与必需字段由同源逐意图JSON Schema约束。 @typedef {PlayerAccepted|PlayerOutcome|PlayerRejected} PlayerResult */
/** @typedef {Readonly<{dimension:string|null,feet:import('./kernel.js').Position|null,onGround:boolean|null,
 * supportingBlockPos:import('./kernel.js').Position|null}>} DangerGround */
/** @typedef {Readonly<{player:()=>PlayerData,survival:()=>PlayerData,death:()=>PlayerData,world:()=>PlayerData,
 * ground?:()=>DangerGround|null,
 * block?:(position:import('./kernel.js').Position,signal:AbortSignal)=>import('./block-observation.js').BlockObservation,
 * redstone?:(position:import('./kernel.js').Position,signal:AbortSignal)=>import('./redstone-observation.js').RedstoneObservation,
 * interaction?:(target:import('./interaction-observation.js').InteractionTarget,signal:AbortSignal)=>import('./interaction-observation.js').InteractionObservation,
 * screen?:(request:import('./player-content.js').ScreenRequest)=>import('./player-content.js').ScreenResult|null,
 * visibleText?:(request:import('./player-content.js').TextRequest,signal:AbortSignal)=>import('./player-content.js').TextResult,
 * document?:(request:import('./player-content.js').DocumentRequest)=>import('./player-content.js').DocumentResult,
 * chat?:(request:import('./player-content.js').ChatRequest)=>import('./player-content.js').ChatResult|null,
 * classify?:(request:import('./inventory-classification.js').ClassificationRequest)=>import('./inventory-classification.js').ClassificationData,
 * routePreview?:(target:import('./walking.js').WalkingTarget,signal:AbortSignal)=>import('./walking.js').WalkingPreview,
 * inventory:()=>PlayerData,equipment:()=>PlayerData,item:(slot:number)=>PlayerData,window?:(offset:number,limit:number)=>PlayerData}>} PlayerObservationPort */
/** @typedef {Readonly<{
 * equipment?:(kind:'equip'|'unequip',input:import('./inventory-transaction.js').EquipmentRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * hotbar?:(index:number,context:import('./kernel.js').ActionContext)=>Promise<import('./player-inventory.js').HotbarResult>,
 * currentWindowRef?:()=>string|null,
 * prepareDrop?:(input:import('./drop.js').DropInput)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * prepareStock?:(input:import('./stock.js').StockRequest)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * prepareArrangement?:(input:import('./arrangement.js').ArrangeRequest)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * transfer:(input:{from:number,to:number,count?:number},context:import('./kernel.js').ActionContext)=>Promise<import('./inventory-transaction.js').InventoryMoveResult>,
 * split?:(input:{from:number,to:number,count:number},context:import('./kernel.js').ActionContext)=>Promise<import('./inventory-transaction.js').InventoryMoveResult>,
 * swap?:(input:{from:number,to:number},context:import('./kernel.js').ActionContext)=>Promise<import('./inventory-transaction.js').InventorySwapResult>,
 * readProgress?:(result:object)=>import('./inventory-transaction.js').InventoryRecoveryProgress|null
 * }>} InventoryActionsPort */
/** @typedef {Readonly<{
 * maxInputDurationMs:number,
 * orient:(input:{yaw?:number,pitch?:number,x?:number,y?:number,z?:number},signal:AbortSignal)=>Promise<Readonly<{outcome:'achieved'|'unmet'|'unknown',data:PlayerData}>>,
 * input:(input:{forward?:boolean,back?:boolean,left?:boolean,right?:boolean,jump?:boolean,sprint?:boolean,sneak?:boolean,yaw?:number,pitch?:number,durationMs:number},signal:AbortSignal)=>Promise<Readonly<{outcome:'achieved'|'partial'|'unmet'|'unknown',data:PlayerData}>>,
 * jump:(input:{forward?:boolean,sprint?:boolean},context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * follow?:(target:import('./follow.js').FollowTarget,context:import('./kernel.js').ActionContext,observations:import('./follow.js').FollowObservations)=>Promise<import('./action-result.js').ActionResult>,
 * flee?:(target:import('./flee.js').FleeTarget,context:import('./kernel.js').ActionContext,observations:import('./flee.js').FleeObservations)=>Promise<import('./action-result.js').ActionResult>,
 * patrol?:(target:import('./patrol.js').PatrolTarget,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * preparePearl?:(request:import('./pearl-navigation.js').PearlRequest,receive:import('./pearl-navigation.js').ReceivePearl)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * portal?:(request:import('./portal.js').PortalRequest,context:import('./kernel.js').ActionContext,receive:import('./portal.js').ReceiveArrival)=>Promise<import('./action-result.js').ActionResult>,
 * prepareRail?:(target:import('./walking.js').WalkingTarget,launch:boolean)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * prepareHorse?:(target:import('./walking.js').WalkingTarget)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * prepareCamel?:(target:import('./walking.js').WalkingTarget)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * prepareBoat?:(target:import('./walking.js').WalkingTarget)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * reach?:(target:import('./walking.js').WalkingTarget,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * stopMotion:()=>Readonly<{stoppedDirectInput:boolean,stoppedOperations?:readonly string[]}>
 * }>} MotionControlPort */
/** @typedef {import('./inventory-transaction.js').CraftRequest & {recipeRef?:string,windowRef?:string,x?:number,y?:number,z?:number,fixedPosition?:boolean}} CraftActionRequest */
/** @typedef {Readonly<{sampleItems:import('./craft-materials.js').CraftSampleItems|null,
 * run:(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>}>} PreparedCraft */
/** @typedef {'furnace'|'blast_furnace'|'smoker'} FurnaceType */
/** @typedef {'load'|'start'|'until_output'} FurnaceStage */
/** @typedef {Readonly<{item:string,workstation?:FurnaceType,windowRef?:string,x?:number,y?:number,z?:number,itemCount?:number,fixedPosition?:boolean}>} FurnaceRequest */
/** @typedef {FurnaceRequest & {input?:string,fuel?:string,fuelCount?:number,stage?:FurnaceStage,recipeId?:string}} SmeltActionRequest */
/** @typedef {FurnaceRequest & {amountMode?:'all'}} CollectActionRequest */
/** @typedef {Readonly<{
 * prepareCraft?:(input:CraftActionRequest)=>PreparedCraft,
 * prepareProcess?:(input:CraftActionRequest)=>PreparedCraft,
 * prepareConfiguration?:(input:import('./crafter.js').CrafterRequest)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * craft:(input:CraftActionRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * smelt?:(input:SmeltActionRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * collect?:(input:CollectActionRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>
 * }>} WorkstationActionsPort */
/** @typedef {Readonly<{
 * interact:(target:import('./kernel.js').Position,context:import('./kernel.js').ActionContext,fixedPosition?:boolean)=>Promise<import('./action-result.js').ActionResult>,
 * dig?:(input:import('./block-work.js').DigRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * plant?:(input:import('./block-work.js').PlaceRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * harvest?:(input:import('./block-work.js').DigRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * place?:(input:import('./block-work.js').PlaceRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * prepareTreatment?:(input:import('./treatment.js').TreatmentRequest)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * rest?:(input:import('./rest.js').RestRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * redstone?:(input:import('./redstone.js').RedstoneRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>
 * }>} BlockActionsPort */
/** @typedef {Readonly<{
 * currentWindowGeneration:()=>number|null,
 * prepareFishing?:(input:import('./fishing.js').FishingRequest)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * prepareSustain?:(input:import('./sustain.js').SustainRequest)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * releaseFishing?:(operationRef:string,hand?:import('./fishing.js').Hand)=>boolean,
 * releaseSustainedItem?:(operationRef:string,hand?:import('./sustain.js').Hand)=>boolean,
 * canReleaseItem?:(operationRef:string,hand?:import('./eating.js').EatingHand)=>boolean,
 * prepareEat:(input:import('./eating.js').EatRequest)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>
 * }>} ItemActionsPort */
/** @typedef {Readonly<{name:string,username:string,session:Readonly<{inspect:()=>import('./kernel.js').SessionSnapshot,connect:()=>Readonly<{status:string,reason:string}>,disconnect:()=>Readonly<{status:string,reason:string}>,respawn?:()=>Readonly<{status:string,reason:string}>,subscribeEvents?:(listener:(event:PlayerLifecycleEvent)=>unknown)=>(()=>void)}>,queue:import('./player-queue.js').PlayerQueuePort,observations:PlayerObservationPort,
 * openEntityObservation?:()=>import('./entity-observation.js').EntityObservationPort,
 * openBuildPreview?:()=>import('./build-preview.js').PlacementPort,
 * openLightingObservation?:()=>import('./lighting-preview.js').LightingPort,
 * openRegionObservation?:()=>import('./region.js').RegionPort,
 * openBlockScan?:()=>import('./block-scan.js').BlockScanPort,openRecipeQuery?:()=>import('./recipe-query.js').RecipeQueryPort,
 * inventoryActions?:InventoryActionsPort,workstationActions?:WorkstationActionsPort,blockActions?:BlockActionsPort,itemActions?:ItemActionsPort,
 * buildControl?:Readonly<{
 * illuminate?:(input:import('./illumination.js').IlluminationRequest)=>
 * (context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * prepare:(input:import('./build.js').BuildRequest)=>
 * (context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>}>,
 * bookControl?:Readonly<{prepare:(input:import('./book-writing.js').BookRequest)=>
 * (context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>}>,
 * pickupControl?:Readonly<{
 * prepareFood?:(request:import('./food-supply.js').FoodRequest)=>
 * (context:import('./kernel.js').ActionContext,observations:import('./pickup.js').PickupObservations)=>Promise<import('./action-result.js').ActionResult>,
 * prepareGather?:(request:import('./gather.js').GatherRequest)=>
 * (context:import('./kernel.js').ActionContext,observations:import('./pickup.js').PickupObservations)=>Promise<import('./action-result.js').ActionResult>,
 * prepare:(request:import('./pickup.js').PickupRequest)=>
 * (context:import('./kernel.js').ActionContext,observations:import('./pickup.js').PickupObservations)=>Promise<import('./action-result.js').ActionResult>}>,
 * merchantActions?:Readonly<{prepare:(request:import('./merchant.js').MerchantRequest,receive?:import('./merchant.js').ReceiveOffers,stillQuoted?:()=>boolean)=>
 * (context:import('./kernel.js').ActionContext,observations:import('./mount.js').MountObservations)=>Promise<import('./action-result.js').ActionResult>}>,
 * launcherActions?:Readonly<{prepare:(request:import('./ranged.js').RangedRequest,owner:object)=>
 *   (context:import('./kernel.js').ActionContext,observations:import('./mount.js').MountObservations)=>Promise<import('./action-result.js').ActionResult>,
 *   holds:(owner:object)=>boolean,stop:(owner:object,hand?:string)=>Promise<boolean>,canCancel:(operationRef:string,hand?:string)=>boolean}>,
 * meleeActions?:Readonly<{prepare:(request:import('./combat.js').MeleeRequest)=>(context:import('./kernel.js').ActionContext,
 *   observations:import('./mount.js').MountObservations)=>Promise<import('./action-result.js').ActionResult>}>,
 * entityActions?:Readonly<{prepare:(request:import('./entity-care.js').EntityRequest)=>(context:import('./kernel.js').ActionContext,
 * observations:import('./mount.js').MountObservations)=>Promise<import('./action-result.js').ActionResult>}>,
 * mountControl?:Readonly<{mount:(request:import('./mount.js').MountRequest,context:import('./kernel.js').ActionContext,
 * observations:import('./mount.js').MountObservations)=>Promise<import('./action-result.js').ActionResult>}>,
 * dismountControl?:Readonly<{dismount:(timeoutMs:number,signal:AbortSignal)=>Promise<import('./dismount.js').DismountResult>}>,
 * wakeControl?:Readonly<{wake:(timeoutMs:number,signal:AbortSignal)=>Promise<import('./wake.js').WakeResult>}>,
 * chatControl?:Readonly<{send:(input:import('./chat.js').ChatRequest,signal:AbortSignal)=>Promise<import('./chat.js').ChatResult>}>,
 * windowControl?:Readonly<{
 * prepareStation?:(target:import('./kernel.js').Position,fixedPosition:boolean,receive:import('./workstation-settings.js').ReceiveSettings,station?:'beacon'|'crafter')=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * prepareContainer?:(target:import('./kernel.js').Position,fixedPosition:boolean,page?:import('./container-contents.js').PageSelection)=>(context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * open?:(target:import('./kernel.js').Position,context:import('./kernel.js').ActionContext,leaseMs:number,fixedPosition?:boolean)=>Promise<import('./action-result.js').ActionResult>,
 * close:(windowRef:string|undefined,signal:AbortSignal)=>Promise<Readonly<{outcome:'achieved'|'unmet'|'partial'|'unknown'|'not_applicable',data:PlayerData}>>}>,
 * notifications?:import('./notification-rules.js').NotificationPort,
 * motionControl?:MotionControlPort,actionAuthorization:import('./kernel.js').AuthorizationScope,eventConfiguration?:Readonly<{maxRetained:number,retentionMs:number}>}>} OwnedPlayerBot */
/** @typedef {Readonly<{listTools:(options?:{maxBytes?:number})=>readonly unknown[],call:(name:string,args:unknown,request:PlayerRequest)=>Promise<PlayerResult>,cancelRequest:(requestKey:string)=>boolean,getAcceptedOperation?:(requestKey:string)=>PlayerOperation|null,workerGroup?:(roleRef:unknown)=>symbol|null,listingWorkers?:(requestKey:string)=>readonly symbol[],dispose?:()=>Promise<Readonly<{status:'closed'|'failed'}>>,events?:PlayerEventsPort,asyncEvents?:AsyncPlayerEventsPort}>} PlayerApplicationPort */
export {};

/** @typedef {Readonly<{type:string,data:unknown,cursor:string}>} PlayerBusinessEvent */
/** @typedef {AsyncIterableIterator<PlayerBusinessEvent> & Readonly<{close:(reason?:string)=>void}>} PlayerEventSubscription */
/** @typedef {Readonly<{status:string,reason:string|null,cursor:string,snapshot?:unknown,subscription:PlayerEventSubscription|null}>} PlayerEventConnection */
/** @typedef {Readonly<{open:(options?:{cursor?:string,botNames?:readonly string[],subject?:object,signal?:AbortSignal,maxBuffered?:number})=>PlayerEventConnection,snapshot:(options?:{botNames?:readonly string[],subject?:object})=>unknown}>} PlayerEventsPort */

/** worker异步传输使用同一事件语义；单次打开选择一个明确Bot。 @typedef {Readonly<{open:(options?:{cursor?:string,botNames?:readonly string[],subject?:object,signal?:AbortSignal,maxBuffered?:number,checkpoint?:()=>void})=>Promise<PlayerEventConnection>}>} AsyncPlayerEventsPort */
