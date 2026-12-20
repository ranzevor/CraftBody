import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createRedstoneObservation } from '../src/bootstrap/redstoneObservation.js';
import { redstoneObservationSchema } from '../src/contracts/redstone-observation.js';
import { redstoneMechanism } from '../src/contracts/redstone.js';
import { formatBlockState } from '../src/contracts/block-work.js';
import { traceBlockObservation, aimAtBlock } from '../src/world/blockInteractionRay.js';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { createEntityPickTest } from '../src/world/entityPickRay.js';

/** @typedef {import('../src/contracts/block-observation.js').BlockObservation} Block */
/** @typedef {import('../src/contracts/kernel.js').Position} Position */
const validate=new Ajv2020({strict:true}).compile(redstoneObservationSchema);
const position={x:0,y:0,z:0},dimension='minecraft:overworld',signal=new AbortController().signal;
const visible=/** @type {const} */({position,dimension,face:'up',reason:null,coverage:{strategy:'direct_line_of_sight',complete:true}});
const noState={powered:null,open:null,lit:null,power:null,delay:null,locked:null,mode:null};

/** @param {string} id @param {Record<string,string>} [fields] */
function cell(id,fields={}){
  const base=rules.stateByName?.(id),properties=rules.propertiesByName?.(id);assert.ok(base&&properties);
  const size=Object.values(properties).reduce((n,v)=>n*v.length,1);
  for(let i=Math.max(0,base.stateId-size+1);i<Math.min(base.stateId+size,rules.stateCount);i++){
    const rule=rules.stateById(i);
    if(rule.name===base.name&&Object.entries(fields).every(([key,value])=>rule.properties[key]===value))return {rule,stateId:i};
  }
  assert.fail(id+' 缺少目标状态');
}

/** @param {Block} seen */
function query(seen){
  let calls=0;
  const read=createRedstoneObservation((target,request)=>{
    assert.deepEqual(target,position);assert.equal(request,signal);calls++;
    return seen;
  });
  const result=read(position,signal);
  assert.equal(calls,1);assert.ok(validate(result),JSON.stringify(validate.errors));
  return result;
}

/** @param {string} id @param {Record<string,string>} fields @param {Position} [eye] */
function observe(id,fields,eye={x:0.5,y:2.5,z:0.5}){
  const block=cell(id,fields),air=cell('air');
  /** @param {Position} p */
  const read=p=>p.x===0&&p.y===0&&p.z===0?block:air;
  /** @type {Position[]} */const hits=[];
  const trace=traceBlockObservation(position,eye,5,read,trig,(_,point)=>{hits.push(point);return null;});
  assert.ok(trace.rule,id+' '+trace.reason);
  const result=query({...visible,block:formatBlockState(trace.rule),face:trace.face});
  const original=aimAtBlock(position,eye,5,read,trig);
  return {result,hits,original};
}

test('眼位恰在拉杆外表面时向内观察不能穿透，向外仍可观察',()=>{
  const lever=cell('lever',{face:'wall',facing:'south'}),stone=cell('stone'),air=cell('air');
  /** @param {number} z @param {number} targetZ */
  function observe(z,targetZ){
    let reads=0;
    const target={x:8,y:1,z:targetZ};
    const result=traceBlockObservation(target,{x:8.5,y:1.62,z},5,p=>{
      if(p.x!==8||p.y!==1)return air;
      if(p.z===targetZ){reads++;return stone;}
      return p.z===4?lever:air;
    },trig,()=>null);
    return {reads,result};
  }
  for(const z of [4.374999,4.375,4.375001]){
    const {reads,result}=observe(z,3);
    assert.equal(result.reason,'occluded');assert.equal(reads,0);
  }
  for(const [z,target] of [[4.375,5],[5.375,3]])assert.equal(observe(z,target).result.rule?.name,'minecraft:stone');
});

test('眼位贴着可选实体的两个相对面，向内射线被挡，向外及同距离的方块仍可见',()=>{
  const binding={sessionRef:'s',epoch:1,configurationEpoch:2,dimensionEpoch:1,worldRevision:1};
  const bounds={minX:0,minY:0,minZ:1,maxX:1,maxY:2,maxZ:2};
  const network={binding,lastSequence:1,entities:[{entityId:2,incarnation:1,type:{name:'minecraft:boat'}}]};
  const client={binding,lastSequence:1,localVehicleId:null,entities:[{entityId:2,incarnation:1,type:'minecraft:boat',bounds,rootVehicleId:2}]};
  const testRay=createEntityPickTest(/** @type {any} */(network),/** @type {any} */(client),1,/** @type {any} */(binding),()=>null);
  assert.ok(testRay);
  const p=(/** @type {number} */ z)=>({x:0.5,y:1,z});
  for(const [from,inside,outside] of [[2,0,3],[1,3,0]]){
    assert.equal(testRay(p(from),p(inside)),'entityOccluded');
    assert.equal(testRay(p(from),p(outside)),null);
    assert.equal(testRay(p(outside),p(from)),null);
  }
});

