import { types } from 'node:util';
import { readDataRecord } from '../contracts/data-record.js';
import { FluidEnvironmentError } from '../contracts/block-motion.js';
import { javaFloor,javaInt32 } from '../contracts/java-numbers.js';
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/world-state.js').WorldBinding} Binding */
/** @typedef {import('../contracts/block-motion.js').BlockMotionRule} Rule */
const f=Math.fround;
/** @type {Readonly<Position>} */const zero=Object.freeze({x:0,y:0,z:0});
const horizontal=Object.freeze([{direction:2,x:0,z:-1},{direction:5,x:1,z:0},{direction:3,x:0,z:1},{direction:4,x:-1,z:0}]);
/** @param {string} code @param {string} message @returns {never} */
function invalid(code,message){throw new FluidEnvironmentError(code,message);}
/** @param {Position} raw @returns {Readonly<Position>} */
function point(raw){
  const p=readDataRecord(raw,['x','y','z']);
  if(Object.values(p).some(value=>typeof value!=='number'||!Number.isInteger(value)))invalid('invalidFluidPosition','流体读取需要整数方块坐标。');
  return Object.freeze({x:/** @type {number} */(p.x)||0,y:/** @type {number} */(p.y)||0,z:/** @type {number} */(p.z)||0});
}
/** @param {Position} v @param {number} factor */
function scaled(v,factor){return Object.freeze({x:v.x*factor,y:v.y*factor,z:v.z*factor});}
/** @param {Position} v */
function length(v){return Math.sqrt(v.x*v.x+v.y*v.y+v.z*v.z);}
/** @param {Position} v */
function normalized(v){const size=length(v);return size<1e-4?zero:Object.freeze({x:v.x/size,y:v.y/size,z:v.z/size});}

/** 流体和方块运动来源只读；不发布位置、速度或流体接触标记。
 * @param {import('../contracts/block-motion.js').FluidEnvironmentOptions} options @returns {import('../contracts/block-motion.js').FluidEnvironmentPort} */
