import test from 'node:test';
import assert from 'node:assert/strict';
import { createPacketBoundary, readPacketId, packetBoundaryLimits, PacketBoundaryError } from '../src/adapters/minecraft/packetBoundary.js';

/** @returns {Buffer} */
function pingBody() { return Buffer.concat([Buffer.from([1]),Buffer.alloc(8)]); }

/** @returns {any} */
function publicData() {
  return {version:{minecraftVersion:'1.21.1',version:767,dataVersion:3955},protocol:{status:{toServer:{types:{
    packet:['container',[{name:'name',type:['mapper',{type:'varint',mappings:{'0x00':'ping_start','0x01':'ping','0x02':'empty'}}]},{name:'params',type:['switch',{compareTo:'name',fields:{ping_start:'packet_ping_start',ping:'packet_ping',empty:'void'}}]}]],
    packet_ping_start:['container',[]],packet_ping:['container',[{name:'time',type:'i64'}]],
  }}}}};
}
/** @param {{parse?:(body:Buffer)=>any,encode?:(packet:any)=>Buffer,serializerDestroy?:()=>unknown,deserializerDestroy?:()=>unknown,data?:any}} [options] */
function fixture(options={}) {
  const data=options.data??publicData();
  /** @type {any[]} */const calls=[];
  let parses=0;
  let encodes=0;
  let destroyed=0;
  const boundary=createPacketBoundary({data,state:'status',direction:'toServer',
    createSerializer:settings=>{calls.push(settings);return {createPacketBuffer:packet=>{encodes++;return options.encode?options.encode(packet):packet.name==='ping'?pingBody():Buffer.from([packet.name==='empty'?2:0]);},destroy:()=>{destroyed++;return options.serializerDestroy?.();}};},
    createDeserializer:settings=>{calls.push(settings);return {parsePacketBuffer:body=>{parses++;return options.parse?options.parse(body):{data:{name:body[0]===1?'ping':body[0]===2?'empty':'ping_start',params:body[0]===2?undefined:{}},metadata:{size:body.length}};},destroy:()=>{destroyed++;return options.deserializerDestroy?.();}};},
  });
  return {boundary,data,calls,get parses(){return parses;},get encodes(){return encodes;},get destroyed(){return destroyed;}};
}
/** @param {{data?:any,parse?:(body:Buffer)=>any,deserializerDestroy?:()=>unknown}} [options] */
function defaultFixture(options={}) {
  const data=options.data??publicData();
  /** @type {any[]} */const calls=[];
  let parses=0;
  let destroyed=0;
  const boundary=createPacketBoundary({data,state:'status',direction:'toServer',createDeserializer:settings=>{
    calls.push(settings);
    return {parsePacketBuffer:body=>{
      parses++;
      return options.parse?options.parse(body):{data:{name:body[0]===1?'ping':body[0]===2?'empty':'ping_start',params:body[0]===1?{time:body.readBigInt64BE(1)}:body[0]===2?undefined:{}},metadata:{size:body.length}};
    },destroy:()=>{destroyed++;return options.deserializerDestroy?.();}};
  }});
  return {boundary,data,calls,get parses(){return parses;},get destroyed(){return destroyed;}};
}
/** @param {()=>unknown} run @param {string} code */
function rejected(run,code) {assert.throws(run,error=>error instanceof PacketBoundaryError&&error.code===code);}

test('包编号在任何解码调用前独立核验类型、完整性、长度、溢出和非负范围',()=>{
  for(const [body,value,size] of /** @type {[number[],number,number][]} */([
    [[0],0,1],[[0x80,0],0,2],[[0xfe,1],254,2],[[0xff,0xff,0xff,0xff,7],2147483647,5],
  ]))assert.deepEqual(readPacketId(Buffer.from(body)),{value,size});
  for(const body of [[0x80],[0x80,0x80],[0x80,0x80,0x80],[0x80,0x80,0x80,0x80]])rejected(()=>readPacketId(Buffer.from(body)),'truncatedPacketId');
  for(const body of [[0x80,0x80,0x80,0x80,0x10],[0xff,0xff,0xff,0xff,0x0f],[0x80,0x80,0x80,0x80,0x80,0]])rejected(()=>readPacketId(Buffer.from(body)),'invalidPacketId');
  const value=fixture();
  for(const body of [Buffer.alloc(0),Buffer.alloc(packetBoundaryLimits.maxBodyBytes+1),/** @type {any} */('1'),/** @type {any} */(new Uint8Array([1]))])rejected(()=>value.boundary.decode(body),'invalidBody');
  rejected(()=>value.boundary.decode(Buffer.from([0x80])),'truncatedPacketId');
  assert.equal(value.parses,0);value.boundary.dispose();
});

