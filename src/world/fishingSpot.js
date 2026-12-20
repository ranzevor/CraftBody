/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Position */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {Readonly<{eye:Position,target:Position|null,bounds:import('../contracts/world-border.js').BorderRectangle,
 * read:(point:Position)=>Rule|null,entities:readonly Box[]}>} FishingView */
/** @typedef {'water'|'unloaded'|'blocked'|'entity'|'border'|'invalid'} Reason */
/** @typedef {Readonly<{ok:true,point:Position,yaw:number,pitch:number}>|Readonly<{ok:false,reason:Reason}>} Result */

/** 仅检查浮漂和本次水格的相对位置，实际入水还须由当前世界的水格及实体状态确认。
 * @param {Position} point @param {Position} position */
export function matchesFishingSpot(point,position){
  return Math.hypot(position.x-point.x-0.5,position.z-point.z-0.5)<=1&&
    position.y>=point.y&&position.y<=point.y+1.25;
}

/** 以水面中心估算抛竿角度。浮漂从眼前出发，逐刻先下落再移动，水平速度也随俯仰改变。
 * @param {Position} eye @param {Position} surface @param {number} distance */
function aim(eye,surface,distance){
  const dx=surface.x-eye.x,dz=surface.z-eye.z,run=distance-0.3;
  const yaw=Math.fround(Math.atan2(-dx,dz)*180/Math.PI)||0;
  let slope=(eye.y-surface.y)/run;
  /** @type {{travel:number,drop:number}[]} */const steps=[];
  for(let pass=0;pass<4;pass++){
    let speed=0.5+0.6/Math.hypot(1,slope),fall=0,drop=0,travel=0;
    steps.length=0;
    while(travel<run){
      fall+=0.03;
      // 求角度时插值到水格中心，检查碰撞时保留整刻移动，避免漏掉中心后方的实体。
      steps.push({travel:travel+speed,drop:drop+fall});
      const step=Math.min(speed,run-travel);
      drop+=fall*(step/speed);
      travel+=step;
      speed*=0.92;fall*=0.92;
    }
    slope=(eye.y-surface.y-drop)/run;
  }
  const path=[eye,{x:eye.x+dx*0.3/distance,y:eye.y,z:eye.z+dz*0.3/distance}];
  for(const {travel,drop} of steps){
    const next={x:eye.x+dx*(travel+0.3)/distance,y:eye.y-travel*slope-drop,z:eye.z+dz*(travel+0.3)/distance};
    path.push(next);
    if(next.y<Math.floor(surface.y)+1)break;
  }
  return {yaw,pitch:Math.fround(Math.atan(slope)*180/Math.PI),path};
}

/** @param {Position} a @param {Position} b @param {Box} box @param {number} margin */
function intersects(a,b,box,margin){
  let enter=0,exit=1;
  for(const [start,end,min,max] of [[a.x,b.x,box.minX,box.maxX],[a.y,b.y,box.minY,box.maxY],[a.z,b.z,box.minZ,box.maxZ]]){
    if(start===end){
      if(start<min-margin||start>max+margin)return false;
      continue;
    }
    const lo=(min-margin-start)/(end-start),hi=(max+margin-start)/(end-start);
    enter=Math.max(enter,Math.min(lo,hi));exit=Math.min(exit,Math.max(lo,hi));
    if(enter>exit)return false;
  }
  return true;
}

/** @param {Rule} rule */
const water=rule=>rule.name==='minecraft:water'&&rule.fluid?.kind==='water'&&rule.fluid.source&&!rule.fluid.falling;
/** @param {Rule} rule */
const clear=rule=>rule.isAir&&!rule.fluid&&rule.name!=='minecraft:void_air';

