/** @typedef {Readonly<{nodes:number,textBytes:number}>} PlayerMetadataUsage */
/** @typedef {Readonly<{kind:'default'|'serverMetadata'|'serverHealth'|'previousEntity'|'reset',sequence:number|null,entryOrdinal:number|null,previous?:Readonly<{scope:import('./player-identity.js').PlayerEntityScope,kind:PlayerMetadataSource['kind'],sequence:number|null,entryOrdinal:number|null}>}>} PlayerMetadataSource */
/** @typedef {Readonly<{key:number,name:string,type:string,value:unknown,lastInput:Readonly<{sequence:number,entryOrdinal:number,value:unknown}>|null,source:PlayerMetadataSource,nonDefault:boolean}>} PlayerMetadataEntry */
/** @typedef {Readonly<{entry:PlayerMetadataEntry,previous:PlayerMetadataEntry}>} PlayerMetadataReceipt */
/** @typedef {Readonly<{scope:import('./player-identity.js').PlayerEntityScope,lastSequence:number,lastOrdinal:number|null,entries:readonly PlayerMetadataEntry[]}>} PlayerMetadataSnapshot */
/** @typedef {{validateComponent:(value:unknown)=>boolean,validateParticles:(value:unknown)=>boolean,usage:(value:unknown)=>PlayerMetadataUsage}} PlayerMetadataComplexPorts */
