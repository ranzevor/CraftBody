import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { prepareAttributeWireCatalog, readAttributeWire } from '../src/adapters/minecraft/attributeWire.js';
import { WireReadError } from '../src/adapters/minecraft/wireCursor.js';
import { createWirePreflight } from '../src/adapters/minecraft/wirePreflight.js';

/** @typedef {{uuid?:string|Buffer,amount?:number,operation?:number|Buffer,length?:number|Buffer}} Modifier */
/** @typedef {{key?:number,value?:number,modifiers?:Modifier[],count?:number}} Property */
/** @param {number} value */
function varint(value) {
  const bytes=[];
  do {const part=value&127;value>>>=7;bytes.push(part|(value?128:0));} while(value);
  return Buffer.from(bytes);
}
/** @param {number} value */
function double(value) {const bytes=Buffer.alloc(8);bytes.writeDoubleBE(value);return bytes;}
/** @param {Modifier} item */
function modifier(item) {
  const text=Buffer.isBuffer(item.uuid)?item.uuid:Buffer.from(item.uuid??'minecraft:modifier','utf8');
  const length=Buffer.isBuffer(item.length)?item.length:varint(item.length??text.length);
  const operation=Buffer.isBuffer(item.operation)?item.operation:varint(item.operation??0);
  return Buffer.concat([length,text,double(item.amount??0),operation]);
}
/** @param {Property} item */
function property(item) {
  const modifiers=item.modifiers??[];
  return Buffer.concat([varint(item.key??18),double(item.value??20),varint(item.count??modifiers.length),...modifiers.map(modifier)]);
}
/** @param {Property[]} properties @param {{packetId?:number|Buffer,entityId?:number,count?:number}} [options] */
function wire(properties,options={}) {
  const id=Buffer.isBuffer(options.packetId)?options.packetId:varint(options.packetId??1);
  return Buffer.concat([id,varint(options.entityId??17),varint(options.count??properties.length),...properties.map(property)]);
}
/** @param {()=>unknown} run @param {string} code */
function rejected(run,code) {assert.throws(run,error=>error instanceof WireReadError&&error.code===code);}
/** @param {number} value @param {number} size */
function padded(value,size) {return size===1?Buffer.from([value]):Buffer.from([value|128,...Array(size-2).fill(128),0]);}

test('属性读取按官方 signed32 VarInt 解释 operation，未知与负值归零且后续字段不移位',()=>{
  const values=[-2147483648,-129,-128,-1,...Array.from({length:256},(_,index)=>index),2147483647];
  const body=wire([{key:7,modifiers:values.map((operation,index)=>({uuid:'modifier_'+index,amount:index,operation}))},
    {key:30,value:-0,modifiers:[{uuid:'custom:next',amount:0.75,operation:2}]}],{entityId:-1});
  const before=Buffer.from(body),result=readAttributeWire(body,1);
  assert.equal(result.size,body.length);assert.equal(result.params.entityId,-1);
  assert.deepEqual(result.params.properties.map(item=>item.key),[7,30]);
  assert.deepEqual(result.params.properties[0].modifiers.map(item=>item.operation),values.map(value=>value>=0&&value<=2?value:0));
  assert.deepEqual(result.operationReads.map(item=>item.raw),[...values,2]);
  for(const [index,reading] of result.operationReads.entries()) {
    const expected=varint(index<values.length?values[index]:2);
    assert.equal(reading.size,expected.length);assert.deepEqual(body.subarray(reading.offset,reading.offset+reading.size),expected);
  }
  assert.deepEqual(result.params.properties[1].modifiers,[{uuid:'custom:next',amount:0.75,operation:2}]);
  assert.ok(Object.is(result.params.properties[1].value,-0));assert.deepEqual(body,before);
});

test('0至2的所有一至五字节合法编码都保留真实消费范围',()=>{
  for(const operation of [0,1,2])for(let size=1;size<=5;size++) {
    const body=wire([{modifiers:[{uuid:'first',operation:padded(operation,size)},{uuid:'next',operation:2}]}],
      {packetId:padded(1,5)});
    const result=readAttributeWire(body,1);
    assert.deepEqual(result.params.properties[0].modifiers.map(item=>item.operation),[operation,2]);
    assert.deepEqual(result.operationReads.map(item=>item.size),[size,1]);
    assert.equal(result.size,body.length);
  }
});

