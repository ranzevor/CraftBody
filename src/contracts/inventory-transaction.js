/** @typedef {import('./player-inventory.js').InventorySlot} InventorySlot */
/** @typedef {import('./player-inventory.js').InventoryScope} InventoryScope */
/** @typedef {import('./kernel.js').ActionContext} ActionContext */
/** @typedef {import('./kernel.js').ControlLease} ControlLease */
/** @typedef {{snapshot:()=>InventoryTransactionSnapshot,selection:()=>import('./player-inventory.js').HotbarSelection,
 * changeEquipment:(kind:'equip'|'unequip',input:EquipmentRequest,context:ActionContext)=>Promise<import('./action-result.js').ActionResult>,
 * selectHotbar:(index:number,context:ActionContext,canSelect:()=>boolean)=>Promise<import('./player-inventory.js').HotbarResult>}} HandPreparationPorts */
/** @typedef {Readonly<{id:string,count:number,components:readonly import('./player-inventory.js').ItemComponent[],patch?:readonly unknown[]}>} InventoryStack */
/** @typedef {Readonly<{stack:InventoryStack|null,count:number}>} InventoryStackState */
/** @typedef {Readonly<{scope:InventoryScope,windowId:number,windowRef?:string|null,properties?:import('./inventory-window.js').WindowState['properties'],generation:number,stateId:number|null,lastSequence:number,lastFullSequence:number|null,layout:import('./inventory-window.js').WindowLayout,slots:readonly (InventorySlot|null)[],cursor:InventorySlot|null}>} InventoryTransactionSnapshot */
/** @typedef {Readonly<{item:string,recipeId?:string,materials?:import('./craft-materials.js').CraftMaterials,craftBatches?:number,minOutputCount?:number,maxExtraOutput?:number}>} CraftRequest */
/** @typedef {Readonly<{item:string,count:number}>} CraftQuantity */
/** @typedef {Readonly<{status:'completed'|'partial'|'notSent'|'unknown',recipeId:string|null,item:string,requestedBatches:number,completedBatches:number,craftedCount:number,storedCount:number,consumed:readonly CraftQuantity[],remainders:readonly CraftQuantity[],reason:string|null,clicks:readonly InventoryClickResult[]}>} CraftResult */
/** @typedef {Readonly<{recipes:()=>import('./recipes.js').RecipeSnapshot,canProduce?:(state:InventoryTransactionSnapshot,stored:number)=>boolean,materialSamples?:ReadonlyMap<number,InventoryStack>,current:()=>boolean,remainder:(item:string)=>string|null|undefined,defaultMaxStackSize?:(item:string)=>number|undefined,selectedHotbar?:()=>number|null,confirm?:(click:InventoryClickResult)=>void}>} CraftPorts */
/** @typedef {(proof:object,context:ActionContext,lease:ControlLease)=>Promise<InventoryClickSubmission>} SendMenuChoice */
/** @typedef {CraftPorts & {descriptionId:(id:string)=>string|undefined,sendChoice:SendMenuChoice,
 * deferChoice?:(effect:object,read:()=>number|null)=>void,confirmChoice:(effect:object,revision:number)=>boolean}} CuttingPorts */
/** @typedef {Readonly<{current:(snapshot:InventoryTransactionSnapshot)=>boolean,take?:(snapshot:InventoryTransactionSnapshot,sendSequence:number)=>boolean|null,
 * batch?:(after:InventoryTransactionSnapshot)=>Pick<CraftResult,'completedBatches'|'craftedCount'|'consumed'|'remainders'>}>} CraftClickAccess */
