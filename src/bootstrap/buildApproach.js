import { walkingStop } from '../contracts/walking.js';
import { placementCandidates } from '../contracts/block-work.js';
import { buildSupport,woodenFence } from '../contracts/build.js';
import { withinBlockReach } from '../world/blockInteractionRay.js';
import { interactionStance } from './blockApproach.js';
import { pickBlockTarget } from './blockInteractionTransport.js';
import { gatherFeet } from './gatherTarget.js';

/** @typedef {import('../contracts/build.js').BuildCell} Cell */
/** @typedef {import('../contracts/build.js').Point} Point */
/** @typedef {import('../contracts/build.js').BuildRequest} Request */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./buildControl.js').BuildPorts} Ports */
/** @typedef {Readonly<{cell:Cell,face:import('../contracts/block-work.js').Face,support:Point,stateId:number,jump?:true}>} Choice */
/** @typedef {Readonly<{choice:Choice|null,failed?:Cell,reason:import('../contracts/build.js').BuildReason|null}>} Approach */

/** @param {Point} feet @param {Cell} cell @param {number} margin */
function outside(feet,cell,margin){
  const {x,y,z}=cell.position;
  return feet.x<=x-margin||feet.x>=x+1+margin||feet.z<=z-margin||feet.z>=z+1+margin||
    feet.y>=y+(woodenFence(cell.item)?1.5:1)||feet.y+1.8<=y;
}

/** 同层从远向近收拢。庇护所保留可站立的第一层墙，在封顶之前逐层选择高处支撑。
 * @param {Request} request @param {readonly Cell[]} missing @param {Point} start */
export function buildOrder(request,missing,start){
  const base=request.cells[0].position.y;
  /** @param {Cell} c */
  const layer=c=>request.kind==='shelter'&&c.position.y!==base?base+10-(c.position.y-base):c.position.y;
  /** @param {Cell} c */
  const distance=c=>(c.position.x+0.5-start.x)**2+(c.position.z+0.5-start.z)**2;
  return [...missing].sort((a,b)=>layer(a)-layer(b)||distance(b)-distance(a)||
    a.position.z-b.position.z||a.position.x-b.position.x);
}

/** 以整个身体覆盖的列检查原地起跳空间。贴墙时中心点所在列可能没有屋檐。
 * @param {Point} feet @param {Readonly<{minX:number,maxX:number,minY:number,maxY:number,minZ:number,maxZ:number}>|null} box
 * @param {(point:Point)=>boolean} air */
export function jumpClearance(feet,box,air){
  if(!box||!Number.isInteger(feet.y)||box.minY!==feet.y||!Number.isFinite(box.maxY)||
     !(box.maxY>feet.y&&box.maxY<=feet.y+2))return false;
  if(!(box.minX<feet.x&&feet.x<box.maxX&&box.maxX-box.minX<1&&
       box.minZ<feet.z&&feet.z<box.maxZ&&box.maxZ-box.minZ<1))return false;
  for(let x=Math.floor(box.minX);x<box.maxX;x++)for(let z=Math.floor(box.minZ);z<box.maxZ;z++)
    for(let y=feet.y;y<box.maxY+2;y++)if(!air({x,y,z}))return false;
  return true;
}

/** 每个站位都要能从实际眼位点击支撑面，候选站位本身不能作为放置确认。
 * @param {Ports} ports @param {Domain} domain @param {Context} context @param {Request} request
 * @param {readonly Cell[]} candidates @param {()=>boolean} current @returns {Promise<Approach>} */
export async function approachBuild(ports,domain,context,request,candidates,current){
  const actor=domain.playerPort.snapshot(),eye=actor.body.eyePosition,feet=gatherFeet(domain);
  const range=actor.attributes.attributes.find(a=>a.key==='player.block_interaction_range')?.value??0;
  if(!feet||!eye||!Number.isFinite(range)||range<=0||range>64)return {choice:null,reason:'unavailable'};
  /** @param {Cell} cell */
  function supports(cell){
    return placementCandidates(cell.position,woodenFence(cell.item)||cell.item==='minecraft:torch'||cell.item.endsWith('_slab')?'up':undefined,false)
      .flatMap(side=>{
        const rule=domain.worldPort.readBlock(side.position,context).value?.rule;
        return rule&&buildSupport(rule.name)?[{...side,stateId:rule.stateId}]:[];
      });
  }
  /** @param {Cell} cell @param {ReturnType<typeof supports>} sides */
  function aim(cell,sides){
    const player=domain.playerPort.snapshot(),here=gatherFeet(domain);
    if(!here||!player.body.eyePosition||!outside(here,cell,0.3)||!withinBlockReach(cell.position,player.body.eyePosition,range))return null;
    for(const {position,stateId,face} of sides){
      const result=pickBlockTarget(domain,position,context,true,ports.trig,{face});
      if(result.hit&&!result.hit.inside&&result.hit.stateId===stateId)return {cell,face,support:position,stateId};
    }
    return null;
  }
  const options=candidates.map(cell=>({cell,sides:supports(cell)})).filter(row=>row.sides.length);
  if(!options.length)return {choice:null,reason:'support',failed:candidates[0]};
  // 封顶需要较高眼位。一旦有可用高处支撑，先找站位，再考虑继续加高其余墙面。
  const top=options[0].cell.position.y;
  const high=request.kind==='shelter'&&top>request.cells[0].position.y+1;
  for(const {cell,sides} of options){
    if(!current())return {choice:null,reason:'changed'};
    if(high&&!request.fixedPosition&&cell.position.y<top)continue;
    const choice=aim(cell,sides);
    if(choice)return {choice,reason:null};
  }
  if(!request.fixedPosition&&context.authorizationScope.permissions.includes('motion')){
    // 原地起跳前检查整列净空，抬高一格的候选眼位不能直接用于写出。
    if(jumpClearance(feet,actor.body.boundingBox,p=>domain.worldPort.readBlock(p,context).value?.rule?.isAir===true)){
      const above={...feet,y:feet.y+1};
      for(const {cell,sides} of options){
        if(cell.item==='minecraft:torch'||cell.position.y<feet.y+2||!outside(feet,cell,0.3)||!current())continue;
        for(const {position,stateId,face} of sides){
          const stance=interactionStance(domain,position,context,ports.trig,eye.y-feet.y,range,stateId,current,face);
          if(stance?.accept(above))return {choice:{cell,face,support:position,stateId,jump:true},reason:null};
        }
      }
    }
    for(const {cell,sides} of options){
      if(!current())return {choice:null,reason:'changed'};
      const tests=sides.map(({position,stateId,face})=>interactionStance(domain,position,context,ports.trig,
        eye.y-feet.y,range,stateId,current,face));
      const {x,y,z}=cell.position;
      const walk=await ports.reach({x:x+0.5,y,z:z+0.5},context,{
        range:range+2,current,
        accept:p=>outside(p,cell,0.5)&&withinBlockReach(cell.position,{x:p.x,y:p.y+eye.y-feet.y,z:p.z},range)&&
          tests.some(test=>test?.accept(p))
      });
      if(walk.outcome==='unknown')return {choice:null,reason:'unknown',failed:cell};
      if(!current())return {choice:null,reason:'changed'};
      const choice=walk.outcome==='achieved'?aim(cell,sides):null;
      if(choice)return {choice,reason:null};
      const detail=/** @type {{sentToServer:boolean,message?:string|null}} */(walk.data);
      if(detail.sentToServer)return {choice:null,reason:walkingStop(detail.message)??'unreachable',failed:cell};
    }
  }
  return {choice:null,reason:'unreachable',failed:options[0].cell};
}
