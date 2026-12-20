import { isMinecartType } from '../contracts/entity-client.js';

/** @typedef {import('../world/railPath.js').RailPath} RailPath */
/** @typedef {import('../world/railPath.js').RailCell} RailCell */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} NetworkEntity */
/** @typedef {{raw:NetworkEntity,source:import('../contracts/entity-network.js').EntityNetworkSnapshot,
 * client:import('../contracts/entity-client.js').EntityClientSnapshot,wide?:number}} CartObservation */

const railHeight=1/16;
const laneTolerance=0.12;

/** 按当前轨道格的两条边定位。弯轨上矿车可能刚沿入轨切线进入，下一刻才转向。
 * @param {RailPath} path @param {Point} p */
export function railProgress(path,p){
  const x=Math.floor(p.x),z=Math.floor(p.z);
  for(const [index,cell] of path.cells.entries()){
    if(cell.x!==x||cell.z!==z)continue;
    const dx=cell.exitX-cell.entryX,dz=cell.exitZ-cell.entryZ;
    const t=((p.x-cell.entryX)*dx+(p.z-cell.entryZ)*dz)/(dx*dx+dz*dz);
    const along=Math.max(0,Math.min(1,t));
    const side=Math.hypot(p.x-cell.entryX-dx*along,p.z-cell.entryZ-dz*along);
    const expected=cell.entryY+(cell.exitY-cell.entryY)*along+railHeight;
    if(Math.abs(p.y-expected)>laneTolerance)continue;
    if(side>laneTolerance){
      const onBend=dx!==0&&dz!==0;
      if(!onBend||side>0.3||Math.abs(p.x-cell.entryX)>laneTolerance&&Math.abs(p.z-cell.entryZ)>laneTolerance)continue;
    }
    return index+along;
  }
  return null;
}

/** 两矿车包围盒的横向半宽之和限定占轨范围，沿坡道同时检验高度。
 * @param {RailCell} cell @param {number} low @param {number} high
 * @param {Point} position @param {Point} target @param {number} width @param {number} ourHeight @param {number} otherHeight */
function intersects(cell,low,high,position,target,width,ourHeight,otherHeight){
  /** @param {number} start @param {number} end @param {number} min @param {number} max */
  function overlap(start,end,min,max){
    if(start===end)return start>min&&start<max;
    const a=(min-start)/(end-start),b=(max-start)/(end-start);
    low=Math.max(low,Math.min(a,b));high=Math.min(high,Math.max(a,b));
    return low<=high;
  }
  // 邻车沿一条直线插值。两车碰撞盒的半宽、半高之和沿该线扫掠成凸体。
  // 用三个轴面及插值方向与各轴生成的侧面裁剪本车轨段，避免把斜移外接矩形的空角当成占轨。
  const dx=target.x-position.x,dy=target.y-position.y,dz=target.z-position.z;
  const offset=railHeight+(ourHeight-otherHeight)/2-position.y;
  /** @param {number} x @param {number} y @param {number} z */
  function clip(x,y,z){
    if(x===0&&y===0&&z===0)return true;
    const start=x*(cell.entryX-position.x)+y*(cell.entryY+offset)+z*(cell.entryZ-position.z);
    const end=x*(cell.exitX-position.x)+y*(cell.exitY+offset)+z*(cell.exitZ-position.z);
    const radius=(Math.abs(x)+Math.abs(z))*width+Math.abs(y)*(ourHeight+otherHeight)/2;
    const travel=x*dx+y*dy+z*dz;
    return overlap(start,end,Math.min(0,travel)-radius,Math.max(0,travel)+radius);
  }
  return clip(1,0,0)&&clip(0,1,0)&&clip(0,0,1)&&clip(0,dz,-dy)&&clip(-dz,0,dx)&&clip(dy,-dx,0);
}

/** 同一实体代次才可把客户端位置与网络目标连成插值段。只有一端时仍核对该端。
 * @param {RailPath} path @param {number} progress @param {CartObservation} observation
 * @param {import('../contracts/entity-client.js').VehicleUpdate} [update] */
export function railOccupied(path,progress,{raw,source,client,wide=0},update){
  if(!path.length)return false;
  const first=Math.min(path.length,Math.floor(progress)),cell=path.cells[first];
  // 弯轨入段处允许车体仍在切线上。除剩余轨迹外，还要覆盖本车实位到轨道投影之间的斜段。
  const t=progress-first,p=update?.position??raw.targetPosition;
  const join={...cell,entryX:p.x,entryY:p.y-railHeight,entryZ:p.z,
    exitX:cell.entryX+(cell.exitX-cell.entryX)*t,exitY:cell.entryY+(cell.exitY-cell.entryY)*t,
    exitZ:cell.entryZ+(cell.exitZ-cell.entryZ)*t};
  /** @param {Point|null} position @param {{width:number,height:number}} size @param {Point} [target] */
  function blocks(position,size,target){
    if(!position||![position.x,position.y,position.z].every(Number.isFinite)||
      target&&![target.x,target.y,target.z].every(Number.isFinite))return true;
    const width=(size.width+Math.max(raw.type.width,wide))/2;
    if(intersects(join,0,1,position,target??position,width,raw.type.height,size.height))return true;
    // 过往车位只检查该刻实位到投影的接入段。剩余线路按最新完整视图检查。
    if(update)return false;
    for(let i=first;i<path.cells.length;i++){
      const low=i===first?progress-i:0,high=i===path.length?Math.max(low,0.5):1;
      if(intersects(path.cells[i],low,high,position,target??position,width,raw.type.height,size.height))return true;
    }
    return false;
  }
  if(update?.nearbyCarts)return update.nearbyCarts.some(cart=>!cart.target||blocks(cart.position,cart,cart.target));
  const nearby=new Map(client.entities.filter(c=>c.entityId!==raw.entityId&&isMinecartType(c.type)).map(c=>[c.entityId,c]));
  for(const other of source.entities){
    if(other.entityId===raw.entityId||!isMinecartType(other.type.name))continue;
    const body=nearby.get(other.entityId);
    if(body&&(body.type!==other.type.name||body.incarnation!==other.incarnation))return true;
    if(blocks(body?body.position:other.targetPosition,other.type,other.targetPosition))return true;
    nearby.delete(other.entityId);
  }
  for(const other of nearby.values())if(blocks(other.position,raw.type))return true;
  return false;
}
