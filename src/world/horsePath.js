import { extendsSweep, sweptAlong } from './vehicleSweep.js';
import { isPlainFullBlock, isGroundBlock, isPassablePlant } from '../contracts/block-work.js';
import { defaultWalkingDistance, horseTravel } from '../contracts/walking.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Read */
/** @typedef {Pick<import('../contracts/world-state.js').ChunkWorldReadPort,'readBlock'|'readDimension'|'readBorder'>} World */
/** @typedef {Readonly<{rules:import('../contracts/block-rules.js').BlockRulesPort,
 * motion:import('../contracts/block-motion.js').BlockMotionData}>} Ground */
/** @typedef {Readonly<{x:number,z:number}>} Barrier */
/** @typedef {Readonly<{axis:'x'|'z',sign:number,edge:number,level:number,revision:number,turnAt?:number}>} Rise */
/** @typedef {Readonly<{from:Point,to:Point,trace:readonly Point[],half:number,level:number,left:number,right:number,near:number,far:number,rise:Rise|null,jump:boolean}>} Lane */
/** @typedef {Readonly<{height:number,offset:number,riderHeight:number,riderHalf:number}>} RiderClearance */

/** 支撑面必须覆盖整格，不能把冰面、减速面或非整格碰撞当作普通地面。
 * @param {Ground} ground @param {Point} position @param {import('../contracts/block-rules.js').BlockStateRule} rule */
function supported({rules,motion},position,rule){
  if(!isGroundBlock(rule.name)||rule.collisionFamily!=='static')return false;
  const state=motion.stateById(rule.stateId);
  if(state.fluid||state.ice||state.friction!==horseTravel.friction||state.speedFactor!==1||state.jumpFactor!==1)return false;
  const shape=rules.collisionAt(rule.stateId,position,null),box=shape.boxes?.[0];
  return !shape.reason&&shape.boxes?.length===1&&!!box&&box.minX===0&&box.maxX===1&&box.minY===0&&
    box.maxY===1&&box.minZ===0&&box.maxZ===1;
}

/** 同次选路只复用同一世界修订的中线读数。候选台沿确定后，按实际马身宽度和滑停位置另查支撑与净空。
 * @param {World} world @param {Read} context @param {number} width @param {Ground} ground */
function gradeSurvey(world,context,width,ground){
  const {range,landingDepth}=horseTravel;
  const revision=world.readDimension(context).stateRevision;
  /** @type {Map<string,boolean>} */const cells=new Map();
  /** @param {Point} position */
  function floor(position){
    const key=position.x+','+position.y+','+position.z;
    const known=cells.get(key);
    if(known!==undefined)return known;
    const row=world.readBlock(position,context),block=row.value,rule=block?.rule;
    if(!block||!rule||row.reason||row.stateRevision!==revision||row.epoch!==context.epoch||
      row.dimensionEpoch!==context.dimensionEpoch||block.position.x!==position.x||block.position.y!==position.y||
      block.position.z!==position.z||rule.stateId!==block.stateId||rule.fluid||rule.name==='minecraft:void_air')return null;
    const solid=!rule.isAir&&!isPassablePlant(rule.name);
    if(solid&&!supported(ground,position,rule))return null;
    cells.set(key,solid);
    return solid;
  }
  /** 每段从上一段的真实台面高度起算。只在最后一段结束时核对目标高度。
   * @param {Point} start @param {Pick<Point,'x'|'z'>} stop */
  return function segment(start,stop){
    if(!Number.isInteger(start.y)||(start.x===stop.x)===(start.z===stop.z)||!(width>0&&width<2))return null;
    const axis=start.x===stop.x?'z':'x',from=start[axis],to=stop[axis],sign=Math.sign(to-from);
    const length=Math.abs(to-from);
    if(!(length<=range&&length>=width))return null;
    /** @type {Rise[]} */const edges=[];
    let level=start.y;
    for(let i=1;i<=range;i++){
      const at=Math.floor(from)+i*sign,edge=sign>0?at:at+1;
      if((to-edge)*sign<0)break;
      let step=1;
      for(;step>=-1;step--){
        if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return null;
        const solid=floor({x:Math.floor(start.x),y:level+step-1,z:Math.floor(start.z),[axis]:at});
        if(solid===null)return null;
        if(solid)break;
      }
      if(!step)continue;
      const last=edges.at(-1);
      if(step < -1||(edge-from)*sign<width/2||(to-edge)*sign<width/2||
        last&&(edge-last.edge)*sign<landingDepth)return null;
      // 台沿法线始终指向高处，下降时与前进方向相反。
      edges.push(Object.freeze({axis,sign:step*sign,edge,level:Math.min(level,level+step),revision}));
      level+=step;
    }
    return edges.length?{edges,level}:null;
  };
}