test('operation截断、第五字节溢出与六字节编码由字段读取器拒绝',()=>{
  rejected(()=>readAttributeWire(wire([{modifiers:[{operation:Buffer.from([128])}]}]),1),'truncated');
  for(const operation of [
    [128,128,128,128,16],[255,255,255,255,31],[128,128,128,128,128],[128,128,128,128,128,0]
  ])rejected(()=>readAttributeWire(wire([{modifiers:[{operation:Buffer.from(operation)}]}]),1),'invalidVarInt');
  assert.equal(readAttributeWire(wire([{modifiers:[{operation:2}]}]),1).params.properties[0].modifiers[0].operation,2);
});

test('属性与修饰符计数拒绝负值、越界值及剩余字节不足的集合',()=>{
  for(const count of [-2147483648,-1,262145,2147483647]) {
    rejected(()=>readAttributeWire(wire([],{count}),1),'invalidCount');
    rejected(()=>readAttributeWire(wire([{count}]),1),'invalidCount');
  }
  rejected(()=>readAttributeWire(wire([{modifiers:[]}],{count:2}),1),'invalidCount');
  rejected(()=>readAttributeWire(wire([{count:2,modifiers:[{uuid:'',operation:0}]}]),1),'invalidCount');
  rejected(()=>readAttributeWire(wire([{count:1,modifiers:[]}]),1),'invalidCount');
  assert.deepEqual(readAttributeWire(wire([]),1).params.properties,[]);
});

test('累计节点与步骤预算覆盖跨属性、修饰符及原始operation记录',()=>{
  const body=wire([{modifiers:[{uuid:'',operation:0},{uuid:'',operation:1}]},
    {modifiers:[{uuid:'',operation:2},{uuid:'',operation:3}]}]);
  assert.equal(readAttributeWire(body,1,{maxNodes:46,maxSteps:29}).size,body.length);
  rejected(()=>readAttributeWire(body,1,{maxNodes:45}),'nodeLimit');
  rejected(()=>readAttributeWire(body,1,{maxSteps:28}),'stepLimit');
  rejected(()=>readAttributeWire(wire([]),1,{maxNodes:5}),'nodeLimit');
  rejected(()=>readAttributeWire(wire([]),1,{maxSteps:4}),'stepLimit');
  const extended=wire([{modifiers:[{uuid:'',operation:padded(1,5)}]}]);
  assert.equal(readAttributeWire(extended,1,{maxSteps:17}).size,extended.length);
  rejected(()=>readAttributeWire(extended,1,{maxSteps:16}),'stepLimit');
  assert.equal(readAttributeWire(body,1,{maxNodes:46,maxSteps:29}).size,body.length);
});

test('名称遵守官方UTF8字节及UTF16字符上限，wire文本不提前归一资源名称',()=>{
  for(const uuid of ['',':stone','Stone','custom:world/a.b-c_d','界'.repeat(32767),'a'.repeat(32767),'💧'.repeat(16383)+'a']) {
    const body=wire([{modifiers:[{uuid,operation:1}]}]),result=readAttributeWire(body,1);
    assert.equal(result.params.properties[0].modifiers[0].uuid,uuid);
    assert.equal(result.size,body.length);
  }
  for(const uuid of ['a'.repeat(32768),'💧'.repeat(16384),'界'.repeat(32768),Buffer.alloc(98302,97)]) {
    rejected(()=>readAttributeWire(wire([{modifiers:[{uuid}]}]),1),'invalidLength');
  }
  assert.equal(readAttributeWire(wire([{modifiers:[{uuid:Buffer.from([255])}]}]),1).params.properties[0].modifiers[0].uuid,'�');
});

test('名称负长度、超出剩余字节及长度VarInt溢出均拒绝',()=>{
  for(const length of [-1,98302,2147483647])rejected(()=>readAttributeWire(wire([{modifiers:[{uuid:'',length}]}]),1),'invalidLength');
  rejected(()=>readAttributeWire(wire([{modifiers:[{uuid:'',length:10}]}]),1),'invalidLength');
  rejected(()=>readAttributeWire(wire([{modifiers:[{uuid:'',length:Buffer.from([128,128,128,128,16])}]}]),1),'invalidVarInt');
});

test('包编号、尾随字节和后续属性定宽截断保持准确错误分类',()=>{
  rejected(()=>readAttributeWire(wire([]),2),'invalidPacketId');
  rejected(()=>readAttributeWire(Buffer.from([1]),1),'truncated');
  const complete=wire([{modifiers:[{uuid:'first'.repeat(8),operation:1}]},{modifiers:[]}]);
  rejected(()=>readAttributeWire(Buffer.concat([complete,Buffer.from([0])]),1),'trailingBytes');
  rejected(()=>readAttributeWire(complete.subarray(0,complete.length-5),1),'truncated');
  const result=readAttributeWire(complete,1);complete.fill(0);
  assert.equal(result.params.properties[0].modifiers[0].uuid,'first'.repeat(8));
});