/** @typedef {Readonly<{windowRef:string,item:string,slot:'input'|'fuel',count:number,sourceStack?:InventoryStack,output?:string,outputStack?:InventoryStack,fuelRemainder?:string}>} FurnaceLoadRequest */
/** @typedef {Readonly<{windowRef:string,item:string,count?:number}>} FurnaceCollectRequest */
/** @typedef {Readonly<{current:()=>boolean,confirm?:(click:InventoryClickResult)=>void}>} FurnacePorts */
/** @typedef {Readonly<{status:'completed'|'notSent'|'partial'|'unknown',reason:string|null,requestedCount:number,movedCount:number,storedCount:number,firstInputDeposit?:InventoryTransactionSnapshot,clicks:readonly InventoryClickResult[]}>} FurnaceTransferResult */
/** @typedef {Readonly<{current:(state:InventoryTransactionSnapshot)=>boolean,quickMove?:true,onWriting?:(state:InventoryTransactionSnapshot)=>void,predict?:(state:InventoryTransactionSnapshot)=>InventoryClickPrediction,receive?:(state:InventoryTransactionSnapshot,sendSequence:number)=>boolean|null}>} FurnaceClickAccess */
/** @typedef {'main'|'off'|'head'|'torso'|'legs'|'feet'} EquipmentSlotName */
/** @typedef {Readonly<{slot:number,armor:boolean,current:()=>boolean,mayPlace:(item:InventoryStack)=>boolean,mayTake:(item:InventoryStack)=>boolean}>} EquipmentAccess */
/** @typedef {Readonly<{equipmentSlot?:EquipmentSlotName,from?:number,to?:number,item?:string}>} EquipmentRequest */
/** @typedef {Readonly<{slot:InventoryStackState,cursor:InventoryStackState}>} InventoryClickPrediction */
/** @typedef {Readonly<{windowId:number,stateId:number,slot:number,button:0|1,cursor:InventorySlot,quickMove?:true}>} InventoryClickCommand */
/** @typedef {Readonly<{beforeSend:()=>boolean,equipment?:boolean}>} InventoryClickFence */
/** @typedef {Readonly<{status:'sent'|'notSent'|'unknown',reason?:string,effectRef?:object|null}>} InventoryClickSubmission */
/** @typedef {Readonly<{status:'confirmed'|'notSent'|'unknown',submission:'sent'|'notSent'|'unknown',reason:string|null,matchesPrediction:boolean|null,prediction:InventoryClickPrediction|null,before:InventoryTransactionSnapshot|null,after:InventoryTransactionSnapshot|null,issues:readonly string[],effectRef:object|null}>} InventoryClickResult */
/** @typedef {Readonly<{status:'completed'|'partial'|'notSent'|'unknown',moved:number,requested:number,reason:string|null,clicks:readonly InventoryClickResult[]}>} InventoryMoveResult */
/** @typedef {Readonly<{status:'completed'|'partial'|'notSent'|'unknown',reason:string|null,fromCount:number,toCount:number,swapped:boolean|null,confirmedSteps:number,clicks:readonly InventoryClickResult[]}>} InventorySwapResult */
/** @typedef {Readonly<{kind:'transfer',requested:number,moved:number,remaining:number}>|Readonly<{kind:'swap',fromCount:number,toCount:number,swapped:boolean}>} InventoryRecoveryProgress */
/** @typedef {Readonly<{status:'settled'|'failed'|'unknown',reason:string|null,restored:boolean,clicks:readonly InventoryClickResult[],progress?:InventoryRecoveryProgress|null}>} InventoryRecoveryResult */
/** @typedef {Readonly<{status:'prepared',claim:object}>|Readonly<{status:'notSent',result:InventoryMoveResult}>} InventoryRecoveryPreparation */
/** @typedef {Readonly<{status:'prepared',claim:object}>|Readonly<{status:'notSent',result:InventorySwapResult}>} InventorySwapRecoveryPreparation */
/** @typedef {InventoryRecoveryResult|Readonly<{status:'pending',reason:string,restored:false,clicks:readonly InventoryClickResult[]}>} InventoryRecoveryFinish */
/** @typedef {{prepare:(from:number,context:ActionContext,lease:ControlLease,equipment?:EquipmentAccess)=>object,
 * prepareSwap?:(from:number,to:number,context:ActionContext,lease:ControlLease,equipment?:EquipmentAccess)=>object,
 * prepareWorkstation?:(pickup:object,context:ActionContext,lease:ControlLease)=>object,
 * validate:(claim:object,cleanup:import('./kernel.js').CleanupContext)=>import('./kernel.js').ContextValidationResult,
 * send:(claim:object,cleanup:import('./kernel.js').CleanupContext,fence:InventoryClickFence)=>Promise<InventoryClickSubmission>,
 * release:(claim:object,settled:boolean)=>unknown}} InventoryRecoveryPorts */
/** @typedef {Readonly<{snapshot:()=>InventoryTransactionSnapshot,validate:(context:ActionContext,lease:ControlLease)=>import('./kernel.js').ContextValidationResult,
 * validateLayout?:(context:ActionContext,current:InventoryTransactionSnapshot,slot:number,prediction:InventoryClickPrediction)=>boolean,
 * sendClick:(command:InventoryClickCommand,context:ActionContext,lease:ControlLease,fence:InventoryClickFence)=>Promise<InventoryClickSubmission>}>} InventoryTransactionPorts */
