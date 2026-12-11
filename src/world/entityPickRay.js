/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../contracts/entity-client.js').EntityClientSnapshot} Client */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkSnapshot} Network */
/** @typedef {(eye:Position,point:Position)=>'entityOccluded'|'entityCoverageUnavailable'|null} EntityTest */

const invisibleToPick=new Set(['minecraft:item','minecraft:experience_orb','minecraft:area_effect_cloud','minecraft:lightning_bolt',
  'minecraft:marker','minecraft:block_display','minecraft:item_display','minecraft:text_display']);
const axes=/** @type {const} */(['x','y','z']);

/** AABB.clip 的开区间将与方块同距离的实体留给方块，眼睛在盒内时距离为零。
 * @param {Position} eye @param {Position} point @param {Box} box @param {boolean} sameVehicle */
function nearer(eye,point,box,sameVehicle){
  const start=axes.map(k=>eye[k]),delta=axes.map(k=>point[k]-eye[k]);
  const lo=[box.minX,box.minY,box.minZ],hi=[box.maxX,box.maxY,box.maxZ];
  if(start.every((v,i)=>v>=lo[i]&&v<hi[i]))return delta.some(v=>v!==0);
  if(sameVehicle)return false;
  for(let i=0;i<3;i++){
    const d=delta[i];if(Math.abs(d)<=1e-7)continue;
    const t=((d>0?lo:hi)[i]-start[i])/d;
    if(t<=0||t>=1)continue;
    const j=(i+1)%3,k=(i+2)%3,u=start[j]+t*delta[j],v=start[k]+t*delta[k];
    if(u>lo[j]-1e-7&&u<hi[j]+1e-7&&v>lo[k]-1e-7&&v<hi[k]+1e-7)return true;
  }
  return false;
}

/** 原版只从本世界、非旁观且可选的实体中取最近者；硬碰撞资格与选取资格独立。
 * @param {Network|null} network @param {Client|null} client @param {number} localId
 * @param {import('../contracts/kernel.js').WorldReadContext} context @param {(uuid:string)=>number|null} mode @returns {EntityTest|null} */
export function createEntityPickTest(network,client,localId,context,mode){
  if(!network||!client||!Number.isInteger(localId)||network.lastSequence!==client.lastSequence||network.entities.length!==client.entities.length)return null;
  const scope=network.binding,b=client.binding;
  if(!scope||!b||scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||scope.dimensionEpoch!==context.dimensionEpoch||
    b.sessionRef!==scope.sessionRef||b.epoch!==scope.epoch||b.configurationEpoch!==scope.configurationEpoch||
    b.dimensionEpoch!==scope.dimensionEpoch||b.worldRevision!==scope.worldRevision)return null;
  const rows=new Map(network.entities.map(row=>[row.entityId,row]));
  const ownRoot=client.localVehicleId===null?localId:client.entities.find(row=>row.entityId===client.localVehicleId)?.rootVehicleId;
  if(ownRoot===undefined)return null;
  /** @type {{box:Box,sameVehicle:boolean,known:boolean}[]} */const candidates=[];
  let incomplete=false;
  for(const body of client.entities){
    const row=rows.get(body.entityId);
    if(!row||body.incarnation!==row.incarnation||body.type!==row.type.name)return null;
    if(body.entityId===localId||invisibleToPick.has(body.type)||body.armorStandMarker===true)continue;
    const player=body.type==='minecraft:player',gameMode=player&&row.uuid?mode(row.uuid):null;
    if(player&&gameMode===3)continue;
    const exact=player||body.armorStandMarker===false||body.type==='minecraft:boat'||body.type==='minecraft:chest_boat'||body.type==='minecraft:shulker';
    const box=exact?body.bounds:body.possiblePickBounds;
    if(!box||!Object.values(box).every(Number.isFinite)){incomplete=true;continue;}
    candidates.push({box,sameVehicle:body.rootVehicleId===ownRoot,known:exact&&(!player||gameMode===0||gameMode===1||gameMode===2)});
  }
  return (eye,point)=>{
    let unknown=incomplete;
    for(const candidate of candidates){
      if(!nearer(eye,point,candidate.box,candidate.sameVehicle))continue;
      if(candidate.known)return 'entityOccluded';
      unknown=true;
    }
    return unknown?'entityCoverageUnavailable':null;
  };
}