test('固定版本、状态及方向工厂参数准确，名称和编号双向核验',()=>{
  const value=fixture();
  assert.deepEqual(value.calls,[{version:'1.21.1',state:'status',isServer:false},{version:'1.21.1',state:'status',isServer:true,noErrorLogging:true}]);
  assert.equal(value.boundary.inspect().packetCount,3);
  assert.deepEqual(value.boundary.encode({name:'ping',params:{}}),pingBody());
  assert.equal(value.boundary.decode(pingBody()).packetId,1);
  rejected(()=>value.boundary.encode({name:'server_info',params:{}}),'unknownPacketName');
  rejected(()=>value.boundary.decode(Buffer.from([3])),'unknownPacketId');
  assert.equal(value.encodes,1);assert.equal(value.parses,1);
  const mismatch=fixture({parse:body=>({data:{name:'ping_start',params:{}},metadata:{size:body.length}})});
  rejected(()=>mismatch.boundary.decode(pingBody()),'packetNameMismatch');
  const changedName=fixture({encode:packet=>{packet.name='ping';return pingBody();}});rejected(()=>changedName.boundary.encode({name:'ping_start',params:{}}),'packetIdMismatch');changedName.boundary.dispose();
  const encodeMismatch=fixture({encode:()=>Buffer.from([0])});
  rejected(()=>encodeMismatch.boundary.encode({name:'ping',params:{}}),'packetIdMismatch');
  for(const wrong of [()=>({ ...publicData(),version:{minecraftVersion:'1.21.2',version:767,dataVersion:3955}}),()=>({ ...publicData(),version:{minecraftVersion:'1.21.1',version:768,dataVersion:3955}})])rejected(()=>fixture({data:wrong()}),'versionMismatch');
  value.boundary.dispose();mismatch.boundary.dispose();encodeMismatch.boundary.dispose();
});

test('包表复制为实例快照，不修改原表或随调用者后续改写而漂移',()=>{
  const value=fixture();const before=JSON.stringify(value.data);
  value.boundary.decode(pingBody());assert.equal(JSON.stringify(value.data),before);
  value.data.protocol.status.toServer.types.packet[1][0].type[1].mappings['0x01']='changed';
  assert.equal(value.boundary.decode(pingBody()).data.name,'ping');
  rejected(()=>value.boundary.encode({name:'changed',params:{}}),'unknownPacketName');
  const duplicate=publicData();duplicate.protocol.status.toServer.types.packet[1][0].type[1].mappings['0x01']='ping_start';
  rejected(()=>fixture({data:duplicate}),'invalidCatalog');
  value.boundary.dispose();
});

test('解码消费长度须等于包体，void 只在明确分支归一化为空参数',()=>{
  for(const size of [0,2,NaN,1.1,undefined]) {
    const value=fixture({parse:()=>({data:{name:'ping',params:{}},metadata:{size}})});
    rejected(()=>value.boundary.decode(pingBody()),'incompleteConsumption');value.boundary.dispose();
  }
  const missing=fixture({parse:()=>({data:{name:'ping',params:undefined},metadata:{size:9}})});
  rejected(()=>missing.boundary.decode(pingBody()),'invalidParameters');missing.boundary.dispose();
  const empty=fixture();assert.deepEqual(empty.boundary.decode(Buffer.from([2])).data,{name:'empty',params:{}});
  assert.deepEqual(empty.boundary.encode({name:'empty',params:{}}),Buffer.from([2]));
  rejected(()=>empty.boundary.encode({name:'empty',params:{unexpected:true}}),'invalidParameters');empty.boundary.dispose();
});

