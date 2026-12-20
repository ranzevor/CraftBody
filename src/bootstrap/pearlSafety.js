import { pearlFlight } from '../world/pearlFlight.js';
import { checkPearlPath } from '../world/pearlPath.js';
import { pearlCost, pearlError } from '../contracts/pearl-navigation.js';

/** @typedef {import('../contracts/pearl-navigation.js').PearlRequest} Request */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/player-application.js').DangerGround} Ground */
/** @typedef {import('../world/pearlFlight.js').PearlFlight} Flight */

/** @param {Domain} domain @param {Request} request @param {Context} context @param {Ground|null} ground
 * @returns {{ok:true,flight:Flight}|{ok:false,reason:string}} */
export function planPearl(domain,request,context,ground){
  const player=domain.playerPort.snapshot(),health=player.vitals;
  if(!health.lastHealthInput||!Number.isFinite(health.lastHealthInput.health)||!Number.isFinite(health.client.health)||
     Math.min(health.lastHealthInput.health,health.client.health)-pearlCost<request.minHealth)
    return {ok:false,reason:'health'};
  const eye=player.body.eyePosition;
  if(!ground?.onGround||!ground.feet||!player.position.replyCompleted||!player.coverage.player||player.deathObserved||
     player.abilities.gamemode!==0||player.abilities.client.flying||player.body.pose!==0||player.body.scale!==1||
     player.metadataFlags.living.usingItemRequested||!eye||domain.inventoryPort.window()?.window!==null||
     ground.dimension!==player.identity.resolvedDimension.dimensionRef||domain.entityPort.riding()!==false)
    return {ok:false,reason:'stance'};
  const {target}=request,range=pearlError(ground.feet,target);
  if(!Number.isFinite(range)||range<2||range>50)return {ok:false,reason:'range'};
  const flight=pearlFlight(eye,target);
  if(!flight)return {ok:false,reason:'invalid'};
  const world=domain.worldPort,border=world.readBorder(context),bounds=border.value?.bounds;
  if(!bounds)return {ok:false,reason:'border'};
  const points=flight.path;
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y),zs=points.map(p=>p.z);
  const actors=domain.entityPort.readCollisions({minX:Math.min(...xs)-5,maxX:Math.max(...xs)+5,
    minZ:Math.min(...zs)-5,maxZ:Math.max(...zs)+5,minY:Math.min(...ys)-3,maxY:Math.max(...ys)+5},context);
  if(!actors.shapes||actors.stateRevision!==border.stateRevision||!actors.isCurrent())return {ok:false,reason:'unloaded'};
  const reason=checkPearlPath({target,path:points,bounds,entities:actors.shapes.flatMap(shape=>shape.boxes),
    read:point=>{
      const value=world.readBlock(point,context);
      return value.stateRevision===border.stateRevision?value.value?.rule??null:null;
    }});
  if(reason)return {ok:false,reason};
  if(!actors.isCurrent()||context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)
    return {ok:false,reason:'stale'};
  return {ok:true,flight};
}
