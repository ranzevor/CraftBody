import test from 'node:test';
import assert from 'node:assert/strict';
import { createWirePreflight } from '../src/adapters/minecraft/wirePreflight.js';
import { WireReadError } from '../src/adapters/minecraft/wireCursor.js';

/** @param {any} root @param {Record<string,any>} [types] */
function reader(root,types={}) {return createWirePreflight({root,types,materialize:true});}
/** @param {()=>unknown} run @param {string} code */
function rejects(run,code) {assert.throws(run,e=>e instanceof WireReadError&&e.code===code);}

test('可选物化保留嵌套数组和Option自有undefined，条件字段使用对应容器范围',()=>{
  const root=['container',[{name:'count',type:'u8'},{name:'rows',type:['array',{count:'count',type:['container',[
    {name:'present',type:'bool'},{name:'value',type:['switch',{compareTo:'present',fields:{true:['option','u8'],false:'void'}}]}
  ]]}]},{name:'tail',type:'u8'}]];
  const body=Buffer.from([3,1,0,0,1,1,7,9]),value=reader(root).validate(body).value;
  assert.deepEqual(value.rows.map(/** @param {any} row */row=>({...row})),[
    {present:true,value:undefined},{present:false,value:undefined},{present:true,value:7}]);
  assert.equal(value.count,3);assert.equal(value.tail,9);
  assert.equal(Object.hasOwn(value.rows[0],'value'),true);assert.equal(Object.hasOwn(createWirePreflight({types:{},root}).validate(body),'value'),false);
});

test('物化UUID与字节载荷独立复制，后续校验和输入改写不影响已有结果',()=>{
  const root=['container',[{name:'uuid',type:'UUID'},{name:'bytes',type:['buffer',{countType:'varint'}]},{name:'rest',type:'restBuffer'}]];
  const wire=Buffer.from('00112233445566778899aabbccddeeff0204050607','hex'),port=reader(root),value=port.validate(wire).value;
  assert.equal(value.uuid,'00112233-4455-6677-8899-aabbccddeeff');assert.deepEqual(value.bytes,Buffer.from([4,5]));assert.deepEqual(value.rest,Buffer.from([6,7]));
  wire.fill(0);assert.deepEqual(value.bytes,Buffer.from([4,5]));value.rest.fill(9);
  const next=port.validate(Buffer.from('00112233445566778899aabbccddeeff0204050607','hex')).value;
  assert.deepEqual(next.rest,Buffer.from([6,7]));assert.notEqual(value.bytes,next.bytes);
});

test('物化注册holderSet保留base与otherwise包装，以及带条件的后继字段',()=>{
  const root=['container',[{name:'holder',type:['registryEntryHolderSet',{base:{name:'tag',type:['pstring',{countType:'varint'}]},otherwise:{name:'ids',type:'varint'}}]},{name:'tail',type:'u8'}]];
  const port=reader(root),direct=port.validate(Buffer.from([3,4,5,9])).value,tag=port.validate(Buffer.from([0,1,97,9])).value;
  assert.deepEqual({...direct.holder},{ids:[4,5]});assert.equal(direct.tail,9);assert.deepEqual({...tag.holder},{tag:'a'});assert.equal(tag.tail,9);
  assert.deepEqual({...port.validate(Buffer.from([1,9])).value.holder},{ids:[]});
});

test('物化终止循环保留重复项和装备槽mask，数组顺序不去重',()=>{
  const metadata=['entityMetadataLoop',{endVal:255,type:['container',[{name:'key',type:'u8'},{name:'value',type:'i8'}]]}];
  const wire=Buffer.from([0,1,0,255,254,7,255]);
  assert.deepEqual(reader(metadata).validate(wire).value.map(/** @param {any} row */row=>({...row})),[{key:0,value:1},{key:0,value:-1},{key:254,value:7}]);
  const equipment=['topBitSetTerminatedArray',{type:['container',[{name:'slot',type:'u8'},{name:'value',type:'u8'}]]}];
  assert.deepEqual(reader(equipment).validate(Buffer.from([128,1,1,2])).value.map(/** @param {any} row */row=>({...row})),[{slot:0,value:1},{slot:1,value:2}]);
});