/** @param {World} world @param {Read} context @param {Point} start @param {Point} goal
 * @param {number} width @param {Ground} ground @returns {readonly Rise[]|null} */
export function horseGrades(world,context,start,goal,width,ground){
  const leg=gradeSurvey(world,context,width,ground)(start,goal);
  return leg&&leg.level===goal.y?Object.freeze(leg.edges):null;
}

/** 直线腾越先完整读取沿途马身宽度内的整块障碍，未知碰撞或区块状态时不猜测可越过。
 * @param {World} world @param {Read} context @param {Point} start @param {Point} goal @param {number} width
 * @param {Ground} ground @returns {readonly Barrier[]|null} */
export function horseJumpBarriers(world,context,start,goal,width,ground){
  const dx=goal.x-start.x,dz=goal.z-start.z;
  if(!Number.isInteger(start.y)||goal.y!==start.y||(dx===0)===(dz===0)||
    !(width>0&&width<2)||Math.hypot(dx,dz)>horseTravel.range)return null;
  const dim=world.readDimension(context),revision=dim.stateRevision;
  const lane=limits(start,goal,[],width/2,null,true);
  if(!dim.value||dim.reason||dim.epoch!==context.epoch||dim.dimensionEpoch!==context.dimensionEpoch||
    start.y+12>=dim.value.minY+dim.value.worldHeight||!horseBorderCurrent(world,context,lane,start,revision))return null;
  /** @type {Map<string,Barrier>} */const found=new Map();
  for(let x=Math.floor(lane.left);x<Math.ceil(lane.right);x++)for(let z=Math.floor(lane.near);z<Math.ceil(lane.far);z++)
    for(let y=start.y;y<=start.y+12;y++){
      if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return null;
      const position={x,y,z},row=world.readBlock(position,context),block=row.value,rule=block?.rule;
      if(!block||!rule||row.reason||row.stateRevision!==revision||row.epoch!==context.epoch||row.dimensionEpoch!==context.dimensionEpoch||
        block.position.x!==x||block.position.y!==y||block.position.z!==z||rule.stateId!==block.stateId)return null;
      if(rule.isAir||isPassablePlant(rule.name))continue;
      if(rule.fluid||rule.collisionFamily!=='static'||!isPlainFullBlock(rule.name))return null;
      found.set(x+','+z,Object.freeze({x,z}));
    }
  if(!horseBorderCurrent(world,context,lane,start,revision))return null;
  return Object.freeze([...found.values()]);
}

/** 每段沿一个轴跨过至少一级，在完整台面上停稳后转直角。各级升降方向由地形决定。
 * @param {World} world @param {Read} context @param {Point} start @param {Point} goal
 * @param {number} width @param {Ground} ground @returns {Array<readonly Rise[]>} */
export function turningGrades(world,context,start,goal,width,ground){
  const steps=Math.abs(goal.y-start.y),{range,landingDepth}=horseTravel;
  const dx=Math.abs(goal.x-start.x),dz=Math.abs(goal.z-start.z);
  if(!Number.isInteger(steps)||!(width>0&&width<2)||dx+dz>range||
    (steps-3)*landingDepth+width*3>range)return [];
  const segment=gradeSurvey(world,context,width,ground);
  /** @type {Array<readonly Rise[]>} */const routes=[];
  const live=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
  /** @param {Pick<Point,'x'|'z'>[]} corners */
  function through(corners){
    /** @type {Rise[]} */const route=[];
    let from=start;
    for(const stop of [...corners,goal]){
      const leg=segment(from,stop);
      if(!leg)return;
      route.push(...leg.edges);
      if(stop!==goal){
        const i=route.length-1,last=route[i];
        route[i]=Object.freeze({...last,turnAt:stop[last.axis]});
      }
      from={...stop,y:leg.level};
    }
    if(from.y===goal.y)routes.push(Object.freeze(route));
  }
  for(const axis of /** @type {const} */(['x','z'])){
    const side=axis==='x'?'z':'x',across=Math.abs(goal[side]-start[side]);
    if(across<width)continue;
    const a=start[axis],b=goal[axis],remaining=range-across;
    if(Math.abs(a-b)>=width)through([{...start,[axis]:b}]);
    // |u-a| + |u-b| 不能超过两条外侧直道共用的路程。只试格心和格边，落点仍按实际步幅计算。
    const low=Math.ceil(a+b-remaining),high=Math.floor(a+b+remaining);
    for(let twice=low;twice<=high;twice++){
      if(!live())return [];
      const u=twice/2;
      if(Math.abs(u-a)<width||Math.abs(b-u)<width)continue;
      const turn={...start,[axis]:u};
      through([turn,{...turn,[side]:goal[side]}]);
    }
  }
  return live()?routes:[];
}

