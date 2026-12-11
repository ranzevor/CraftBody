import test from 'node:test';
import assert from 'node:assert/strict';
import { createPacketBoundary, PacketBoundaryError } from '../src/adapters/minecraft/packetBoundary.js';
import { fromWirePacketParameters, toWirePacketParameters, PacketSemanticsError, validatePacketSemanticsCatalog } from '../src/adapters/minecraft/packetSemantics.js';

const publicKeys=['generic.armor','generic.armor_toughness','generic.attack_damage','generic.attack_knockback','generic.attack_speed',
  'player.block_break_speed','player.block_interaction_range','player.entity_interaction_range','generic.fall_damage_multiplier',
  'generic.flying_speed','generic.follow_range','generic.gravity','generic.jump_strength','generic.knockback_resistance',
  'generic.luck','generic.max_absorption','generic.max_health','generic.movement_speed','generic.safe_fall_distance',
  'generic.scale','zombie.spawn_reinforcements','generic.step_height'];
const officialKeys=['generic.armor','generic.armor_toughness','generic.attack_damage','generic.attack_knockback','generic.attack_speed',
  'player.block_break_speed','player.block_interaction_range','generic.burning_time','generic.explosion_knockback_resistance',
  'player.entity_interaction_range','generic.fall_damage_multiplier','generic.flying_speed','generic.follow_range','generic.gravity',
  'generic.jump_strength','generic.knockback_resistance','generic.luck','generic.max_absorption','generic.max_health',
  'player.mining_efficiency','generic.movement_efficiency','generic.movement_speed','generic.oxygen_bonus','generic.safe_fall_distance',
  'generic.scale','player.sneaking_speed','zombie.spawn_reinforcements','generic.step_height','player.submerged_mining_speed',
  'player.sweeping_damage_ratio','generic.water_movement_efficiency'];
/** @typedef {{name:string,params:Record<string,any>}} NamedPacket */
/** @returns {any} */
function publicData(){
  const mappings=Object.fromEntries(publicKeys.map((key,id)=>[String(id),key]));
  const packetTypes={
    packet:['container',[{name:'name',type:['mapper',{type:'varint',mappings:{1:'entity_update_attributes',2:'unrelated'}}]},
      {name:'params',type:['switch',{compareTo:'name',fields:{entity_update_attributes:'AttributePacket',unrelated:'AttributePacket'}}]}]],
    AttributePacket:['container',[{name:'entityId',type:'varint'},{name:'properties',type:['array',{countType:'varint',type:
      ['container',[{name:'key',type:['mapper',{type:'varint',mappings}]},{name:'value',type:'f64'},
        {name:'modifiers',type:['array',{countType:'varint',type:['container',[{name:'uuid',type:'string'},{name:'amount',type:'f64'},{name:'operation',type:'i8'}]]}]}]]}]}]]
  };
  return {version:{minecraftVersion:'1.21.1',version:767,dataVersion:3955},protocol:{types:{varint:'native',string:['pstring',{countType:'varint'}]},play:{toClient:{types:packetTypes}}}};
}
/** @param {number} value */
function varint(value){const bytes=[];do{const part=value&127;value>>>=7;bytes.push(part|(value?128:0));}while(value);return Buffer.from(bytes);}
/** @param {number} value */
function double(value){const body=Buffer.alloc(8);body.writeDoubleBE(value);return body;}
/** @param {number[]} ids @param {number} [packetId] */
function wire(ids,packetId=1){
  return Buffer.concat([varint(packetId),varint(17),varint(ids.length),...ids.flatMap((id,index)=>{
    const text=Buffer.from('minecraft:modifier_'+index,'utf8');
    return [varint(id),double(20+index),varint(1),varint(text.length),text,double(-0.125*index),Buffer.from([index%3])];
  })]);
}
/** @param {Buffer} body @returns {NamedPacket} */
function parse(body){
  let offset=0;
  function read(){let value=0;for(let i=0;i<5;i++){const byte=body[offset++];value|=(byte&127)<<(7*i);if(!(byte&128))return value;}throw new Error('VarInt 超长。');}
  function number(){const value=body.readDoubleBE(offset);offset+=8;return value;}
  const packetId=read(),entityId=read(),count=read(),properties=[];
  for(let i=0;i<count;i++){
    const id=read(),value=number(),size=read(),modifiers=[];
    for(let j=0;j<size;j++){const length=read(),uuid=body.toString('utf8',offset,offset+length);offset+=length;const amount=number(),operation=body.readInt8(offset++);modifiers.push({uuid,amount,operation});}
    properties.push({key:publicKeys[id]??id,value,modifiers});
  }
  return {name:packetId===1?'entity_update_attributes':'unrelated',params:{entityId,properties}};
}
/** @param {{data?:any,decode?:(body:Buffer)=>NamedPacket,serialize?:(packet:NamedPacket)=>Buffer}} [options] */
function boundary(options={}){
  return createPacketBoundary({state:'play',direction:'toClient',data:options.data??publicData(),
    createSerializer:options.serialize?()=>({createPacketBuffer:/** @type {(packet:NamedPacket)=>Buffer} */(options.serialize),destroy:()=>{}}):undefined,
    createDeserializer:()=>({parsePacketBuffer:body=>({data:options.decode?options.decode(body):parse(body),metadata:{size:body.length}}),destroy:()=>{}})});
}

