import test from 'node:test';
import assert from 'node:assert/strict';
import { createWirePreflight } from '../src/adapters/minecraft/wirePreflight.js';
import { createWireEncoder } from '../src/adapters/minecraft/wireEncoder.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { WireReadError } from '../src/adapters/minecraft/wireCursor.js';
import { WireWriteError } from '../src/adapters/minecraft/wireWriter.js';
import { metadataTypes, metadataData, metadataVarInt } from './helpers/metadataWire.js';

/** @param {()=>unknown} run @param {string} code */
function rejectsRead(run,code) {assert.throws(run,e=>e instanceof WireReadError&&e.code===code);}
/** @param {any} [data] @param {((packet:any)=>Buffer)|undefined} [write] */
function boundary(data=metadataData(),write=undefined) {
  let parserCalls=0,writerCalls=0,destroyed=0;
  const port=createPacketBoundary({data,state:'play',direction:'toClient',createDeserializer:()=>({
    parsePacketBuffer:/** @param {Buffer} bytes */bytes=>{parserCalls++;assert.equal(bytes[0],1);return {data:{name:'echo',params:{value:bytes[1]}},metadata:{size:2}};},
    destroy:()=>{destroyed++;}
  }),...(write?{createSerializer:()=>({createPacketBuffer:/** @param {any} packet */packet=>{writerCalls++;return write(packet);},destroy:()=>{destroyed++;}})}:{})});
  return {port,counts:()=>({parserCalls,writerCalls,destroyed})};
}

test('固定metadata映射拒绝未知serializer，其他mapper仍允许未列出的数字',()=>{
  const types=metadataTypes(),read=createWirePreflight({types,root:'entityMetadata'}),write=createWireEncoder({types,root:'entityMetadata'});
  for(const id of [-2147483648,-1,31,2147483647]) {
    const wire=Buffer.concat([Buffer.from([0]),metadataVarInt(id),Buffer.from([255])]);rejectsRead(()=>read.validate(wire),'unknownMetadataSerializer');
    assert.throws(()=>write.encode([{key:0,type:id,value:undefined}]),e=>e instanceof WireWriteError&&e.code==='unknownMetadataSerializer');
  }
  assert.deepEqual(write.encode([{key:254,type:'byte',value:-1}]),Buffer.from('fe00ffff','hex'));
  const other=createWirePreflight({types:{},root:['mapper',{type:'varint',mappings:{0:'known'}}],materialize:true});
  assert.equal(other.validate(Buffer.from([31])).value,31);
});

test('metadata Compound根约束不扩散至通用NBT，Component字符串保持原值',()=>{
  const types=metadataTypes(),read=createWirePreflight({types,root:'entityMetadata'}),write=createWireEncoder({types,root:'entityMetadata'});
  for(const hex of ['131000ff','1310030000002aff','131008000161ff'])rejectsRead(()=>read.validate(Buffer.from(hex,'hex')),'invalidNbtRoot');
  for(const value of [{type:'end'},{type:'int',value:42},{type:'string',value:'a'},null]) {
    assert.throws(()=>write.encode([{key:19,type:'compound_tag',value}]),e=>e instanceof WireWriteError&&e.code==='invalidNbtRoot');
  }
  assert.equal(read.validate(Buffer.from('13100a00ff','hex')).size,5);
  const component=createWirePreflight({types,root:'entityMetadata',materialize:true}).validate(Buffer.from('020508000161ff','hex'));
  assert.equal(createWirePreflight({types:{},root:'anonymousNbt',materialize:true}).validate(Buffer.from('08000161','hex')).value.value,'a');
  assert.deepEqual(component.value.map(/** @param {any} row */row=>({...row})),[{key:2,type:'component',value:{type:'string',value:'a'}}]);
});

test('固定Entry来源漂移在构造前拒绝，私有修正不改写公开描述符',()=>{
  const types=metadataTypes(),before=structuredClone(types);createWirePreflight({types,root:'entityMetadata'});assert.deepEqual(types,before);
  const changes=[
    /** @param {any} t */t=>{t.entityMetadataEntry[1][0].type='i8';},
    /** @param {any} t */t=>{t.entityMetadataEntry[1][1].type[1].mappings[31]='extra';},
    /** @param {any} t */t=>{t.entityMetadataEntry[1][1].type[1].mappings[9]='wrong';},
    /** @param {any} t */t=>{t.entityMetadataEntry[1][2].type[1].default='void';},
    /** @param {any} t */t=>{t.entityMetadataEntry[1][2].type[1].fields.compound_tag='varint';},
    /** @param {any} t */t=>{t.entityMetadataEntry[1][2].type[1].fields.optional_global_pos=['option','position'];},
    /** @param {any} t */t=>{t.entityMetadataEntry.length=3;},
    /** @param {any} t */t=>{t.entityMetadataEntry[1].length=4;},
    /** @param {any} t */t=>{t.entityMetadataEntry[1][1].type.length=3;},
    /** @param {any} t */t=>{t.entityMetadataEntry[1][2].type[1].fields.optional_global_pos.length=3;}
  ];
  for(const change of changes){const value=metadataTypes();change(value);rejectsRead(()=>createWirePreflight({types:value,root:'entityMetadata'}),'invalidMetadataCatalog');}
  const data=metadataData();/** @type {any} */(data.protocol.play.toClient.types.packetMetadata)[1][0].type='i32';
  assert.throws(()=>boundary(data),/** @param {any} error */error=>error.code==='invalidCatalog'&&error.cause.code==='invalidMetadataCatalog');
});