class SignedBigInt extends Array {}
test('嵌套 signed i64 无损转换；普通双元素数组与二进制分别保留',()=>{
  const pair=new SignedBigInt(2097152,1);
  const bytes=Buffer.from([10,20]);const source={inner:[{time:pair}],ordinary:[1,2],bytes};
  const value=fixture({parse:()=>({data:{name:'ping',params:source},metadata:{size:9}})});
  const packet=value.boundary.decode(pingBody());
  assert.equal(packet.data.params.inner[0].time,9007199254740993n);assert.deepEqual(packet.data.params.ordinary,[1,2]);
  assert.deepEqual(packet.data.params.bytes,bytes);packet.data.params.bytes[0]=99;assert.equal(bytes[0],10);
  pair[0]=0;assert.equal(packet.data.params.inner[0].time,9007199254740993n);
  const invalid=fixture({parse:()=>({data:{name:'ping',params:{time:new SignedBigInt(1,2,3)}},metadata:{size:9}})});
  rejected(()=>invalid.boundary.decode(pingBody()),'invalidI64');
  value.boundary.dispose();invalid.boundary.dispose();
});

test('参数在公开编码前复制并拒绝循环、存取器和超预算内容',()=>{
  const value=fixture({encode:packet=>{packet.params.inner.value=99;return pingBody();}});
  const packet={name:'ping',params:{inner:{value:1}}};value.boundary.encode(packet);assert.equal(packet.params.inner.value,1);
  const sparse=new Array(4);sparse[0]=5;rejected(()=>value.boundary.encode({name:'ping',params:{sparse}}),'invalidValue');
  const incomingSparse=fixture({parse:()=>({data:{name:'ping',params:{sparse}},metadata:{size:9}})});rejected(()=>incomingSparse.boundary.decode(pingBody()),'invalidValue');incomingSparse.boundary.dispose();
  const accessor={};Object.defineProperty(accessor,'value',{get(){throw new Error('不应读取存取器。');},enumerable:true});
  rejected(()=>value.boundary.encode({name:'ping',params:accessor}),'invalidValue');
  const outer=/** @type {any} */({params:{}});Object.defineProperty(outer,'name',{get(){throw new Error('不应读取包名存取器。');},enumerable:true});rejected(()=>value.boundary.encode(outer),'invalidValue');
  rejected(()=>value.boundary.encode({name:'ping',params:{sparse:new Array(packetBoundaryLimits.maxValueNodes+1)}}),'valueLimit');
  const cycle=/** @type {any} */({});cycle.self=cycle;rejected(()=>value.boundary.encode({name:'ping',params:cycle}),'invalidValue');
  rejected(()=>value.boundary.encode({name:'ping',params:{bytes:Buffer.alloc(packetBoundaryLimits.maxBodyBytes+1)}}),'valueLimit');
  const budget=fixture();assert.deepEqual(budget.boundary.encode({name:'ping',params:{bytes:Buffer.alloc(packetBoundaryLimits.maxBodyBytes)}}),pingBody());budget.boundary.dispose();
  value.boundary.dispose();
});

test('关闭先阻断重入，编解码迟到结果不发布，失败销毁只报告一次',()=>{
  /** @type {ReturnType<typeof fixture>|null} */let reentrant=null;
  reentrant=fixture({parse:body=>{reentrant?.boundary.dispose();return {data:{name:'ping',params:{}},metadata:{size:body.length}};}});
  rejected(()=>reentrant?.boundary.decode(pingBody()),'disposed');assert.equal(reentrant.destroyed,2);
  rejected(()=>reentrant?.boundary.encode({name:'ping',params:{}}),'disposed');reentrant.boundary.dispose();assert.equal(reentrant.destroyed,2);
  const failed=fixture({serializerDestroy:()=>{throw new Error('fixture');}});
  assert.deepEqual(failed.boundary.dispose(),{disposed:true,requestsComplete:true,failedPorts:['serializer']});
  assert.strictEqual(failed.boundary.dispose(),failed.boundary.dispose());assert.equal(failed.destroyed,2);
  let destroyed=0;
  assert.throws(()=>createPacketBoundary({state:'status',direction:'toServer',data:publicData(),createSerializer:()=>({createPacketBuffer:()=>Buffer.from([0]),destroy:()=>{destroyed++;}}),createDeserializer:()=>{throw new Error('fixture');}}),error=>error instanceof PacketBoundaryError&&error.code==='codecConstruction');
  assert.equal(destroyed,1);
  assert.throws(()=>createPacketBoundary({state:'status',direction:'toServer',data:publicData(),createSerializer:()=>({createPacketBuffer:()=>Buffer.from([0]),destroy:()=>{throw new Error('销毁失败夹具。');}}),createDeserializer:()=>{throw new Error('构造失败夹具。');}}),error=>error instanceof PacketBoundaryError&&error.code==='codecConstruction'&&error.cleanup?.requestsComplete===true&&error.cleanup.failedPorts[0]==='serializer');
});

