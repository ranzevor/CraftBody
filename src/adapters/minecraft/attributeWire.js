import { createWireCursor, WireReadError } from './wireCursor.js';

/** @param {Record<string,any>} types @param {any} packetType */
export function prepareAttributeWireCatalog(types,packetType) {
  /** @param {any} value @returns {any} */
  function resolve(value) {
    const visited=new Set();
    while(typeof value==='string'&&Object.hasOwn(types,value)&&types[value]!=='native') {
      if(visited.has(value))throw new WireReadError('invalidAttributeCatalog','属性包描述符包含循环别名。');
      visited.add(value);value=types[value];
    }
    return value;
  }
  /** @param {any} value */
  function record(value) {return Boolean(value)&&typeof value==='object'&&!Array.isArray(value);}
  /** @param {any} value @param {string[]} names */
  function rows(value,names) {
    const definition=resolve(value);
    const fields=Array.isArray(definition)&&definition.length===2&&definition[0]==='container'?definition[1]:null;
    if(!Array.isArray(fields)||fields.length!==names.length||fields.some((field,index)=>!record(field)||field.name!==names[index]||field.anon))
      throw new WireReadError('invalidAttributeCatalog','属性包字段布局不符合固定公开版本。');
    return fields;
  }
  /** @param {any} value */
  function array(value) {
    const definition=resolve(value);
    const args=Array.isArray(definition)&&definition.length===2&&definition[0]==='array'?definition[1]:null;
    if(!record(args)||!Object.hasOwn(args,'countType')||args.count!==undefined||resolve(args.countType)!=='varint')throw new WireReadError('invalidAttributeCatalog','属性数组必须使用 VarInt 计数。');
    return args;
  }
  const packet=rows(packetType,['entityId','properties']);
  const properties=array(packet[1].type);
  const property=rows(properties.type,['key','value','modifiers']);
  const modifiers=array(property[2].type);
  const modifier=rows(modifiers.type,['uuid','amount','operation']);
  const text=resolve(modifier[0].type);
  if(resolve(packet[0].type)!=='varint'||resolve(property[1].type)!=='f64'||resolve(modifier[1].type)!=='f64'||
    resolve(modifier[2].type)!=='i8'||!Array.isArray(text)||text.length!==2||text[0]!=='pstring'||!record(text[1])||!Object.hasOwn(text[1],'countType')||resolve(text[1].countType)!=='varint'||text[1].count!==undefined)
    throw new WireReadError('invalidAttributeCatalog','属性包标量类型不符合固定公开版本。');
  const privateName='craftBodyAttributePacket';
  if(Object.hasOwn(types,privateName))throw new WireReadError('invalidAttributeCatalog','属性私有描述符名称已被占用。');
  const modifierFields=modifier.map((field,index)=>index===2?{...field,type:'varint'}:index===0?{...field,type:['pstring',{...text[1],countType:'varint'}]}:field);
  const propertyFields=property.map((field,index)=>index===2?{...field,type:['array',{...modifiers,countType:'varint',type:['container',modifierFields]}]}:field);
  const packetFields=packet.map((field,index)=>index===1?{...field,type:['array',{...properties,countType:'varint',type:['container',propertyFields]}]}:field);
  const wrapper=rows(types.packet,['name','params']);
  const rootBranch=wrapper[1].type;
  if(!Array.isArray(rootBranch)||rootBranch.length!==2||rootBranch[0]!=='switch'||!record(rootBranch[1]))throw new WireReadError('invalidAttributeCatalog','属性包入口必须为独立switch分支。');
  const wrapperFields=wrapper.map(/** @param {any} field */field=>{
    if(field.name!=='params')return field;
    const branch=field.type;
    return {...field,type:['switch',{...branch[1],fields:{...branch[1].fields,entity_update_attributes:privateName}}]};
  });
  return {...types,[privateName]:['container',packetFields],packet:['container',wrapperFields]};
}

/** @param {Buffer} body @param {number} packetId @param {{maxSteps?:number,maxNodes?:number}} [limits] */
export function readAttributeWire(body,packetId,limits) {
  const cursor=createWireCursor(body,limits);
  if(cursor.readVarInt()!==packetId)throw new WireReadError('invalidPacketId','属性包编号不匹配。');
  cursor.node(6);
  const entityId=cursor.readVarInt();
  const count=cursor.count(cursor.readVarInt());
  if(count>Math.floor(cursor.remaining/10))throw new WireReadError('invalidCount','属性数量超过剩余包体可容纳的最少字段。');
  cursor.node(count*4);
  const properties=[];
  /** @type {{raw:number,offset:number,size:number}[]} */const operationReads=[];
  for(let index=0;index<count;index++) {
    const key=cursor.readVarInt(),value=cursor.readFloat64();
    const modifierCount=cursor.count(cursor.readVarInt());
    if(modifierCount>Math.floor(cursor.remaining/10))throw new WireReadError('invalidCount','修饰符数量超过剩余包体可容纳的最少字段。');
    cursor.node(modifierCount*8);
    const modifiers=[];
    for(let item=0;item<modifierCount;item++) {
      const length=cursor.readVarInt();
      if(length<0||length>98301||length>cursor.remaining)throw new WireReadError('invalidLength','属性修饰符名称字节长度无效。');
      const uuid=cursor.readBytes(length).toString('utf8');
      if(uuid.length>32767)throw new WireReadError('invalidLength','属性修饰符名称字符数量超过上限。');
      const amount=cursor.readFloat64();
      const offset=cursor.position,raw=cursor.readVarInt();
      operationReads.push({raw,offset,size:cursor.position-offset});
      modifiers.push({uuid,amount,operation:raw>=0&&raw<=2?raw:0});
    }
    properties.push({key,value,modifiers});
  }
  cursor.expectEnd();
  return {params:{entityId,properties},operationReads,size:cursor.position};
}
