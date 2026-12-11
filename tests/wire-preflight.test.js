import test from 'node:test';
import assert from 'node:assert/strict';
import { createWirePreflight } from '../src/adapters/minecraft/wirePreflight.js';
import { WireReadError } from '../src/adapters/minecraft/wireCursor.js';

/** @param {number} value */
function varint(value) {
  value >>>= 0;
  const bytes=[];
  do {const byte=value&127;value>>>=7;bytes.push(value?byte|128:byte);}while(value);
  return Buffer.from(bytes);
}
/** @param {any} root @param {Record<string,any>} [types] */
function preflight(root,types={}) {return createWirePreflight({types,root});}
/** @param {()=>unknown} run @param {string} code */
function rejected(run,code) {assert.throws(run,error=>error instanceof WireReadError&&error.code===code);}

test('独立描述符快照拒绝未知类型和错误形状，后续来源改写不改变校验',()=>{
  for(const root of ['unsupported','u32',['unknown',{}],undefined,['option',undefined],['array',{countType:'varint'}],['container',[{name:'missing'}]],['buffer',{}],['array',{type:'u8',countType:'i32'}],['bitfield',[{name:'x',size:7,signed:false}]]]) rejected(()=>preflight(root),'invalidSchema');
  const types={sample:['container',[{name:'value',type:'i64'}]]};const port=preflight('sample',types);
  types.sample[1]=[];
  assert.equal(port.validate(Buffer.alloc(8)).size,8);
  rejected(()=>port.validate(Buffer.alloc(0)),'truncated');
});

test('固定宽度、浮点位模式和 signed VarInt/VarLong 各自保持准确边界',()=>{
  for(const [type,size] of /** @type {[string,number][]} */([['i8',1],['u8',1],['i16',2],['u16',2],['i32',4],['i64',8],['f32',4],['f64',8],['UUID',16]])) {
    const port=preflight(type);assert.equal(port.validate(Buffer.alloc(size,255)).size,size);
    rejected(()=>port.validate(Buffer.alloc(size-1)),'truncated');
    rejected(()=>port.validate(Buffer.alloc(size+1)),'trailingBytes');
  }
  assert.equal(preflight('varint').validate(varint(-1)).size,5);
  assert.equal(preflight('varint').validate(Buffer.from([128,0])).size,2);
  assert.equal(preflight('varlong').validate(Buffer.from([255,255,255,255,255,255,255,255,255,1])).size,10);
  rejected(()=>preflight('varint').validate(Buffer.from([255,255,255,255,255,16])),'invalidVarInt');
  rejected(()=>preflight('varlong').validate(Buffer.from([255,255,255,255,255,255,255,255,255,2])),'invalidVarLong');
});

test('布尔与 option 保留官方非零为真读取，后续字段仍须完整消费',()=>{
  const port=preflight(['option','u16']);
  assert.equal(port.validate(Buffer.from([0])).size,1);assert.equal(port.validate(Buffer.from([1,0,1])).size,3);
  assert.equal(port.validate(Buffer.from([2,0,1])).size,3);rejected(()=>port.validate(Buffer.from([2])),'truncated');rejected(()=>port.validate(Buffer.from([1,0])),'truncated');
  assert.equal(preflight('bool').validate(Buffer.from([255])).size,1);
});

test('普通数组拒绝负计数、截断及过量节点，零宽元素不能绕过预算',()=>{
  const bytes=preflight(['array',{countType:'varint',type:'u16'}]);
  assert.equal(bytes.validate(Buffer.from([2,0,3,0,4])).size,5);
  rejected(()=>bytes.validate(varint(-1)),'invalidCount');rejected(()=>bytes.validate(Buffer.from([2,0,3])),'truncated');
  const zero=preflight(['array',{countType:'varint',type:'void'}]);
  assert.equal(zero.validate(Buffer.from([3]),{maxNodes:4}).nodes,4);
  rejected(()=>zero.validate(Buffer.from([4]),{maxNodes:4}),'nodeLimit');
  rejected(()=>zero.validate(varint(262145)),'invalidCount');
  rejected(()=>zero.validate(Buffer.from([1]),{maxSteps:0}),'stepLimit');
});