test('参数复制使用显式栈，合法较深结构不因固定深度或入口差异丢失',()=>{
  const source={leaf:9007199254740993n};let nested=/** @type {any} */(source);
  for(let index=0;index<1024;index++)nested={next:nested};
  const data={nested};
  const value=fixture({parse:()=>({data:{name:'ping',params:data},metadata:{size:9}}),encode:packet=>{let node=packet.params.nested;for(let index=0;index<1024;index++)node=node.next;assert.equal(node.leaf,source.leaf);return pingBody();}});
  const decoded=value.boundary.decode(pingBody());assert.deepEqual(value.boundary.encode(decoded.data),pingBody());
  let copied=decoded.data.params.nested;for(let index=0;index<1024;index++)copied=copied.next;
  copied.leaf=0n;assert.equal(source.leaf,9007199254740993n);value.boundary.dispose();
});

test('字段预检先于候选解析器，坏编码产物与截断输入均不发布',()=>{
  const value=fixture();
  for(const body of [Buffer.from([1]),pingBody().subarray(0,8),Buffer.concat([pingBody(),Buffer.from([0])])])rejected(()=>value.boundary.decode(body),'fieldPreflight');
  assert.equal(value.parses,0);
  assert.equal(value.boundary.decode(pingBody()).metadata.size,9);assert.equal(value.parses,1);
  value.data.protocol.status.toServer.types.packet_ping[1]=[];
  rejected(()=>value.boundary.decode(Buffer.from([1])),'fieldPreflight');assert.equal(value.parses,1);
  assert.equal(value.boundary.decode(pingBody()).metadata.size,9);assert.equal(value.parses,2);
  const bad=fixture({encode:()=>Buffer.from([1])});rejected(()=>bad.boundary.encode({name:'ping',params:{}}),'fieldPreflight');assert.equal(bad.encodes,1);
  const unsupported=publicData();unsupported.protocol.status.toServer.types.packet_ping[1][0].type='unsupported';
  rejected(()=>fixture({data:unsupported}),'invalidCatalog');
  value.boundary.dispose();bad.boundary.dispose();
});

test('候选VarLong截断由独立读取纠正，缺字段与错误编码明确拒绝',()=>{
  const data=publicData();
  data.protocol.status.toServer.types.packet_ping=['container',[
    {name:'rows',type:['array',{countType:'varint',type:['container',[{name:'value',type:'varlong'}]]}]},
  ]];
  const body=Buffer.from([1,1,129,128,128,128,128,128,128,16]);
  const source={rows:[{value:2097153}]};
  const value=fixture({data,parse:input=>({data:{name:'ping',params:source},metadata:{size:input.length}}),encode:()=>Buffer.from(body)});
  assert.equal(value.boundary.decode(body).data.params.rows[0].value,9007199254740993n);assert.equal(source.rows[0].value,2097153);
  assert.deepEqual(value.boundary.encode({name:'ping',params:{rows:[{value:9007199254740993n}]}}),body);
  rejected(()=>value.boundary.encode({name:'ping',params:{rows:[{value:2097153}]}}),'varLongMismatch');
  const missing=fixture({data,parse:input=>({data:{name:'ping',params:{rows:[{}]}},metadata:{size:input.length}})});
  rejected(()=>missing.boundary.decode(body),'invalidVarLong');
  value.boundary.dispose();missing.boundary.dispose();
});