test('metadata由自有读取器完整物化，不调用候选parser且保留重复index、signed值和raw pose',t=>{
  const {port,counts}=boundary();t.after(()=>port.dispose());
  const wire=Buffer.from('58010000ff0000070101ffffffff0f061512150101ff','hex'),value=port.decode(wire);
  assert.equal(value.metadata.size,wire.length);assert.equal(value.data.params.entityId,1);assert.equal(counts().parserCalls,0);
  assert.deepEqual(value.data.params.metadata,[{key:0,type:'byte',value:-1},{key:0,type:'byte',value:7},
    {key:1,type:'int',value:-1},{key:6,type:'pose',value:18},{key:21,type:'int',value:1}]);
  assert.equal(port.decode(Buffer.from([1,9])).data.params.value,9);assert.equal(counts().parserCalls,1);
});

test('serializer25消费完整GlobalPos，缺坐标拒绝并保留后续metadata对齐',t=>{
  const {port,counts}=boundary();t.after(()=>port.dispose());
  const hex='5801001901136d696e6563726166743a6f766572776f726c640000004000002040010101ff';
  const packet=port.decode(Buffer.from(hex,'hex')),rows=packet.data.params.metadata;
  assert.deepEqual(rows,[{key:0,type:'optional_global_pos',value:{dimension:'minecraft:overworld',position:{x:1,z:2,y:64}}},{key:1,type:'int',value:1}]);
  assert.equal(counts().parserCalls,0);
  assert.throws(()=>port.decode(Buffer.from('5801001901136d696e6563726166743a6f766572776f726c64ff','hex')),
    /** @param {any} e */e=>e.code==='fieldPreflight'&&e.cause.code==='truncated');
  const result=port.encode({name:'entity_metadata',params:{entityId:1,metadata:rows}});
  assert.deepEqual(result,Buffer.from(hex,'hex'));
});

test('所有可空metadata的absent有自有undefined，signed64及NBT原树不经JSON',t=>{
  const {port}=boundary();t.after(()=>port.dispose());
  const wire=Buffer.from('58010206000e0b00000d000019000002ffffffffffffffffff0113100a01000178ff00ff','hex');
  const rows=port.decode(wire).data.params.metadata;
  for(const row of rows.slice(0,4)){assert.equal(Object.hasOwn(row,'value'),true);assert.equal(row.value,undefined);}
  assert.equal(rows[4].value,-1n);assert.deepEqual(rows[5].value,{type:'compound',value:{x:{type:'byte',value:-1}}});
  wire.fill(0);assert.equal(rows[5].value.value.x.value,-1);
  rows[5].value.value.x.value=7;
  assert.equal(port.decode(Buffer.from('580113100a01000178ff00ff','hex')).data.params.metadata[0].value.value.x.value,-1);
});

test('负粒子count、未知serializer和尾部字节在完整解析前拒绝，失败后仍可读取正常包',t=>{
  const {port,counts}=boundary();t.after(()=>port.dispose());
  for(const [hex,code] of [['5801001fff','unknownMetadataSerializer'],['580100ffffffff0fff','unknownMetadataSerializer'],
    ['58010a12ffffffff0fff','invalidCount'],['5801ff000001','trailingBytes'],['5801000001131000ff','invalidNbtRoot']]) {
    assert.throws(()=>port.decode(Buffer.from(hex,'hex')),/** @param {any} e */e=>e.code==='fieldPreflight'&&e.cause.code===code);
  }
  assert.equal(counts().parserCalls,0);assert.deepEqual(port.decode(Buffer.from('5801ff','hex')).data.params.metadata,[]);
});

test('注入serializer前检查metadata参数，产物仍经相同完整wire边界',t=>{
  const {port,counts}=boundary(undefined,()=>Buffer.from('5801ff','hex'));t.after(()=>port.dispose());
  for(const row of [{key:0,type:31,value:undefined},{key:0,type:'0',value:1},{key:0,type:0n,value:1},{key:0,type:false,value:1},{key:19,type:'compound_tag',value:{type:'int',value:1}}]) {
    assert.throws(()=>port.encode({name:'entity_metadata',params:{entityId:1,metadata:[row]}}),
      /** @param {any} e */e=>e.code==='encodeFailed'&&['unknownMetadataSerializer','invalidNbtRoot'].includes(e.cause.code));
  }
  assert.equal(counts().writerCalls,0);
  const bad=boundary(undefined,()=>Buffer.from('5801001fff','hex'));t.after(()=>bad.port.dispose());
  assert.throws(()=>bad.port.encode({name:'entity_metadata',params:{entityId:1,metadata:[]}}),
    /** @param {any} e */e=>e.code==='fieldPreflight'&&e.cause.code==='unknownMetadataSerializer');
  assert.equal(bad.counts().writerCalls,1);
});

test('固定metadata描述符拒绝toJSON、访问器和Proxy，隐藏转换不执行',()=>{
  for(const kind of ['toJSON','accessor','proxy']) {
    const types=metadataTypes();let calls=0;const get=()=>{calls++;return 'string';};
    /** @type {any} */const branch=['option','varint'];
    if(kind==='toJSON')Object.defineProperty(branch,'toJSON',{value:()=>{calls++;return ['option','string'];}});
    if(kind==='accessor')Object.defineProperty(branch,'1',{get});
    /** @type {any} */(types.entityMetadataEntry)[1][2].type[1].fields.optional_global_pos=kind==='proxy'?new Proxy(branch,{get,ownKeys(){calls++;return [];}}):branch;
    rejectsRead(()=>createWirePreflight({types,root:'entityMetadata'}),'invalidMetadataCatalog');assert.equal(calls,0);
  }
});
