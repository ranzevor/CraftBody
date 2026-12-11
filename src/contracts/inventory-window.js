/** @typedef {import('./player-inventory.js').InventoryScope} WindowScope */
/** @typedef {import('./player-inventory.js').InventorySlot} WindowSlot */
/** @typedef {Readonly<{kind:'player'|'menu'|'horse',type:string,slotCount:number,containerSlots:number,playerSlotOffset:number|null}>} WindowLayout */
/** @typedef {Readonly<{windowId:number,windowRef:string,generation:number,layout:WindowLayout,title:unknown,entityId:number|null,
 * revision:number,stateId:number|null,lastFullSequence:number|null,slots:readonly (WindowSlot|null)[],cursor:WindowSlot|null,
 * properties:readonly Readonly<{property:number,value:number}>[],complete:boolean}>} WindowState */
/** @typedef {Readonly<{scope:WindowScope,generation:number,revision:number,lastSequence:number,window:WindowState|null}>} WindowSnapshot */
/** @typedef {Readonly<{snapshot:()=>WindowSnapshot,open:(input:unknown)=>WindowSnapshot,applyItems:(input:unknown)=>WindowSnapshot,
 * applySlot:(input:unknown)=>WindowSnapshot,applyProperty:(input:unknown)=>WindowSnapshot,close:(input:unknown)=>WindowSnapshot,closeLocal:(reference:string)=>boolean,
 * prepareItems:(input:unknown)=>object,prepareSlot:(input:unknown)=>object,validatePrepared:(ticket:object)=>boolean,
 * commitPrepared:(ticket:object)=>boolean,discardPrepared:(ticket:object)=>boolean,dispose:()=>boolean}>} WindowInventoryPort */
/** @typedef {(options:{scope:WindowScope,isCurrent:(scope:WindowScope)=>boolean,sequenceFloor?:number})=>WindowInventoryPort} WindowInventoryFactory */