test('默认出站只需解码工厂，i64、空容器和void具有独立固定字节',()=>{
  const value=defaultFixture();
  assert.deepEqual(value.calls,[{version:'1.21.1',state:'status',isServer:true,noErrorLogging:true}]);
  const packet={name:'ping',params:{time:9007199254740993n}};
  const body=value.boundary.encode(packet);
  assert.deepEqual(body,Buffer.from('010020000000000001','hex'));
  assert.deepEqual(value.boundary.encode({name:'ping',params:{time:-(1n<<63n)}}),Buffer.from('018000000000000000','hex'));
  assert.deepEqual(value.boundary.encode({name:'ping_start',params:{}}),Buffer.from([0]));
  assert.deepEqual(value.boundary.encode({name:'empty',params:{}}),Buffer.from([2]));
  assert.equal(value.parses,0);
  assert.deepEqual(value.boundary.decode(body).data,packet);
  const second=value.boundary.encode(packet);body.fill(0);
  assert.deepEqual(second,Buffer.from('010020000000000001','hex'));
  assert.equal(packet.params.time,9007199254740993n);
  value.boundary.dispose();
});

test('默认编码与预检均持有包表快照，后续改写不改变编号或字段宽度',()=>{
  const value=defaultFixture();
  value.data.protocol.status.toServer.types.packet[1][0].type[1].mappings['0x01']='changed';
  value.data.protocol.status.toServer.types.packet_ping[1][0].type='i8';
  assert.deepEqual(value.boundary.encode({name:'ping',params:{time:7n}}),Buffer.from('010000000000000007','hex'));
  assert.equal(value.boundary.decode(Buffer.from('010000000000000007','hex')).data.params.time,7n);
  rejected(()=>value.boundary.encode({name:'changed',params:{time:7}}),'unknownPacketName');
  value.boundary.dispose();
});

test('默认VarLong保持完整signed64且继续通过独立一致性校验',()=>{
  const data=publicData();
  data.protocol.status.toServer.types.packet_ping=['container',[{name:'rows',type:['array',{countType:'varint',type:['container',[{name:'value',type:'varlong'}]]}]}]];
  const value=defaultFixture({data});
  const body=value.boundary.encode({name:'ping',params:{rows:[{value:9007199254740993n}]}});
  assert.deepEqual(body,Buffer.from('01018180808080808010','hex'));
  rejected(()=>value.boundary.encode({name:'ping',params:{rows:[{value:9007199254740993}]}}),'encodeFailed');
  assert.deepEqual(value.boundary.encode({name:'ping',params:{rows:[{value:-1n}]}}),Buffer.from('0101ffffffffffffffffff01','hex'));
  value.boundary.dispose();
});

test('默认编码失败保持端口可用，构造前拒绝无效版本、范围、工厂与描述符',()=>{
  const value=defaultFixture();
  for(const time of [undefined,0,1n<<63n]) {
    assert.throws(()=>value.boundary.encode({name:'ping',params:{time}}),error=>error instanceof PacketBoundaryError&&error.code==='encodeFailed'&&/** @type {any} */(error.cause)?.code==='invalidI64');
  }
  rejected(()=>value.boundary.encode({name:'empty',params:{unexpected:true}}),'invalidParameters');
  assert.deepEqual(value.boundary.encode({name:'ping',params:{time:0n}}),pingBody());
  assert.equal(value.boundary.inspect().disposed,false);assert.equal(value.parses,0);value.boundary.dispose();
  let calls=0;
  const createDeserializer=()=>{calls++;return {parsePacketBuffer:()=>({}),destroy:()=>{}};};
  for(const version of [{minecraftVersion:'1.21.2',version:767,dataVersion:3955},{minecraftVersion:'1.21.1',version:768,dataVersion:3955},{minecraftVersion:'1.21.1',version:767,dataVersion:3956}]) {
    const data=publicData();data.version=version;
    rejected(()=>createPacketBoundary({state:'status',direction:'toServer',data,createDeserializer}),'versionMismatch');
  }
  for(const field of ['state','direction']) {
    const options=/** @type {any} */({state:'status',direction:'toServer',data:publicData(),createDeserializer});options[field]='unknown';
    rejected(()=>createPacketBoundary(options),'invalidScope');
  }
  for(const createSerializer of [null,0,{}]) rejected(()=>createPacketBoundary({state:'status',direction:'toServer',data:publicData(),createDeserializer,createSerializer:/** @type {any} */(createSerializer)}),'invalidFactory');
  for(const createDeserializer of [null,0,{}])rejected(()=>createPacketBoundary({state:'status',direction:'toServer',data:publicData(),createDeserializer:/** @type {any} */(createDeserializer)}),'invalidFactory');
  for(const type of ['unsupported',['buffer',{count:-1}],['container',[{name:'x',type:'u8'},{name:'x',type:'u8'}]]]) {
    const data=publicData();data.protocol.status.toServer.types.packet_ping[1][0].type=type;
    rejected(()=>createPacketBoundary({state:'status',direction:'toServer',data,createDeserializer}),'invalidCatalog');
  }
  assert.equal(calls,0);
});

