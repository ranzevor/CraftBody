/** @typedef {import('../contracts/viewer.js').ViewerBlockModel} Model */
/** @typedef {import('../contracts/viewer.js').ViewerModelFace} Face */
/** @typedef {import('../contracts/viewer.js').ViewerFaceDirection} Direction */
const f = Math.fround, epsilon = f(0.001);
const vectors = Object.freeze({west:[-1,0,0],east:[1,0,0],down:[0,-1,0],up:[0,1,0],north:[0,0,-1],south:[0,0,1]});
const opposite = Object.freeze({west:'east',east:'west',down:'up',up:'down',north:'south',south:'north'});
const sine = Float32Array.from({length:65536},(_,index)=>Math.sin(index*Math.PI*2/65536));
const bits = new DataView(new ArrayBuffer(8));
const bias = (()=>{bits.setBigUint64(0,4805340802404319232n);return bits.getFloat64(0);})();
const arcsine = Float64Array.from({length:257},(_,index)=>Math.asin(index/256));
const cosine = Float64Array.from(arcsine,value=>Math.cos(value));

/** 固定版本Mth角度近似用于流向纹理，输入为已计算的流体水平分量。
 * @param {number} y @param {number} x */
function flowAngle(y,x) {
  const squared=x*x+y*y,negativeY=y<0,negativeX=x<0;
  if(negativeY)y=-y;if(negativeX)x=-x;
  const swapped=y>x;if(swapped){const saved=x;x=y;y=saved;}
  bits.setFloat64(0,squared);bits.setBigUint64(0,6910469410427058090n-(bits.getBigUint64(0)>>1n));
  let inverse=bits.getFloat64(0);inverse*=1.5-0.5*squared*inverse*inverse;
  x*=inverse;y*=inverse;
  const rounded=bias+y;bits.setFloat64(0,rounded);
  const index=bits.getUint32(4),selected=rounded-bias;
  const error=y*cosine[index]-x*selected;
  let angle=arcsine[index]+(6+error*error)*error/6;
  if(swapped)angle=Math.PI/2-angle;if(negativeX)angle=Math.PI-angle;
  return negativeY?-angle:angle;
}

/** 只判断指定边界面上被遮挡形状完整覆盖的区域。
 * @param {Model} model @param {Direction} side @param {number} height */
function faceCovered(model,side,height) {
  const boxes=model.render?.occlusion;
  if(!boxes)throw new Error('missingFluidRender');
  const axis=side==='west'||side==='east'?0:side==='down'||side==='up'?1:2;
  const positive=side==='east'||side==='up'||side==='south',others=[0,1,2].filter(value=>value!==axis);
  const maxA=others[0]===1?height:1,maxB=others[1]===1?height:1;
  const rectangles=boxes.filter(box=>positive?box[axis]<=1+1e-7&&box[axis+3]>=1-1e-7:box[axis]<=1e-7&&box[axis+3]>=-1e-7).map(box=>[
    Math.max(0,box[others[0]]),Math.max(0,box[others[1]]),Math.min(maxA,box[others[0]+3]),Math.min(maxB,box[others[1]+3])
  ]).filter(box=>box[0]<box[2]&&box[1]<box[3]);
  if(!rectangles.length)return false;
  const a=[...new Set([0,maxA,...rectangles.flatMap(box=>[box[0],box[2]])])].sort((x,y)=>x-y);
  const b=[...new Set([0,maxB,...rectangles.flatMap(box=>[box[1],box[3]])])].sort((x,y)=>x-y);
  for(let i=1;i<a.length;i++)for(let j=1;j<b.length;j++){
    const x=(a[i-1]+a[i])/2,y=(b[j-1]+b[j])/2;
    if(!rectangles.some(box=>box[0]<=x&&box[2]>=x&&box[1]<=y&&box[3]>=y))return false;
  }
  return true;
}