test('物化沿用节点与步数预算，失败无结果且可再次校验完整包',()=>{
  const root=['array',{countType:'varint',type:'void'}],port=reader(root),body=Buffer.from([3]);
  assert.deepEqual(port.validate(body,{maxNodes:4}).value,[undefined,undefined,undefined]);
  rejects(()=>port.validate(body,{maxNodes:3}),'nodeLimit');rejects(()=>port.validate(body,{maxSteps:1}),'stepLimit');
  assert.deepEqual(port.validate(body).value,[undefined,undefined,undefined]);rejects(()=>port.validate(Buffer.from([255,255,255,255,15])),'invalidCount');
  assert.equal(port.validate(body).nodes,createWirePreflight({types:{},root}).validate(body).nodes);
});

test('物化在保留额外字段前计节点，位字段与flags不能用短wire放大生成状态',()=>{
  for(const root of [
    ['array',{countType:'varint',type:['bitfield',Array.from({length:8},(_,i)=>({name:'b'+i,size:1,signed:false}))]}],
    ['array',{countType:'varint',type:['bitflags',{type:'u8',flags:Array.from({length:8},(_,i)=>'b'+i)}]}]
  ]) {
    const body=Buffer.from([3,255,0,165]);assert.equal(createWirePreflight({types:{},root}).validate(body,{maxNodes:4}).nodes,4);
    rejects(()=>reader(root).validate(body,{maxNodes:4}),'nodeLimit');
    assert.equal(reader(root).validate(body).value.length,3);
  }
});

test('物化holder包装、空Slot字段及NBT树包装共用分配前预算',()=>{
  const holders=[
    {root:['registryEntryHolder',{baseName:'id',otherwise:{name:'value',type:'u8'}}],wire:[1],limit:1},
    {root:['registryEntryHolderSet',{base:{name:'tag',type:'u8'},otherwise:{name:'ids',type:'varint'}}],wire:[1],limit:1}
  ];
  for(const {root,wire,limit} of holders) {
    createWirePreflight({types:{},root}).validate(Buffer.from(wire),{maxNodes:limit});
    rejects(()=>reader(root).validate(Buffer.from(wire),{maxNodes:limit}),'nodeLimit');
  }
  const types={Slot:['container',[{name:'itemCount',type:'varint'},{anon:true,type:['switch',{compareTo:'itemCount',fields:{0:'void'},default:['container',[
    {name:'itemId',type:'varint'},{name:'addedComponentCount',type:'varint'},{name:'removedComponentCount',type:'varint'},
    {name:'components',type:['array',{count:'addedComponentCount',type:'SlotComponent'}]},
    {name:'removeComponents',type:['array',{count:'removedComponentCount',type:['container',[{name:'type',type:'SlotComponentType'}]]}]}
  ]]}]}]],SlotComponent:'void',SlotComponentType:'varint'};
  createWirePreflight({types,root:'Slot'}).validate(Buffer.from([0]),{maxNodes:1});
  rejects(()=>reader('Slot',types).validate(Buffer.from([0]),{maxNodes:1}),'nodeLimit');
  assert.deepEqual({...reader('Slot',types).validate(Buffer.from([0])).value},{itemCount:0});
  const nbt=reader('anonymousNbt');rejects(()=>nbt.validate(Buffer.from('0300000001','hex'),{maxNodes:2}),'nodeLimit');
  assert.equal(createWirePreflight({types:{},root:'anonymousNbt'}).validate(Buffer.from('0300000001','hex'),{maxNodes:2}).size,5);
  assert.equal(nbt.validate(Buffer.from('0300000001','hex')).value.value,1);
  for(const hex of ['0a010001610100','09010000000105']) {
    const wire=Buffer.from(hex,'hex');assert.equal(createWirePreflight({types:{},root:'anonymousNbt'}).validate(wire,{maxNodes:6}).nodes,3);
    rejects(()=>nbt.validate(wire,{maxNodes:6}),'nodeLimit');assert.equal(nbt.validate(wire).nodes,9);
  }
  assert.equal(reader('anonOptionalNbt').validate(Buffer.from([0]),{maxNodes:1}).nodes,1);
});
