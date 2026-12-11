import { WireReadError } from './wireCursor.js';
import { descriptorArray, descriptorRecord } from './wireDescriptorData.js';

const names=Object.freeze(["angry_villager","block","block_marker","bubble","cloud","crit","damage_indicator","dragon_breath","dripping_lava","falling_lava","landing_lava","dripping_water","falling_water","dust","dust_color_transition","effect","elder_guardian","enchanted_hit","enchant","end_rod","entity_effect","explosion_emitter","explosion","gust","small_gust","gust_emitter_large","gust_emitter_small","sonic_boom","falling_dust","firework","fishing","flame","infested","cherry_leaves","sculk_soul","sculk_charge","sculk_charge_pop","soul_fire_flame","soul","flash","happy_villager","composter","heart","instant_effect","item","vibration","item_slime","item_cobweb","item_snowball","large_smoke","lava","mycelium","note","poof","portal","rain","smoke","white_smoke","sneeze","spit","squid_ink","sweep_attack","totem_of_undying","underwater","splash","witch","bubble_pop","current_down","bubble_column_up","nautilus","dolphin","campfire_cosy_smoke","campfire_signal_smoke","dripping_honey","falling_honey","landing_honey","falling_nectar","falling_spore_blossom","ash","crimson_spore","warped_spore","spore_blossom_air","dripping_obsidian_tear","falling_obsidian_tear","landing_obsidian_tear","reverse_portal","white_ash","small_flame","snowflake","dripping_dripstone_lava","falling_dripstone_lava","dripping_dripstone_water","falling_dripstone_water","glow_squid_ink","glow","wax_on","wax_off","electric_spark","scrape","shriek","egg_crack","dust_plume","trial_spawner_detected_player","trial_spawner_detected_player_ominous","vault_connection","dust_pillar","ominous_spawning","raid_omen","trial_omen"]);
const payloadNames=Object.freeze(['block','block_marker','falling_dust','dust_pillar','dust','dust_color_transition','entity_effect','item','sculk_charge','shriek','vibration']);
/** @param {string} message @returns {never} */
function reject(message){throw new WireReadError('invalidParticleCatalog',message);}
/** @param {unknown} value @param {readonly string[]} keys */
function record(value,keys){return descriptorRecord(value,keys,'invalidParticleCatalog');}
/** @param {unknown} value @param {number} size */
function array(value,size){return descriptorArray(value,size,'invalidParticleCatalog');}
/** @param {any} definition @param {readonly string[]} fieldNames @param {readonly string[]} fieldTypes */
function container(definition,fieldNames,fieldTypes) {
  const pair=array(definition,2);if(pair[0]!=='container')reject('粒子参数需要固定容器。');
  const rows=array(pair[1],fieldNames.length).map(row=>record(row,['name','type']));
  if(rows.some((row,index)=>row.name!==fieldNames[index]||row.type!==fieldTypes[index]))reject('粒子参数字段布局与固定Java 1.21.1表不一致。');
  return rows;
}
/** @param {Record<string,any>} types */
export function validateParticleTypes(types) {
  const position=array(types.position,2);if(position[0]!=='bitfield')reject('粒子方块来源需要固定packed BlockPos。');
  const fields=array(position[1],3).map(row=>record(row,['name','size','signed']));
  if(fields.some((field,index)=>field.name!==['x','z','y'][index]||field.size!==[26,26,12][index]||field.signed!==true))reject('粒子BlockPos位布局无效。');
}

