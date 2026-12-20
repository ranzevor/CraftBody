/** @typedef {import('../contracts/walking.js').Point} Point */

/** 将障碍按半宽扩张后与航段求交，恰好贴边不占用相邻格。
 * @param {Point} a @param {Point} b @param {number} half
 * @param {Pick<import('../contracts/block-rules.js').CollisionBox,'minX'|'maxX'|'minZ'|'maxZ'>} box */
export function sweptAlong(a,b,half,box){
  let low=0,high=1;
  /** @param {number} start @param {number} end @param {number} min @param {number} max */
  function clip(start,end,min,max){
    if(start===end)return start>min&&start<max;
    const p=(min-start)/(end-start),q=(max-start)/(end-start);
    low=Math.max(low,Math.min(p,q));high=Math.min(high,Math.max(p,q));
    return low<high;
  }
  return clip(a.x,b.x,box.minX-half,box.maxX+half)&&clip(a.z,b.z,box.minZ-half,box.maxZ+half);
}

/** 实际位置取整后，即使当前脚盒没有换列，下一段也可能擦到原轨迹外的格角。
 * @param {Point} actual @param {Point} expected @param {Point} next @param {number} half */
export function extendsSweep(actual,expected,next,half){
  if(actual.x===expected.x&&actual.z===expected.z)return false;
  const x1=Math.ceil(Math.max(actual.x,next.x)+half),z1=Math.ceil(Math.max(actual.z,next.z)+half);
  for(let x=Math.floor(Math.min(actual.x,next.x)-half);x<x1;x++){
    for(let z=Math.floor(Math.min(actual.z,next.z)-half);z<z1;z++){
      const box={minX:x,maxX:x+1,minZ:z,maxZ:z+1};
      if(sweptAlong(actual,next,half,box)&&!sweptAlong(expected,next,half,box))return true;
    }
  }
  return false;
}