export function createFluidEnvironmentQuery({world,physics,clock,readSupportFace,maxCells=65536}){
  if(!world||typeof world.readDimension!=='function'||typeof world.readBlock!=='function'||typeof world.hasColumn!=='function'
    ||!physics||physics.gameVersion!=='1.21.1'||physics.protocolVersion!==767||physics.dataVersion!==3955||physics.stateCount!==26684||typeof physics.stateById!=='function'
    ||!clock||typeof clock.nowMonoMs!=='function'||readSupportFace!==undefined&&typeof readSupportFace!=='function'||!Number.isSafeInteger(maxCells)||maxCells<1||maxCells>65536)
    throw new TypeError('流体环境需要当前世界、固定运动数据、时钟与有界读取。');
  /** @param {import('../contracts/kernel.js').WorldReadContext} context */
  function reader(context){
    const first=world.readDimension(context),coverage=first.coverage===null||first.coverage===undefined?null:readDataRecord(first.coverage,['dimensionRef','binding']);
    const binding=coverage?/** @type {Binding} */(/** @type {unknown} */(readDataRecord(coverage.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']))):null,revision=first.stateRevision;
    /** @type {import('../contracts/block-motion.js').FluidQueryReason|null} */let reason=first.value?null:'stale';
    /** @type {Map<string,{position:Readonly<Position>,stateId:number,rule:Rule}>} */const cells=new Map();
    /** @type {(()=>boolean)[]} */const supportGuards=[];
    /** @param {import('../contracts/block-motion.js').FluidQueryReason} selected @returns {never} */
    function fail(selected){reason=selected;throw marker;}
    const marker=Object.freeze({});
    function guardsCurrent(){for(const guard of supportGuards){const value=/** @type {unknown} */(guard());if(types.isPromise(value)){void Promise.resolve(value).catch(()=>{});return false;}if(value!==true)return false;}return true;}
    function fresh(){
      if(!binding||!first.value)return false;
      const sampled=clock.nowMonoMs();
      if(!context||context.clock!==clock||!(context.signal instanceof AbortSignal)||context.signal.aborted||sampled>=context.deadlineMonoMs)return false;
      if(!guardsCurrent())return false;
      const current=world.readDimension(context);if(!current.value||current.stateRevision!==revision||context.signal.aborted||current.sampledMonoMs>=context.deadlineMonoMs)return false;
      const next=readDataRecord(current.coverage,['dimensionRef','binding']),scope=readDataRecord(next.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']);
      return Object.keys(binding).every(key=>scope[key]===binding[/** @type {keyof Binding} */(key)])&&guardsCurrent()&&!context.signal.aborted;
    }
    /** @param {Position} p */
    function read(p){
      if(!binding||!first.value)fail('stale');
      const key=p.x+','+p.y+','+p.z,known=cells.get(key);if(known)return known;
      if(cells.size>=maxCells)fail('queryLimit');
      if(p.x< -33554432||p.x>33554431||p.z< -33554432||p.z>33554431||p.y< -2048||p.y>2047)fail('outOfBounds');
      const dimension=first.value;let stateId=0;
      if(p.y>=dimension.minY&&p.y<dimension.minY+dimension.worldHeight){
        const observed=world.readBlock(p,context);if(!observed.value)fail(observed.reason==='unloaded'?'unloaded':observed.reason==='outOfBounds'?'outOfBounds':'stale');
        if(observed.stateRevision!==revision)fail('stale');stateId=observed.value.stateId;
      }
      const value=Object.freeze({position:Object.freeze({...p}),stateId,rule:physics.stateById(stateId)});cells.set(key,value);return value;
    }
    /** @param {{position:Readonly<Position>,stateId:number,rule:Rule}} cell @param {number} direction @param {'water'|'lava'} kind */
    function solidFace(cell,direction,kind){
      const rule=cell.rule;if(rule.fluid?.kind===kind)return false;if(direction===1)return true;if(rule.ice)return false;
      if(rule.sturdyFaces)return rule.sturdyFaces[direction];
      if(!readSupportFace||!binding)fail('blockSupportUnavailable');
      const raw=/** @type {unknown} */(readSupportFace(cell.position,direction,context));if(types.isPromise(raw)){void Promise.resolve(raw).catch(()=>{});fail('stale');}
      const observed=readDataRecord(raw,['binding','stateRevision','supported','isCurrent']);
      const scope=readDataRecord(observed.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']);
      if(observed.stateRevision!==revision||Object.keys(binding).some(key=>scope[key]!==binding[/** @type {keyof Binding} */(key)])||typeof observed.isCurrent!=='function')fail('stale');
      const guard=/** @type {()=>boolean} */(observed.isCurrent);supportGuards.push(guard);
      if(observed.supported===null)fail('blockSupportUnavailable');if(typeof observed.supported!=='boolean')invalid('invalidSupportFace','动态支撑面需要当前布尔结果。');
      return observed.supported;
    }
    /** @param {ReturnType<typeof read>} selected */
    function fluidHeight(selected){
      const own=selected.rule.fluid;if(!own)return 0;
      const p=selected.position,above=read({x:p.x,y:p.y+1,z:p.z});return above.rule.fluid?.kind===own.kind?1:own.ownHeight;
    }
    /** @param {ReturnType<typeof read>} selected */
    function flow(selected){
      const fluid=selected.rule.fluid;if(!fluid)return zero;
      const p=selected.position,kind=fluid.kind;let x=0,z=0;
      for(const direction of horizontal){
        const other=read({x:p.x+direction.x,y:p.y,z:p.z+direction.z}),next=other.rule.fluid;
        if(next&&next.kind!==kind)continue;
        let height=next?.ownHeight??0,difference=0;
        if(height===0){
          if(!other.rule.blocksMotion){
            const below=read({x:other.position.x,y:other.position.y-1,z:other.position.z}),lower=below.rule.fluid;
            if(!lower||lower.kind===kind){height=lower?.ownHeight??0;if(height>0)difference=f(fluid.ownHeight-f(height-f(0.8888889)));}
          }
        }else if(height>0)difference=f(fluid.ownHeight-height);
        if(difference!==0){x+=f(direction.x*difference);z+=f(direction.z*difference);}
      }
      /** @type {Readonly<Position>} */let velocity=Object.freeze({x,y:0,z});
      if(fluid.falling)for(const direction of horizontal){
        const side=read({x:p.x+direction.x,y:p.y,z:p.z+direction.z});
        if(solidFace(side,direction.direction,kind)||solidFace(read({x:side.position.x,y:side.position.y+1,z:side.position.z}),direction.direction,kind)){
          const unit=normalized(velocity);velocity=Object.freeze({x:unit.x,y:unit.y-6,z:unit.z});break;
        }
      }
      return normalized(velocity);
    }
    return {binding,revision,marker,read,flow,fluidHeight,fresh,fail,get reason(){return reason;}};
  }
  /** @overload @param {Position} raw @param {import('../contracts/kernel.js').WorldReadContext} context @param {true} includeFlow @returns {import('../contracts/block-motion.js').FluidCellResult} */
  /** @overload @param {Position} raw @param {import('../contracts/kernel.js').WorldReadContext} context @param {false} includeFlow @returns {import('../contracts/block-motion.js').FluidHeightResult} */
  /** @param {Position} raw @param {import('../contracts/kernel.js').WorldReadContext} context @param {boolean} includeFlow */
  function queryCell(raw,context,includeFlow){
    const p=point(raw),source=reader(context);let cell=null;
    try{
      const selected=source.read(p),height=source.fluidHeight(selected);
      const value=includeFlow?{...selected,height,flow:source.flow(selected)}:{...selected,height};
      if(source.fresh())cell=Object.freeze(value);
    }catch(error){if(error!==source.marker)throw error;}
    return Object.freeze({status:cell?'calculated':'unknown',cell,binding:source.binding,stateRevision:source.revision,reason:cell?null:source.reason??'stale',isCurrent:source.fresh});
  }
  /** @param {import('../contracts/block-motion.js').FluidContactInput} raw @param {import('../contracts/kernel.js').WorldReadContext} context @returns {import('../contracts/block-motion.js').FluidContactResult} */
  function queryContact(raw,context){
    const input=readDataRecord(raw,['bounds','velocity','fluidTypeIds','pushAllowed','flowFactor','player']);
    const box=/** @type {import('../contracts/block-rules.js').CollisionBox} */(/** @type {unknown} */(readDataRecord(input.bounds,['minX','minY','minZ','maxX','maxY','maxZ']))),velocity=readDataRecord(input.velocity,['x','y','z']);
    if([...Object.values(box),...Object.values(velocity)].some(value=>typeof value!=='number'||!Number.isFinite(value))
      ||box.minX>=box.maxX||box.minY>=box.maxY||box.minZ>=box.maxZ||typeof input.pushAllowed!=='boolean'||typeof input.player!=='boolean'||typeof input.flowFactor!=='number'||!Number.isFinite(input.flowFactor)||input.flowFactor<0||input.flowFactor>1)
      invalid('invalidFluidBody','流体接触需要有限身体、速度及当前推力来源。');
    const rawIds=input.fluidTypeIds;
    if(!Array.isArray(rawIds)||types.isProxy(rawIds)||Object.getPrototypeOf(rawIds)!==Array.prototype||rawIds.length>5)invalid('invalidFluidSelection','流体选择需要有界注册序号。');
    const keys=Reflect.ownKeys(rawIds);if(keys.length!==rawIds.length+1||keys.some((key,index)=>key!==(index<rawIds.length?String(index):'length')))invalid('invalidFluidSelection','流体序号不能有空缺或额外字段。');
    const ids=new Set(Array.from({length:rawIds.length},(_,index)=>{const field=Object.getOwnPropertyDescriptor(rawIds,String(index));if(!field||!Object.hasOwn(field,'value')||!Number.isInteger(field.value)||field.value<0||field.value>4)invalid('invalidFluidSelection','流体注册序号无效。');return /** @type {number} */(field.value);}));
    if(ids.size!==rawIds.length)invalid('invalidFluidSelection','流体注册序号不能重复。');
    const source=reader(context),bounds={minX:Math.min(box.minX+0.001,box.maxX-0.001),minY:Math.min(box.minY+0.001,box.maxY-0.001),minZ:Math.min(box.minZ+0.001,box.maxZ-0.001),
      maxX:Math.max(box.minX+0.001,box.maxX-0.001),maxY:Math.max(box.minY+0.001,box.maxY-0.001),maxZ:Math.max(box.minZ+0.001,box.maxZ-0.001)};
    const ceiling=/** @param {number} value */value=>{const narrowed=javaInt32(value);return value>narrowed?(narrowed+1)|0:narrowed;};
    const minima=[javaFloor(bounds.minX),javaFloor(bounds.minY),javaFloor(bounds.minZ)],maxima=[ceiling(bounds.maxX),ceiling(bounds.maxY),ceiling(bounds.maxZ)];
    const volume=(maxima[0]-minima[0])*(maxima[1]-minima[1])*(maxima[2]-minima[2]);
    let touching=false,depth=0,flowCount=0,sum=zero,push=zero,nextVelocity=Object.freeze(/** @type {Position} */(/** @type {unknown} */(velocity)));
    /** @type {import('../contracts/block-motion.js').FluidContactResult|null} */let value=null;
    try{
      if(!Number.isSafeInteger(volume)||volume<0||volume>maxCells)source.fail('queryLimit');
      // 原生保护范围使用扩展身体的ceil端点，并包含该端点所在区块。
      const halo={minX:javaFloor(box.minX-1),maxX:ceiling(box.maxX+1),minZ:javaFloor(box.minZ-1),maxZ:ceiling(box.maxZ+1)};
      if(halo.minX< -33554432||halo.maxX>33554431||halo.minZ< -33554432||halo.maxZ>33554431)source.fail('outOfBounds');
      const columns={minX:Math.floor(halo.minX/16),maxX:Math.floor(halo.maxX/16),minZ:Math.floor(halo.minZ/16),maxZ:Math.floor(halo.maxZ/16)};
      const columnCount=(columns.maxX-columns.minX+1)*(columns.maxZ-columns.minZ+1);
      if(!Number.isSafeInteger(columnCount)||columnCount<1||columnCount>maxCells)source.fail('queryLimit');
      for(let x=columns.minX;x<=columns.maxX;x++)for(let z=columns.minZ;z<=columns.maxZ;z++)if(!world.hasColumn(x,z))source.fail('unloaded');
      for(let x=minima[0];x<maxima[0];x++)for(let y=minima[1];y<maxima[1];y++)for(let z=minima[2];z<maxima[2];z++){
        const selected=source.read({x,y,z});if(!ids.has(selected.rule.fluid?.typeId??0))continue;
        // 表面坐标先完成f32加法，再与double身体范围比较。
        const surface=f(f(y)+source.fluidHeight(selected));
        if(surface<bounds.minY)continue;touching=true;depth=Math.max(surface-bounds.minY,depth);
        // 后续格子的流向使用已经扫描的累计最大深度。
        if(input.pushAllowed){let flow=source.flow(selected);if(depth<0.4)flow=scaled(flow,depth);sum=Object.freeze({x:sum.x+flow.x,y:sum.y+flow.y,z:sum.z+flow.z});flowCount++;}
      }
      if(length(sum)>0){
        if(flowCount>0)sum=scaled(sum,1/flowCount);if(!input.player)sum=normalized(sum);push=scaled(sum,input.flowFactor);
        if(Math.abs(/** @type {number} */(velocity.x))<0.003&&Math.abs(/** @type {number} */(velocity.z))<0.003&&length(push)<0.0045000000000000005)push=scaled(normalized(push),0.0045000000000000005);
        nextVelocity=Object.freeze({x:/** @type {number} */(velocity.x)+push.x,y:/** @type {number} */(velocity.y)+push.y,z:/** @type {number} */(velocity.z)+push.z});
      }
      if(source.fresh())value=Object.freeze({status:'calculated',touching,depth,flowCount,velocity:nextVelocity,push,binding:source.binding,stateRevision:source.revision,reason:null,isCurrent:source.fresh});
    }catch(error){if(error!==source.marker)throw error;}
    return value??Object.freeze({status:'unknown',touching:null,depth:null,flowCount:null,velocity:null,push:null,binding:source.binding,stateRevision:source.revision,reason:source.reason??'stale',isCurrent:source.fresh});
  }
  return Object.freeze({query:(position,context)=>queryCell(position,context,true),queryHeight:(position,context)=>queryCell(position,context,false),queryContact});
}
