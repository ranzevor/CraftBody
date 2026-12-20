/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Point */
/** @typedef {import('../contracts/region.js').Mode} RegionMode */
/** @typedef {Readonly<{kind:'air'|'solid'|'water'|'other',blockLight:number|null}>} RegionCell */
/** @typedef {(position:Point)=>RegionCell|null} RegionReader */
/** @typedef {import('../contracts/region.js').RegionColumn} RegionColumn */
/** @typedef {Point} RegionCandidate */
/** @typedef {Readonly<{done:boolean,column:RegionColumn|null,candidates:readonly RegionCandidate[]}>} RegionStep */
/** @typedef {readonly (RegionCell|null)[]} Cells */

const vertical=14,height=vertical*2+1,halfSite=2,siteWidth=halfSite*2+1;
/** @type {readonly RegionCandidate[]} */const empty=Object.freeze([]);
const pending=Object.freeze({done:false,column:null,candidates:empty});
const finished=Object.freeze({...pending,done:true});

/** 中心列之后依次走各圈的北、东、南、西边，每个角只读一次。
 * @param {Point} center @param {number} radius */
function* columns({x,z},radius){
  yield {x,z};
  for(let r=1;r<=radius;r++){
    for(let i=-r;i<r;i++)yield {x:x+i,z:z-r};
    for(let i=-r;i<r;i++)yield {x:x+r,z:z+i};
    for(let i=r;i>-r;i--)yield {x:x+i,z:z+r};
    for(let i=r;i>-r;i--)yield {x:x-r,z:z+i};
  }
}

/** 29 格里只有下方 27 层能同时核实地面和其上两格净空。每一位代表一个允许的地面高度。
 * @param {Cells} cells */
function levels(cells){
  let mask=0;
  for(let i=0;i<height-2;i++){
    if(cells[i]?.kind==='solid'&&cells[i+1]?.kind==='air'&&cells[i+2]?.kind==='air')mask|=1<<i;
  }
  return mask;
}

/** 返回脚位最接近中心高度的地面下标，同距取较低一层。
 * @param {number} mask */
function nearest(mask){
  const middle=vertical-1;
  for(let offset=0;offset<=middle;offset++){
    if(mask&(1<<(middle-offset)))return middle-offset;
    if(mask&(1<<(middle+offset)))return middle+offset;
  }
  return null;
}

/** 每列只向覆盖它的候选区交一次高度集合。各列最近的地面可以不同，仍可能另有共同的平台。
 * @param {Point} center @param {number} radius */
function createSites(center,radius){
  const range=radius-halfSite,width=range*2+1;
  const west=center.x-range,north=center.z-range;
  const count=new Uint8Array(width*width),common=new Uint32Array(width*width).fill((1<<(height-2))-1);
  /** @param {number} x @param {number} z @param {number} mask */
  return (x,z,mask)=>{
    /** @type {RegionCandidate[]} */const found=[];
    for(let j=Math.max(north,z-halfSite);j<=Math.min(north+width-1,z+halfSite);j++){
      for(let i=Math.max(west,x-halfSite);i<=Math.min(west+width-1,x+halfSite);i++){
        const index=(j-north)*width+i-west;
        common[index]&=mask;
        if(++count[index]!==siteWidth*siteWidth)continue;
        const floor=nearest(common[index]);
        if(floor!==null)found.push(Object.freeze({x:i,y:center.y-vertical+floor+1,z:j}));
      }
    }
    return Object.freeze(found);
  };
}

/** @param {Cells} cells @param {number} bottom */
function waterLevel(cells,bottom){
  for(let i=height-1;i>=0;i--)if(cells[i]?.kind==='water')return bottom+i;
  return null;
}

/** 顶板需要连续可见的净空。地基逐层单列，越出观测高度或形状未知时不推测支撑。
 * @param {Cells} cells @param {number|null} floor @param {number} bottom @param {boolean} boundary */
function structure(cells,floor,bottom,boundary){
  let roofY=null;
  if(floor!==null){
    for(let i=floor+3;i<height;i++){
      const kind=cells[i]?.kind;
      if(kind==='solid'){roofY=bottom+i;break;}
      if(kind!=='air')break;
    }
  }
  const foundation=Array.from({length:6},(_,i)=>{
    const kind=floor===null?undefined:cells[floor-i-1]?.kind;
    return kind==='solid'?true:kind==='air'||kind==='water'?false:null;
  });
  const feet=cells[vertical]?.kind,head=cells[vertical+1]?.kind;
  const boundaryGap=!boundary?null:feet==='solid'||head==='solid'?false:feet==='air'&&head==='air'?true:null;
  return {roofY,boundaryGap,foundation:Object.freeze(foundation)};
}

/** 读取方只提供本次可见且已核实的格子。切片与分页可以停在任意格，不发布半列。
 * @param {Readonly<{center:Point,radius:number,mode:RegionMode}>} options */
export function createRegionScan({center,radius,mode}){
  if(!Number.isInteger(radius)||radius<4||radius>24||
    ![center.x,center.y,center.z].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<Number.MAX_SAFE_INTEGER-24)||
    !['full','topography','shelter_analysis'].includes(mode))throw new RangeError('请核对区域中心、半径和分析模式。');
  const origin={...center},bottom=origin.y-vertical;
  const sites=mode==='shelter_analysis'?null:createSites(origin,radius);
  const route=columns(origin,radius);
  let next=route.next();
  /** @type {(RegionCell|null)[]} */const cells=[];

  /** @param {RegionReader} read @param {AbortSignal} signal @returns {RegionStep} */
  function advance(read,signal){
    signal.throwIfAborted();
    if(next.done)return finished;
    const {x,z}=next.value;
    const cell=read({x,y:bottom+cells.length,z});
    signal.throwIfAborted();
    cells.push(cell?{kind:cell.kind,blockLight:cell.blockLight}:null);
    if(cells.length<height)return pending;

    const mask=levels(cells),floor=nearest(mask);
    const light=floor===null?null:cells[floor+1]?.blockLight??null;
    const blockLight=light!==null&&Number.isInteger(light)&&light>=0&&light<=15?light:null;
    const complete=!cells.includes(null)&&(floor===null||blockLight!==null);
    const boundary=Math.max(Math.abs(x-origin.x),Math.abs(z-origin.z))===radius;
    const column=Object.freeze({x,z,groundY:floor===null?null:bottom+floor,blockLight,complete,
      ...(sites?{waterY:waterLevel(cells,bottom)}:{}),
      ...(mode!=='topography'?structure(cells,floor,bottom,boundary):{})});
    const candidates=sites?sites(x,z,mask):empty;
    cells.length=0;
    next=route.next();
    return Object.freeze({done:next.done===true,column,candidates});
  }
  return Object.freeze({advance});
}
