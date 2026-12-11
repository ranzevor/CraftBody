import test from 'node:test';
import assert from 'node:assert/strict';
import { createWirePreflight } from '../src/adapters/minecraft/wirePreflight.js';
import { createWireEncoder } from '../src/adapters/minecraft/wireEncoder.js';
import { createPacketBoundary, PacketBoundaryError } from '../src/adapters/minecraft/packetBoundary.js';
import { createSlotParameterValidator } from '../src/adapters/minecraft/slotParameters.js';

/** @returns {Record<string,any>} */
function types() {
  return {
    Slot:['container',[
      {name:'itemCount',type:'varint'},
      {anon:true,type:['switch',{compareTo:'itemCount',fields:{0:'void'},default:['container',[
        {name:'itemId',type:'varint'},{name:'addedComponentCount',type:'varint'},{name:'removedComponentCount',type:'varint'},
        {name:'components',type:['array',{count:'addedComponentCount',type:'SlotComponent'}]},
        {name:'removeComponents',type:['array',{count:'removedComponentCount',type:['container',[{name:'type',type:'SlotComponentType'}]]}]},
      ]]}]},
    ]],
    SlotComponentType:['mapper',{type:'varint',mappings:{0:'custom_data',30:'bundle_contents'}}],
    SlotComponent:['container',[
      {name:'type',type:'SlotComponentType'},
      {name:'data',type:['switch',{compareTo:'type',fields:{
        custom_data:'anonymousNbt',
        bundle_contents:['container',[{name:'contents',type:['array',{countType:'varint',type:'Slot'}]}]],
      }}]},
    ]],
  };
}
/** @param {number} value */
function varint(value) {
  value>>>=0;const result=[];
  do {const part=value&127;value>>>=7;result.push(value?part|128:part);}while(value);
  return Buffer.from(result);
}
/** @param {any[]} fields @param {(body:Buffer)=>any} parse @param {((packet:any)=>Buffer)|undefined} [encode] */
function fixture(fields,parse,encode) {
  const local={...types(),
    packet:['container',[
      {name:'name',type:['mapper',{type:'varint',mappings:{1:'sample'}}]},
      {name:'params',type:['switch',{compareTo:'name',fields:{sample:'payload'}}]},
    ]],
    payload:['container',fields],
  };
  const data={version:{minecraftVersion:'1.21.1',version:767,dataVersion:3955},protocol:{status:{toServer:{types:local}}}};
  let parses=0;let encodes=0;
  const boundary=createPacketBoundary({state:'status',direction:'toServer',data,
    createSerializer:encode?()=>({createPacketBuffer:packet=>{encodes++;return encode(packet);},destroy:()=>{}}):undefined,
    createDeserializer:()=>({parsePacketBuffer:body=>{parses++;return {data:{name:'sample',params:parse(body)},metadata:{size:body.length}};},destroy:()=>{}}),
  });
  return {boundary,get parses(){return parses;},get encodes(){return encodes;}};
}
const itemField={name:'item',type:'Slot'};
const empty={itemCount:0};
const positive={itemCount:1,itemId:1,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]};

test('Slot signed负数量及1至5字节零只消费count，后继signed字段不归零',()=>{
  const port=createWirePreflight({types:types(),root:['container',[itemField,{name:'tail',type:'varint'}]]});
  for(const [count,bytes] of /** @type {[number,Buffer][]} */([[-1,varint(-1)],[-17,varint(-17)],[-2147483648,varint(-2147483648)],...Array.from({length:5},(_,index)=>[0,Buffer.from([...Array(index).fill(128),0])])])) {
    const input=Buffer.concat([bytes,varint(-7)]);const saved=Buffer.from(input);
    const result=port.validate(input);
    assert.deepEqual(result.emptySlots,[{path:['item'],count,offset:0,size:bytes.length}]);
    assert.equal(result.size,input.length);assert.deepEqual(input,saved);
    assert.ok(Object.isFrozen(result.emptySlots));assert.ok(Object.isFrozen(result.emptySlots[0]));assert.ok(Object.isFrozen(result.emptySlots[0].path));
  }
  assert.equal(port.validate(Buffer.from('01000000f9ffffff0f','hex')).emptySlots.length,0);
});