/** 前缘跨入一级整块的碰撞面才抬高脚位，不能等到坐骑中心换格。
 * @param {Rise} rise @param {Point} point @param {number} half */
export function hoofLevel(rise,point,half){
  return rise.level+Number((point[rise.axis]-rise.edge)*rise.sign+half>1e-7);
}

/** 按当刻马身宽度核对支撑、马身和骑手净空。
 * @param {World} world @param {Read} context @param {Lane} lane @param {number} revision
 * @param {Ground} ground @param {(walls:readonly Barrier[])=>void} [blocked] @param {RiderClearance|null} [clearance] */
function inspect(world,context,lane,revision,ground,blocked,clearance){
  const {level,half,from,to,trace,left,right,near,far}=lane;
  const points=[from,...trace,to];
  /** @type {Barrier[]} */const walls=[];
  for(let x=Math.floor(left);x<Math.ceil(right);x++)for(let z=Math.floor(near);z<Math.ceil(far);z++){
    const cell={minX:x,maxX:x+1,minZ:z,maxZ:z+1};
    if(!points.some((p,i)=>i>0&&sweptAlong(points[i-1],p,half,cell)))continue;
    const {rise}=lane;
    const upper=rise&&((rise.axis==='x'?x:z)+0.5-rise.edge)*rise.sign>0;
    const feet=level+Number(!!upper),floor=feet-1;
    let obstruction=false;
    const elevated=rise&&points.some((p,i)=>i>0&&(p.y>level||points[i-1].y>level)&&sweptAlong(points[i-1],p,half,cell));
    const clearanceTop=clearance?Math.max(feet+clearance.height,feet+clearance.offset+clearance.riderHeight):level+2;
    const ceiling=Math.max(level+2+Number(!!elevated),Math.ceil(clearanceTop)-1);
    for(let y=floor;y<=ceiling;y++){
      if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return false;
      const row=world.readBlock({x,y,z},context),block=row.value,rule=block?.rule;
      if(!block||!rule||row.reason||row.stateRevision!==revision||row.epoch!==context.epoch||
        row.dimensionEpoch!==context.dimensionEpoch||block.position.x!==x||block.position.y!==y||
        block.position.z!==z||rule.stateId!==block.stateId||rule.fluid)return false;
      if(y===floor){
        // 直路脚下已知为空时可试算两侧绕行。候选与执行仍逐格要求完整支撑。
        if(blocked&&rule.isAir&&rule.name!=='minecraft:void_air')obstruction=true;
        else if(!supported(ground,block.position,rule))return false;
      }else if(!rule.isAir||rule.name==='minecraft:void_air'){
        if(isPassablePlant(rule.name)&&ground.rules.collisionAt(rule.stateId,block.position,null).boxes?.length===0)continue;
        if(!blocked||rule.collisionFamily!=='static'||!isPlainFullBlock(rule.name))return false;
        obstruction=true;
      }
    }
    if(obstruction)walls.push({x,z});
  }
  if(walls.length)blocked?.(walls);
  return walls.length===0;
}

/** 将挡路的整格和地面缺口投影到沿程和横向两轴，在两侧预留马身半宽与停步容差。
 * 转角只是候选，仍须按实际步幅、制动和滑行位置重查整条路径。
 * @param {Point} start @param {Point} goal @param {number} width @param {readonly Barrier[]} walls */
