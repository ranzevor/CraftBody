import { readDataRecord } from '../../contracts/data-record.js';

/** @param {string} name @param {unknown} params @returns {import('../../contracts/world-border.js').WorldBorderChange} */
export function worldBorderPacketInput(name,params) {
  const input=/** @type {any} */(params);
  if(name==='initialize_world_border') {
    const value=readDataRecord(input,['x','z','oldDiameter','newDiameter','speed','portalTeleportBoundary','warningBlocks','warningTime']);
    return Object.freeze(/** @type {any} */({kind:'initialize',centerX:value.x,centerZ:value.z,fromDiameter:value.oldDiameter,toDiameter:value.newDiameter,durationMs:value.speed,maxCoordinate:value.portalTeleportBoundary,warningBlocks:value.warningBlocks,warningTime:value.warningTime}));
  }
  if(name==='world_border_center'){const value=readDataRecord(input,['x','z']);return Object.freeze(/** @type {any} */({kind:'center',centerX:value.x,centerZ:value.z}));}
  if(name==='world_border_lerp_size'){const value=readDataRecord(input,['oldDiameter','newDiameter','speed']);return Object.freeze(/** @type {any} */({kind:'lerp',fromDiameter:value.oldDiameter,toDiameter:value.newDiameter,durationMs:value.speed}));}
  if(name==='world_border_size'){const value=readDataRecord(input,['diameter']);return Object.freeze(/** @type {any} */({kind:'size',diameter:value.diameter}));}
  if(name==='world_border_warning_delay'){const value=readDataRecord(input,['warningTime']);return Object.freeze(/** @type {any} */({kind:'warningTime',warningTime:value.warningTime}));}
  if(name==='world_border_warning_reach'){const value=readDataRecord(input,['warningBlocks']);return Object.freeze(/** @type {any} */({kind:'warningBlocks',warningBlocks:value.warningBlocks}));}
  throw new TypeError('当前包不是1.21.1世界边界输入。');
}
