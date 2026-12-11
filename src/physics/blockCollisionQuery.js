import { readDataRecord } from '../contracts/data-record.js';
import { BlockRulesError } from '../contracts/block-rules.js';

/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../contracts/block-rules.js').BlockCollisionContext} ShapeContext */

export const blockCollisionQueryLimits=Object.freeze({maxBlocks:65536,maxBoxes:65536,maxVoxelShapes:4096});
/** @param {unknown} input @returns {Box} */
function bounds(input) {
  const source=readDataRecord(input,['minX','minY','minZ','maxX','maxY','maxZ']);
  if(Object.values(source).some(value=>typeof value!=='number'||!Number.isFinite(value)))throw new BlockRulesError('invalidCollisionBounds','碰撞范围需要有限坐标。');
  const box=/** @type {Box} */(/** @type {unknown} */(source));
  if(box.minX>=box.maxX||box.minY>=box.maxY||box.minZ>=box.maxZ)throw new BlockRulesError('invalidCollisionBounds','碰撞范围需要正体积。');
  if(box.minX< -33554431||box.maxX>33554431||box.minZ< -33554431||box.maxZ>33554431)throw new BlockRulesError('invalidCollisionBounds','碰撞范围超出可读取的水平坐标空间。');
  return Object.freeze(box);
}
/** @param {Box} a @param {Box} b */
function overlaps(a,b){return a.minX<b.maxX&&a.maxX>b.minX&&a.minY<b.maxY&&a.maxY>b.minY&&a.minZ<b.maxZ&&a.maxZ>b.minZ;}
/** @param {number|undefined} raw @param {number} maximum */
function limit(raw,maximum) {
  const value=raw??maximum;
  if(!Number.isSafeInteger(value)||value<1||value>maximum)throw new BlockRulesError('invalidCollisionBudget','碰撞查询预算无效。');
  return value;
}
/** 扫描扩展一格以覆盖跨格形状；未知覆盖不能产生可通过结论。 @param {import('../contracts/block-collision.js').BlockCollisionQueryOptions} options @returns {import('../contracts/block-collision.js').BlockCollisionQueryPort} */
export function createBlockCollisionQuery({world,rules,clock,maxBlocks,maxBoxes,readBlockEntityShape}) {
  if(!world||typeof world.readBlock!=='function'||typeof world.readDimension!=='function'||!rules||rules.gameVersion!=='1.21.1'||rules.protocolVersion!==767||typeof rules.stateById!=='function'||typeof rules.collisionAt!=='function'||!clock||typeof clock.nowMonoMs!=='function')throw new TypeError('方块碰撞查询需要当前世界、规则和时钟端口。');
  const blockLimit=limit(maxBlocks,blockCollisionQueryLimits.maxBlocks),boxLimit=limit(maxBoxes,blockCollisionQueryLimits.maxBoxes);
  /** @param {Box} raw @param {Context} context @param {ShapeContext|null} collisionContext @returns {import('../contracts/block-collision.js').BlockCollisionQueryResult} */
  function query(raw,context,collisionContext) {
    const box=bounds(raw);
    /** @type {Box[]} */const found=[];
    /** @type {import('../contracts/movement-collision.js').CollisionShape[]} */const voxelShapes=[];
    let voxelKnown=true,voxelBoxes=0;
    let scannedBlocks=0;
    /** @type {number|null} */let revision=null;
    /** @type {Record<string,unknown>|null} */let binding=null;
    /** @type {import('../contracts/block-collision.js').BlockCollisionQueryResult['reason']} */let unknown=null;
    /** @param {boolean} complete @param {import('../contracts/block-collision.js').BlockCollisionQueryResult['reason']} reason @param {boolean} [discard] */
    function finish(complete,reason,discard=false) {
      if(!discard&&revision!==null) {
        const final=world.readDimension(context),expected=binding;
        const coverage=final.value?readDataRecord(final.coverage,['dimensionRef','binding']):null;
        const actual=coverage?readDataRecord(coverage.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']):null;
        if(context.signal.aborted||clock.nowMonoMs()>=context.deadlineMonoMs||!final.value||final.stateRevision!==revision||!expected||!actual
          ||Object.keys(expected).some(key=>actual[key]!==expected[key])){complete=false;reason='stale';discard=true;}
      }
      const shapes=discard?[]:found;
      return Object.freeze({status:/** @type {'clear'|'blocked'|'unknown'} */(shapes.length?'blocked':complete?'clear':'unknown'),boxes:Object.freeze(shapes),shapes:Object.freeze(discard?[]:voxelShapes),voxelComplete:!discard&&complete&&voxelKnown,reason,complete,scannedBlocks,stateRevision:revision});
    }
    if(!context||context.clock!==clock||!(context.signal instanceof AbortSignal)||context.signal.aborted||clock.nowMonoMs()>=context.deadlineMonoMs)return finish(false,'stale',true);
    const geometry=world.readDimension(context);
    if(!geometry.value)return finish(false,geometry.reason==='stale'?'stale':'uninitialized',true);
    revision=geometry.stateRevision;
    const dimension=geometry.value,coverage=readDataRecord(geometry.coverage,['dimensionRef','binding']);
    binding=readDataRecord(coverage.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']);
    if(binding.sessionRef!==context.sessionRef||binding.epoch!==geometry.epoch||binding.dimensionEpoch!==geometry.dimensionEpoch)return finish(false,'stale',true);
    const minX=Math.floor(box.minX)-1,maxX=Math.floor(box.maxX)+1,minZ=Math.floor(box.minZ)-1,maxZ=Math.floor(box.maxZ)+1;
    const minY=Math.max(dimension.minY,Math.floor(box.minY)-1),maxY=Math.min(dimension.minY+dimension.worldHeight-1,Math.floor(box.maxY)+1);
    for(let z=minZ;z<=maxZ;z++)for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++) {
      if(context.signal.aborted||clock.nowMonoMs()>=context.deadlineMonoMs)return finish(false,'stale',true);
      if(scannedBlocks===blockLimit)return finish(false,'queryLimit');
      scannedBlocks++;
      if(x< -33554432||x>33554431||z< -33554432||z>33554431){unknown='unloaded';continue;}
      const position=Object.freeze({x,y,z}),block=world.readBlock(position,context);
      if(block.reason==='stale'||block.stateRevision!==revision||block.epoch!==geometry.epoch||block.dimensionEpoch!==geometry.dimensionEpoch)return finish(false,'stale',true);
      if(!block.value){unknown=block.reason==='uninitialized'?'uninitialized':'unloaded';continue;}
      let shapeContext=collisionContext;
      const rule=rules.stateById(block.value.stateId);
      if(rule.collisionFamily==='liquid'&&rule.properties.level==='0'&&shapeContext
        &&(rule.fluid?.kind==='water'?shapeContext.canStandOnWater:shapeContext.canStandOnLava)===true) {
        if(y+1>=dimension.minY+dimension.worldHeight)shapeContext=Object.freeze({...shapeContext,aboveFluidKind:null});
        else {
          const above=world.readBlock({x,y:y+1,z},context);
          if(above.reason==='stale'||above.stateRevision!==revision||above.epoch!==geometry.epoch||above.dimensionEpoch!==geometry.dimensionEpoch)return finish(false,'stale',true);
          if(!above.value){unknown='unloaded';continue;}
          shapeContext=Object.freeze({...shapeContext,aboveFluidKind:rules.stateById(above.value.stateId).fluid?.kind??null});
        }
      }
      if(rule.collisionFamily==='blockEntity') {
        if(!readBlockEntityShape){unknown='blockEntityShapeUnavailable';continue;}
        const raw=readDataRecord(readBlockEntityShape(position,block.value.stateId,context),['binding','position','stateId','boxes','stateRevision','epoch','dimensionEpoch']);
        const sourceBinding=readDataRecord(raw.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']),expected=binding;
        const sourcePosition=readDataRecord(raw.position,['x','y','z']);
        if(Object.keys(expected).some(key=>sourceBinding[key]!==expected[key])||raw.stateRevision!==revision||raw.epoch!==geometry.epoch||raw.dimensionEpoch!==geometry.dimensionEpoch||raw.stateId!==block.value.stateId
          ||sourcePosition.x!==x||sourcePosition.y!==y||sourcePosition.z!==z)return finish(false,'stale',true);
        if(raw.boxes===null){unknown='blockEntityShapeUnavailable';continue;}
        shapeContext=Object.freeze({...shapeContext??{entityBottom:null,descending:null,fallDistance:null,canWalkOnPowderSnow:null,canStandOnWater:null,canStandOnLava:null},
          blockEntityShape:/** @type {readonly Box[]} */(raw.boxes)});
      }
      const shape=rules.collisionAt(block.value.stateId,position,shapeContext);
      if(!shape.boxes){unknown=shape.reason;continue;}
      const full=shape.boxes.map(local=>Object.freeze({minX:local.minX+x,minY:local.minY+y,minZ:local.minZ+z,maxX:local.maxX+x,maxY:local.maxY+y,maxZ:local.maxZ+z}));
      const touching=full.filter(shifted=>overlaps(box,shifted));
      if(touching.length){
        if(voxelShapes.length===blockCollisionQueryLimits.maxVoxelShapes||voxelBoxes+full.length>boxLimit)return finish(false,'queryLimit');
        voxelBoxes+=full.length;
        if(shape.coordinates){const grid=shape.coordinates;voxelShapes.push(Object.freeze({coordinates:Object.freeze({x:Object.freeze(grid.x.map(value=>value+x)),y:Object.freeze(grid.y.map(value=>value+y)),z:Object.freeze(grid.z.map(value=>value+z))}),boxes:Object.freeze(full)}));}
        else voxelKnown=false;
      }
      for(const shifted of touching) {
        if(found.length===boxLimit)return finish(false,'queryLimit');
        found.push(shifted);
      }
    }
    return finish(unknown===null,unknown);
  }
  return Object.freeze({query});
}