test('仅固定具名Slot取得可空语义，错误形状拒绝且别名与来源改写不漂移',()=>{
  const source=types();source.Alias='Slot';
  const port=createWirePreflight({types:source,root:'Alias'});source.Slot[1]=[];
  assert.equal(port.validate(varint(-1)).emptySlots[0].count,-1);
  assert.throws(()=>createWirePreflight({types:{Slot:['container',[{name:'itemCount',type:'varint'}]]},root:'Slot'}),{code:'invalidSchema'});
  const shadow=types();shadow.Shadow=shadow.Slot;
  const other=createWirePreflight({types:shadow,root:'Shadow'});
  assert.equal(other.validate(Buffer.concat([varint(-1),Buffer.from([1,0,0])])).emptySlots.length,0);
});

test('递归component内空Slot与旁边NBT按原始路径和偏移共同保留',()=>{
  const root=['container',[itemField]];
  const port=createWirePreflight({types:types(),root});
  const input=Buffer.concat([Buffer.from([1,1,1,0,30,2]),varint(-1),Buffer.from([1,1,1,0,0,7,0,0,0,1,128])]);
  const result=port.validate(input);
  assert.deepEqual(result.emptySlots,[{path:['item','components',0,'data','contents',0],count:-1,offset:6,size:5}]);
  assert.deepEqual(result.nbts[0].path,['item','components',0,'data','contents',1,'components',0,'data']);
  assert.deepEqual(result.nbts[0].value,{type:'byteArray',value:[-128]});
});

test('option、匿名合并、holder和equipment的空Slot路径与高位各自保持',()=>{
  const holder=['registryEntryHolder',{baseName:'id',otherwise:{name:'inline',type:'Slot'}}];
  const root=['container',[
    {anon:true,type:['container',[{name:'optional',type:['option','Slot']}]]},
    {name:'holder',type:holder},
    {name:'equipment',type:['topBitSetTerminatedArray',{type:['container',[{name:'slot',type:'i8'},{name:'item',type:'Slot'}]]}]},
  ]];
  const input=Buffer.concat([Buffer.from([1]),varint(-1),Buffer.from([0,0,129]),varint(-17),Buffer.from([2,0])]);
  const before=Buffer.from(input),result=createWirePreflight({types:types(),root}).validate(input);
  assert.deepEqual(result.emptySlots.map(item=>item.path),[['optional'],['holder','inline'],['equipment',0,'item'],['equipment',1,'item']]);
  assert.deepEqual(input,before);
});

test('空Slot深路径物化仍受共享步骤和节点预算限制',()=>{
  /** @type {any} */let root=['array',{countType:'varint',type:'Slot'}];
  for(let index=0;index<64;index++)root=['container',[{name:'next',type:root}]];
  const port=createWirePreflight({types:types(),root}),input=Buffer.concat([varint(128),Buffer.alloc(128)]);
  assert.throws(()=>port.validate(input,{maxNodes:512}),{code:'nodeLimit'});
  assert.throws(()=>port.validate(input,{maxSteps:512}),{code:'stepLimit'});
  const result=port.validate(input);assert.equal(result.emptySlots.length,128);assert.equal(result.emptySlots[0].path.length,65);
});

test('截断溢出六字节和空Slot尾随payload在parser前拒绝，失败后可恢复',()=>{
  const port=fixture([itemField],()=>({item:empty}));
  try {
    for(const bytes of [Buffer.from([128]),Buffer.from([128,128,128,128,16]),Buffer.from([128,128,128,128,128,0]),Buffer.concat([varint(-1),Buffer.from([1,0,0])]),Buffer.from([1])]) {
      assert.throws(()=>port.boundary.decode(Buffer.concat([Buffer.from([1]),bytes])),error=>error instanceof PacketBoundaryError&&error.code==='fieldPreflight');
    }
    assert.equal(port.parses,0);assert.deepEqual(port.boundary.decode(Buffer.from([1,0])).data.params.item,empty);assert.equal(port.parses,1);
  } finally {port.boundary.dispose();}
});

