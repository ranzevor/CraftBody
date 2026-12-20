import { findFishingSpot, matchesFishingSpot } from '../world/fishingSpot.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/player-application.js').DangerGround} Ground */

/** @param {Domain} domain @param {Context} context @param {Ground|null} ground @param {Position|null} target
 * @returns {import('../world/fishingSpot.js').Result|{ok:false,reason:'stance'|'stale'}} */
export function planCast(domain,context,ground,target){
  const player=domain.playerPort.snapshot(),eye=player.body.eyePosition;
  if(!ground?.onGround||!ground.feet||!player.position.replyCompleted||!player.coverage.player||player.deathObserved||
    player.abilities.gamemode!==0||player.abilities.client.flying||player.body.pose!==0||player.body.scale!==1||
    player.metadataFlags.living.usingItemRequested||!eye||domain.inventoryPort.window()?.window!==null||
    ground.dimension!==player.identity.resolvedDimension.dimensionRef||domain.entityPort.riding()!==false)
    return {ok:false,reason:'stance'};
  const world=domain.worldPort,border=world.readBorder(context),bounds=border.value?.bounds;
  if(!bounds)return {ok:false,reason:'border'};
  const {x,y,z}=eye;
  const actors=domain.entityPort.readCollisions({minX:x-10,maxX:x+10,minZ:z-10,maxZ:z+10,minY:y-14,maxY:y+5},context);
  if(!actors.shapes||actors.stateRevision!==border.stateRevision||!actors.isCurrent())return {ok:false,reason:'unloaded'};
  // 生物不一定阻挡角色行走，但鱼钩仍会附着。用客户端当前身体和插值范围筛除经过它们的路径。
  const client=domain.entityPort.readClientSnapshot(context).value;
  if(!client)return {ok:false,reason:'unloaded'};
  const entities=actors.shapes.flatMap(shape=>shape.boxes);
  for(const body of client.entities){
    if(body.entityId===player.identity.entityId||body.armorStandMarker===true)continue;
    const box=body.bounds??body.possiblePickBounds;
    if(box&&box.minX<=x+10&&box.maxX>=x-10&&box.minZ<=z+10&&box.maxZ>=z-10&&box.minY<=y+5&&box.maxY>=y-14)
      entities.push(box);
  }
  const plan=findFishingSpot({eye,target,bounds,entities,read:point=>{
    const value=world.readBlock(point,context);
    return value.stateRevision===border.stateRevision?value.value?.rule??null:null;
  }});
  if(domain.entityPort.readClientSnapshot(context).value?.revision!==client.revision||
    !actors.isCurrent()||context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)
    return {ok:false,reason:'stale'};
  return plan;
}

/** 实际落点只使用原浮漂的服务端位置和当前位置的水格，不用预估飞行时间推断到达。
 * @param {Domain} domain @param {Context} context @param {Position} target @param {Position} position */
export function overWater(domain,context,target,position){
  if(!matchesFishingSpot(target,position))return false;
  const x=Math.floor(position.x),z=Math.floor(position.z),y=target.y;
  const rule=domain.worldPort.readBlock({x,y,z},context).value?.rule;
  return rule?.name==='minecraft:water'&&rule.fluid?.kind==='water'&&rule.fluid.source&&!rule.fluid.falling;
}
