/** @param {Record<string,any>} [overrides] */
export function playerLogin(overrides={}) {
  return {scope:{sessionRef:'bot-a',epoch:1,configurationEpoch:1,dimensionEpoch:0,entityRevision:1},sequence:1,entityId:7,
    spawnInfo:{dimensionTypeId:0,dimensionRef:'overworld',hashedBiomeSeed:0n,rawGamemode:0,rawPreviousGamemode:-1,
      isDebug:false,isFlat:false,deathLocation:null,portalCooldown:0},
    resolvedDimension:{sessionEpoch:1,configurationEpoch:1,dimensionRef:'minecraft:overworld',dimensionTypeRef:'minecraft:overworld',
      dimensionTypeId:0,minY:-64,worldHeight:384,logicalHeight:384},...overrides};
}
/** @param {ReturnType<typeof playerLogin>} login @param {number} [sequence] */
export function playerRespawn(login,sequence=login.sequence+1) {
  return {scope:{...login.scope,dimensionEpoch:login.scope.dimensionEpoch+1,entityRevision:login.scope.entityRevision+1},sequence,
    spawnInfo:structuredClone(login.spawnInfo),resolvedDimension:structuredClone(login.resolvedDimension)};
}
