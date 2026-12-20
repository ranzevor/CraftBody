import { isPlainFullBlock } from '../contracts/block-work.js';
import { atRailStop, railMaxWidth } from '../contracts/walking.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {{worldPort:Pick<import('../contracts/world-state.js').ChunkWorldReadPort,'readBlock'|'readBorder'|'readDimension'>}} Domain */
/** @typedef {Readonly<Point & {shape:string,entryX:number,entryY:number,entryZ:number,exitX:number,exitY:number,exitZ:number}>} RailCell */
/** @typedef {Readonly<Point & {route:readonly Point[],button:Point,sx:number,sz:number,length:number,cells:readonly RailCell[]}>} RailPath */
/** @typedef {readonly [number,number,number]} End */
/** @typedef {Readonly<Point & {ends:readonly [End,End],rule:Rule}>} Rail */
/** @typedef {(x:number,y:number,z:number)=>Rule|null} Read */
/** @typedef {Readonly<Point & {rule:Rule}>} Sample */

const limit=24;
/** @type {End} */const north=[0,0,-1];
/** @type {End} */const south=[0,0,1];
/** @type {End} */const east=[1,0,0];
/** @type {End} */const west=[-1,0,0];
// 端点按相邻格方向和共享边所在的高度表示。上坡的高端必须接上层轨道。
/** @type {Record<string,readonly [End,End]>} */
const shapes={
  north_south:[north,south],east_west:[west,east],
  ascending_east:[west,[1,1,0]],ascending_west:[east,[-1,1,0]],
  ascending_north:[south,[0,1,-1]],ascending_south:[north,[0,1,1]],
  north_east:[north,east],north_west:[north,west],south_east:[south,east],south_west:[south,west]
};
const powered='minecraft:powered_rail';
/** @param {Rule|null} rule */
function clear(rule){return !!rule?.isAir&&rule.name!=='minecraft:void_air'&&!rule.fluid;}
/** @param {Rule|null} rule */
function support(rule){return !!rule&&!rule.fluid&&(isPlainFullBlock(rule.name)||rule.name==='minecraft:redstone_block');}
/** @param {Rail} rail */
function bend({ends:[a,b]}){return a[0]+b[0]!==0||a[2]+b[2]!==0;}
/** @param {Rail} rail */
function slope({ends:[a,b]}){return a[1]!==b[1];}

/** 每次核对绑定一个世界修订。世界的无关变化不要求整趟行程重新规划。
 * @param {Domain} domain @param {Context} context */
function survey({worldPort:world},context){
  const live=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
  if(!live())return null;
  const dim=world.readDimension(context),border=world.readBorder(context),bounds=border.value?.bounds;
  /** @param {import('../contracts/kernel.js').Observation<unknown,unknown>} row */
  const current=row=>row.stateRevision===dim.stateRevision&&
    (row.epoch===undefined||row.epoch===context.epoch)&&(row.dimensionEpoch===undefined||row.dimensionEpoch===context.dimensionEpoch);
  if(!dim.value||!bounds||!current(dim)||!current(border)||
    ![bounds.minX,bounds.minZ,bounds.maxX,bounds.maxZ].every(Number.isFinite))return null;
  const {minX,minZ,maxX,maxZ}=bounds;
  const {minY,worldHeight}=dim.value;
  let stale=false;
  /** @type {Read} */
  function read(x,y,z){
    if(stale||!live()||x<minX||x+1>maxX||z<minZ||z+1>maxZ||
      y<minY||y>=minY+worldHeight)return null;
    const block=world.readBlock({x,y,z},context);
    if(!block.value||block.stateRevision!==dim.stateRevision||block.epoch!==context.epoch||block.dimensionEpoch!==context.dimensionEpoch||
      block.value.rule?.stateId!==block.value.stateId)stale=true;
    return stale?null:block.value?.rule??null;
  }
  function valid(){
    const end=world.readDimension(context);
    return !!end.value&&!stale&&current(end)&&live();
  }
  return {read,valid};
}

/** @param {Read} read @param {number} x @param {number} y @param {number} z @returns {Rail|null} */
function railAt(read,x,y,z){
  let rule=read(x,y,z);
  // 从高端下坡，或者车辆已经接近上一层时，轨道方块在脚下那一格。
  const below=clear(rule);
  if(below)rule=read(x,--y,z);
  if(!rule||rule.fluid||rule.properties.waterlogged==='true'||!Object.hasOwn(shapes,rule.properties.shape))return null;
  const rail={x,y,z,rule,ends:shapes[rule.properties.shape]};
  if(below&&!slope(rail))return null;
  if(rule.name===powered){
    if(bend(rail)||!['true','false'].includes(rule.properties.powered))return null;
  }else if(rule.name!=='minecraft:rail')return null;
  return rail;
}