test('默认编码器关闭可重复，解码重入关闭与构造失败均不发布结果',()=>{
  const value=defaultFixture();
  assert.deepEqual(value.boundary.dispose(),{disposed:true,requestsComplete:true,failedPorts:[]});
  assert.strictEqual(value.boundary.dispose(),value.boundary.dispose());assert.equal(value.destroyed,1);
  rejected(()=>value.boundary.encode({name:'ping',params:{time:0n}}),'disposed');
  rejected(()=>value.boundary.decode(pingBody()),'disposed');assert.equal(value.parses,0);
  /** @type {ReturnType<typeof defaultFixture>|null} */let reentrant=null;
  reentrant=defaultFixture({parse:body=>{reentrant?.boundary.dispose();return {data:{name:'ping',params:{time:0n}},metadata:{size:body.length}};}});
  rejected(()=>reentrant?.boundary.decode(pingBody()),'disposed');assert.equal(reentrant.destroyed,1);
  assert.throws(()=>createPacketBoundary({state:'status',direction:'toServer',data:publicData(),createDeserializer:()=>{throw new Error('构造失败夹具。');}}),error=>error instanceof PacketBoundaryError&&error.code==='codecConstruction'&&error.cleanup?.requestsComplete===true&&error.cleanup.failedPorts.length===0);
  const failed=defaultFixture({deserializerDestroy:()=>{throw new Error('销毁失败夹具。');}});
  assert.deepEqual(failed.boundary.dispose(),{disposed:true,requestsComplete:true,failedPorts:['deserializer']});
  assert.equal(failed.destroyed,1);
});

