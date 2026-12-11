/** @typedef {'handshaking'|'status'|'login'|'configuration'|'play'} ProtocolState */
/** @typedef {'toClient'|'toServer'} PacketDirection */

const publicAttributeKeys=Object.freeze([
  'generic.armor','generic.armor_toughness','generic.attack_damage','generic.attack_knockback','generic.attack_speed',
  'player.block_break_speed','player.block_interaction_range','player.entity_interaction_range',
  'generic.fall_damage_multiplier','generic.flying_speed','generic.follow_range','generic.gravity',
  'generic.jump_strength','generic.knockback_resistance','generic.luck','generic.max_absorption','generic.max_health',
  'generic.movement_speed','generic.safe_fall_distance','generic.scale','zombie.spawn_reinforcements','generic.step_height'
]);
const attributeKeys=Object.freeze([
  'generic.armor','generic.armor_toughness','generic.attack_damage','generic.attack_knockback','generic.attack_speed',
  'player.block_break_speed','player.block_interaction_range','generic.burning_time','generic.explosion_knockback_resistance',
  'player.entity_interaction_range','generic.fall_damage_multiplier','generic.flying_speed','generic.follow_range',
  'generic.gravity','generic.jump_strength','generic.knockback_resistance','generic.luck','generic.max_absorption',
  'generic.max_health','player.mining_efficiency','generic.movement_efficiency','generic.movement_speed',
  'generic.oxygen_bonus','generic.safe_fall_distance','generic.scale','player.sneaking_speed','zombie.spawn_reinforcements',
  'generic.step_height','player.submerged_mining_speed','player.sweeping_damage_ratio','generic.water_movement_efficiency'
]);

export class PacketSemanticsError extends Error {
  /** @param {string} field @param {boolean} fromWire @param {string} [code] @param {string} [message] */
  constructor(field,fromWire,code='invalidSignedByte',message=undefined) {
    super(message??(fromWire?'目标有符号字节需要完整的0至255 wire值。':'目标有符号字节参数必须为-128至127的整数。'));
    this.name='PacketSemanticsError';this.code=code;this.field=field;
  }
}

/** @param {ProtocolState} state @param {PacketDirection} direction @param {Record<string,any>} types @param {any} packetType */
export function validatePacketSemanticsCatalog(state,direction,types,packetType) {
  if(state!=='play'||direction!=='toClient'||packetType===undefined)return;
  /** @param {any} definition @returns {any} */
  function resolve(definition) {
    const visited=new Set();
    while(typeof definition==='string'&&Object.hasOwn(types,definition)) {
      if(visited.has(definition))throw new PacketSemanticsError('properties[].key',true,'invalidAttributeCatalog','属性描述符包含循环别名。');
      if(types[definition]==='native')break;
      visited.add(definition);definition=types[definition];
    }
    return definition;
  }
  /** @param {any} definition @param {string} name */
  function field(definition,name) {
    const container=resolve(definition);
    return Array.isArray(container)&&container[0]==='container'&&Array.isArray(container[1])?
      container[1].find(/** @param {any} item */item=>item?.name===name)?.type:undefined;
  }
  const properties=resolve(field(packetType,'properties'));
  const key=resolve(field(Array.isArray(properties)&&properties[0]==='array'?properties[1]?.type:undefined,'key'));
  const mapper=Array.isArray(key)&&key[0]==='mapper'?key[1]:null;
  const mappings=mapper?.mappings;
  if(resolve(mapper?.type)!=='varint'||!mappings||typeof mappings!=='object'||Array.isArray(mappings)||
    Reflect.ownKeys(mappings).length!==publicAttributeKeys.length||publicAttributeKeys.some((name,id)=>
      !Object.hasOwn(mappings,String(id))||mappings[String(id)]!==name))
    throw new PacketSemanticsError('properties[].key',true,'invalidAttributeCatalog','属性描述符必须保持固定公开版本的22项 VarInt 映射。');
}

/** @param {unknown} value @param {string} field @param {boolean} fromWire */
function signedByte(value,field,fromWire) {
  const minimum=fromWire?0:-128,maximum=fromWire?255:127;
  if(typeof value!=='number'||!Number.isInteger(value)||value<minimum||value>maximum)throw new PacketSemanticsError(field,fromWire);
  return fromWire?(value>127?value-256:value):(value<0?value+256:value);
}

