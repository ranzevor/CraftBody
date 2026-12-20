import { crosses } from './projectileFlight.js';
import { isPlainFullBlock } from '../contracts/block-work.js';

/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Position */
/** @typedef {import('../contracts/world-border.js').BorderRectangle} BorderRectangle */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} BlockStateRule */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} CollisionBox */
/** @typedef {Readonly<{path:readonly Position[],target:Position,bounds:BorderRectangle,
 * read:(point:Position)=>BlockStateRule|null,entities:readonly CollisionBox[]}>} PearlPath */
/** @typedef {'unloaded'|'landing'|'blocked'|'border'|'entity'|'invalid'} Failure */

const ground=new Set(['minecraft:grass_block','minecraft:rooted_dirt','minecraft:podzol','minecraft:mycelium',
  'minecraft:deepslate','minecraft:netherrack','minecraft:end_stone','minecraft:gold_block']);
// 每刻每轴按 0.026 格计入初速散布，不扣除后续阻力带来的衰减。
const spreadPerTick=0.026;
/** @param {BlockStateRule} rule */
const support=rule=>!rule.fluid&&rule.collisionFamily==='static'&&(isPlainFullBlock(rule.name)||ground.has(rule.name));
/** @param {BlockStateRule} rule */
const clear=rule=>rule.isAir&&!rule.fluid&&rule.name!=='minecraft:void_air';

/** path 从眼下投出点逐刻采样，末点截在目标脚底平面。entities 已排除投掷者。
 * @param {PearlPath} input @returns {Failure|null} */
export function checkPearlPath({path,target,bounds,read,entities}){
  const last=path.length-1,end=path[last],previous=path[last-1];
  if(last<1||!Number.isInteger(target.y)||path.some(p=>![p.x,p.y,p.z].every(Number.isFinite))||
     end.x!==target.x||end.y!==target.y||end.z!==target.z||previous.y<=end.y||
     path[0].x===end.x&&path[0].z===end.z)return 'invalid';
  /** @param {Position} p @param {number} radius */
  const inside=(p,radius)=>p.x-radius>=bounds.minX&&p.x+radius<=bounds.maxX&&
    p.z-radius>=bounds.minZ&&p.z+radius<=bounds.maxZ;
  /** @type {Map<string,BlockStateRule>} */const cache=new Map();
  /** @param {number} x @param {number} y @param {number} z */
  function block(x,y,z){
    const key=x+','+y+','+z,known=cache.get(key);
    if(known)return known;
    const rule=read({x,y,z});
    if(rule)cache.set(key,rule);
    return rule;
  }

  // 碰地时角色可能从本刻起点传送。若偏差足以提前一刻触地，继续向来向回溯。
  const drift=last*spreadPerTick,radius=0.3+drift,y=end.y;
  let first=last-1;
  while(first>0&&path[first].y-y<=drift&&path[first-1].y>path[first].y)first--;
  const approach={...path[first],y};
  const extra=drift/(previous.y-y);
  const far={x:end.x+(end.x-previous.x)*extra,y,z:end.z+(end.z-previous.z)*extra};
  if(Math.hypot(far.x-end.x,far.z-end.z)>2.1)return 'landing';
  if(!inside(approach,radius)||!inside(far,radius))return 'border';
  const height=path[first].y-y+drift+1.8;
  if(entities.some(box=>crosses(approach,far,box,radius,0,height)))return 'entity';
  const cx=Math.floor(end.x),cz=Math.floor(end.z);
  const minX=Math.min(cx-1,Math.floor(Math.min(approach.x,far.x)-radius));
  const maxX=Math.max(cx+1,Math.floor(Math.max(approach.x,far.x)+radius));
  const minZ=Math.min(cz-1,Math.floor(Math.min(approach.z,far.z)-radius));
  const maxZ=Math.max(cz+1,Math.floor(Math.max(approach.z,far.z)+radius));
  for(let x=minX;x<=maxX;x++)for(let z=minZ;z<=maxZ;z++){
    const column={minX:x,maxX:x+1,minZ:z,maxZ:z+1,minY:y,maxY:y+1};
    const arrival=crosses(approach,far,column,radius,0,height);
    if(!arrival&&(Math.abs(cx-x)>1||Math.abs(cz-z)>1))continue;
    const floor=block(x,y-1,z);
    if(!floor)return 'unloaded';
    if(!support(floor))return 'landing';
    for(let h=0;h<(arrival?height:1.8);h++){
      const space=block(x,y+h,z);
      if(!space)return 'unloaded';
      if(!clear(space))return 'landing';
    }
  }

  for(let i=1;i<=last;i++){
    const a=path[i-1],b=path[i],error=i*spreadPerTick,r=0.125+error;
    if(!inside(a,r)||!inside(b,r))return 'border';
    if(entities.some(box=>crosses(a,b,box,0.3+error,0.3+error,0.3+error)))return 'entity';
    // 栅栏等碰撞面可高出所在格半格。落地区域的地面已逐格核实。
    const low=Math.max(i>first?y:-Infinity,Math.floor(Math.min(a.y,b.y)-error-0.5));
    for(let x=Math.floor(Math.min(a.x,b.x)-r);x<=Math.max(a.x,b.x)+r;x++)
      for(let z=Math.floor(Math.min(a.z,b.z)-r);z<=Math.max(a.z,b.z)+r;z++)
        for(let h=low;h<=Math.max(a.y,b.y)+error+0.25;h++){
          const cell={minX:x,maxX:x+1,minY:h,maxY:h+1,minZ:z,maxZ:z+1};
          if(!crosses(a,b,cell,r,error+0.5,error+0.25))continue;
          const rule=block(x,h,z);
          if(!rule)return 'unloaded';
          if(!clear(rule)&&(!support(rule)||crosses(a,b,cell,r,error,error+0.25)))return 'blocked';
        }
  }
  return null;
}