test('buffer 与 pstring 的字节长度独立于元素节点数，opaque载荷全部消费',()=>{
  const payload=Buffer.alloc(262145,97);const body=Buffer.concat([varint(payload.length),payload]);
  for(const kind of ['buffer','pstring']) {
    const port=preflight([kind,{countType:'varint'}]);assert.equal(port.validate(body).size,body.length);
    rejected(()=>port.validate(varint(-1)),'invalidLength');rejected(()=>port.validate(Buffer.from([2,0])),'invalidLength');
  }
  assert.equal(preflight(['buffer',{count:3}]).validate(Buffer.from([0,1,2])).size,3);
  assert.equal(preflight('restBuffer').validate(payload).size,payload.length);
});

test('仅容器新增作用域，数组/option/switch/别名不影响相对路径',()=>{
  const root=['container',[
    {name:'action',type:['bitflags',{type:'u8',flags:['enabled']}]},
    {name:'rows',type:['array',{countType:'varint',type:'row'}]},
  ]];
  const types={row:['container',[
    {name:'value',type:['option',['switch',{compareTo:'../action/enabled',fields:{true:'u16'}}]]},
  ]]};
  const port=preflight(root,types);
  assert.equal(port.validate(Buffer.from([1,2,1,0,8,0])).size,6);
  assert.equal(port.validate(Buffer.from([0,1,1])).size,3);
  rejected(()=>port.validate(Buffer.from([1,1,1,0])),'truncated');
  rejected(()=>preflight(['switch',{compareTo:'missing',fields:{0:'void'}}]).validate(Buffer.alloc(0)),'missingSelector');
});

test('匿名字段合入父级；匿名内部容器仍有独立父引用',()=>{
  const root=['container',[
    {name:'count',type:'u8'},
    {anon:true,type:['container',[{name:'innerCount',type:['switch',{compareTo:'../count',fields:{2:'u8'},default:'void'}]}]]},
    {name:'data',type:['array',{count:'innerCount',type:'u8'}]},
  ]];
  const port=preflight(root);assert.equal(port.validate(Buffer.from([2,2,7,8])).size,4);
  rejected(()=>port.validate(Buffer.from([2,255])),'truncated');
});

test('映射条件可用，未匹配且无default的分支遵循void，未知bitflags位保留',()=>{
  const root=['container',[
    {name:'kind',type:['mapper',{type:'varint',mappings:{0:'empty',1:'filled'}}]},
    {name:'payload',type:['switch',{compareTo:'kind',fields:{filled:'i64'}}]},
    {name:'flags',type:['bitflags',{type:'u8',flags:['first']}]},
    {name:'check',type:['switch',{compareTo:'flags/_value',fields:{128:'u8'},default:'void'}]},
  ]];
  const port=preflight(root);assert.equal(port.validate(Buffer.from([0,128,9])).size,3);
  assert.equal(port.validate(Buffer.from([99,0])).size,2);
  assert.equal(port.validate(Buffer.concat([Buffer.from([1]),Buffer.alloc(8),Buffer.from([0])])).size,10);
});

test('位字段按MSB顺序、有符号值和64位原始宽度读取',()=>{
  const root=['container',[
    {name:'position',type:['bitfield',[{name:'x',size:26,signed:true},{name:'z',size:26,signed:true},{name:'y',size:12,signed:true}]]},
    {name:'payload',type:['switch',{compareTo:'position/y',fields:{'-1':'u8'}}]},
  ]];
  const port=preflight(root);const body=Buffer.alloc(9,255);assert.equal(port.validate(body).size,9);
  rejected(()=>port.validate(body.subarray(0,8)),'truncated');
});

test('惰性递归与显式执行栈不引入固定对象深度，循环别名受步骤预算控制',()=>{
  const types={node:['container',[{name:'value',type:'u8'},{name:'next',type:['option','node']}]]};
  const body=Buffer.alloc(2048);for(let i=0;i<1024;i++)body[2*i+1]=i<1023?1:0;
  assert.equal(preflight('node',types).validate(body).size,2048);
  const cycle=preflight('first',{first:'second',second:'first'});
  rejected(()=>cycle.validate(Buffer.alloc(0),{maxSteps:10}),'stepLimit');
});