test('代理参数及包体在任何trap前拒绝，覆盖Buffer属性不参与长度或复制',()=>{
  let calls=0;
  const traps={getPrototypeOf(){calls++;throw new Error('代理trap不应执行。');},get(){calls++;throw new Error('代理trap不应执行。');},ownKeys(){calls++;throw new Error('代理trap不应执行。');}};
  const value=defaultFixture();
  rejected(()=>value.boundary.encode(new Proxy({name:'ping',params:{time:0n}},traps)),'invalidValue');
  for(const source of [{time:0n},Buffer.from([1,2]),[1,2]]) rejected(()=>value.boundary.encode({name:'ping',params:{nested:new Proxy(source,traps)}}),'invalidValue');
  rejected(()=>value.boundary.decode(new Proxy(pingBody(),traps)),'invalidBody');
  rejected(()=>readPacketId(new Proxy(pingBody(),traps)),'invalidBody');
  const source=Buffer.from([10,20]);
  for(const field of ['length','copy','valueOf']) Object.defineProperty(source,field,{get(){calls++;throw new Error('Buffer覆盖属性不应执行。');}});
  const incoming=fixture({parse:body=>({data:{name:'ping',params:{bytes:source}},metadata:{size:body.length}}),encode:packet=>{
    assert.deepEqual(packet.params.bytes,Buffer.from([10,20]));return pingBody();
  }});
  assert.deepEqual(incoming.boundary.encode({name:'ping',params:{bytes:source}}),pingBody());
  assert.deepEqual(incoming.boundary.decode(pingBody()).data.params.bytes,Buffer.from([10,20]));
  const data=publicData();data.protocol.status.toServer.types.packet_ping[1].push({name:'bytes',type:['buffer',{count:2}]});
  const defaultBytes=defaultFixture({data});
  assert.deepEqual(defaultBytes.boundary.encode({name:'ping',params:{time:0n,bytes:source}}),Buffer.from('0100000000000000000a14','hex'));
  const body=pingBody();
  Object.defineProperty(body,'length',{get(){calls++;throw new Error('包体长度覆盖不应执行。');}});
  Object.defineProperty(body,'valueOf',{get(){calls++;throw new Error('包体valueOf覆盖不应执行。');}});
  assert.deepEqual(readPacketId(body),{value:1,size:1});
  assert.equal(value.boundary.decode(body).data.params.time,0n);
  const output=fixture({encode:()=>body});assert.deepEqual(output.boundary.encode({name:'ping',params:{}}),pingBody());
  const voidProxy=fixture({parse:input=>({data:{name:'empty',params:new Proxy({},traps)},metadata:{size:input.length}})});
  rejected(()=>voidProxy.boundary.decode(Buffer.from([2])),'invalidValue');
  assert.equal(calls,0);
  for(const current of [value,incoming,defaultBytes,output,voidProxy])current.boundary.dispose();
});

test('复制保留非枚举协议字段和NBT名称，符号、非枚举存取器与void附加字段拒绝',()=>{
  const value=defaultFixture();
  const params={};Object.defineProperty(params,'time',{value:7n});
  assert.deepEqual(value.boundary.encode({name:'ping',params}),Buffer.from('010000000000000007','hex'));
  const data=publicData();data.protocol.status.toServer.types.packet_ping=['container',[{name:'nbt',type:'anonymousNbt'}]];
  const compound={};Object.defineProperty(compound,'x',{value:{type:'byte',value:7}});
  const nbt=defaultFixture({data});
  assert.deepEqual(nbt.boundary.encode({name:'ping',params:{nbt:{type:'compound',value:compound}}}),Buffer.from('010a010001780700','hex'));
  const decoded=fixture({parse:body=>({data:{name:'ping',params},metadata:{size:body.length}})});
  assert.equal(decoded.boundary.decode(pingBody()).data.params.time,7n);
  for(const source of [{[Symbol('x')]:1},{nested:{[Symbol('x')]:1}}])rejected(()=>value.boundary.encode({name:'ping',params:source}),'invalidValue');
  const hiddenVoid={};Object.defineProperty(hiddenVoid,'unexpected',{value:true});
  rejected(()=>value.boundary.encode({name:'empty',params:hiddenVoid}),'invalidParameters');
  const incomingVoid=fixture({parse:body=>({data:{name:'empty',params:hiddenVoid},metadata:{size:body.length}})});
  rejected(()=>incomingVoid.boundary.decode(Buffer.from([2])),'invalidParameters');
  let calls=0;const accessor={};Object.defineProperty(accessor,'time',{get(){calls++;return 7n;}});
  rejected(()=>value.boundary.encode({name:'ping',params:accessor}),'invalidValue');
  const incomingAccessor=fixture({parse:body=>({data:{name:'ping',params:accessor},metadata:{size:body.length}})});
  rejected(()=>incomingAccessor.boundary.decode(pingBody()),'invalidValue');assert.equal(calls,0);
  for(const current of [value,nbt,decoded,incomingVoid,incomingAccessor])current.boundary.dispose();
});

