/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Position */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} CollisionBox */

/** 线段与扩张的盒求交。三个轴必须在同一段时间内重叠，斜线外接矩形的空角不算碰撞。
 * @param {Position} a @param {Position} b @param {CollisionBox} box
 * @param {number} radius @param {number} below @param {number} above */
export function crosses(a,b,box,radius,below,above){
  let enter=0,exit=1;
  /** @param {number} start @param {number} end @param {number} lo @param {number} hi */
  function clip(start,end,lo,hi){
    if(start===end)return start>=lo&&start<=hi;
    const first=(lo-start)/(end-start),last=(hi-start)/(end-start);
    enter=Math.max(enter,Math.min(first,last));
    exit=Math.min(exit,Math.max(first,last));
    return enter<=exit;
  }
  return clip(a.x,b.x,box.minX-radius,box.maxX+radius)&&clip(a.z,b.z,box.minZ-radius,box.maxZ+radius)&&
    clip(a.y,b.y,box.minY-above,box.maxY+below);
}

/** 求首次能到达目标点的无碰撞轨迹，末刻截到交点。仅用于瞄准和检查空间，不能代替命中回执。
 * @param {Position} start @param {Position} target @param {number} speed @param {number} gravity @param {number} drag */
export function solveArc(start,target,speed,gravity,drag){
  const dx=target.x-start.x,dz=target.z-start.z,dy=target.y-start.y;
  const horizontal=Math.hypot(dx,dz);
  if(![dx,dy,dz,speed,gravity,drag].every(Number.isFinite)||speed<=0||drag<=0||drag>1||
    gravity<0||horizontal<1)return null;
  let distance=0,fall=0,factor=1,drop=0;
  for(let tick=1;tick<=64;tick++){
    // 每步先移动，随后速度乘阻力并下落。起速分量和重力项分别累加。
    const nextDistance=distance+factor,nextFall=fall+drop;
    if(Math.hypot(horizontal,dy+nextFall)<=speed*nextDistance){
      let low=0,high=1;
      for(let i=0;i<32;i++){
        const t=(low+high)/2;
        if(Math.hypot(horizontal,dy+fall+drop*t)>speed*(distance+factor*t))low=t;
        else high=t;
      }
      const scale=distance+factor*high;
      const vx=dx/scale,vz=dz/scale,vy=(dy+fall+drop*high)/scale;
      const yaw=Math.fround(Math.atan2(-vx,vz)*180/Math.PI);
      const pitch=Math.fround(-Math.atan2(vy,Math.hypot(vx,vz))*180/Math.PI);
      const path=[start];
      let x=start.x,y=start.y,z=start.z,mx=vx,my=vy,mz=vz;
      for(let n=1;n<tick;n++){
        x+=mx;y+=my;z+=mz;
        path.push({x,y,z});mx*=drag;mz*=drag;my=my*drag-gravity;
      }
      path.push({x:target.x,y:target.y,z:target.z});
      return {yaw,pitch,path,velocity:{x:vx,y:vy,z:vz},contactY:vy*factor-drop,ticks:tick-1+high};
    }
    distance=nextDistance;fall=nextFall;factor*=drag;drop=drop*drag+gravity;
  }
  return null;
}
