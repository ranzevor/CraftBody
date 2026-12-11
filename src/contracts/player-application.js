/** @typedef {Readonly<{schemaVersion:number,sequence:number,type:string,snapshot:import('./kernel.js').SessionSnapshot,reason:string}>} PlayerLifecycleEvent */
/** @typedef {Readonly<{requestKey:string,signal:AbortSignal,deadlineNanos?:bigint}>} PlayerRequest */
/** @typedef {Readonly<Record<string,unknown>>} PlayerData */
/** @typedef {Readonly<{ref:string,state:string}>} PlayerOperation */
/** @typedef {Readonly<{code:string,message:string,retry:'safe'|'inspect_first'|'never'}>} PlayerError */
/** @typedef {Readonly<{kind:'accepted',operation?:PlayerOperation,data?:PlayerData}>} PlayerAccepted */
/** @typedef {Readonly<{kind:'result',outcome:'achieved'|'partial'|'unmet'|'unknown'|'not_applicable',operation?:PlayerOperation,data?:PlayerData,error?:PlayerError}>} PlayerOutcome */
/** @typedef {Readonly<{kind:'rejected',error:PlayerError}>} PlayerRejected */
/** 具体data结构与必需字段由同源逐意图JSON Schema约束。 @typedef {PlayerAccepted|PlayerOutcome|PlayerRejected} PlayerResult */
/** @typedef {Readonly<{player:()=>PlayerData,survival:()=>PlayerData,death:()=>PlayerData,world:()=>PlayerData,inventory:()=>PlayerData,equipment:()=>PlayerData,item:(slot:number)=>PlayerData,window?:(offset:number,limit:number)=>PlayerData}>} PlayerObservationPort */
/** @typedef {Readonly<{
 * equipment?:(kind:'equip'|'unequip',input:import('./inventory-transaction.js').EquipmentRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * hotbar?:(index:number,context:import('./kernel.js').ActionContext)=>Promise<import('./player-inventory.js').HotbarResult>,
 * currentWindowRef?:()=>string|null,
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
 * stopMotion:()=>Readonly<{stoppedDirectInput:boolean}>
 * }>} MotionControlPort */
/** @typedef {import('./inventory-transaction.js').CraftRequest & {recipeRef?:string,windowRef?:string,x?:number,y?:number,z?:number}} CraftActionRequest */
/** @typedef {'furnace'|'blast_furnace'|'smoker'} FurnaceType */
/** @typedef {'load'|'start'|'until_output'} FurnaceStage */
/** @typedef {Readonly<{item:string,workstation?:FurnaceType,windowRef?:string,x?:number,y?:number,z?:number,itemCount?:number}>} FurnaceRequest */
/** @typedef {FurnaceRequest & {input?:string,fuel?:string,fuelCount?:number,stage?:FurnaceStage,recipeId?:string}} SmeltActionRequest */
/** @typedef {FurnaceRequest & {amountMode?:'all'}} CollectActionRequest */
/** @typedef {Readonly<{
 * craft:(input:CraftActionRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * smelt?:(input:SmeltActionRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * collect?:(input:CollectActionRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>
 * }>} WorkstationActionsPort */
/** @typedef {Readonly<{
 * interact:(target:import('./kernel.js').Position,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * dig?:(input:import('./block-work.js').DigRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * place?:(input:import('./block-work.js').PlaceRequest,context:import('./kernel.js').ActionContext)=>Promise<import('./action-result.js').ActionResult>
 * }>} BlockActionsPort */
/** @typedef {Readonly<{name:string,username:string,session:Readonly<{inspect:()=>import('./kernel.js').SessionSnapshot,connect:()=>Readonly<{status:string,reason:string}>,disconnect:()=>Readonly<{status:string,reason:string}>,respawn?:()=>Readonly<{status:string,reason:string}>,subscribeEvents?:(listener:(event:PlayerLifecycleEvent)=>unknown)=>(()=>void)}>,queue:import('./player-queue.js').PlayerQueuePort,observations:PlayerObservationPort,inventoryActions?:InventoryActionsPort,workstationActions?:WorkstationActionsPort,blockActions?:BlockActionsPort,windowControl?:Readonly<{close:(windowRef:string|undefined,signal:AbortSignal)=>Promise<Readonly<{outcome:'achieved'|'unmet'|'partial'|'unknown'|'not_applicable',data:PlayerData}>>}>,motionControl?:MotionControlPort,actionAuthorization:import('./kernel.js').AuthorizationScope,eventConfiguration?:Readonly<{maxRetained:number,retentionMs:number}>}>} OwnedPlayerBot */
/** @typedef {Readonly<{listTools:()=>readonly unknown[],call:(name:string,args:unknown,request:PlayerRequest)=>Promise<PlayerResult>,cancelRequest:(requestKey:string)=>boolean,getAcceptedOperation?:(requestKey:string)=>PlayerOperation|null,dispose?:()=>Promise<Readonly<{status:'closed'|'failed'}>>,events?:PlayerEventsPort,asyncEvents?:AsyncPlayerEventsPort}>} PlayerApplicationPort */
export {};

/** @typedef {Readonly<{type:string,data:unknown,cursor:string}>} PlayerBusinessEvent */
/** @typedef {AsyncIterableIterator<PlayerBusinessEvent> & Readonly<{close:(reason?:string)=>void}>} PlayerEventSubscription */
/** @typedef {Readonly<{status:string,reason:string|null,cursor:string,snapshot?:unknown,subscription:PlayerEventSubscription|null}>} PlayerEventConnection */
/** @typedef {Readonly<{open:(options?:{cursor?:string,botNames?:readonly string[],subject?:object,signal?:AbortSignal,maxBuffered?:number})=>PlayerEventConnection,snapshot:(options?:{botNames?:readonly string[],subject?:object})=>unknown}>} PlayerEventsPort */

/** worker异步传输使用同一事件语义；单次打开选择一个明确Bot。 @typedef {Readonly<{open:(options?:{cursor?:string,botNames?:readonly string[],subject?:object,signal?:AbortSignal,maxBuffered?:number,checkpoint?:()=>void})=>Promise<PlayerEventConnection>}>} AsyncPlayerEventsPort */