/** @param {any} value @param {string} field @param {boolean} fromWire */
function attributeKey(value,field,fromWire) {
  const keys=fromWire?publicAttributeKeys:attributeKeys;
  const id=typeof value==='string'?keys.indexOf(value):value;
  if(typeof id!=='number'||!Number.isInteger(id)||id<0||id>2147483647)throw new PacketSemanticsError(field,fromWire,'invalidAttributeKey',
    fromWire?'属性 key 必须来自固定公开映射或非负32位编号。':'属性 key 必须为 Java 1.21.1 属性名称或非负32位编号。');
  return fromWire?(attributeKeys[id]??id):id;
}

/** @param {unknown} value @param {string} field @param {boolean} fromWire */
function attributeOperation(value,field,fromWire) {
  const minimum=fromWire?-2147483648:0,maximum=fromWire?2147483647:2;
  if(typeof value!=='number'||!Number.isInteger(value)||value<minimum||value>maximum)throw new PacketSemanticsError(field,fromWire,'invalidAttributeOperation',
    fromWire?'属性操作必须为完整的有符号32位 VarInt。':'属性操作必须为0、1或2。');
  return fromWire&&!(value>=0&&value<=2)?0:value;
}

/** @param {Record<string,any>} params @param {boolean} fromWire @returns {Record<string,any>} */
function attributeParameters(params,fromWire) {
  if(!Array.isArray(params.properties))throw new PacketSemanticsError('properties',fromWire,'invalidAttributes','属性包必须包含属性序列。');
  const properties=params.properties.map((property,index)=>{
    const field='properties['+index+'].key';
    if(!property||typeof property!=='object'||Array.isArray(property))throw new PacketSemanticsError(field,fromWire,'invalidAttributes','属性序列成员必须为对象。');
    if(!Array.isArray(property.modifiers))throw new PacketSemanticsError('properties['+index+'].modifiers',fromWire,'invalidAttributes','属性必须包含修饰符序列。');
    const modifiers=property.modifiers.map(/** @param {any} modifier @param {number} item */(modifier,item)=>{
      const operationField='properties['+index+'].modifiers['+item+'].operation';
      if(!modifier||typeof modifier!=='object'||Array.isArray(modifier))throw new PacketSemanticsError(operationField,fromWire,'invalidAttributes','修饰符序列成员必须为对象。');
      return {...modifier,operation:attributeOperation(modifier.operation,operationField,fromWire)};
    });
    return {...property,key:attributeKey(property.key,field,fromWire),modifiers};
  });
  return {...params,properties};
}

/** @param {ProtocolState} state @param {PacketDirection} direction @param {string} name @param {Record<string,any>} params @param {boolean} fromWire @returns {Record<string,any>} */
function mapParameters(state,direction,name,params,fromWire) {
  if(state!=='play'||direction!=='toClient')return params;
  // 固定公开表仍为旧22项；只转换本包的属性编号，不改变其他注册字段。
  if(name==='entity_update_attributes')return attributeParameters(params,fromWire);
  // 官方set_slot读signed byte；共享ContainerID及完整库存包仍保持u8。
  if(name==='set_slot')return {...params,windowId:signedByte(params.windowId,'windowId',fromWire)};
  if(name!=='login'&&name!=='respawn')return params;
  const worldState=params.worldState;
  if(!worldState||typeof worldState!=='object'||Array.isArray(worldState))throw new PacketSemanticsError('worldState.previousGamemode',fromWire);
  // 保留原始signed byte；是否对应GameType或null由玩家领域解释。
  return {...params,worldState:{...worldState,previousGamemode:signedByte(worldState.previousGamemode,'worldState.previousGamemode',fromWire)}};
}

/** @param {ProtocolState} state @param {PacketDirection} direction @param {string} name @param {Record<string,any>} params */
export function fromWirePacketParameters(state,direction,name,params) {return mapParameters(state,direction,name,params,true);}
/** @param {ProtocolState} state @param {PacketDirection} direction @param {string} name @param {Record<string,any>} params */
export function toWirePacketParameters(state,direction,name,params) {return mapParameters(state,direction,name,params,false);}