test('可见机关的开启与通电独立，延迟、锁定及比较模式不推断模拟信号',()=>{
  for(const [id,fields,kind,state] of /** @type {const} */([
    ['lever',{powered:'true'},'lever',{powered:true}],
    ['stone_button',{powered:'false'},'button',{powered:false}],
    ['oak_door',{open:'true',powered:'false'},'door',{open:true,powered:false}],
    ['iron_door',{open:'false',powered:'true'},'door',{open:false,powered:true}],
    ['oak_trapdoor',{open:'true',powered:'false'},'trapdoor',{open:true,powered:false}],
    ['oak_fence_gate',{open:'false',powered:'false'},'gate',{open:false,powered:false}],
    ['repeater',{delay:'4',locked:'true',powered:'false'},'repeater',{powered:false,delay:4,locked:true}],
    ['comparator',{mode:'subtract',powered:'true'},'comparator',{mode:'subtract',powered:true}]
  ])){
    const {result}=observe(id,fields);
    assert.deepEqual(result,{...visible,face:result.face,block:'minecraft:'+id,kind,...noState,...state});
  }
  assert.equal(redstoneMechanism('minecraft:iron_door'),null);
});

test('灯、火把、压力板与线的只读轮廓不扩大方块操作范围',()=>{
  for(const [id,fields,kind,state] of /** @type {const} */([
    ['redstone_lamp',{lit:'true'},'lamp',{lit:true}],
    ['redstone_torch',{lit:'false'},'torch',{lit:false}],
    ['redstone_wall_torch',{facing:'east',lit:'true'},'torch',{lit:true}],
    ['stone_pressure_plate',{powered:'false'},'pressure_plate',{powered:false}],
    ['oak_pressure_plate',{powered:'true'},'pressure_plate',{powered:true}],
    ['heavy_weighted_pressure_plate',{power:'11'},'weighted_pressure_plate',{power:11}],
    ['light_weighted_pressure_plate',{power:'0'},'weighted_pressure_plate',{power:0}],
    ['redstone_wire',{power:'0'},'wire',{power:0}],
    ['redstone_wire',{power:'15'},'wire',{power:15}]
  ])){
    const {result,hits,original}=observe(id,fields);
    assert.deepEqual(result,{...visible,face:result.face,block:'minecraft:'+id,kind,...noState,...state});
    assert.equal(original.hit,null);assert.equal(original.reason,'unsupportedOutline');
    if(id.endsWith('_pressure_plate')){
      const pressed='powered' in state?state.powered:'power' in state&&state.power>0;
      assert.ok(Math.abs((hits.at(-1)?.y??0)-(pressed?0.5:1)/16)<1e-6);
    }
  }
  const rising=observe('redstone_wire',{north:'up',power:'7'},{x:0.5,y:0.8,z:-2.5});
  const point=rising.hits.at(-1);assert.ok(point&&Math.abs(point.z)<1e-6&&point.y>1/16);
  assert.equal(rising.result.power,7);
});

test('遮挡、缺列和未知不读取隐藏属性，普通方块不以相似字段冒充红石机关',()=>{
  for(const reason of /** @type {const} */(['not_visible','not_loaded','unsupported','not_synced','expired','out_of_range','out_of_bounds'])){
    const coverage=/** @type {const} */({strategy:'direct_line_of_sight',complete:false});
    const result=query({position,dimension,face:null,reason,coverage,get block(){return assert.fail('不可见目标不应读取状态');}});
    assert.deepEqual(result,{position,dimension,face:null,reason,coverage,block:null,kind:null,...noState});
    assert.equal(validate({...result,power:0}),false);assert.equal(validate({...result,block:'minecraft:lever'}),false);
  }
  const ordinary=query({...visible,block:'minecraft:furnace[facing=north,lit=true]'});
  assert.deepEqual(ordinary,{...visible,block:'minecraft:furnace',reason:'not_redstone',kind:null,...noState});
  assert.equal(validate({...ordinary,lit:true}),false);
  assert.equal(validate({...ordinary,signalSource:'hidden'}),false);
});

test('状态缺失或矛盾、过期坐标和中断均不能变成零强度或关闭',()=>{
  for(const block of ['minecraft:lever','minecraft:lever[powered=on]','minecraft:repeater[delay=0,locked=false,powered=true]',
    'minecraft:comparator[mode=unknown,powered=true]','minecraft:redstone_wire[power=16]']){
    const result=query({...visible,block});assert.equal(result.reason,'not_synced');assert.equal(result.kind,null);
    assert.equal(result.power,null);assert.equal(result.powered,null);
  }
  const actual={...visible,block:'minecraft:lever[powered=false]'};
  assert.equal(query({...actual,position:{...position,y:1}}).reason,'expired');
  const aborted=new AbortController();aborted.abort();
  assert.equal(createRedstoneObservation(()=>assert.fail())(position,aborted.signal).reason,'expired');
  const lever=query(actual);
  assert.equal(validate({...lever,power:0}),false);assert.equal(validate({...lever,powered:null}),false);
  assert.equal(validate({...lever,coverage:{...visible.coverage,complete:false}}),false);
});