/** @param {Read} read @param {Rail} rail @param {End} end */
function connection(read,{x,y,z},[dx,dy,dz]){
  const next=railAt(read,x+dx,y+dy,z+dz);
  if(!next)return null;
  const entry=next.ends.findIndex(([a,h,b])=>dx===-a&&dz===-b&&y+dy===next.y+h);
  return entry<0?null:{next,exit:1-entry};
}

/** 乘客比车宽时，直轨需同时核对两侧、起点后方和制动终点前方。更宽的乘客不能沿用窄车的转角及斜坡范围。
 * @param {Read} read @param {RailCell[]} cells @param {number} clearance */
function wideLane(read,cells,clearance){
  const first=cells[0],alongX=first.entryX!==first.exitX;
  const path=new Set(cells.map(c=>c.x+','+c.z)),seen=new Set();
  for(const c of cells){
    if(c.y!==first.y||c.entryY!==c.exitY||c.shape!==(alongX?'east_west':'north_south'))return false;
    for(let x=c.x-1;x<=c.x+1;x++)for(let z=c.z-1;z<=c.z+1;z++){
      const key=x+','+z;
      if(path.has(key)||seen.has(key))continue;
      seen.add(key);
      const at=read(x,c.y,z);
      if(!clear(at)&&!railAt(read,x,c.y,z))return false;
      for(let h=1;h<=clearance;h++)if(!clear(read(x,c.y+h,z)))return false;
    }
  }
  return true;
}

/** @param {Read} read @param {Rail} rail @param {number} clearance */
function room(read,rail,clearance){
  const {x,y,z,ends:[a,b]}=rail;
  if(!support(read(x,y-1,z)))return false;
  const top=clearance+Number(slope(rail));
  for(let h=1;h<=top;h++)if(!clear(read(x,y+h,z)))return false;
  if(slope(rail)){
    const high=a[1]?a:b;
    if(!support(read(x+high[0],y,z+high[2])))return false;
  }
  if(bend(rail)){
    // 转弯时车身和乘客会切入内角格，地面上的干轨本身没有碰撞体。
    const i=x+a[0]+b[0],j=z+a[2]+b[2],corner=read(i,y,j);
    if(!clear(corner)&&!railAt(read,i,y,j))return false;
    for(let h=1;h<=clearance;h++)if(!clear(read(i,y+h,j)))return false;
  }
  return true;
}

/** @param {Rail} rail @param {number} exit @returns {RailCell} */
function segment({x,y,z,rule,ends},exit){
  const a=ends[1-exit],b=ends[exit];
  return Object.freeze({x,y,z,shape:rule.properties.shape,
    entryX:x+(1+a[0])/2,entryY:y+a[1],entryZ:z+(1+a[2])/2,
    exitX:x+(1+b[0])/2,exitY:y+b[1],exitZ:z+(1+b[2])/2});
}

/** @param {Read} read @param {Rail} start @param {number} exit @param {Point} end
 * @param {number} clearance @returns {RailCell[]|null} */
function follow(read,start,exit,end,clearance){
  const cells=[],seen=new Set();
  let rail=start;
  for(;;){
    const {x,y,z,rule}=rail,key=x+','+y+','+z;
    if(seen.has(key)||cells.length+Math.abs(end.x-x)+Math.abs(end.z-z)>limit||!room(read,rail,clearance))return null;
    seen.add(key);
    const stop=rule.name===powered&&rule.properties.powered==='false';
    if(x===end.x&&y===end.y&&z===end.z){
      if(!stop||slope(rail))return null;
      cells.push(segment(rail,exit));
      return cells;
    }
    if(cells.length===limit||cells.length&&stop)return null;
    const [dx,,dz]=rail.ends[exit];
    if(cells.length+1+Math.abs(end.x-x-dx)+Math.abs(end.z-z-dz)>limit)return null;
    if(!cells.length&&(bend(rail)||slope(rail))&&!connection(read,rail,rail.ends[1-exit]))return null;
    cells.push(segment(rail,exit));
    const link=connection(read,rail,rail.ends[exit]);
    if(!link)return null;
    rail=link.next;
    exit=link.exit;
  }
}

/** @param {Read} read @param {Point} button */
function departure(read,{x,y,z}){
  const back=read(x,y-1,z),key=read(x,y,z);
  return !!back&&isPlainFullBlock(back.name)&&back.name!=='minecraft:glass'&&!back.fluid&&
    key?.name==='minecraft:stone_button'&&!key.fluid&&key.properties.face==='floor'&&
    ['north','south','west','east'].includes(key.properties.facing)&&key.properties.powered==='false';
}

/** @type {WeakMap<RailPath,{world:Domain['worldPort'],sessionRef:string,epoch:number,dimensionEpoch:number,executionGeneration:number,
 * samples:Sample[],start:Rail,end:Point,exit:number,launch:boolean,clearance:number}>} */