test('属性base和modifier amount保留f64特殊值，资源名称不会成为Buffer视图',()=>{
  for(const value of [NaN,Infinity,-Infinity,-0,Math.PI]) {
    const body=wire([{value,modifiers:[{uuid:'minecraft:value',amount:value,operation:2}]}]);
    const result=readAttributeWire(body,1),first=result.params.properties[0];
    assert.ok(Object.is(first.value,value));assert.ok(Object.is(first.modifiers[0].amount,value));
    assert.equal(typeof first.modifiers[0].uuid,'string');
  }
});

/** @returns {any} */
function catalog() {
  return {
    varint:'native',f64:'native',i8:'native',string:['pstring',{countType:'varint'}],
    packet:['container',[{name:'name',type:['mapper',{type:'varint',mappings:{1:'entity_update_attributes',2:'unrelated'}}]},
      {name:'params',type:['switch',{compareTo:'name',fields:{entity_update_attributes:'AttributePacket',unrelated:'AttributePacket'}}]}]],
    AttributePacket:['container',[{name:'entityId',type:'varint'},{name:'properties',type:['array',{countType:'varint',type:
      ['container',[{name:'key',type:['mapper',{type:'varint',mappings:{18:'legacy'}}]},{name:'value',type:'f64'},
        {name:'modifiers',type:['array',{countType:'varint',type:['container',[
          {name:'uuid',type:'string'},{name:'amount',type:'f64'},{name:'operation',type:'i8'}
        ]]}]}]]}]}]]
  };
}
/** @param {any} types */
function descriptors(types) {
  const packet=types.AttributePacket,properties=packet[1][1].type,property=properties[1].type;
  const modifiers=property[1][2].type,modifier=modifiers[1].type;
  return {packet,properties,property,modifiers,modifier};
}
/** @param {any} value */
function freezeTree(value) {
  if(value&&typeof value==='object'&&!Object.isFrozen(value)) {for(const child of Object.values(value))freezeTree(child);Object.freeze(value);}
  return value;
}

test('私有描述符只重绑目标包，冻结源catalog与共享非目标alias均保持原值',()=>{
  const source=freezeTree(catalog()),before=JSON.stringify(source);
  /** @type {Record<string,any>} */const prepared=prepareAttributeWireCatalog(source,'AttributePacket');
  assert.notStrictEqual(prepared,source);assert.strictEqual(prepared.AttributePacket,source.AttributePacket);
  assert.strictEqual(prepared.string,source.string);
  assert.equal(source.packet[1][1].type[1].fields.entity_update_attributes,'AttributePacket');
  assert.equal(prepared.packet[1][1].type[1].fields.unrelated,'AttributePacket');
  const privateName=prepared.packet[1][1].type[1].fields.entity_update_attributes;
  assert.notEqual(privateName,'AttributePacket');
  assert.equal(prepared[privateName][1][1].type[1].type[1][2].type[1].type[1][2].type,'varint');
  assert.equal(descriptors(source).modifier[1][2].type,'i8');
  const check=createWirePreflight({types:prepared,root:'packet'});
  const target=wire([{modifiers:[{uuid:'',operation:128}]}]);
  const unrelated=wire([{modifiers:[{uuid:'',operation:Buffer.from([128])}]}],{packetId:2});
  assert.equal(check.validate(target).size,target.length);
  assert.equal(check.validate(unrelated).size,unrelated.length);
  assert.equal(JSON.stringify(source),before);
});

test('容器、标量、计数及文本别名在目标私有副本中可编译，循环native替代被拒绝',()=>{
  const source=catalog(),parts=descriptors(source);
  delete source.packet[1][0].type[1].mappings[2];delete source.packet[1][1].type[1].fields.unrelated;
  source.AttributeAlias='AttributePacket';source.packet[1][1].type[1].fields.entity_update_attributes='AttributeAlias';
  source.PropertyArray=parts.properties;parts.packet[1][1].type='PropertyArray';
  source.PropertyRows=parts.property;parts.properties[1].type='PropertyRows';
  source.ModifierArray=parts.modifiers;parts.property[1][2].type='ModifierArray';
  source.ModifierRows=parts.modifier;parts.modifiers[1].type='ModifierRows';
  source.Integer='varint';source.Double='f64';source.OperationByte='i8';source.Text='string';
  parts.packet[1][0].type='Integer';parts.properties[1].countType='Integer';parts.modifiers[1].countType='Integer';
  parts.property[1][1].type='Double';parts.modifier[1][0].type='Text';parts.modifier[1][1].type='Double';parts.modifier[1][2].type='OperationByte';
  source.string[1].countType='Integer';
  const before=JSON.stringify(source),prepared=prepareAttributeWireCatalog(freezeTree(source),'AttributeAlias');
  const check=createWirePreflight({types:prepared,root:'packet'}),body=wire([{modifiers:[{operation:-1}]}]);
  assert.equal(check.validate(body).size,body.length);assert.equal(JSON.stringify(source),before);
  for(const mutate of [
    /** @param {any} types */types=>{types.Cycle='Cycle';descriptors(types).packet[1][0].type='Cycle';},
    /** @param {any} types */types=>{types.NativeInteger='native';descriptors(types).packet[1][0].type='NativeInteger';}
  ]) {const types=catalog();mutate(types);rejected(()=>prepareAttributeWireCatalog(types,'AttributePacket'),'invalidAttributeCatalog');}
});