test('数组只保留连续原始载荷和安全SignedBigInt适配，原型存取器及额外字段不执行',()=>{
  let calls=0;
  const value=fixture();
  const array=[1,2];Object.defineProperty(array,'0',{value:1,enumerable:false});
  const copied=fixture({encode:packet=>{assert.deepEqual(packet.params.array,[1,2]);return pingBody();}});
  assert.deepEqual(copied.boundary.encode({name:'ping',params:{array}}),pingBody());
  const extra=[1,2];Object.defineProperty(extra,'extra',{value:3});
  const symbolic=Object.assign([1,2],{[Symbol('x')]:3});
  const prototype=Object.create(Array.prototype);Object.defineProperty(prototype,'constructor',{get(){calls++;return SignedBigInt;}});
  const custom=Object.setPrototypeOf([1,2],prototype);
  const proxyPrototype=Object.setPrototypeOf([1,2],new Proxy(Array.prototype,{get(){calls++;throw new Error('原型trap不应执行。');},getOwnPropertyDescriptor(){calls++;throw new Error('原型trap不应执行。');}}));
  const fakeConstructorPrototype=Object.create(Array.prototype);Object.defineProperty(fakeConstructorPrototype,'constructor',{value:new Proxy(SignedBigInt,{get(){calls++;throw new Error('构造器trap不应执行。');},getOwnPropertyDescriptor(){calls++;throw new Error('构造器trap不应执行。');}})});
  const fake=Object.setPrototypeOf([1,2],fakeConstructorPrototype);
  for(const array of [extra,symbolic,custom,proxyPrototype,fake,Object.setPrototypeOf([1,2],null)])rejected(()=>value.boundary.encode({name:'ping',params:{array}}),'invalidValue');
  const parts=new SignedBigInt(2097152,1);Object.defineProperty(parts,'0',{value:2097152,enumerable:false});
  const adapted=defaultFixture();assert.deepEqual(adapted.boundary.encode({name:'ping',params:{time:parts}}),Buffer.from('010020000000000001','hex'));
  const extraParts=Object.assign(new SignedBigInt(0,1),{extra:true});
  rejected(()=>adapted.boundary.encode({name:'ping',params:{time:extraParts}}),'invalidValue');
  assert.equal(calls,0);
  for(const current of [value,copied,adapted])current.boundary.dispose();
});

test('撤销代理编码参数返回受控错误，默认和注入路径均不调用端口或trap',()=>{
  let traps=0;
  const handler={get(){traps++;throw new Error('撤销代理trap不应执行。');},getPrototypeOf(){traps++;throw new Error('撤销代理trap不应执行。');},ownKeys(){traps++;throw new Error('撤销代理trap不应执行。');}};
  const injected=fixture();const own=defaultFixture();
  for(const source of [{time:0n},[],Buffer.from([1])]) {
    const revoked=Proxy.revocable(source,handler);revoked.revoke();
    for(const current of [injected,own]) {
      rejected(()=>current.boundary.encode({name:'ping',params:revoked.proxy}),'invalidValue');
      rejected(()=>current.boundary.encode({name:'ping',params:{nested:revoked.proxy}}),'invalidValue');
    }
  }
  assert.equal(injected.encodes,0);assert.equal(injected.parses,0);assert.equal(own.parses,0);assert.equal(traps,0);
  injected.boundary.dispose();own.boundary.dispose();
});

test('解码产物的撤销代理参数受控拒绝，不调用编码端口或代理trap',()=>{
  let traps=0;
  const handler={get(){traps++;throw new Error('撤销代理trap不应执行。');},getPrototypeOf(){traps++;throw new Error('撤销代理trap不应执行。');},ownKeys(){traps++;throw new Error('撤销代理trap不应执行。');}};
  for(const source of [{time:0n},[],Buffer.from([1])]) {
    const revoked=Proxy.revocable(source,handler);revoked.revoke();
    for(const nested of [false,true]) {
      const params=nested?{nested:revoked.proxy}:revoked.proxy;
      const value=fixture({parse:body=>({data:{name:'ping',params},metadata:{size:body.length}})});
      rejected(()=>value.boundary.decode(pingBody()),'invalidValue');
      assert.equal(value.parses,1);assert.equal(value.encodes,0);value.boundary.dispose();
    }
    const empty=fixture({parse:body=>({data:{name:'empty',params:revoked.proxy},metadata:{size:body.length}})});
    rejected(()=>empty.boundary.decode(Buffer.from([2])),'invalidValue');
    assert.equal(empty.parses,1);assert.equal(empty.encodes,0);empty.boundary.dispose();
  }
  assert.equal(traps,0);
});