test('全部31个官方属性及未知编号按wire归一，值与资源名称修饰符独立保留',()=>{
  const data=publicData(),before=JSON.stringify(data),port=boundary({data}),ids=[...officialKeys.keys(),31,127,128,2147483647];
  try{
    for(const selection of [[],[18],ids]){
      const body=wire(selection),original=Buffer.from(body),decoded=port.decode(body).data;
      assert.deepEqual(decoded.params.properties.map(/** @param {any} property */property=>property.key),selection.map(id=>officialKeys[id]??id));
      assert.equal(decoded.params.entityId,17);
      for(const [index,property] of decoded.params.properties.entries()){
        assert.equal(property.value,20+index);assert.deepEqual(property.modifiers,[{uuid:'minecraft:modifier_'+index,amount:-0.125*index,operation:index%3}]);
      }
      const snapshot=structuredClone(decoded);assert.deepEqual(port.encode(decoded),body);assert.deepEqual(decoded,snapshot);assert.deepEqual(body,original);
    }
    assert.equal(JSON.stringify(data),before);
  }finally{port.dispose();}
});
test('属性名称与直接编号都编码为官方ID，不借用旧mapper名称的反查',()=>{
  const port=boundary();try{
    for(const id of officialKeys.keys()){
      const body=wire([id]),packet=port.decode(body).data;
      assert.deepEqual(port.encode(packet),body);
      packet.params.properties[0].key=id;
      assert.deepEqual(port.encode(packet),body);
    }
    for(const [id,name] of [[7,'generic.burning_time'],[13,'generic.gravity'],[18,'generic.max_health'],[21,'generic.movement_speed']]){
      assert.equal(port.decode(wire([/** @type {number} */(id)])).data.params.properties[0].key,name);
    }
  }finally{port.dispose();}
});
test('注入serializer只收到私有数字ID，官方参数与candidate parser输出各自保留',()=>{
  /** @type {NamedPacket[]} */const calls=[];
  const port=boundary({serialize:packet=>{calls.push(structuredClone(packet));const ids=packet.params.properties.map(/** @param {any} property */property=>property.key);packet.params.properties[0].key=0;return wire(ids);}});
  try{
    const source=port.decode(wire([7,13,18,21,30,31])).data,snapshot=structuredClone(source);
    const body=port.encode(source);assert.deepEqual(body,wire([7,13,18,21,30,31]));assert.deepEqual(source,snapshot);
    assert.deepEqual(calls[0].params.properties.map(/** @param {any} property */property=>property.key),[7,13,18,21,30,31]);
    assert.equal(parse(body).params.properties[0].key,'player.entity_interaction_range');
    assert.equal(port.decode(body).data.params.properties[0].key,'generic.burning_time');
  }finally{port.dispose();}
});
test('未知名称与非法属性编号在serializer调用前拒绝，失败后合法请求可用',()=>{
  let calls=0;const port=boundary({serialize:packet=>{calls++;return wire(packet.params.properties.map(/** @param {any} property */property=>property.key));}});
  try{
    const source=port.decode(wire([18])).data;
    for(const key of [-1,2147483648,1.5,NaN,Infinity,undefined,null,true,18n,'minecraft:generic.max_health','__proto__','31','generic.unknown']){
      const params=structuredClone(source.params);params.properties[0].key=key;
      assert.throws(()=>port.encode({name:source.name,params}),error=>error instanceof PacketBoundaryError&&error.code==='packetSemantics'&&/** @type {any} */(error.cause).code==='invalidAttributeKey');
    }
    assert.equal(calls,0);assert.deepEqual(port.encode(source),wire([18]));assert.equal(calls,1);
    for(const properties of [undefined,null,{},[null],[18]])assert.throws(()=>toWirePacketParameters('play','toClient','entity_update_attributes',{properties}),error=>error instanceof PacketSemanticsError&&error.code==='invalidAttributes');
  }finally{port.dispose();}
});
test('属性包从原始wire读取且不调用候选parser，负编号拒绝后合法包恢复',()=>{
  let calls=0;
  const port=boundary({decode:()=>{calls++;throw new Error('不得解析目标包。');}});
  try{
    assert.throws(()=>port.decode(wire([-1])),error=>error instanceof PacketBoundaryError&&error.code==='packetSemantics');
    assert.equal(port.decode(wire([18])).data.params.properties[0].key,'generic.max_health');
    assert.equal(calls,0);
    assert.throws(()=>port.decode(wire([18],2)),error=>error instanceof PacketBoundaryError&&error.code==='decodeFailed');
    assert.equal(calls,1);
    port.dispose();
    assert.throws(()=>port.decode(wire([18])),error=>error instanceof PacketBoundaryError&&error.code==='disposed');
  }finally{port.dispose();}
});
test('适配仅作用于目标状态方向和包名，其他属性及item组件不借用此编号表',()=>{
  const port=boundary();try{
    const body=wire([18],2),packet=port.decode(body).data;assert.equal(packet.params.properties[0].key,'generic.safe_fall_distance');assert.deepEqual(port.encode(packet),body);
  }finally{port.dispose();}
  const params={properties:[{key:'generic.max_health',value:20,modifiers:[]}],components:[{type:18,value:7}]};
  for(const state of /** @type {const} */(['handshaking','status','login','configuration'])){
    assert.strictEqual(fromWirePacketParameters(state,'toClient','entity_update_attributes',params),params);
    assert.strictEqual(toWirePacketParameters(state,'toClient','entity_update_attributes',params),params);
  }
  const raw={properties:[{key:'generic.safe_fall_distance',value:20,modifiers:[]}],components:params.components};
  const converted=fromWirePacketParameters('play','toClient','entity_update_attributes',raw);
  assert.equal(converted.properties[0].key,'generic.max_health');assert.strictEqual(converted.components,raw.components);
  const encoded=toWirePacketParameters('play','toClient','entity_update_attributes',converted);
  assert.equal(encoded.properties[0].key,18);assert.strictEqual(encoded.components,raw.components);
  assert.equal(raw.properties[0].key,'generic.safe_fall_distance');
  for(const name of ['entity_update_attributes','set_slot','login','respawn']){
    assert.strictEqual(fromWirePacketParameters('play','toServer',name,params),params);
    assert.strictEqual(toWirePacketParameters('play','toServer',name,params),params);
  }
});
test('调用方访问器与Proxy由参数复制拒绝，不执行隐藏读取或serializer',()=>{
  let reads=0,calls=0;const port=boundary({serialize:()=>{calls++;return wire([18]);}});
  try{
    const packet=port.decode(wire([18])).data;
    Object.defineProperty(packet.params.properties[0],'key',{get(){reads++;return 'generic.max_health';},enumerable:true});
    assert.throws(()=>port.encode(packet),error=>error instanceof PacketBoundaryError&&error.code==='invalidValue');
    const proxy=new Proxy({key:'generic.max_health'},{get(){reads++;return undefined;}});
    assert.throws(()=>port.encode({name:'entity_update_attributes',params:{entityId:17,properties:[proxy]}}),error=>error instanceof PacketBoundaryError&&error.code==='invalidValue');
    assert.equal(reads,0);assert.equal(calls,0);
  }finally{port.dispose();}
});