test('源属性布局与类型漂移在私有化前拒绝，失败不修改catalog',()=>{
  for(const mutate of [
    /** @param {any} types */types=>{descriptors(types).packet[1][0].type='u8';},
    /** @param {any} types */types=>{descriptors(types).property[1][1].type='f32';},
    /** @param {any} types */types=>{descriptors(types).modifier[1][1].type='f32';},
    /** @param {any} types */types=>{descriptors(types).modifier[1][2].type='varint';},
    /** @param {any} types */types=>{descriptors(types).properties[1].countType='u8';},
    /** @param {any} types */types=>{descriptors(types).modifiers[1].count=1;},
    /** @param {any} types */types=>{types.string[1].countType='u8';},
    /** @param {any} types */types=>{descriptors(types).modifier[1].reverse();},
    /** @param {any} types */types=>{descriptors(types).property[1][0].anon=true;},
    /** @param {any} types */types=>{descriptors(types).packet.push('extra');},
    /** @param {any} types */types=>{descriptors(types).properties.push('extra');},
    /** @param {any} types */types=>{descriptors(types).property.push('extra');},
    /** @param {any} types */types=>{descriptors(types).modifiers.push('extra');},
    /** @param {any} types */types=>{descriptors(types).modifier.push('extra');},
    /** @param {any} types */types=>{types.string.push('extra');},
    /** @param {any} types */types=>{const parts=descriptors(types);parts.properties[1]=Object.assign([],parts.properties[1]);},
    /** @param {any} types */types=>{const parts=descriptors(types);parts.modifiers[1]=Object.assign([],parts.modifiers[1]);},
    /** @param {any} types */types=>{types.string[1]=Object.assign([],types.string[1]);},
    /** @param {any} types */types=>{const fields=descriptors(types).packet[1];fields[1]=Object.assign([],fields[1]);},
    /** @param {any} types */types=>{const fields=descriptors(types).property[1];fields[2]=Object.assign([],fields[2]);},
    /** @param {any} types */types=>{const fields=descriptors(types).modifier[1];fields[0]=Object.assign([],fields[0]);},
    /** @param {any} types */types=>{const fields=descriptors(types).modifier[1];fields[2]=Object.assign([],fields[2]);},
    /** @param {any} types */types=>{types.packet[1][1]=Object.assign([],types.packet[1][1]);},
    /** @param {any} types */types=>{types.packet[1][1].type[1]=Object.assign([],types.packet[1][1].type[1]);},
    /** @param {any} types */types=>{types.packet.push('extra');},
    /** @param {any} types */types=>{types.packet[1].push({name:'extra',type:'void'});},
    /** @param {any} types */types=>{types.AttributePacket='Cycle';types.Cycle='AttributePacket';},
    /** @param {any} types */types=>{types.craftBodyAttributePacket='native';}
  ]) {
    const types=catalog();mutate(types);const before=structuredClone(types);
    rejected(()=>prepareAttributeWireCatalog(types,'AttributePacket'),'invalidAttributeCatalog');
    assert.deepEqual(types,before);
  }
  for(const target of ['properties','modifiers','text']) {
    const types=catalog(),parts=descriptors(types);
    const definition=target==='properties'?parts.properties:target==='modifiers'?parts.modifiers:types.string;
    const prototype=definition[1],args=Object.create(prototype);definition[1]=args;
    const before=structuredClone(types),prototypeBefore=structuredClone(prototype);
    const beforeDefinition=target==='properties'?before.AttributePacket[1][1].type:target==='modifiers'?descriptors(before).modifiers:before.string;
    Object.setPrototypeOf(beforeDefinition[1],prototype);
    rejected(()=>prepareAttributeWireCatalog(types,'AttributePacket'),'invalidAttributeCatalog');
    assert.deepEqual(types,before);assert.strictEqual(definition[1],args);
    assert.strictEqual(Object.getPrototypeOf(args),prototype);assert.deepEqual(prototype,prototypeBefore);
  }
});