test('candidate私有副本仅修负Slot字节，空Slot整棵替换先于Proxy及getter',()=>{
  let traps=0;
  const proxy=new Proxy({}, {get(){traps++;throw new Error('不应读取候选空物品。');},ownKeys(){traps++;throw new Error('不应枚举候选空物品。');}});
  const params={item:proxy,tail:-7};
  const source=Buffer.concat([Buffer.from([1]),varint(-1),varint(-7)]),saved=Buffer.from(source);
  const port=fixture([itemField,{name:'tail',type:'varint'}],input=>{
    assert.deepEqual(input,Buffer.concat([Buffer.from([1,128,128,128,128,0]),varint(-7)]));input.fill(0);return params;
  });
  try {
    const result=port.boundary.decode(source);
    assert.deepEqual(result.data.params,{item:empty,tail:-7});assert.equal(result.metadata.size,source.length);assert.deepEqual(source,saved);assert.equal(params.item,proxy);
  } finally {port.boundary.dispose();}
  const accessor={};Object.defineProperty(accessor,'item',{get(){traps++;throw new Error('不应读取根getter。');}});
  const next=fixture([itemField],()=>accessor);
  try {assert.deepEqual(next.boundary.decode(Buffer.from([1,0])).data.params.item,empty);}finally{next.boundary.dispose();}
  assert.equal(traps,0);
});

test('空Slot替换缺根或数组项拒绝，非物品兄弟getter仍拒绝',()=>{
  const rows={name:'rows',type:['array',{countType:'varint',type:'Slot'}]};
  for(const params of [{},{rows:[]},{rows:null},{rows:'bad'}]) {
    const fields=Object.hasOwn(params,'rows')?[rows]:[itemField];
    const body=Object.hasOwn(params,'rows')?Buffer.from([1,1,0]):Buffer.from([1,0]);
    const port=fixture(fields,()=>params);
    try {assert.throws(()=>port.boundary.decode(body),error=>error instanceof PacketBoundaryError&&['invalidSlotPath','invalidValue'].includes(error.code));}finally{port.boundary.dispose();}
  }
  const params={item:empty};Object.defineProperty(params,'extra',{get(){throw new Error('不得执行额外getter。');}});
  const port=fixture([itemField],()=>params);
  try {assert.throws(()=>port.boundary.decode(Buffer.from([1,0])),{code:'invalidValue'});}finally{port.boundary.dispose();}
});

test('自有Slot writer规范空只写00，拒绝负数量与空payload，保留正AIR载荷消费',()=>{
  const encoder=createWireEncoder({types:types(),root:'Slot'});
  try {
    assert.deepEqual(encoder.encode(empty),Buffer.from([0]));
    for(const item of [{itemCount:-1},{itemCount:0,itemId:0},{itemCount:0,components:[]},{itemCount:undefined}])assert.throws(()=>encoder.encode(item));
    assert.deepEqual(encoder.encode({...positive,itemId:0}),Buffer.from([1,0,0,0]));
    assert.deepEqual(encoder.encode(positive),Buffer.from([1,1,0,0]));
  }finally{encoder.dispose();}
});

test('注入serializer前检查空物品请求，产物空与非空变化及非最短空各自拒绝',()=>{
  const port=fixture([itemField],()=>({item:empty}),()=>Buffer.from([1,0]));
  try {
    for(const item of [{itemCount:-1},{itemCount:0,itemId:0},{itemCount:0,components:[]}])assert.throws(()=>port.boundary.encode({name:'sample',params:{item}}),{code:'encodeFailed'});
    assert.equal(port.encodes,0);
    assert.throws(()=>port.boundary.encode({name:'sample',params:{item:positive}}),{code:'slotMismatch'});assert.equal(port.encodes,1);
    assert.deepEqual(port.boundary.encode({name:'sample',params:{item:empty}}),Buffer.from([1,0]));
  }finally{port.boundary.dispose();}
  for(const encoded of [Buffer.from([1,1,1,0,0]),Buffer.from([1,128,0]),Buffer.concat([Buffer.from([1]),varint(-1)])]) {
    const mismatch=fixture([itemField],()=>({item:empty}),()=>encoded);
    try {assert.throws(()=>mismatch.boundary.encode({name:'sample',params:{item:empty}}),{code:'slotMismatch'});}finally{mismatch.boundary.dispose();}
  }
});

test('Slot参数遍历只检查实际可达物品，数值mapper及递归预算仍正确',()=>{
  const root=['container',[
    {name:'kind',type:['mapper',{type:'varint',mappings:{0:'unrelated',1:'item'}}]},
    {name:'value',type:['switch',{compareTo:'kind',fields:{unrelated:'varlong',item:'Slot'}}]},
  ]];
  const validator=createSlotParameterValidator({types:types(),root});
  assert.deepEqual(validator.validate({kind:0,value:123}),[]);
  assert.deepEqual(validator.validate({kind:1,value:empty}),[['value']]);
  const cyclic=createSlotParameterValidator({types:{a:'b',b:'a'},root:'a'});
  assert.throws(()=>cyclic.validate({}),{code:'stepLimit'});
});