test('构造先拒绝属性mapper漂移，错误编号表不创建任何候选端口',()=>{
  /** @param {any} data */
  function mapper(data){return data.protocol.play.toClient.types.AttributePacket[1][1].type[1].type[1][0].type[1];}
  for(const change of [
    /** @param {any} data */data=>{mapper(data).mappings[18]='generic.max_health';},
    /** @param {any} data */data=>{mapper(data).mappings[22]='generic.oxygen_bonus';},
    /** @param {any} data */data=>{delete mapper(data).mappings[7];},
    /** @param {any} data */data=>{mapper(data).type='u8';},
    /** @param {any} data */data=>{mapper(data).mappings={...mapper(data).mappings,[Symbol('key')]:7};},
    /** @param {any} data */data=>{const types=data.protocol.play.toClient.types;types.AttributePacket='Alias';types.Alias='AttributePacket';}
  ]){
    const data=publicData();change(data);let factories=0;
    assert.throws(()=>createPacketBoundary({data,state:'play',direction:'toClient',
      createSerializer:()=>{factories++;return {createPacketBuffer:()=>wire([]),destroy:()=>{}};},
      createDeserializer:()=>{factories++;return {parsePacketBuffer:()=>({}),destroy:()=>{}};}
    }),error=>error instanceof PacketBoundaryError&&error.code==='invalidCatalog'&&/** @type {any} */(error.cause).code==='invalidAttributeCatalog');
    assert.equal(factories,0);
  }
});
test('属性描述符别名和native VarInt保持固定映射，非目标范围不启动表守卫',()=>{
  const data=publicData(),types=data.protocol.play.toClient.types;
  types.AttributeAlias='AttributePacket';
  types.packet[1][1].type[1].fields.entity_update_attributes='AttributeAlias';
  const propertyType=types.AttributePacket[1][1].type;
  types.AttributeRows=propertyType;types.AttributePacket[1][1].type='AttributeRows';
  const key=propertyType[1].type[1][0];
  types.AttributeKey=key.type;key.type='AttributeKey';
  types.AttributeId='varint';types.AttributeKey[1].type='AttributeId';
  const before=JSON.stringify(data),port=boundary({data});
  try{const body=wire([18,21,30]);assert.deepEqual(port.encode(port.decode(body).data),body);assert.equal(JSON.stringify(data),before);}
  finally{port.dispose();}
  const malformed={Alias:'Alias'};
  for(const state of /** @type {const} */(['handshaking','status','login','configuration']))validatePacketSemanticsCatalog(state,'toClient',malformed,'Alias');
  validatePacketSemanticsCatalog('play','toServer',malformed,'Alias');
  validatePacketSemanticsCatalog('play','toClient',malformed,undefined);
});

