import { WireReadError } from './wireCursor.js';
import { descriptorArray, descriptorRecord } from './wireDescriptorData.js';

const serializers=Object.freeze([
  'byte','int','long','float','string','component','optional_component','item_stack','boolean','rotations',
  'block_pos','optional_block_pos','direction','optional_uuid','block_state','optional_block_state','compound_tag',
  'particle','particles','villager_data','optional_unsigned_int','pose','cat_variant','wolf_variant','frog_variant',
  'optional_global_pos','painting_variant','sniffer_state','armadillo_state','vector3','quaternion'
]);

/** @param {string} message @returns {never} */
function reject(message) {throw new WireReadError('invalidMetadataCatalog',message);}
/** @param {unknown} value @param {string[]} names */
function record(value,names){return descriptorRecord(value,names,'invalidMetadataCatalog');}
/** @param {unknown} value @param {number} size @returns {any[]} */
function array(value,size){return descriptorArray(value,size,'invalidMetadataCatalog');}

/** 为固定公开Entry增加官方解码约束；不修改来源描述符。 @param {any} definition */
export function prepareMetadataEntry(definition) {
  const container=array(definition,2);if(container[0]!=='container')reject('metadata需要容器定义。');
  const fields=array(container[1],3).map(field=>record(field,['name','type']));
  if(fields.some((field,index)=>field.name!==['key','type','value'][index])||fields[0].type!=='u8')reject('metadata字段布局不符合固定Java 1.21.1表。');
  const mapping=array(fields[1].type,2),branch=array(fields[2].type,2);
  if(mapping[0]!=='mapper'||branch[0]!=='switch')reject('metadata需要mapper和switch。');
  const mapper=record(mapping[1],['type','mappings']),selector=record(branch[1],['compareTo','fields']);
  const mappings=record(mapper.mappings,serializers.map((_,index)=>String(index))),values=record(selector.fields,[...serializers]);
  const global=array(values.optional_global_pos,2);
  if(mapper.type!=='varint'||serializers.some((name,index)=>mappings[String(index)]!==name)||selector.compareTo!=='type'
    ||values.compound_tag!=='anonymousNbt'||global[0]!=='option'||global[1]!=='string')reject('metadata需要固定31项serializer及独立Compound分支。');
  return ['container',fields.map((field,index)=>index===1?{...field,type:['mapper',{...mapper,rejectUnknown:true}]}:
    index===2?{...field,type:['switch',{...selector,fields:{...values,compound_tag:['compoundNbt',{}],
      optional_global_pos:['option',['container',[{name:'dimension',type:'string'},{name:'position',type:'position'}]]]
    }}]}:field)];
}

/** @param {Record<string,any>} types @param {any} root */
export function validateMetadataPacket(types,root) {
  const definition=array(types[root],2),loop=array(types.entityMetadata,2),options=record(loop[1],['endVal','type']);
  const fields=array(definition[1],2).map(field=>record(field,['name','type']));
  if(definition[0]!=='container'||fields[0].name!=='entityId'||fields[0].type!=='varint'
    ||fields[1].name!=='metadata'||fields[1].type!=='entityMetadata'||loop[0]!=='entityMetadataLoop'
    ||options.endVal!==255||options.type!=='entityMetadataEntry')reject('metadata包入口不符合固定Java 1.21.1布局。');
}