test('重复或相互包含的权威路径拒绝，空Slot不从候选残留payload拼接',()=>{
  const duplicate=fixture([
    {anon:true,type:['container',[itemField]]},
    {anon:true,type:['container',[itemField]]},
  ],()=>({item:{itemCount:99,itemId:1,components:[{type:'custom_data',data:null}]}}));
  try {assert.throws(()=>duplicate.boundary.decode(Buffer.from([1,0,0])),{code:'invalidSlotPath'});}finally{duplicate.boundary.dispose();}
  const overlap=fixture([
    {anon:true,type:['container',[{name:'item',type:'anonymousNbt'}]]},
    {anon:true,type:['container',[itemField]]},
  ],()=>({item:null}));
  try {assert.throws(()=>overlap.boundary.decode(Buffer.from([1,1,7,0])),{code:'invalidSlotPath'});}finally{overlap.boundary.dispose();}
  const stale=fixture([itemField],()=>({item:{itemCount:-1,itemId:1,components:[{type:'custom_data',data:null}]}}));
  try {
    const first=stale.boundary.decode(Buffer.from([1,0])).data.params;
    assert.deepEqual(first.item,empty);first.item.itemCount=9;
    assert.deepEqual(stale.boundary.decode(Buffer.from([1,0])).data.params.item,empty);
  }finally{stale.boundary.dispose();}
});

test('serializer回调后只核验私有请求快照，caller Proxy/getter及原请求改写不参与收尾',()=>{
  let traps=0;
  /** @type {{name:string,params:Record<string,any>}} */const packet={name:'sample',params:{item:empty,value:7n}};
  const proxy=new Proxy({}, {get(){traps++;throw new Error('不得读取caller后置代理。');},ownKeys(){traps++;throw new Error('不得枚举caller后置代理。');}});
  const port=fixture([itemField,{name:'value',type:'varlong'}],()=>({item:empty,value:7n}),encoded=>{
    assert.deepEqual(encoded.params,{item:empty,value:7n});
    packet.params.item=proxy;Object.defineProperty(packet.params,'value',{get(){traps++;port.boundary.dispose();return 7n;},configurable:true});
    encoded.params.item.itemCount=8;encoded.params.value=9n;
    return Buffer.from([1,0,7]);
  });
  try {assert.deepEqual(port.boundary.encode(packet),Buffer.from([1,0,7]));assert.equal(port.boundary.inspect().disposed,false);assert.equal(traps,0);}finally{port.boundary.dispose();}
  /** @type {ReturnType<typeof fixture>|null} */let closing=null;
  closing=fixture([itemField],()=>({item:empty}),()=>{closing?.boundary.dispose();return Buffer.from([1,0]);});
  try {assert.throws(()=>closing?.boundary.encode({name:'sample',params:{item:empty}}),{code:'disposed'});}finally{closing.boundary.dispose();}
});

test('兄弟容器的数值mapper与bitflags为Slot selector保留规范值，不绕过负请求',()=>{
  const root=['container',[
    {name:'meta',type:['container',[
      {name:'kind',type:['mapper',{type:'varint',mappings:{0:'unrelated',1:'item'}}]},
      {name:'flags',type:['bitflags',{type:'u8',flags:['enabled']}]},
    ]]},
    {name:'value',type:['switch',{compareTo:'meta/kind',fields:{unrelated:'varlong',item:['switch',{compareTo:'meta/flags/enabled',fields:{true:'Slot'}}]}}]},
  ]];
  const validator=createSlotParameterValidator({types:types(),root}),encoder=createWireEncoder({types:types(),root}),reader=createWirePreflight({types:types(),root});
  try {
    const params={meta:{kind:1,flags:{_value:1}},value:empty};
    assert.deepEqual(validator.validate(params),[['value']]);
    assert.deepEqual(encoder.encode(params),Buffer.from([1,1,0]));
    assert.deepEqual(reader.validate(encoder.encode(params)).emptySlots[0].path,['value']);
    assert.throws(()=>validator.validate({...params,value:{itemCount:-1}}),{code:'invalidInteger'});
    assert.deepEqual(validator.validate({meta:{kind:0,flags:{_value:0}},value:7}),[]);
  }finally{encoder.dispose();}
});