test('属性operation入站采用官方ZERO规则，出站只接受0至2',()=>{
  for(const raw of [0,1,2,3,127,128,16384,2147483647,-1,-2147483648]){
    const source={entityId:17,properties:[{key:18,value:20,modifiers:[{uuid:'minecraft:test',amount:1,operation:raw}]}]};
    const decoded=fromWirePacketParameters('play','toClient','entity_update_attributes',source);
    assert.equal(decoded.properties[0].modifiers[0].operation,raw>=0&&raw<=2?raw:0);
    assert.equal(source.properties[0].modifiers[0].operation,raw);
  }
  /** @type {Record<string,any>} */const source={entityId:17,properties:[{key:'generic.max_health',value:20,modifiers:[{uuid:'minecraft:test',amount:1,operation:0}]}]};
  for(const operation of [-1,3,128,2147483647,-2147483648,0.5,NaN,Infinity,undefined,null,true,'0',0n]){
    const params=structuredClone(source);params.properties[0].modifiers[0].operation=operation;
    assert.throws(()=>toWirePacketParameters('play','toClient','entity_update_attributes',params),error=>error instanceof PacketSemanticsError&&error.code==='invalidAttributeOperation');
  }
  for(const operation of [2147483648,-2147483649,0.5,NaN,undefined,'0']){
    const params=structuredClone(source);params.properties[0].key=18;params.properties[0].modifiers[0].operation=operation;
    assert.throws(()=>fromWirePacketParameters('play','toClient','entity_update_attributes',params),error=>error instanceof PacketSemanticsError&&error.code==='invalidAttributeOperation');
  }
  for(const modifiers of [null,{},[null],[1],[[]]]){
    const params=structuredClone(source);params.properties[0].modifiers=modifiers;
    assert.throws(()=>toWirePacketParameters('play','toClient','entity_update_attributes',params),error=>error instanceof PacketSemanticsError&&error.code==='invalidAttributes');
  }
});
test('注入serializer改变已知属性内容或操作编码时拒绝，后续规范产物恢复',()=>{
  const reader=boundary(),source=reader.decode(wire([18])).data;reader.dispose();
  const canonical=wire([18]),outputs=[];
  for(const operation of [3,128,-1])outputs.push(Buffer.concat([canonical.subarray(0,-1),varint(operation)]));
  outputs.push(Buffer.concat([canonical.subarray(0,-1),Buffer.from([128,0])]),wire([19]),wire([]));
  for(const mutate of [
    /** @param {Buffer} body */body=>{body[1]=18;},
    /** @param {Buffer} body */body=>{body.writeDoubleBE(21,4);},
    /** @param {Buffer} body */body=>{body[14]='a'.charCodeAt(0);},
    /** @param {Buffer} body */body=>{body.writeDoubleBE(0,body.length-9);},
    /** @param {Buffer} body */body=>{body[body.length-1]=1;}
  ]){const body=Buffer.from(canonical);mutate(body);outputs.push(body);}
  for(const output of outputs){
    let wrong=true;const port=boundary({serialize:()=>wrong?output:canonical});
    try{
      assert.throws(()=>port.encode(source),error=>error instanceof PacketBoundaryError&&error.code==='attributeMismatch');
      wrong=false;assert.deepEqual(port.encode(source),canonical);
    }finally{port.dispose();}
  }
});
test('单包operation重绑保留共享alias分支与公开schema，源布局漂移构造前拒绝',()=>{
  const data=publicData(),snapshot=JSON.stringify(data),port=boundary({data});
  try{
    const target=wire([18]);target[target.length-1]=3;
    assert.equal(port.decode(target).data.params.properties[0].modifiers[0].operation,0);
    const unrelated=Buffer.from(target);unrelated[0]=2;
    assert.equal(port.decode(unrelated).data.params.properties[0].modifiers[0].operation,3);
    assert.deepEqual(port.encode(port.decode(unrelated).data),unrelated);
    assert.equal(JSON.stringify(data),snapshot);
  }finally{port.dispose();}
  for(const operation of ['varint','u8','i16']){
    const malformed=publicData();malformed.protocol.play.toClient.types.AttributePacket[1][1].type[1].type[1][2].type[1].type[1][2].type=operation;
    let factories=0;
    assert.throws(()=>createPacketBoundary({data:malformed,state:'play',direction:'toClient',
      createDeserializer:()=>{factories++;return {parsePacketBuffer:()=>({}),destroy:()=>{}};}
    }),error=>error instanceof PacketBoundaryError&&error.code==='invalidCatalog'&&/** @type {any} */(error.cause).code==='invalidAttributeCatalog');
    assert.equal(factories,0);
  }
});