export function horseBends(start,goal,width,walls){
  const length=Math.hypot(goal.x-start.x,goal.z-start.z);
  if(!walls.length||!length)return [];
  const ux=(goal.x-start.x)/length,uz=(goal.z-start.z)/length;
  const extent=(width/2+0.5)*(Math.abs(ux)+Math.abs(uz))+defaultWalkingDistance;
  let near=length,far=0,left=0,right=0;
  for(const wall of walls){
    const box={minX:wall.x,maxX:wall.x+1,minZ:wall.z,maxZ:wall.z+1};
    if(sweptAlong(start,start,width/2,box)||sweptAlong(goal,goal,width/2,box))return [];
    const dx=wall.x+0.5-start.x,dz=wall.z+0.5-start.z;
    const s=dx*ux+dz*uz,t=dz*ux-dx*uz;
    near=Math.min(near,s-extent);far=Math.max(far,s+extent);
    left=Math.min(left,t-extent);right=Math.max(right,t+extent);
  }
  /** @param {number} s @param {number} t */
  const at=(s,t)=>({x:start.x+s*ux-t*uz,y:start.y,z:start.z+s*uz+t*ux});
  return [left,right].flatMap(offset=>[offset,offset+Math.sign(offset)*width/2].map(t=>
    [at(Math.max(0,near),t),at(Math.min(length,far),t)]));
}

/** @param {World} world @param {Read} context @param {Lane} lane @param {Point} p @param {number} revision */
export function horseBorderCurrent(world,context,lane,p,revision){
  const row=world.readBorder(context),b=row.value?.bounds;
  return !!b&&!row.reason&&row.stateRevision===revision&&row.epoch===context.epoch&&
    row.dimensionEpoch===context.dimensionEpoch&&Math.min(lane.left,p.x-lane.half)>=b.minX&&
    Math.max(lane.right,p.x+lane.half)<=b.maxX&&Math.min(lane.near,p.z-lane.half)>=b.minZ&&
    Math.max(lane.far,p.z+lane.half)<=b.maxZ&&!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
}

/** @param {Point} from @param {Point} to @param {readonly Point[]} trace @param {number} half @param {Rise|null} rise @param {boolean} [jump]
 * @param {number} [level] */
function limits(from,to,trace,half,rise,jump=false,level=rise?.level??from.y){
  const points=[from,...trace,to],x=points.map(p=>p.x),z=points.map(p=>p.z);
  return {from,to,trace,half,rise,jump,level,left:Math.min(...x)-half,right:Math.max(...x)+half,
    near:Math.min(...z)-half,far:Math.max(...z)+half};
}

/** 腾越只在起点、落点和整段贴地帧核对完整支撑，空中轨迹的实体净空由车辆扫掠复核。
 * @param {World} world @param {Read} context @param {Lane} lane @param {number} revision @param {Ground} ground */
function inspectJumpSupport(world,context,lane,revision,ground){
  const points=[lane.from,...lane.trace,lane.to];
  for(const point of points){
    if(point.y!==lane.level)continue;
    for(let x=Math.floor(point.x-lane.half);x<Math.ceil(point.x+lane.half);x++)
      for(let z=Math.floor(point.z-lane.half);z<Math.ceil(point.z+lane.half);z++){
        const row=world.readBlock({x,y:lane.level-1,z},context),block=row.value,rule=block?.rule;
        if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs||!block||!rule||row.reason||
          row.stateRevision!==revision||row.epoch!==context.epoch||row.dimensionEpoch!==context.dimensionEpoch||
          block.position.x!==x||block.position.y!==lane.level-1||block.position.z!==z||rule.stateId!==block.stateId||
          !supported(ground,block.position,rule))return false;
      }
  }
  return true;
}

/** 世界静态碰撞按马身与骑手各自的实际扫掠盒核对完整腾越弧线。
 * @param {World} world @param {Read} context @param {Lane} lane @param {number} revision
 * @param {Ground} ground @param {RiderClearance} clearance */
function inspectJumpObstacles(world,context,lane,revision,ground,clearance){
  if(![clearance.height,clearance.offset,clearance.riderHeight,clearance.riderHalf].every(Number.isFinite)||
    !(clearance.height>0&&clearance.offset>=0&&clearance.riderHeight>0&&clearance.riderHalf>0))return false;
  const points=[lane.from,...lane.trace,lane.to],low=Math.min(...points.map(p=>p.y)),high=Math.max(...points.map(p=>p.y)),
    fromY=Math.floor(low),top=Math.max(high+clearance.height,high+clearance.offset+clearance.riderHeight);
  for(let x=Math.floor(lane.left);x<Math.ceil(lane.right);x++)for(let z=Math.floor(lane.near);z<Math.ceil(lane.far);z++)
    for(let y=fromY;y<Math.ceil(top);y++){
      if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return false;
      const position={x,y,z},row=world.readBlock(position,context),block=row.value,rule=block?.rule;
      if(!block||!rule||row.reason||row.stateRevision!==revision||row.epoch!==context.epoch||row.dimensionEpoch!==context.dimensionEpoch||
        block.position.x!==x||block.position.y!==y||block.position.z!==z||rule.stateId!==block.stateId)return false;
      if(rule.isAir||isPassablePlant(rule.name))continue;
      if(rule.fluid)return false;
      const shape=ground.rules.collisionAt(rule.stateId,position,null);
      if(shape.reason||!shape.boxes)return false;
      for(const box of shape.boxes){
        const swept={minX:x+box.minX,maxX:x+box.maxX,minY:y+box.minY,maxY:y+box.maxY,
          minZ:z+box.minZ,maxZ:z+box.maxZ};
        for(let index=1;index<points.length;index++){
          const from=points[index-1],to=points[index],low=Math.min(from.y,to.y),high=Math.max(from.y,to.y);
          const horseOverlap=swept.minY<high+clearance.height&&swept.maxY>low;
          const riderOverlap=swept.minY<high+clearance.offset+clearance.riderHeight&&swept.maxY>low+clearance.offset;
          if(horseOverlap&&sweptAlong(from,to,lane.half,swept)||riderOverlap&&sweptAlong(from,to,clearance.riderHalf,swept))return false;
        }
      }
    }
  return true;
}