/** 生成单个方块的液体表面，邻域由当前区段及一格halo提供。
 * @param {{model:Model,read:(x:number,y:number,z:number)=>Model,x:number,y:number,z:number}} input
 * @returns {Readonly<{face:Face,layer:'solid'|'translucent',light:'own'|'below'}>[]} */
export function viewerFluidFaces({model,read,x,y,z}) {
  const fluid=model.fluid;if(!fluid)return [];
  const kind=fluid.kind;
  /** @param {number} dx @param {number} dy @param {number} dz */
  const at=(dx,dy,dz)=>read(x+dx,y+dy,z+dz);
  /** @param {Model} value */
  const same=value=>value.fluid?.kind===kind;
  /** @param {number} dx @param {number} dz */
  function height(dx,dz) {
    const selected=at(dx,0,dz);
    if(same(selected))return same(at(dx,1,dz))?1:/** @type {NonNullable<Model['fluid']>} */(selected.fluid).ownHeight;
    if(!selected.render)throw new Error('missingFluidRender');
    return selected.render.solid?-1:0;
  }
  const ownHeight=height(0,0);
  /** @param {number} dx @param {number} dz */
  function corner(dx,dz) {
    if(ownHeight>=1)return 1;
    const first=height(dx,0),second=height(0,dz);
    if(first>=1||second>=1)return 1;
    const values=[];
    if(first>0||second>0){const diagonal=height(dx,dz);if(diagonal>=1)return 1;values.push(diagonal);}
    values.push(ownHeight,first,second);
    let sum=0,weight=0;
    for(const value of values)if(value>=0){const count=value>=f(0.8)?10:1;sum=f(sum+f(value*count));weight=f(weight+count);}
    return f(sum/weight);
  }
  const heights=[corner(-1,-1),corner(-1,1),corner(1,1),corner(1,-1)];
  /** @type {Readonly<{face:Face,layer:'solid'|'translucent',light:'own'|'below'}>[]} */const result=[];
  const layer=kind==='water'?'translucent':'solid';
  /** @param {number[]} positions @param {number[]} uv @param {number[]} normal @param {number} texture @param {number} shade @param {'own'|'below'} light @param {boolean} [reverse] */
  function add(positions,uv,normal,texture,shade,light,reverse=false) {
    if(reverse){const order=[0,3,2,1];positions=order.flatMap(index=>positions.slice(index*3,index*3+3));uv=order.flatMap(index=>uv.slice(index*2,index*2+2));normal=normal.map(value=>-value);}
    result.push({face:{positions,uv,normal,texture,tint:[shade,shade,shade],cullFace:null,shade:false,
      ...(kind==='water'?{colorSource:/** @type {const} */('water')}:{})},layer,light});
  }
  /** @param {Direction} side @param {number} selectedHeight */
  function occluded(side,selectedHeight) {
    if(side==='up'&&selectedHeight<1)return false;
    const d=vectors[side];
    return faceCovered(at(d[0],d[1],d[2]),/** @type {Direction} */(opposite[side]),selectedHeight);
  }
  const below=at(0,-1,0),drawBottom=!same(below)&&!faceCovered(model,'down',1)&&!occluded('down',f(8/9));
  const bottom=drawBottom?epsilon:0;
  if(!same(at(0,1,0))&&!occluded('up',Math.min(...heights))){
    for(let index=0;index<heights.length;index++)heights[index]=f(heights[index]-epsilon);
    let flowX=0,flowZ=0;
    for(const [dx,dz] of [[0,-1],[1,0],[0,1],[-1,0]]){
      const selected=at(dx,0,dz),next=selected.fluid;
      if(next&&next.kind!==kind)continue;
      let nextHeight=next?.ownHeight??0,difference=0;
      if(nextHeight===0){
        if(!selected.render)throw new Error('missingFluidRender');
        if(!selected.render.blocksMotion){const lower=at(dx,-1,dz).fluid;
          if(!lower||lower.kind===kind){nextHeight=lower?.ownHeight??0;if(nextHeight>0)difference=f(fluid.ownHeight-f(nextHeight-f(0.8888889)));}
        }
      }else if(nextHeight>0)difference=f(fluid.ownHeight-nextHeight);
      flowX+=f(dx*difference);flowZ+=f(dz*difference);
    }
    let uv=[0,1,0,0,1,0,1,1],texture=fluid.stillTexture;
    if(flowX!==0||flowZ!==0){
      const angle=f(f(flowAngle(flowZ,flowX))-f(Math.PI/2)),index=Math.trunc(f(angle*f(10430.378)));
      const sin=f(sine[index&65535]*f(0.25)),cos=f(sine[(Math.trunc(f(f(angle*f(10430.378))+16384)))&65535]*f(0.25));
      uv=[f(0.5-cos-sin),f(1-f(0.5-cos+sin)),f(0.5-cos+sin),f(1-f(0.5+cos+sin)),
        f(0.5+cos+sin),f(1-f(0.5+cos-sin)),f(0.5+cos-sin),f(1-f(0.5-cos-sin))];texture=fluid.flowTexture;
    }
    const shrink=fluid.uvShrink??0,mid=[f(f(uv[0]+uv[2]+uv[4]+uv[6])/4),f(f(uv[1]+uv[3]+uv[5]+uv[7])/4)];
    uv=uv.map((value,index)=>f(value+f(shrink*f(mid[index&1]-value))));
    const positions=[0,heights[0],0,0,heights[1],1,1,heights[2],1,1,heights[3],0];
    add(positions,uv,[0,1,0],texture,1,'own');
    let backwards=false;
    for(let dz=-1;dz<=1&&!backwards;dz++)for(let dx=-1;dx<=1;dx++){
      const selected=at(dx,1,dz),shape=selected.render?.occlusion;
      if(!shape)throw new Error('missingFluidRender');
      const solidRender=shape.length===1&&shape[0].every((value,index)=>value===(index<3?0:1));
      if(!same(selected)&&!solidRender){backwards=true;break;}
    }
    if(backwards)add(positions,uv,[0,1,0],texture,1,'own',true);
  }
  if(drawBottom)add([0,bottom,1,0,bottom,0,1,bottom,0,1,bottom,1],[0,0,0,1,1,1,1,0],[0,-1,0],fluid.stillTexture,0.5,'below');
  const sides=[
    {name:/** @type {Direction} */('north'),indices:[0,3],points:[0,epsilon,1,epsilon],shade:0.8},
    {name:/** @type {Direction} */('south'),indices:[2,1],points:[1,1-epsilon,0,1-epsilon],shade:0.8},
    {name:/** @type {Direction} */('west'),indices:[1,0],points:[epsilon,1,epsilon,0],shade:0.6},
    {name:/** @type {Direction} */('east'),indices:[3,2],points:[1-epsilon,0,1-epsilon,1],shade:0.6}
  ];
  for(const side of sides){
    const d=vectors[side.name],next=at(d[0],0,d[2]),a=heights[side.indices[0]],b=heights[side.indices[1]];
    if(same(next)||faceCovered(model,side.name,1)||occluded(side.name,Math.max(a,b)))continue;
    const overlay=kind==='water'&&next.render?.waterOverlay&&fluid.overlayTexture!==null;
    const texture=overlay?/** @type {number} */(fluid.overlayTexture):fluid.flowTexture;
    const [ax,az,bx,bz]=side.points,positions=[ax,a,az,bx,b,bz,bx,bottom,bz,ax,bottom,az];
    const uv=[0,f(1-f((1-a)*0.5)),0.5,f(1-f((1-b)*0.5)),0.5,0.5,0,0.5];
    add(positions,uv,d,texture,side.shade,'own');
    if(!overlay)add(positions,uv,d,texture,side.shade,'own',true);
  }
  return result;
}
