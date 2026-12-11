/** @typedef {import('./player-state.js').PlayerGamemode} Gamemode */
/** @typedef {Readonly<{sessionRef:string,epoch:number,configurationEpoch:number,dimensionEpoch:number,entityRevision:number}>} PlayerEntityScope */
/** @typedef {Readonly<{sessionEpoch:number,configurationEpoch:number,dimensionRef:string,dimensionTypeRef:string,dimensionTypeId:number,minY:number,worldHeight:number,logicalHeight:number}>} ResolvedPlayerDimension */
/** @typedef {Readonly<{dimensionRef:string,receivedDimensionRef:string,position:Readonly<{x:number,y:number,z:number}>}>} PlayerDeathLocation */
/** @typedef {Readonly<{dimensionTypeId:number,dimensionRef:string,receivedDimensionRef:string,hashedBiomeSeed:bigint,gamemode:Gamemode,rawGamemode:number,previousGamemode:Gamemode|null,rawPreviousGamemode:number,isDebug:boolean,isFlat:boolean,deathLocation:PlayerDeathLocation|null,portalCooldown:number}>} PlayerSpawnInfo */
/** @typedef {Readonly<{kind:'login'|'previousEntity',loginSequence:number,loginScope:PlayerEntityScope}>} PlayerEntityIdSource */
/** @typedef {Readonly<{scope:PlayerEntityScope,entityId:number,entityIdSource:PlayerEntityIdSource,source:Readonly<{kind:'login'|'respawn',sequence:number}>,spawnInfo:PlayerSpawnInfo,resolvedDimension:ResolvedPlayerDimension}>} PlayerIdentitySnapshot */
