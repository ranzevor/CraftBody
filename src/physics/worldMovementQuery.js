import { types } from 'node:util';
import { readDataRecord } from '../contracts/data-record.js';
import { BlockRulesError } from '../contracts/block-rules.js';
import { horizontalAxisBlocked, movementCollisionLimits } from '../contracts/movement-collision.js';

/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../contracts/movement-collision.js').CollisionShape} Shape */
/** @param {unknown} raw @param {number} limit @returns {unknown[]|null} */
function dataArray(raw,limit) {
  if(!Array.isArray(raw)||types.isProxy(raw)||Object.getPrototypeOf(raw)!==Array.prototype)throw new BlockRulesError('invalidEntityCollisionShapes','实体形状需要普通数据数组。');
  if(raw.length>limit)return null;
  const keys=Reflect.ownKeys(raw);
  if(keys.length!==raw.length+1||keys.some((key,index)=>key!==(index<raw.length?String(index):'length')))throw new BlockRulesError('invalidEntityCollisionShapes','实体形状数组不能有空缺或额外字段。');
  return Array.from({length:raw.length},(_,index)=>{const field=Object.getOwnPropertyDescriptor(raw,String(index));if(!field||!Object.hasOwn(field,'value'))throw new BlockRulesError('invalidEntityCollisionShapes','实体形状不能包含访问器。');return field.value;});
}
/** @param {unknown} raw @returns {readonly Shape[]|null} */
function copyShapes(raw) {
  const values=dataArray(raw,movementCollisionLimits.maxShapes);if(!values)return null;
  /** @type {Shape[]} */const result=[];let total=0;
  for(const value of values){
    const source=readDataRecord(value,['coordinates','boxes']),axes=readDataRecord(source.coordinates,['x','y','z']);
    const x=dataArray(axes.x,movementCollisionLimits.maxCoordinates),y=dataArray(axes.y,movementCollisionLimits.maxCoordinates),z=dataArray(axes.z,movementCollisionLimits.maxCoordinates);
    const boxes=dataArray(source.boxes,movementCollisionLimits.maxBoxes);
    if(!x||!y||!z||!boxes||total+boxes.length>movementCollisionLimits.maxBoxes)return null;total+=boxes.length;
    result.push(Object.freeze({coordinates:Object.freeze({x:Object.freeze(/** @type {number[]} */(x)),y:Object.freeze(/** @type {number[]} */(y)),z:Object.freeze(/** @type {number[]} */(z))}),
      boxes:Object.freeze(boxes.map(value=>Object.freeze(/** @type {Box} */(/** @type {unknown} */(readDataRecord(value,['minX','minY','minZ','maxX','maxY','maxZ']))))))}));
  }
  return Object.freeze(result);
}
/** @param {readonly Shape[]} shapes @param {readonly Shape[]} steps */
function withinBudget(shapes,steps) {
  return shapes.length<=movementCollisionLimits.maxShapes&&steps.length<=movementCollisionLimits.maxShapes
    &&[...shapes,...steps].reduce((sum,shape)=>sum+shape.boxes.length,0)<=movementCollisionLimits.maxBoxes;
}
/** @param {Box} bounds @param {import('../contracts/kernel.js').Position} movement @returns {Box} */
function swept(bounds,movement) {
  return Object.freeze({minX:bounds.minX+Math.min(0,movement.x),minY:bounds.minY+Math.min(0,movement.y),minZ:bounds.minZ+Math.min(0,movement.z),
    maxX:bounds.maxX+Math.max(0,movement.x),maxY:bounds.maxY+Math.max(0,movement.y),maxZ:bounds.maxZ+Math.max(0,movement.z)});
}
/** @param {Box} bounds @param {import('../contracts/kernel.js').Position} position @param {import('../contracts/world-border.js').WorldBorderSnapshot} border @returns {Shape|null} */
function borderShape(bounds,position,border) {
  const r=Math.max(bounds.maxX-bounds.minX,bounds.maxZ-bounds.minZ,1),b=border.bounds,p=position;
  const distance=Math.min(p.x-b.minX,b.maxX-p.x,p.z-b.minZ,b.maxZ-p.z);
  if(!(distance<r*2&&p.x>=b.minX-r&&p.x<b.maxX+r&&p.z>=b.minZ-r&&p.z<b.maxZ+r))return null;
  const c=border.collisionBounds;
  if(c.minX===c.maxX||c.minZ===c.maxZ)return Object.freeze({coordinates:Object.freeze({x:Object.freeze([-Infinity,Infinity]),y:Object.freeze([-Infinity,Infinity]),z:Object.freeze([-Infinity,Infinity])}),
    boxes:Object.freeze([Object.freeze({minX:-Infinity,minY:-Infinity,minZ:-Infinity,maxX:Infinity,maxY:Infinity,maxZ:Infinity})])});
  const unique=/** @param {number[]} values */values=>Object.freeze([...new Set(values)].sort((a,b)=>a-b));
  const coordinates=Object.freeze({x:unique([-Infinity,c.minX,c.maxX,Infinity]),y:Object.freeze([-Infinity,Infinity]),z:unique([-Infinity,c.minZ,c.maxZ,Infinity])});
  const boxes=[
    {minX:-Infinity,minY:-Infinity,minZ:-Infinity,maxX:c.minX,maxY:Infinity,maxZ:Infinity},
    {minX:c.maxX,minY:-Infinity,minZ:-Infinity,maxX:Infinity,maxY:Infinity,maxZ:Infinity},
    {minX:c.minX,minY:-Infinity,minZ:-Infinity,maxX:c.maxX,maxY:Infinity,maxZ:c.minZ},
    {minX:c.minX,minY:-Infinity,minZ:c.maxZ,maxX:c.maxX,maxY:Infinity,maxZ:Infinity}
  ].filter(b=>b.minX<b.maxX&&b.minY<b.maxY&&b.minZ<b.maxZ).map(b=>Object.freeze(b));
  return Object.freeze({coordinates,boxes:Object.freeze(boxes)});
}
/** 计算本次位移；不发布玩家位置、不发送控制或建立位置覆盖。 @param {import('../contracts/world-movement.js').WorldMovementOptions} options @returns {import('../contracts/world-movement.js').WorldMovementPort} */
export function createWorldMovementQuery({world,blocks,resolver,clock,readEntities}) {
  if(!world||typeof world.readDimension!=='function'||typeof world.readBorder!=='function'||!blocks||typeof blocks.query!=='function'||!resolver||typeof resolver.resolve!=='function'||!clock||typeof clock.nowMonoMs!=='function')throw new TypeError('世界位移计算需要世界、碰撞与时钟端口。');
  /** @param {import('../contracts/world-movement.js').WorldMovementInput} raw @param {import('../contracts/kernel.js').WorldReadContext} context @param {import('../contracts/block-rules.js').BlockCollisionContext|null} collisionContext @returns {import('../contracts/world-movement.js').WorldMovementResult} */
  function query(raw,context,collisionContext) {
    const input=readDataRecord(raw,['bounds','position','movement','stepHeight','onGround']);
    const bounds=/** @type {Box} */(/** @type {unknown} */(readDataRecord(input.bounds,['minX','minY','minZ','maxX','maxY','maxZ'])));
    const position=/** @type {import('../contracts/kernel.js').Position} */(/** @type {unknown} */(readDataRecord(input.position,['x','y','z'])));
    const movement=/** @type {import('../contracts/kernel.js').Position} */(/** @type {unknown} */(readDataRecord(input.movement,['x','y','z'])));
    if([...Object.values(bounds),...Object.values(position),...Object.values(movement)].some(value=>typeof value!=='number'||!Number.isFinite(value))
      ||bounds.minX>=bounds.maxX||bounds.minY>=bounds.maxY||bounds.minZ>=bounds.maxZ||typeof input.onGround!=='boolean'||typeof input.stepHeight!=='number'||!Number.isFinite(input.stepHeight)||input.stepHeight<0||input.stepHeight>10)
      throw new BlockRulesError('invalidWorldMovement','位移计算需要有限身体范围、位置与当前步高来源。');
    const requested=swept(bounds,movement);
    /** @type {number|null} */let revision=null;
    /** @type {(()=>boolean)|null} */let entityCurrent=null;
    /** @param {import('../contracts/world-movement.js').WorldMovementReason} reason */
    function unknown(reason){return Object.freeze({status:/** @type {const} */('unknown'),movement:null,bounds:null,onGround:null,horizontalCollision:null,verticalCollision:null,stepped:false,stateRevision:revision,reason});}
    const alive=()=>{const sampled=clock.nowMonoMs();return context&&context.clock===clock&&context.signal instanceof AbortSignal&&!context.signal.aborted&&sampled<context.deadlineMonoMs;};
    if(!alive())return unknown('stale');
    const dimension=world.readDimension(context);if(!dimension.value)return unknown(dimension.reason==='stale'?'stale':'uninitialized');
    revision=dimension.stateRevision;
    const coverage=readDataRecord(dimension.coverage,['dimensionRef','binding']),binding=readDataRecord(coverage.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']);
    function entitiesCurrent(){
      if(!entityCurrent)return true;const value=/** @type {unknown} */(entityCurrent());
      if(types.isPromise(value)){void Promise.resolve(value).catch(()=>{});return false;}return value===true;
    }
    function fresh(){
      if(!alive())return false;
      if(!entitiesCurrent()||!alive())return false;
      const final=world.readDimension(context);if(!final.value||final.stateRevision!==revision||!alive())return false;
      const selection=readDataRecord(final.coverage,['dimensionRef','binding']),current=readDataRecord(selection.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']);
      return Object.keys(binding).every(key=>current[key]===binding[key])&&alive()&&entitiesCurrent();
    }
    const observed=world.readBorder(context);
    if(!observed.value)return unknown(observed.reason==='stale'?'stale':'uninitialized');
    if(observed.stateRevision!==revision||!fresh())return unknown('stale');
    if(!readEntities)return unknown('entitiesUnavailable');
    const entity=readDataRecord(readEntities(requested,context),['binding','stateRevision','shapes','isCurrent']);
    const entityBinding=readDataRecord(entity.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']);
    if(typeof entity.isCurrent!=='function'||entity.stateRevision!==revision||Object.keys(binding).some(key=>entityBinding[key]!==binding[key]))return unknown('stale');
    entityCurrent=/** @type {()=>boolean} */(entity.isCurrent);
    if(!fresh())return unknown('stale');if(entity.shapes===null)return unknown('entitiesUnavailable');
    const entities=copyShapes(entity.shapes);if(entities===null)return unknown(fresh()?'queryLimit':'stale');
    const normal=blocks.query(requested,context,collisionContext);
    if(!fresh()||normal.stateRevision!==revision)return unknown('stale');
    if(!normal.complete)return unknown(normal.reason??'unloaded');if(!normal.voxelComplete)return unknown('voxelCoordinatesUnavailable');
    const border=borderShape(requested,position,observed.value),shapes=[...entities,...(border?[border]:[]),...normal.shapes];
    if(!withinBudget(shapes,[]))return unknown(fresh()?'queryLimit':'stale');
    const base=resolver.resolve({bounds,movement,shapes,stepShapes:[],stepHeight:0,onGround:input.onGround});
    if(!fresh())return unknown('stale');if(!base.movement)return unknown('queryLimit');
    let result=base;
    const landed=base.movement.y!==movement.y&&movement.y<0;
    if(input.stepHeight>0&&(input.onGround||landed)&&(base.movement.x!==movement.x||base.movement.z!==movement.z)) {
      const stepBase=landed?Object.freeze({...bounds,minY:bounds.minY+base.movement.y,maxY:bounds.maxY+base.movement.y}):bounds;
      const stepArea=swept(stepBase,{x:movement.x,y:Math.fround(input.stepHeight),z:movement.z});
      const below=landed?stepArea:swept(stepArea,{x:0,y:-9.999999747378752e-6,z:0});
      const steps=blocks.query(below,context,collisionContext);
      if(!fresh()||steps.stateRevision!==revision)return unknown('stale');
      if(!steps.complete)return unknown(steps.reason??'unloaded');if(!steps.voxelComplete)return unknown('voxelCoordinatesUnavailable');
      const stepBorder=borderShape(below,position,observed.value);
      const stepShapes=[...entities,...(stepBorder?[stepBorder]:[]),...steps.shapes];
      if(!withinBudget(shapes,stepShapes))return unknown(fresh()?'queryLimit':'stale');
      result=resolver.resolve({bounds,movement,shapes,stepShapes,stepHeight:input.stepHeight,onGround:input.onGround});
    }
    if(!fresh())return unknown('stale');if(!result.movement)return unknown('queryLimit');
    const value=result.movement,verticalCollision=value.y!==movement.y;
    return Object.freeze({status:'calculated',movement:value,bounds:result.bounds,onGround:verticalCollision&&movement.y<0,
      horizontalCollision:horizontalAxisBlocked(movement.x,value.x)||horizontalAxisBlocked(movement.z,value.z),
      verticalCollision,stepped:result.stepped,stateRevision:revision,reason:null});
  }
  return Object.freeze({query});
}
