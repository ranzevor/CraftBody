import { buildKey,buildSupport,woodenFence } from '../contracts/build.js';
import { isPlainFullBlock,matchesBlockState } from '../contracts/block-work.js';

/** @typedef {import('../contracts/build.js').BuildRequest} Request */
/** @typedef {import('../contracts/build.js').BuildReason} Reason */
/** @typedef {import('../contracts/build.js').BuildCell} Cell */
/** @typedef {import('../contracts/build.js').Point} Point */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {(p:Point)=>Rule|null} Read */
/** @typedef {Readonly<{confirmedCount:number,missing:readonly Cell[],reason:Reason|null,next:Cell|null}>} Survey */
/** @typedef {{position:Point,rule:Rule,cell?:Cell,locked:boolean}} Binding */

const sides=/** @type {const} */([['north',0,-1],['south',0,1],['east',1,0],['west',-1,0]]);

/** @param {Point} p @param {number} dx @param {number} dz */
function offset(p,dx,dz){return {x:p.x+dx,y:p.y,z:p.z+dz};}

/** 先读取完整的授权范围。不能把未加载的位置当成空气，也不能拆掉不匹配的方块。
 * @param {Request} request @param {Read} read @returns {Survey} */
export function surveyBuild(request,read){
  /** @type {Cell[]} */const missing=[];
  /** @type {Reason|null} */let reason=null;
  /** @type {Cell|null} */let next=null;
  const locked=new Set(request.protect.map(buildKey));
  const perimeter=request.kind==='fence'?new Map(request.cells.map(c=>[buildKey(c.position),c])):null;
  for(const cell of request.cells){
    const {position:p,state}=cell,actual=read(p);
    /** @type {Reason|null} */let refusal=null;
    if(actual&&matchesBlockState(state,actual)){
      if(!perimeter)continue;
      // 栅栏只在两端均已建成时核对这一段。外侧相邻的方块不能代替模板内的连接。
      const gap=sides.some(([side,dx,dz])=>{
        const adjacent=offset(p,dx,dz),target=perimeter.get(buildKey(adjacent));
        const neighbor=target&&read(adjacent);
        return !!neighbor&&matchesBlockState(target.state,neighbor)&&actual.properties[side]!=='true';
      });
      if(!gap)continue;
      refusal='connection';
    }else if(!actual)refusal='unavailable';
    else if(locked.has(buildKey(p))||locked.size&&[...sides.map(([,dx,dz])=>offset(p,dx,dz)),
      {...p,y:p.y-1},{...p,y:p.y+1}].some(q=>{
        if(!locked.has(buildKey(q)))return false;
        const neighbor=read(q);
        return !neighbor||!neighbor.isAir&&!isPlainFullBlock(neighbor.name);
      }))refusal='protected';
    else if(!actual.isAir)refusal='occupied';
    if(refusal&&!reason){reason=refusal;next=cell;}
    missing.push(cell);
  }
  for(const p of request.foundation){
    const rule=read(p);
    if(!rule||!buildSupport(rule.name)){
      reason??=rule?'foundation':'unavailable';break;
    }
  }
  for(const p of request.clear){
    const rule=read(p);
    if(!rule?.isAir){reason??=rule?'occupied':'unavailable';break;}
  }
  if(request.protect.some(p=>!read(p)))reason??='unavailable';
  return {confirmedCount:request.cells.length-missing.length,missing,reason,next:next??missing[0]??null};
}

/** 施工开始后锁定目标、地基、净空和保护格。只允许本次写出的目标格及相邻木栅栏的正常连接更新。
 * @param {Request} request @param {Read} read */
export function trackBuildSite(request,read){
  /** @type {Map<string,Binding>} */const bindings=new Map();
  const columns=new Set();
  let changed=false;
  /** @type {{cell:Cell,floor:number}|null} */let active=null;
  /** @param {Point} position @param {boolean} locked @param {Cell} [cell] */
  function bind(position,locked,cell){
    const key=buildKey(position),old=bindings.get(key);
    if(old){old.locked||=locked;return;}
    const rule=read(position);
    if(!rule){changed=true;return;}
    columns.add(Math.floor(position.x/16)+','+Math.floor(position.z/16));
    bindings.set(key,{position,rule,locked,cell});
  }
  // 蓝图外的支撑面也属于本次点击的依据。换手、转向期间即使改回原状态，仍由 observe 锁存冲突。
  /** @param {Point} position @param {number} stateId */
  function support(position,stateId){
    if(active||changed)return false;
    const rule=read(position);
    if(!rule||rule.stateId!==stateId||!buildSupport(rule.name)){changed=true;return false;}
    if(!bindings.has(buildKey(position)))bind(position,true);
    return intact()&&bindings.get(buildKey(position))?.rule.stateId===stateId;
  }
  for(const cell of request.cells)bind(cell.position,false,cell);
  for(const p of [...request.protect,...request.foundation,...request.clear])bind(p,true);
  /** @param {readonly {position:Point,stateId:number}[]} changes @param {number} sequence */
  function observe(changes,sequence){
    for(const change of changes){
      const binding=bindings.get(buildKey(change.position));
      if(!binding||binding.rule.stateId===change.stateId)continue;
      const cell=binding.cell,actual=read(binding.position);
      if(!active||sequence<=active.floor||binding.locked||!cell||!actual||actual.stateId!==change.stateId||
         !matchesBlockState(cell.state,actual)){changed=true;return;}
      if(cell!==active.cell){
        const a=active.cell.position,b=cell.position;
        const link=sides.find(([,dx,dz])=>a.x===b.x+dx&&a.z===b.z+dz)?.[0];
        if(!link||!woodenFence(cell.item)||a.y!==b.y||!matchesBlockState(cell.state,binding.rule)||
           binding.rule.properties[link]!=='false'||actual.properties[link]!=='true'||
           Object.entries(binding.rule.properties).some(([key,value])=>key!==link&&actual.properties[key]!==value)){
          changed=true;return;
        }
      }
      binding.rule=actual;
    }
  }
  /** @param {number} x @param {number} z */
  function column(x,z){if(columns.has(x+','+z))changed=true;}
  function intact(){
    if(!changed)for(const {position,rule} of bindings.values()){
      if(read(position)?.stateId!==rule.stateId){changed=true;break;}
    }
    return !changed;
  }
  /** @param {Cell} cell @param {number} floor */
  function begin(cell,floor){
    const binding=bindings.get(buildKey(cell.position));
    if(!binding||binding.cell!==cell||binding.locked||active||!Number.isSafeInteger(floor)||floor<0||
       !intact()||!read(cell.position)?.isAir)return false;
    active={cell,floor};return true;
  }
  return Object.freeze({observe,column,intact,support,begin,end:()=>{active=null;},invalidate:()=>{changed=true;},changed:()=>changed});
}
