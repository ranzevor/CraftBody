import { traceBlockObservation, traceCellEntry, surfaceObstruction } from './blockInteractionRay.js';

/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../contracts/player-content.js').SignSide} Side */
/** @typedef {import('./blockInteractionRay.js').ReadBlock} Read */
/** @typedef {import('./blockInteractionRay.js').Trig} Trig */
/** @typedef {import('./entityPickRay.js').SurfaceTest} Test */

const facing=['south','west','north','east'];

/** 墙牌按 facing，立式及顶悬挂按每圈 16 个朝向。直轴不用浮点近似判断侧视。
 * @param {Rule} rule */
function board(rule){
  const wall=rule.name.endsWith('_wall_sign');
  const attached=wall||rule.name.endsWith('_wall_hanging_sign');
  const hanging=rule.name.endsWith('_hanging_sign');
  const rotation=attached?4*facing.indexOf(rule.properties.facing):Number(rule.properties.rotation);
  if(!Number.isInteger(rotation)||rotation<0||rotation>15)return null;
  const angle=rotation*Math.PI/8;
  const x=rotation%4?-Math.sin(angle):[0,-1,0,1][rotation/4];
  const z=rotation%4?Math.cos(angle):[1,0,-1,0][rotation/4];
  return {x,z,wall,hanging};
}

/** 眼位和整个矩形牌面构成视锥。任一深度的截面都是水平线段与高度区间的直积。
 * 将盒子沿 X、Y、Z 和牌面法线投影，求四个投影同时相交的深度，避免细小遮挡落在采样点之间。
 * @param {Position} eye @param {Position} center @param {number} x @param {number} z
 * @param {number} halfWidth @param {number} halfHeight */
function faceVolume(eye,center,x,z,halfWidth,halfHeight){
  const dx=center.x-eye.x,dy=center.y-eye.y,dz=center.z-eye.z;
  const rx=Math.abs(z)*halfWidth,rz=Math.abs(x)*halfWidth;
  /** @param {import('../contracts/block-rules.js').CollisionBox} box */
  function intersects(box){
    let lower=0,upper=1;
    /** 在 0<t<1 中求 slope*t > edge。 @param {number} slope @param {number} edge */
    function clip(slope,edge){
      if(slope===0)return edge<0;
      if(slope>0)lower=Math.max(lower,edge/slope);
      else upper=Math.min(upper,edge/slope);
      return lower<upper;
    }
    /** @param {number} min @param {number} max @param {number} delta @param {number} radius */
    function overlap(min,max,delta,radius){
      return clip(delta+radius,min)&&clip(radius-delta,-max);
    }
    const x0=box.minX-eye.x,x1=box.maxX-eye.x,z0=box.minZ-eye.z,z1=box.maxZ-eye.z;
    return overlap(x0,x1,dx,rx)&&overlap(z0,z1,dz,rz)&&overlap(box.minY-eye.y,box.maxY-eye.y,dy,halfHeight)&&
      overlap(Math.min(x*x0,x*x1)+Math.min(z*z0,z*z1),Math.max(x*x0,x*x1)+Math.max(z*z0,z*z1),dx*x+dz*z,0);
  }
  /** 按格长分段枚举截面包围盒，先判定与视锥相交再访问世界。
   * @param {Position} target @param {Read} read */
  function obstruction(target,read){
    const parts=Math.max(1,Math.ceil(Math.max(Math.abs(dx),Math.abs(dy),Math.abs(dz))));
    for(let i=0;i<parts;i++){
      const a=i/parts,b=(i+1)/parts;
      const maxX=eye.x+Math.max(a*dx,b*dx)+rx,maxY=eye.y+Math.max(a*dy,b*dy)+halfHeight,maxZ=eye.z+Math.max(a*dz,b*dz)+rz;
      for(let px=Math.floor(eye.x+Math.min(a*dx,b*dx)-rx);px<maxX;px++)
        for(let py=Math.floor(eye.y+Math.min(a*dy,b*dy)-halfHeight);py<maxY;py++)
          for(let pz=Math.floor(eye.z+Math.min(a*dz,b*dz)-rz);pz<maxZ;pz++){
            if(px===target.x&&py===target.y&&pz===target.z)continue;
            if(!intersects({minX:px,minY:py,minZ:pz,maxX:px+1,maxY:py+1,maxZ:pz+1}))continue;
            const reason=surfaceObstruction({x:px,y:py,z:pz},read,intersects);
            if(reason)return reason;
          }
    }
    return null;
  }
  return {intersects,obstruction};
}

/** 先取得目标格观察资格，再检查整个牌面。牌柱、链条或牌边可见不足以读取文字。
 * @param {Position} target @param {Position} eye @param {number} range @param {Read} read
 * @param {Trig} trig @param {Test} test @param {Side|undefined} wanted
 * @returns {{rule:Rule|null,side:Side|null,reason:string|null}} */
export function traceSignObservation(target,eye,range,read,trig,test,wanted){
  const absent={rule:null,side:null};
  const entry=traceCellEntry(target,eye,range,read,trig,test);
  if(!entry.hit)return {...absent,reason:entry.reason};
  const rule=read(target)?.rule;
  if(!rule)return {...absent,reason:'unavailableBlock'};
  if(!rule.name.endsWith('_sign')){
    const seen=traceBlockObservation(target,eye,range,read,trig,test);
    return {rule:seen.rule,side:null,reason:seen.reason};
  }
  const normal=board(rule);
  if(!normal)return {...absent,reason:'unsupportedOutline'};
  const {x,z,wall,hanging}=normal;
  const cx=target.x+0.5-(wall?7/16*x:0),cz=target.z+0.5-(wall?7/16*z:0);
  const offset=(eye.x-cx)*x+(eye.z-cz)*z;
  const side=offset>0?'front':'back';
  if(Math.abs(offset)<=1/16+1e-7||wall&&side==='back'||wanted&&wanted!==side)
    return {...absent,reason:'occluded'};
  const depth=Math.sign(offset)/16,halfWidth=hanging?7/16:8/16;
  const low=hanging?0:wall?4.5/16:8/16,high=hanging?10/16:wall?12.5/16:1;
  const center={x:cx+depth*x,y:target.y+(low+high)/2,z:cz+depth*z};
  for(const lateral of [-halfWidth,halfWidth]){
    for(const height of [low,high]){
      if(Math.hypot(center.x+lateral*z-eye.x,target.y+height-eye.y,center.z-lateral*x-eye.z)>range)
        return {...absent,reason:'outOfReach'};
    }
  }
  const volume=faceVolume(eye,center,x,z,halfWidth,(high-low)/2);
  const reason=test.obstruction(volume.intersects)??volume.obstruction(target,read);
  if(reason)return {...absent,reason};
  return {rule,side,reason:null};
}
