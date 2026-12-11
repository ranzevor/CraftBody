/** @typedef {import('./player-identity.js').PlayerEntityScope} InventoryScope */
/** @typedef {Readonly<{type:string,value:unknown}>} ItemComponent */
/** @typedef {Readonly<{type:string,removed:boolean,value:unknown}>} ItemComponentPatch */
/** @typedef {Readonly<{id:string,count:number,components:readonly ItemComponent[],patch:readonly ItemComponentPatch[]}>} SyncedItemStack */
/** @typedef {Readonly<{sequence:number,kind:'windowItems'|'setSlot',windowId:number,stateId:number,slot:number}>} InventoryItemSource */
/** @typedef {Readonly<{kind:'empty'|'resolved'|'unresolved',value:unknown|null,reason:'itemStackUnavailable'|null,source:Readonly<{sequence:number,kind:'windowItems'|'setSlot',windowId:number,stateId:number,slot:number}>}>} InventorySlot */
/** @typedef {Readonly<{scope:InventoryScope,revision:number,lastSequence:number,lastFullSequence:number|null,stateId:number|null,externalWindowId:number|null,slots:readonly (InventorySlot|null)[],cursor:InventorySlot|null,selected:number|null,lastSelectedInput:Readonly<{sequence:number,slot:number,applied:boolean}>|null,complete:boolean,unresolvedSlots:readonly number[],cursorResolved:boolean}>} PlayerInventorySnapshot */
/** @typedef {Readonly<{scope:InventoryScope,selected:number|null,source:'initial'|'sent'|'server'|'uncertain',lastServerInput:Readonly<{slot:number,sequence:number}>|null}>} HotbarSelection */
/** @typedef {Readonly<{read:()=>HotbarSelection,record:(before:HotbarSelection,index:number,status:'sent'|'uncertain')=>HotbarSelection|null}>} HotbarSelectionPort */
/** @typedef {Readonly<{status:'selected'|'unchanged'|'notSent'|'corrected'|'unknown',selectedHotbarSlot:number|null,sentToServer:boolean,serverCorrectionSlot:number|null}>} HotbarResult */
/** @typedef {Readonly<{slot:number,item:InventorySlot,resolved:boolean}>} EquipmentEntry */
/** @typedef {Readonly<{main:EquipmentEntry|null,off:EquipmentEntry,head:EquipmentEntry,torso:EquipmentEntry,legs:EquipmentEntry,feet:EquipmentEntry}>} EquipmentSlots */
/** @typedef {Readonly<{status:'complete'|'partial'|'unknown',reason:'inventoryUnavailable'|'externalWindowActive'|'itemStackUnavailable'|'selectionUnknown'|null,selected:number|null,revision:number,slots:EquipmentSlots|null}>} EquipmentSnapshot */
/** @typedef {Readonly<{status:'complete',value:Readonly<Record<string,unknown>>}|null>} ItemDecodeResult */
/** @typedef {(raw:Readonly<Record<string,unknown>>)=>ItemDecodeResult} ItemStackDecoder */
/** @typedef {Readonly<{snapshot:()=>PlayerInventorySnapshot,selection:HotbarSelectionPort,applyWindowItems:(raw:unknown)=>PlayerInventorySnapshot,applySetSlot:(raw:unknown)=>PlayerInventorySnapshot,applyHeldItemSlot:(raw:unknown)=>PlayerInventorySnapshot,equipment:()=>EquipmentSnapshot,dispose:()=>boolean}>} PlayerInventoryPort */
/** @typedef {Readonly<{prepare:(input:object,record:Readonly<Record<string,unknown>>,source:InventoryItemSource)=>void,bind:(record:Readonly<Record<string,unknown>>,slot:InventorySlot)=>void,prepareCommit?:()=>void,commit?:()=>void}>} InventoryItemOrigins */
/** @typedef {(options:{scope:InventoryScope,isCurrent:(scope:InventoryScope)=>boolean,sequenceFloor?:number,decodeItem?:ItemStackDecoder,itemOrigins?:InventoryItemOrigins,windowLayout?:(windowId:number)=>import('./inventory-window.js').WindowLayout|null})=>PlayerInventoryPort} PlayerInventoryFactory */
