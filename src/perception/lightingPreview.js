import { lightingColumns } from '../contracts/lighting-preview.js';

/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Point */
/** 脚格的 canPlace 由可见支撑和实体占位共同判定，未核实时不能选用。
 * @typedef {Readonly<import('./region.js').RegionCell & {canPlace?:boolean|null}>} LightingCell */
/** @typedef {(position:Point)=>LightingCell|null} LightingReader */
/** @typedef {import('../contracts/lighting-preview.js').LightingSurface} LightingSurface */
/** @typedef {import('../contracts/lighting-preview.js').LightingColumn} LightingColumn */
/** @typedef {Readonly<{done:boolean,column:LightingColumn|null,estimatedTorches:number}>} LightingStep */

const vertical=6,extent=vertical+1;

/** 距离不足的两点必落在同一格或相邻空间格。跨页保留本次已选点，不修改任何实测光照。
 * @param {number} distance */
export function createSelection(distance){
  /** @type {Map<string,Point[]>} */const groups=new Map();
  /** 已有光源全部登记，包括彼此很近的光源。
   * @param {Point} point @param {boolean} [existing] */
  return (point,existing=false)=>{
    if(distance===1)return true;
    const {x,y,z}=point;
    const a=Math.floor(x/distance),b=Math.floor(y/distance),c=Math.floor(z/distance);
    if(!existing)for(let i=a-1;i<=a+1;i++)for(let j=b-1;j<=b+1;j++)for(let k=c-1;k<=c+1;k++){
      const group=groups.get(i+','+j+','+k);
      if(group?.some(p=>(x-p.x)**2+(y-p.y)**2+(z-p.z)**2<distance**2))return false;
    }
    const key=a+','+b+','+c,group=groups.get(key);
    if(group)group.push(point);
    else groups.set(key,[point]);
    return true;
  };
}

/** 每次只读一格，列首尾各一格仅用于支撑和净空。材料数只累加已核实且满足间距的暗点。
 * @param {Readonly<{center:Point,radius?:number,minDistanceBetweenTorches?:number}>} options */
export function createLightingPreview({center,radius=8,minDistanceBetweenTorches=5}){
  if(!Number.isInteger(radius)||radius<3||radius>24||
    !Number.isSafeInteger(minDistanceBetweenTorches)||minDistanceBetweenTorches<1||
    ![center.x,center.y,center.z].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<Number.MAX_SAFE_INTEGER-24))
    throw new RangeError('请核对照明中心、半径和火把间距。');
  const route=lightingColumns(center,radius),height=center.y,select=createSelection(minDistanceBetweenTorches);
  /** @type {(LightingCell|null)[]} */const cells=[];
  let index=0,estimatedTorches=0;
  /** @type {LightingStep} */let pending=Object.freeze({done:false,column:null,estimatedTorches});

  /** @param {LightingReader} read @param {AbortSignal} signal @returns {LightingStep} */
  function advance(read,signal){
    signal.throwIfAborted();
    const next=route[index];
    if(!next)return pending;
    const {x,z}=next;
    const cell=read({x,y:height-extent+cells.length,z});
    signal.throwIfAborted();
    cells.push(cell?{kind:cell.kind,blockLight:cell.blockLight,canPlace:cell.canPlace}:null);
    if(cells.length<2*extent+1)return pending;

    let complete=!cells.includes(null);
    /** @type {LightingSurface[]} */const surfaces=[];
    // 同列先选与角色等高的脚位，其次按高度差从小到大、同差先低后高。
    for(let n=0;n<=2*vertical;n++){
      const delta=n%2===0?n/2:-(n+1)/2,i=extent+delta,feet=cells[i];
      if(cells[i-1]?.kind!=='solid'||feet?.kind!=='air'||cells[i+1]?.kind!=='air')continue;
      const light=feet.blockLight,y=height+delta;
      const blockLight=light!==null&&Number.isInteger(light)&&light>=0&&light<=15?light:null;
      const canPlace=typeof feet.canPlace==='boolean'?feet.canPlace:null;
      if(blockLight===null||canPlace===null)complete=false;
      const selected=blockLight===0&&canPlace===true&&select({x,y,z});
      if(selected)estimatedTorches++;
      surfaces.push(Object.freeze({y,blockLight,canPlace,selected}));
    }
    const column=Object.freeze({x,z,complete,surfaces:Object.freeze(surfaces)});
    cells.length=0;
    const done=++index===route.length;
    pending=Object.freeze({done,column:null,estimatedTorches});
    return Object.freeze({done,column,estimatedTorches});
  }
  return Object.freeze({advance});
}