test('holder与holderSet区分内联、引用和空集合，负头计数在读取载荷前拒绝',()=>{
  const holder=preflight(['registryEntryHolder',{baseName:'id',otherwise:{name:'data',type:'u16'}}]);
  assert.equal(holder.validate(Buffer.from([0,0,1])).size,3);assert.equal(holder.validate(Buffer.from([1])).size,1);
  rejected(()=>holder.validate(varint(-1)),'invalidHolder');
  const set=preflight(['registryEntryHolderSet',{base:{name:'name',type:['pstring',{countType:'varint'}]},otherwise:{name:'ids',type:'varint'}}]);
  for(const body of [[0,1,97],[1],[3,4,5]])assert.equal(set.validate(Buffer.from(body)).size,body.length);
  rejected(()=>set.validate(varint(-1)),'invalidHolder');rejected(()=>set.validate(Buffer.from([3,1])),'truncated');
});

test('metadata与equipment按标记有界循环且不修改输入，高位装备槽只在读取值上遮罩',()=>{
  const equipment=preflight(['topBitSetTerminatedArray',{type:['container',[{name:'slot',type:'i8'},{name:'value',type:['switch',{compareTo:'slot',fields:{1:'u16',2:'u8'}}]}]]}]);
  const body=Buffer.from([129,0,3,2,9]);const original=Buffer.from(body);
  assert.equal(equipment.validate(body).size,5);assert.deepEqual(body,original);
  rejected(()=>equipment.validate(Buffer.from([129,0,3])),'truncated');rejected(()=>equipment.validate(Buffer.alloc(0)),'truncated');
  const metadata=preflight(['entityMetadataLoop',{endVal:255,type:['container',[{name:'key',type:'u8'},{name:'value',type:'u8'}]]}]);
  assert.equal(metadata.validate(Buffer.from([0,42,255])).size,3);assert.equal(metadata.validate(Buffer.from([255])).size,1);
  rejected(()=>metadata.validate(Buffer.from([0,42])),'truncated');
  const stopped=preflight(['entityMetadataLoop',{endVal:255,type:'void'}]);rejected(()=>stopped.validate(Buffer.from([0])),'noProgress');
});

test('VarLong 权威64位值按容器、数组和匿名字段路径保留',()=>{
  const value=9007199254740993n;
  const encoded=Buffer.from([129,128,128,128,128,128,128,16]);
  const root=['container',[
    {name:'items',type:['array',{countType:'varint',type:['container',[{anon:true,type:['container',[{name:'value',type:'varlong'}]]}]]}]},
  ]];
  const body=Buffer.concat([Buffer.from([1]),encoded]);
  const result=preflight(root).validate(body);
  assert.deepEqual(result.varLongs,[{path:['items',0,'value'],value,offset:1,size:8}]);
  assert.ok(Object.isFrozen(result.varLongs));assert.ok(Object.isFrozen(result.varLongs[0].path));
  const holder=preflight(['registryEntryHolderSet',{base:{name:'name',type:'u8'},otherwise:{name:'ids',type:'varlong'}}]);
  assert.deepEqual(holder.validate(Buffer.concat([Buffer.from([2]),encoded])).varLongs[0].path,['ids',0]);
});

test('VarLong 投影路径的物化计入共享预算，深层多值不能二次方扩张',()=>{
  /** @type {any} */let root=['array',{countType:'varint',type:'varlong'}];
  for(let index=0;index<64;index++)root=['container',[{name:'next',type:root}]];
  const port=preflight(root);const body=Buffer.concat([varint(128),Buffer.alloc(128)]);
  rejected(()=>port.validate(body,{maxNodes:512}),'nodeLimit');
  rejected(()=>port.validate(body,{maxSteps:512}),'stepLimit');
  const result=port.validate(body);
  assert.equal(result.varLongs.length,128);assert.equal(result.varLongs[0].path.length,65);
  assert.ok(result.nodes>=64+1+128+128*65);
});

test('字符串仅接受固定版本VarInt长度描述符，不编译fixed或path形式', () => {
  for (const args of [{ count: 3 }, { count: 'count' }, { countType: 'u8' }, { countType: 'varint', count: 3 }]) rejected(() => preflight(['pstring', args]), 'invalidSchema');
  assert.equal(preflight(['pstring', { countType: 'varint' }]).validate(Buffer.from('03616263', 'hex')).size, 4);
});