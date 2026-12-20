/** @typedef {Readonly<{sessionRef:string,epoch:number,configurationEpoch:number,dimensionEpoch:number,worldRevision:number}>} WorldBinding */
/** @typedef {import('./player-identity.js').ResolvedPlayerDimension} WorldDimension */
/** @typedef {import('./kernel.js').Position} Position */
/** @typedef {import('./kernel.js').WorldReadContext} WorldReadContext */
/** @typedef {import('./nbt-data.js').NbtData} NbtData */
/** @typedef {Readonly<{nonAirBlockCount:number,blockStates:Uint32Array,biomes:Uint32Array}>} WorldSectionInput */
/** @typedef {Readonly<{sectionIndex:number,data:Uint8Array|null}>} WorldLightSectionInput */
/** @typedef {Readonly<{sky:readonly WorldLightSectionInput[],block:readonly WorldLightSectionInput[]}>} WorldLightInput */
/** @typedef {Readonly<{position:Position,typeId:number,nbt:NbtData|null}>} WorldBlockEntityInput */
/** @typedef {Readonly<{x:number,z:number,sections:readonly WorldSectionInput[],heightmaps:NbtData,blockEntities:readonly WorldBlockEntityInput[],light:WorldLightInput}>} WorldColumnInput */
/** @typedef {Readonly<{position:Position,stateId:number}>} WorldBlockChange */
/** @typedef {(changes:readonly WorldBlockChange[])=>void} WorldBlockChangeObserver */
/** @typedef {Readonly<{x:number,z:number,biomes:readonly Uint32Array[]}>} WorldBiomeColumnInput */
/** @typedef {Readonly<{position:Position,stateId:number,rule:import('./block-rules.js').BlockStateRule|null,biomeId:number,biomeRef:string,skyLight:number|null,blockLight:number|null,blockLightStale?:true,blockEntityInput:WorldBlockEntityInput|null,blockEntityInputCoverage:'received'|'notListed'|'invalidated'}>} WorldBlockValue */
/** @typedef {Readonly<{binding:WorldBinding,dimension:WorldDimension,revision:number,columnCount:number,storedBytes:number,border:import('./world-border.js').WorldBorderSnapshot|null,disposed:boolean}>} WorldStateSnapshot */
/** @typedef {Readonly<{x:number,y:number,z:number,revision:number,blockStates:readonly number[],biomeIds?:readonly number[],skyLight:readonly number[]|null,blockLight:readonly number[]|null}>} WorldSectionSnapshot */
/** @typedef {Readonly<{x:number,y:number,z:number,revision:number,biomeIds:readonly number[]}>} WorldBiomeSectionSnapshot */
/** @typedef {Readonly<{revision:number,sections:readonly Readonly<{x:number,y:number,z:number,revision:number}>[],read:(index:number)=>WorldBiomeSectionSnapshot}>} WorldBiomeCapture */
/** @typedef {Readonly<{revision:number,sections:readonly Readonly<{x:number,y:number,z:number,revision:number}>[],read:(index:number)=>WorldSectionSnapshot,biomes?:WorldBiomeCapture}>} WorldSectionCapture */
/** @typedef {Readonly<{sequence:number,accepted:boolean,reason:null|'unloaded',revision:number}>} WorldUpdateReceipt */
/** @typedef {WorldUpdateReceipt & Readonly<{appliedCount:number,unloadedCount:number}>} WorldBlockChangeReceipt */
/** @typedef {WorldUpdateReceipt & Readonly<{appliedCount:number,unloadedCount:number}>} WorldBiomeUpdateReceipt */
/** @typedef {Readonly<{readBorder:(context:WorldReadContext)=>import('./kernel.js').Observation<import('./world-border.js').WorldBorderSnapshot,unknown>,readDimension:(context:WorldReadContext)=>import('./kernel.js').Observation<WorldDimension,unknown>,readBlock:(position:Position,context:WorldReadContext)=>import('./kernel.js').Observation<WorldBlockValue,unknown>,blockColumnRevision:(x:number,z:number,light?:boolean)=>number|null,hasColumn:(x:number,z:number)=>boolean}>} ChunkWorldReadPort */
/** @typedef {Readonly<{
 * binding:WorldBinding,
 * replaceColumn:(input:WorldColumnInput,sequence:number)=>WorldUpdateReceipt,
 * updateLight:(x:number,z:number,input:WorldLightInput,sequence:number)=>WorldUpdateReceipt,
 * changeBlocks:(input:readonly WorldBlockChange[],sequence:number,onChangedBlocks?:WorldBlockChangeObserver)=>WorldBlockChangeReceipt,
 * updateBiomes:(input:readonly WorldBiomeColumnInput[],sequence:number)=>WorldBiomeUpdateReceipt,
 * updateBlockEntity:(input:WorldBlockEntityInput,sequence:number)=>WorldUpdateReceipt,
 * unloadColumn:(x:number,z:number,sequence:number)=>WorldUpdateReceipt,
 * applyBorder:(input:import('./world-border.js').WorldBorderChange,sequence:number)=>WorldUpdateReceipt,tickBorder:()=>boolean,
 * readPort:ChunkWorldReadPort,snapshot:()=>WorldStateSnapshot,dispose:()=>boolean
 * ,captureSections?:(center:Position,maxSections:number)=>WorldSectionCapture
 * }>} ChunkWorldPort */
/** @typedef {{binding:WorldBinding,dimension:WorldDimension,biomeRefs:readonly string[],blockStateCount:number,blockRules?:import('./block-rules.js').BlockRulesPort,clock:import('./kernel.js').ClockPort,isCurrent:(binding:WorldBinding)=>boolean,validateRead:(context:WorldReadContext)=>boolean,maxColumns?:number,maxBytes?:number}} ChunkWorldOptions */
/** @typedef {(options:ChunkWorldOptions)=>ChunkWorldPort} ChunkWorldFactory */

export class WorldStateError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='WorldStateError';this.code=code;}
}