/** 固定来源表保持原样；网络颜色字段与已注册类型由私有描述符解释。 @param {any} definition */
export function prepareParticleWire(definition) {
  const pair=array(definition,2);if(pair[0]!=='container')reject('Particle需要固定容器。');
  const rows=array(pair[1],2).map(row=>record(row,['name','type']));
  if(rows[0].name!=='type'||rows[1].name!=='data')reject('Particle字段布局无效。');
  const map=array(rows[0].type,2),branch=array(rows[1].type,2);
  if(map[0]!=='mapper'||branch[0]!=='switch')reject('Particle需要固定编号映射和参数分支。');
  const mapper=record(map[1],['type','mappings']),selector=record(branch[1],['compareTo','fields']);
  const mappings=record(mapper.mappings,names.map((_,index)=>String(index))),fields=record(selector.fields,payloadNames);
  if(mapper.type!=='varint'||selector.compareTo!=='type'||names.some((name,index)=>mappings[String(index)]!==name))reject('Particle需要固定109项来源目录。');
  for(const key of ['block','block_marker','falling_dust','dust_pillar'])if(fields[key]!=='varint')reject('块粒子字段类型无效。');
  if(fields.entity_effect!=='i32'||fields.item!=='Slot'||fields.sculk_charge!=='f32'||fields.shriek!=='varint')reject('粒子标量或物品字段类型无效。');
  container(fields.dust,['red','green','blue','scale'],Array(4).fill('f32'));
  const transition=container(fields.dust_color_transition,['fromRed','fromGreen','fromBlue','scale','toRed','toGreen','toBlue'],Array(7).fill('f32'));
  const vibration=array(fields.vibration,2);if(vibration[0]!=='container')reject('振动粒子需要固定容器。');
  const vibrationRows=array(vibration[1],3).map(row=>record(row,['name','type']));
  if(vibrationRows.some((row,index)=>row.name!==['positionType','position','ticks'][index])||vibrationRows[2].type!=='varint')reject('振动字段布局无效。');
  const sourceMapper=array(vibrationRows[0].type,2),sourceBranch=array(vibrationRows[1].type,2);
  if(sourceMapper[0]!=='mapper'||sourceBranch[0]!=='switch')reject('振动来源需要编号映射与分支。');
  const sourceOptions=record(sourceMapper[1],['type','mappings']),sourceMappings=record(sourceOptions.mappings,['0','1']);
  const destination=record(sourceBranch[1],['compareTo','fields']),destinationFields=record(destination.fields,['block','entity']);
  if(sourceOptions.type!=='varint'||sourceMappings['0']!=='block'||sourceMappings['1']!=='entity'||destination.compareTo!=='positionType'||destinationFields.block!=='position')reject('振动来源布局无效。');
  container(destinationFields.entity,['entityId','entityEyeHeight'],['varint','f32']);
  const privateMappings={...mappings,102:'trial_spawner_detection',103:'trial_spawner_detection_ominous'};
  /** @type {Record<string,any>} */const privateFields={...fields,dust_color_transition:['container',[...transition.slice(0,3),...transition.slice(4),transition[3]]],
    item:['particleItem',{type:'Slot'}],vibration:['container',[
      {...vibrationRows[0],type:['mapper',{...sourceOptions,rejectUnknown:true,unknownErrorCode:'unknownVibrationSource'}]},
      vibrationRows[1],vibrationRows[2]
    ]]};
  for(const key of ['block','block_marker','falling_dust','dust_pillar'])privateFields[key]=['particleBlockState',{}];
  return ['container',[
    {...rows[0],type:['mapper',{...mapper,mappings:privateMappings,rejectUnknown:true,unknownErrorCode:'unknownParticleType'}]},
    {...rows[1],type:['switch',{...selector,fields:privateFields}]}
  ]];
}

/** @param {Record<string,any>} types @param {string} root @param {string} name */
export function validateParticlePacket(types,root,name) {
  if(name==='world_particles') {
    container(types[root],['longDistance','x','y','z','offsetX','offsetY','offsetZ','velocityOffset','amount','particle'],
      ['bool','f64','f64','f64','f32','f32','f32','f32','i32','Particle']);return;
  }
  if(name!=='explosion')reject('粒子包名称无效。');
  const pair=array(types[root],2);if(pair[0]!=='container')reject('爆炸包需要固定容器。');
  const rows=array(pair[1],12).map(row=>record(row,['name','type']));
  const expectedNames=['x','y','z','radius','affectedBlockOffsets','playerMotionX','playerMotionY','playerMotionZ',
    'block_interaction_type','small_explosion_particle','large_explosion_particle','sound'];
  const expectedTypes=['f64','f64','f64','f32',null,'f32','f32','f32','varint','Particle','Particle','ItemSoundHolder'];
  if(rows.some((row,index)=>row.name!==expectedNames[index]||index!==4&&row.type!==expectedTypes[index]))reject('爆炸包字段布局与固定Java 1.21.1表不一致。');
  const offsets=array(rows[4].type,2);if(offsets[0]!=='array')reject('爆炸方块偏移需要数组。');
  const options=record(offsets[1],['countType','type']);if(options.countType!=='varint')reject('爆炸偏移需要signed VarInt计数。');
  container(options.type,['x','y','z'],['i8','i8','i8']);
  const holder=array(types.ItemSoundHolder,2);if(holder[0]!=='registryEntryHolder')reject('爆炸声音需要注册Holder。');
  const holderOptions=record(holder[1],['baseName','otherwise']),inline=record(holderOptions.otherwise,['name','type']);
  if(holderOptions.baseName!=='soundId'||inline.name!=='data'||inline.type!=='ItemSoundEvent')reject('声音Holder布局无效。');
  const event=array(types.ItemSoundEvent,2);if(event[0]!=='container')reject('声音事件需要固定容器。');
  const sound=array(event[1],2).map(row=>record(row,['name','type'])),range=array(sound[1].type,2);
  if(sound[0].name!=='soundName'||sound[0].type!=='string'||sound[1].name!=='fixedRange'||range[0]!=='option'||range[1]!=='f32')reject('声音事件字段布局无效。');
}
