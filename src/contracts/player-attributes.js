/** @typedef {Readonly<{id:number,key:string,registeredBase:number,playerBase:number|null,minimum:number,maximum:number,syncable:boolean}>} AttributeDefinition */
/** @typedef {Readonly<{id:string,amount:number,operation:number}>} AttributeModifier */
/** @typedef {Readonly<{kind:'default'|'server'|'previousEntity',sequence:number|null,receivedBase:number|null}>} AttributeSource */
/** @typedef {Readonly<{id:number,key:string,base:number,value:number,instantiated:boolean,source:AttributeSource,modifiers:readonly AttributeModifier[]}>} AttributeSnapshot */
/** 临时移除服务器同名修饰后计算本地冲刺速度，保留服务器属性镜像及输入线序。
 * @typedef {(sprinting:boolean)=>number} MovementSpeedProjection */

/** @type {[key:string,registeredBase:number,playerBase:number|null,minimum:number,maximum:number,syncable:boolean][]} */
const rows=[
  ["generic.armor",0,0,0,30,true],
  ["generic.armor_toughness",0,0,0,20,true],
  ["generic.attack_damage",2,1,0,2048,false],
  ["generic.attack_knockback",0,0,0,5,false],
  ["generic.attack_speed",4,4,0,1024,true],
  ["player.block_break_speed",1,1,0,1024,true],
  ["player.block_interaction_range",4.5,4.5,0,64,true],
  ["generic.burning_time",1,1,0,1024,true],
  ["generic.explosion_knockback_resistance",0,0,0,1,true],
  ["player.entity_interaction_range",3,3,0,64,true],
  ["generic.fall_damage_multiplier",1,1,0,100,true],
  ["generic.flying_speed",0.4,null,0,1024,true],
  ["generic.follow_range",32,null,0,2048,false],
  ["generic.gravity",0.08,0.08,-1,1,true],
  ["generic.jump_strength",0.41999998688697815,0.41999998688697815,0,32,true],
  ["generic.knockback_resistance",0,0,0,1,false],
  ["generic.luck",0,0,-1024,1024,true],
  ["generic.max_absorption",0,0,0,2048,true],
  ["generic.max_health",20,20,1,1024,true],
  ["player.mining_efficiency",0,0,0,1024,true],
  ["generic.movement_efficiency",0,0,0,1,true],
  ["generic.movement_speed",0.7,0.10000000149011612,0,1024,true],
  ["generic.oxygen_bonus",0,0,0,1024,true],
  ["generic.safe_fall_distance",3,3,-1024,1024,true],
  ["generic.scale",1,1,0.0625,16,true],
  ["player.sneaking_speed",0.3,0.3,0,1,true],
  ["zombie.spawn_reinforcements",0,null,0,1,false],
  ["generic.step_height",0.6,0.6,0,10,true],
  ["player.submerged_mining_speed",0.2,0.2,0,20,true],
  ["player.sweeping_damage_ratio",0,0,0,1,true],
  ["generic.water_movement_efficiency",0,0,0,1,true]
];

/** @type {readonly AttributeDefinition[]} */
export const minecraft1211Attributes=Object.freeze(rows.map(([key,registeredBase,playerBase,minimum,maximum,syncable],id)=>Object.freeze({id,key,registeredBase,playerBase,minimum,maximum,syncable})));