const origins=new WeakMap();

/** 从起轨两个端点分别沿实际轨形前进。起点不计入长度，不能凭目标方向猜选岔路。
 * @param {Domain} domain @param {Context} context @param {Point} from @param {Goal} goal @param {boolean} launch
 * @param {number} [clearance] @param {number} [wide] @returns {RailPath|null} */
export function track(domain,context,from,goal,launch,clearance=2,wide=0){
  if(!Number.isInteger(clearance)||clearance<2||clearance>7||!Number.isFinite(wide)||wide<0||wide>railMaxWidth)return null;
  const end={x:Math.floor(goal.x),y:goal.y,z:Math.floor(goal.z)};
  const x=Math.floor(from.x),z=Math.floor(from.z),level=Math.floor(from.y);
  if(![x,level,z,end.x,end.y,end.z].every(Number.isSafeInteger)||
    Math.abs(end.x-x)+Math.abs(end.z-z)>limit||Math.abs(end.y-level)>limit+1||
    !atRailStop({x:end.x+0.5,y:end.y,z:end.z+0.5},goal))return null;
  const view=survey(domain,context);
  if(!view)return null;
  const start=railAt(view.read,x,level,z);
  if(!start)return null;
  const {y,rule}=start,here=x===end.x&&z===end.z&&y===end.y;
  if(launch&&(rule.name!==powered||rule.properties.powered!=='false'||slope(start)))return null;
  /** @type {RailPath|null} */let found=null;
  for(const exit of here?[1]:[0,1]){
    const [sx,,sz]=start.ends[exit];
    /** @type {Sample[]} */const samples=[{x,y,z,rule}];
    /** @type {Read} */
    const record=(i,j,k)=>{
      const value=view.read(i,j,k);
      if(value)samples.push({x:i,y:j,z:k,rule:value});
      return value;
    };
    const cells=follow(record,start,exit,end,clearance);
    if(!cells||wide&&!wideLane(record,cells,clearance))continue;
    const button=Object.freeze({x:here?x:x-sx,y:y+1,z:here?z:z-sz});
    if(launch&&!here&&!departure(record,button))continue;
    if(found)return null;
    const route=cells.slice(1).map(p=>Object.freeze({x:p.x+0.5,y:p.y,z:p.z+0.5}));
    found=Object.freeze({x,y,z,sx:here?0:sx,sz:here?0:sz,length:route.length,
      cells:Object.freeze(cells),route:Object.freeze(route),button});
    origins.set(found,{world:domain.worldPort,sessionRef:context.sessionRef,epoch:context.epoch,
      dimensionEpoch:context.dimensionEpoch,executionGeneration:context.executionGeneration,samples,start,end,exit,launch,clearance});
  }
  return found&&view.valid()?found:null;
}

/** @param {Point} a @param {Point} b */
function same(a,b){return a.x===b.x&&a.y===b.y&&a.z===b.z;}

/** @param {Rule} before @param {Rule|null} after @param {boolean} maySwitch */
function unchanged(before,after,maySwitch){
  if(before===after)return true;
  if(!after||before.name!==after.name||after.fluid||before.isAir!==after.isAir)return false;
  const a=before.properties,b=after.properties,changed=a.powered!==b.powered;
  if(changed?(!maySwitch||!['true','false'].includes(b.powered)):before.stateId!==after.stateId)return false;
  return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>k==='powered'||a[k]===b[k]);
}

/** 复核已选择的原轨、支撑和净空，不能用新铺的另一条可行路线替代。等待外部供电时起轨也能通断。
 * @param {Domain} domain @param {Context} context @param {RailPath} path @param {boolean} [launched] */
export function railPathCurrent(domain,context,path,launched=false){
  const origin=origins.get(path);
  if(!origin||origin.world!==domain.worldPort||origin.sessionRef!==context.sessionRef||
    origin.epoch!==context.epoch||origin.dimensionEpoch!==context.dimensionEpoch||
    origin.executionGeneration!==context.executionGeneration)return false;
  const view=survey(domain,context);
  if(!view)return false;
  for(const sample of origin.samples){
    const maySwitch=path.length>0&&(same(sample,path)&&sample.rule.name===powered&&(!origin.launch||launched)||
      origin.launch&&launched&&same(sample,path.button));
    if(!unchanged(sample.rule,view.read(sample.x,sample.y,sample.z),maySwitch))return false;
  }
  // 发车挡块已封住另一端。无挡块时，反向新接成环也会让原路线失去唯一性。
  if(path.length&&!origin.launch&&follow(view.read,origin.start,1-origin.exit,origin.end,origin.clearance))return false;
  return view.valid();
}
