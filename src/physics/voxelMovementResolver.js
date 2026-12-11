import { types } from 'node:util';
import { readDataRecord } from '../contracts/data-record.js';
import { BlockRulesError } from '../contracts/block-rules.js';
import { movementCollisionLimits } from '../contracts/movement-collision.js';

/** @typedef {import('../contracts/movement-collision.js').CollisionBox} Box */
/** @typedef {import('../contracts/movement-collision.js').CollisionShape} Shape */
/** @typedef {import('../contracts/kernel.js').Position} Vector */
const epsilon=1e-7;
export const voxelMovementLimits=movementCollisionLimits;
/** @param {string} message @returns {never} */
function invalid(message){throw new BlockRulesError('invalidMovementCollision',message);}
/** @param {unknown} raw @param {number} limit @returns {unknown[]} */
function values(raw,limit) {
  if(!Array.isArray(raw)||types.isProxy(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length>limit)invalid('碰撞输入需要有界数据数组。');
  const keys=Reflect.ownKeys(raw);if(keys.length!==raw.length+1||keys.some((key,index)=>key!==(index<raw.length?String(index):'length')))invalid('碰撞数组不能含空缺或额外字段。');
  return Array.from({length:raw.length},(_,index)=>{const field=Object.getOwnPropertyDescriptor(raw,String(index));if(!field||!Object.hasOwn(field,'value'))invalid('碰撞数组不能包含访问器。');return field.value;});
}
/** @param {unknown} raw @param {boolean} [finite] @returns {Box} */
function box(raw,finite=true) {
  const value=readDataRecord(raw,['minX','minY','minZ','maxX','maxY','maxZ']);
  if(Object.values(value).some(value=>typeof value!=='number'||Number.isNaN(value)||finite&&!Number.isFinite(value)))invalid('碰撞箱坐标无效。');
  const result=/** @type {Box} */(/** @type {unknown} */(value));
  if(result.minX>=result.maxX||result.minY>=result.maxY||result.minZ>=result.maxZ)invalid('碰撞箱需要正体积。');
  return Object.freeze(result);
}
/** @param {unknown} raw @returns {Vector} */
function vector(raw) {
  const value=readDataRecord(raw,['x','y','z']);if(Object.values(value).some(value=>typeof value!=='number'||!Number.isFinite(value)))invalid('位移需要有限三维向量。');
  return Object.freeze(/** @type {Vector} */(/** @type {unknown} */(value)));
}
/** @param {Box} b @param {Vector} v @returns {Box} */
function shifted(b,v){return Object.freeze({minX:b.minX+v.x,minY:b.minY+v.y,minZ:b.minZ+v.z,maxX:b.maxX+v.x,maxY:b.maxY+v.y,maxZ:b.maxZ+v.z});}
/** @param {readonly number[]} coordinates @param {number} value */
function indexAt(coordinates,value) {
  let low=0,high=coordinates.length;
  while(low<high){const middle=Math.floor((low+high)/2);if(value<coordinates[middle])high=middle;else low=middle+1;}
  return low-1;
}
/** 完整Voxel坐标保持内部网格语义，不能用包围箱代替。 @param {{maxWork?:number}} [options] @returns {import('../contracts/movement-collision.js').VoxelMovementPort} */
export function createVoxelMovementResolver({maxWork=voxelMovementLimits.maxWork}={}) {
  if(!Number.isSafeInteger(maxWork)||maxWork<1||maxWork>voxelMovementLimits.maxWork)invalid('碰撞计算预算无效。');
  /** @param {import('../contracts/movement-collision.js').MovementCollisionInput} raw @returns {import('../contracts/movement-collision.js').MovementCollisionResult} */
  function resolve(raw) {
    let work=0,totalBoxes=0;
    const exhausted=Object.freeze({});
    function spend(){if(++work>maxWork)throw exhausted;}
    try {
      const input=readDataRecord(raw,['bounds','movement','shapes','stepShapes','stepHeight','onGround']),bounds=box(input.bounds),movement=vector(input.movement);
      if(typeof input.stepHeight!=='number'||!Number.isFinite(input.stepHeight)||input.stepHeight<0||input.stepHeight>10||typeof input.onGround!=='boolean')invalid('步高与落地来源无效。');
      const stepHeight=Math.fround(input.stepHeight);
      /** @param {unknown} raw */
      function compileShapes(raw){return values(raw,voxelMovementLimits.maxShapes).map(raw=>{
        spend();const source=readDataRecord(raw,['coordinates','boxes']),axes=readDataRecord(source.coordinates,['x','y','z']);
        /** @type {Record<'x'|'y'|'z',readonly number[]>} */const coordinates={x:[],y:[],z:[]};
        /** @type {Record<'x'|'y'|'z',Set<number>>} */const endpoints={x:new Set(),y:new Set(),z:new Set()};
        for(const key of /** @type {const} */(['x','y','z'])){
          const list=values(axes[key],voxelMovementLimits.maxCoordinates).map(value=>{spend();if(typeof value!=='number'||Number.isNaN(value))invalid('Voxel坐标需要有序数值。');return value;});
          if(list.length<1||list.some((value,index)=>index>0&&value<=list[index-1]))invalid('Voxel坐标必须严格递增。');
          coordinates[key]=Object.freeze(list);endpoints[key]=new Set(list);
        }
        const boxes=values(source.boxes,voxelMovementLimits.maxBoxes).map(raw=>{
          spend();if(++totalBoxes>voxelMovementLimits.maxBoxes)invalid('碰撞箱总数超过上限。');const b=box(raw,false);
          for(const [axis,min,max] of /** @type {readonly [keyof typeof coordinates,keyof Box,keyof Box][]} */([['x','minX','maxX'],['y','minY','maxY'],['z','minZ','maxZ']]))
            if(!endpoints[axis].has(b[min])||!endpoints[axis].has(b[max]))invalid('碰撞箱端点不属于Voxel网格。');
          return b;
        });
        return Object.freeze({coordinates:Object.freeze(coordinates),boxes:Object.freeze(boxes)});
      });}
      const shapes=compileShapes(input.shapes),stepShapes=compileShapes(input.stepShapes);
      /** @param {'x'|'y'|'z'} axis @param {Box} body @param {number} wanted @param {readonly Shape[]} active */
      function axisClip(axis,body,wanted,active) {
        const others=axis==='x'?['y','z']:axis==='y'?['z','x']:['x','y'];
        const names=/** @type {Record<string,[keyof Box,keyof Box]>} */({x:['minX','maxX'],y:['minY','maxY'],z:['minZ','maxZ']});
        const [minKey,maxKey]=names[axis];
        for(const shape of active) {
          spend();if(Math.abs(wanted)<epsilon)return 0;if(!shape.boxes.length)continue;
          const coordinates=shape.coordinates,grid=coordinates[axis];
          const start=indexAt(grid,body[minKey]+epsilon),end=indexAt(grid,body[maxKey]-epsilon);
          const ranges=others.map(key=>{const coords=coordinates[/** @type {'x'|'y'|'z'} */(key)],[min,max]=names[key];return {key,min:Math.max(0,indexAt(coords,body[min]+epsilon)),max:Math.min(coords.length-1,indexAt(coords,body[max]-epsilon)+1)};});
          const first=wanted>0?end+1:start-1,direction=wanted>0?1:-1;
          for(let slice=first;direction>0?slice<grid.length-1:slice>=0;slice+=direction) {
            spend();if(slice<0||slice>=grid.length-1)continue;
            let occupied=false;
            for(const b of shape.boxes) {
              spend();if(b[minKey]>grid[slice]||b[maxKey]<grid[slice+1])continue;
              occupied=ranges.every(({key,min,max})=>{const coords=coordinates[/** @type {'x'|'y'|'z'} */(key)],[low,high]=names[key];return min<max&&b[low]<coords[max]&&b[high]>coords[min];});
              if(occupied)break;
            }
            if(occupied){const gap=grid[slice+(wanted>0?0:1)]-body[wanted>0?maxKey:minKey];wanted=wanted>0?(gap>=-epsilon?Math.min(wanted,gap):wanted):(gap<=epsilon?Math.max(wanted,gap):wanted);break;}
          }
        }
        return wanted;
      }
      /** @param {Vector} requested @param {Box} initial @param {readonly Shape[]} active @returns {Vector} */
      function collide(requested,initial,active) {
        if(!active.length)return requested;
        let {x,y,z}=requested,body=initial;
        if(y!==0){y=axisClip('y',body,y,active);if(y!==0)body=shifted(body,{x:0,y,z:0});}
        const zFirst=Math.abs(x)<Math.abs(z);
        if(zFirst&&z!==0){z=axisClip('z',body,z,active);if(z!==0)body=shifted(body,{x:0,y:0,z});}
        if(x!==0){x=axisClip('x',body,x,active);if(!zFirst&&x!==0)body=shifted(body,{x,y:0,z:0});}
        if(!zFirst&&z!==0)z=axisClip('z',body,z,active);
        return Object.freeze({x,y,z});
      }
      const normal=movement.x*movement.x+movement.y*movement.y+movement.z*movement.z===0?movement:collide(movement,bounds,shapes);
      let result=normal,stepped=false;
      const landed=normal.y!==movement.y&&movement.y<0;
      if(stepHeight>0&&(input.onGround||landed)&&(normal.x!==movement.x||normal.z!==movement.z)) {
        const base=landed?shifted(bounds,{x:0,y:normal.y,z:0}):bounds,candidates=new Map();
        for(const shape of stepShapes)for(const value of shape.coordinates.y){spend();const height=Math.fround(value-base.minY);if(height<0||height===Math.fround(normal.y))continue;if(height>stepHeight)break;candidates.set(Object.is(height,-0)?'-0':String(height),height);}
        for(const height of [...candidates.values()].sort((a,b)=>a===b?(Object.is(a,-0)?-1:0)-(Object.is(b,-0)?-1:0):a-b)) {
          const trial=collide({x:movement.x,y:height,z:movement.z},base,stepShapes);
          if(trial.x*trial.x+trial.z*trial.z>normal.x*normal.x+normal.z*normal.z){result=Object.freeze({...trial,y:trial.y-(bounds.minY-base.minY)});stepped=true;break;}
        }
      }
      const final=shifted(bounds,result);
      if(Object.values(final).some(value=>!Number.isFinite(value)))invalid('最终碰撞箱超出有限坐标。');
      return Object.freeze({movement:result,bounds:final,reason:null,stepped,work});
    }catch(error){if(error===exhausted)return Object.freeze({movement:null,bounds:null,reason:'queryLimit',stepped:false,work});throw error;}
  }
  return Object.freeze({resolve});
}
