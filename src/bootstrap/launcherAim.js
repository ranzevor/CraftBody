import { displayState, excludedFromPick } from '../world/entityPickRay.js';
import { livingInteractionBounds } from '../world/interactionBounds.js';
import { clearShot, planShot } from '../world/launcherFlight.js';

/** @typedef {import('../contracts/ranged.js').RangedRequest} Request */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/player-application.js').DangerGround} Ground */
/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Point */
/** @typedef {import('../world/launcherFlight.js').Shot} Shot */

/** @param {Domain} domain @param {Request} input @param {Context} context @param {Target|null} target
 * @param {string} weapon @param {Ground|null} ground @param {Point} [candidate]
 * @returns {{ok:true,shot:Shot}|{ok:false,reason:string}} */
export function launcherAim(domain,input,context,target,weapon,ground,candidate){
  const player=domain.playerPort.snapshot(),eye=player.body.eyePosition,{scope}=player;
  if(!eye||!ground?.feet||!ground.onGround||player.abilities.gamemode!==0||player.deathObserved||
    player.abilities.client.flying||player.body.scale!==1||player.body.pose!==0||!player.coverage.player||
    !player.position.replyCompleted||domain.entityPort.riding()!==false||player.metadataFlags.shared.sprinting||
    player.metadataFlags.shared.crouching||ground.dimension!==player.identity.resolvedDimension.dimensionRef)
    return {ok:false,reason:'stance'};
  // 普通弓和三叉戟会继承投掷者的水平速度。只在实测残余速度落入弹道余量时使用静止模型。
  const velocity=player.position.velocity;
  if(!candidate&&weapon!=='minecraft:crossbow'&&(velocity.x===null||velocity.z===null||
    !Number.isFinite(velocity.x)||!Number.isFinite(velocity.z)||Math.hypot(velocity.x,velocity.z)>0.003))
    return {ok:false,reason:'stance'};
  const live=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
  if(!live())return {ok:false,reason:'stopped'};
  const start=candidate?{x:candidate.x,y:candidate.y+eye.y-ground.feet.y,z:candidate.z}:eye;
  const network=domain.entityPort.readSnapshot(context).value,client=domain.entityPort.readClientSnapshot(context).value;
  const world=domain.worldPort,border=world.readBorder(context),bounds=border.value?.bounds;
  if(!bounds||!network||!client||scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||
    scope.dimensionEpoch!==context.dimensionEpoch||network.binding.configurationEpoch!==scope.configurationEpoch||
    network.lastSequence!==client.lastSequence||network.entities.length!==client.entities.length||
    network.binding.worldRevision!==client.binding.worldRevision)return {ok:false,reason:'unavailable'};
  const bodies=new Map(client.entities.map(body=>[body.entityId,body]));
  let aim=input.point;
  /** @type {import('../contracts/block-rules.js').CollisionBox[]} */const others=[];
  for(const row of network.entities){
    const body=bodies.get(row.entityId);
    if(!body||body.type!==row.type.name||body.incarnation!==row.incarnation)return {ok:false,reason:'unavailable'};
    if(row.entityId===player.identity.entityId)continue;
    if(target&&row.entityId===target.id){
      const box=livingInteractionBounds(row,body);
      if(!box||target.incarnation!==body.incarnation||target.species!==body.type||displayState(row)!=='visible'||
        body.passengers.length||body.rootVehicleId!==body.entityId)return {ok:false,reason:'target'};
      aim={x:(box.minX+box.maxX)/2,y:(box.minY+box.maxY)/2,z:(box.minZ+box.maxZ)/2};
      continue;
    }
    if(body.armorStandMarker||excludedFromPick(body.type)||body.type==='minecraft:arrow'||
       body.type==='minecraft:spectral_arrow'||body.type==='minecraft:trident')continue;
    const box=body.possiblePickBounds??body.bounds;
    if(!box||!Object.values(box).every(Number.isFinite))return {ok:false,reason:'unsafe'};
    others.push(box);
    if(body.bounds&&body.bounds!==box)others.push(body.bounds);
  }
  if(!aim)return {ok:false,reason:'target'};
  const shot=planShot(weapon,start,aim,input.face);
  if(!shot)return {ok:false,reason:'outOfReach'};
  const clear=clearShot(shot,p=>{
    const cell=world.readBlock(p,context);
    return cell.stateRevision===border.stateRevision?cell.value?.rule??null:null;
  },bounds,others,input.face?input.point:undefined);
  if(!clear||!live())return {ok:false,reason:'unsafe'};
  return {ok:true,shot};
}