/** @param {Position} a @param {Position} b @param {FishingView} view @param {number} level @returns {Reason|null} */
function obstruction(a,b,view,level){
  if(view.entities.some(box=>intersects(a,b,box,0.5)))return 'entity';
  const radius=0.2;
  for(let x=Math.floor(Math.min(a.x,b.x)-radius);x<=Math.max(a.x,b.x)+radius;x++)
    for(let z=Math.floor(Math.min(a.z,b.z)-radius);z<=Math.max(a.z,b.z)+radius;z++)
      for(let y=Math.floor(Math.min(a.y,b.y)-radius);y<=Math.max(a.y,b.y)+radius;y++){
        const box={minX:x,maxX:x+1,minY:y,maxY:y+1,minZ:z,maxZ:z+1};
        if(!intersects(a,b,box,radius))continue;
        const rule=view.read({x,y,z});
        if(!rule)return 'unloaded';
        if(!clear(rule)&&!(y===level&&water(rule)))return 'blocked';
      }
  return null;
}

/** @param {FishingView} view @param {Position} point @returns {Result} */
function check(view,point){
  const {eye,bounds,read}=view,{x,y,z}=point;
  const surface={x:x+0.5,y:y+8/9,z:z+0.5};
  const distance=Math.hypot(surface.x-eye.x,surface.z-eye.z);
  if(![x,y,z].every(Number.isInteger)||distance<3||distance>8||
     surface.y>=eye.y||eye.y-surface.y>1.5*(distance-0.3))return {ok:false,reason:'invalid'};
  /** @param {Position} p */
  const outside=p=>p.x-0.2<bounds.minX||p.z-0.2<bounds.minZ||p.x+0.2>bounds.maxX||p.z+0.2>bounds.maxZ;
  if(outside(eye)||outside(surface))return {ok:false,reason:'border'};
  const rule=read(point);
  if(!rule)return {ok:false,reason:'unloaded'};
  if(!water(rule))return {ok:false,reason:'water'};
  for(const h of [1,2]){
    const above=read({x,y:y+h,z});
    if(!above)return {ok:false,reason:'unloaded'};
    if(!clear(above))return {ok:false,reason:'blocked'};
  }
  const sight=obstruction(eye,surface,view,y);
  if(sight)return {ok:false,reason:sight};
  const {yaw,pitch,path}=aim(eye,surface,distance);
  const end=path[path.length-1];
  if(outside(end))return {ok:false,reason:'border'};
  if(!matchesFishingSpot(point,end))return {ok:false,reason:'blocked'};
  const landing=read({x:Math.floor(end.x),y,z:Math.floor(end.z)});
  if(!landing)return {ok:false,reason:'unloaded'};
  if(!water(landing))return {ok:false,reason:'water'};
  for(let i=1;i<path.length;i++){
    const reason=obstruction(path[i-1],path[i],view,y);
    if(reason)return {ok:false,reason};
  }
  return {ok:true,point:{x,y,z},yaw,pitch};
}

/** 指定水格只核对原格。自动选择优先约五格、岸边同高度的水面。
 * @param {FishingView} view @returns {Result} */
export function findFishingSpot(view){
  const {eye,target}=view;
  if(![eye.x,eye.y,eye.z].every(Number.isFinite))return {ok:false,reason:'invalid'};
  if(target)return check(view,target);
  const level=Math.floor(eye.y)-2;
  const columns=[];
  for(let x=Math.ceil(eye.x-8.5);x<=eye.x+7.5;x++)
    for(let z=Math.ceil(eye.z-8.5);z<=eye.z+7.5;z++){
      const dx=x+0.5-eye.x,distance=Math.hypot(dx,z+0.5-eye.z);
      if(distance>=3&&distance<=8)columns.push({x,z,score:Math.abs(distance-5),side:Math.abs(dx)});
    }
  columns.sort((a,b)=>a.score-b.score||a.side-b.side);
  /** @type {Reason} */let fallback='water';
  for(const y of [level,level-1,level+1,level-2])for(const {x,z} of columns){
    const result=check(view,{x,y,z});
    if(result.ok)return result;
    if(result.reason==='entity'||result.reason==='blocked')fallback=result.reason;
    else if(result.reason==='unloaded'&&fallback==='water')fallback='unloaded';
  }
  return {ok:false,reason:fallback};
}