/** 服务器位置可以在既定量化容差内偏离计划，当前马身及骑手仍须按实位扫到下一帧。
 * @param {World} world @param {Read} context @param {Lane} lane @param {number} revision
 * @param {Ground} ground @param {RiderClearance} clearance @param {Point} actual @param {Point} next */
function inspectJumpCurrentSweep(world,context,lane,revision,ground,clearance,actual,next){
  const sweep=limits(actual,next,[],lane.half,null,true,lane.level);
  if(!inspectJumpObstacles(world,context,sweep,revision,ground,clearance))return false;
  if(Math.abs(actual.y-lane.level)<0.003){
    const footing={...actual,y:lane.level},footprint=limits(footing,footing,[],lane.half,null,true,lane.level);
    if(!inspectJumpSupport(world,context,footprint,revision,ground))return false;
  }
  return true;
}

/** @param {World} world @param {Read} context @param {Point} from @param {Point} goal
 * @param {readonly Point[]} trace @param {number} width @param {Ground} ground
 * @param {(walls:readonly Barrier[])=>void} [blocked] @param {Rise|null} [rise] @param {boolean} [jump] @param {RiderClearance|null} [riderClearance] */
export function horsePath(world,context,from,goal,trace,width,ground,blocked,rise=null,jump=false,riderClearance=null){
  if(!Number.isInteger(from.y)||!(width>0&&width<2)||trace.length>horseTravel.ticks)return null;
  if(jump){
    if(rise||goal.y!==from.y||trace.length<2)return null;
    let airborne=false,landed=false;
    for(const p of [...trace,goal]){
      if(![p.x,p.y,p.z].every(Number.isFinite)||p.y<from.y||p.y>from.y+6||
        !(Math.hypot(p.x-from.x,p.z-from.z)<=horseTravel.range))return null;
      if(p.y>from.y){if(landed)return null;airborne=true;}
      else if(airborne)landed=true;
    }
    if(!airborne||!landed||trace.at(-1)?.y!==goal.y)return null;
  }
  const down=rise&&goal.y===from.y-1;
  if(rise){
    const low=down?goal:from,high=down?from:goal;
    if(low.y!==rise.level||high.y!==rise.level+1||(high[rise.axis]-rise.edge)*rise.sign<width/2||
      (rise.edge-low[rise.axis])*rise.sign<width/2)return null;
  }
  if(!jump){
    let previous=from,fall=0;
    for(const p of [...trace,goal]){
    if(!(Math.hypot(p.x-from.x,p.z-from.z)<=horseTravel.range))return null;
      if(rise&&Math.hypot(p.x-previous.x,p.z-previous.z)>1)return null;
      if(rise&&down){
        const floor=hoofLevel(rise,p,width/2);
        if(fall||hoofLevel(rise,previous,width/2)===goal.y)fall++;
        // 下降期间不能从下层穿回台内，也不能直接跳到地面或悬空滑到终点。
        if(!(p.y>=floor&&p.y<=previous.y)||!fall&&p.y!==from.y||
          fall>0&&fall<horseTravel.descentTicks&&!(p.y<previous.y&&p.y>goal.y)||
          fall>=horseTravel.descentTicks&&p.y!==goal.y)return null;
      }else if(p.y!==(rise?hoofLevel(rise,p,width/2):from.y)||p.y<previous.y)return null;
      previous=p;
    }
  }
  const lane=limits(from,goal,trace,width/2,rise,jump);
  const dim=world.readDimension(context),revision=dim.stateRevision;
  const high=Math.max(from.y,goal.y,...trace.map(point=>point.y));
  const riderTop=riderClearance?high+riderClearance.offset+riderClearance.riderHeight:high+2;
  if(!dim.value||dim.reason||dim.epoch!==context.epoch||dim.dimensionEpoch!==context.dimensionEpoch||
     rise&&rise.revision!==revision||Math.min(from.y,goal.y)-1<dim.value.minY||
    high+2>=dim.value.minY+dim.value.worldHeight||riderTop>dim.value.minY+dim.value.worldHeight||!horseBorderCurrent(world,context,lane,from,revision)||
    !(jump?inspectJumpSupport(world,context,lane,revision,ground)&&!!riderClearance&&
      inspectJumpObstacles(world,context,lane,revision,ground,riderClearance):inspect(world,context,lane,revision,ground,blocked,riderClearance))||
     !horseBorderCurrent(world,context,lane,from,revision))return null;
  return {lane,revision,ground,remaining:lane,confirmed:0,riderClearance,jumpClearance:jump?riderClearance:null};
}

/** @param {World} world @param {Read} context @param {NonNullable<ReturnType<typeof horsePath>>} path
 * @param {Point} actual @param {Point} expected @param {Point} next @param {boolean} [relative] @param {number} [confirmed] */
export function horsePathCurrent(world,context,path,actual,expected,next,relative=false,confirmed=0){
  const dim=world.readDimension(context),revision=dim.stateRevision;
  if(!dim.value||dim.reason||dim.epoch!==context.epoch||dim.dimensionEpoch!==context.dimensionEpoch)return false;
  const {lane}=path,{rise,half}=lane;
  if(lane.jump){
    if(Math.hypot(actual.x-expected.x,actual.y-expected.y,actual.z-expected.z)>=0.003||
      actual.y<lane.level||actual.y>lane.level+6)return false;
  }else if(rise&&lane.from.y>lane.to.y){
    // 在空中只接纳对应帧的精确高度或相同的差量档位。高度不是任意的上下台面之间的数值。
    if(actual.y!==expected.y&&(!relative||Math.round(expected.y*4096)!==actual.y*4096)||
      actual.y<hoofLevel(rise,actual,half))return false;
    if(hoofLevel(rise,actual,half)!==hoofLevel(rise,expected,half)&&
      (!relative||Math.round(expected[rise.axis]*4096)!==actual[rise.axis]*4096))return false;
  }else if(actual.y!==expected.y)return false;
  else if(actual.y!==(rise?hoofLevel(rise,actual,half):lane.level)){
    // 原车确实迈上了整级。差量位置按 1/4096 格舍入，前缘最多可退到台阶边线。
    if(!rise||!relative||expected.y!==rise.level+1||hoofLevel(rise,expected,half)!==expected.y||
       (actual[rise.axis]-rise.edge)*rise.sign+half!==0||
       Math.round(expected[rise.axis]*4096)!==actual[rise.axis]*4096)return false;
  }
  // 只按同一坐骑已确认的位置缩短复核范围。实际坐标的差量取整仍可能占到相邻格。
  if(!Number.isSafeInteger(confirmed)||confirmed<path.confirmed||confirmed>lane.trace.length)return false;
  if(confirmed>path.confirmed){
    if(lane.trace[confirmed-1]!==expected)return false;
    path.remaining=limits(expected,lane.to,lane.trace.slice(confirmed),half,rise,lane.jump,lane.level);
    path.confirmed=confirmed;
  }
  if(revision!==path.revision){
    if(lane.jump){
      const clearance=path.jumpClearance;
      if(!clearance||!inspectJumpSupport(world,context,path.remaining,revision,path.ground)||
        !inspectJumpObstacles(world,context,path.remaining,revision,path.ground,clearance))return false;
    }else if(!inspect(world,context,path.remaining,revision,path.ground,undefined,path.riderClearance))return false;
    path.revision=revision;
  }
  if(lane.jump){
    const clearance=path.jumpClearance;
    if(!clearance||!inspectJumpCurrentSweep(world,context,lane,revision,path.ground,clearance,actual,next))return false;
  }else if(extendsSweep(actual,expected,next,lane.half)&&
    !inspect(world,context,limits(actual,next,[],lane.half,lane.rise),revision,path.ground,undefined,path.riderClearance))return false;
  return horseBorderCurrent(world,context,path.remaining,actual,revision);
}
