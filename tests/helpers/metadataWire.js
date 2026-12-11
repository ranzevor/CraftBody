import { particleTypes } from './particleWire.js';

export function metadataTypes() {
  const names=['byte','int','long','float','string','component','optional_component','item_stack','boolean','rotations',
    'block_pos','optional_block_pos','direction','optional_uuid','block_state','optional_block_state','compound_tag',
    'particle','particles','villager_data','optional_unsigned_int','pose','cat_variant','wolf_variant','frog_variant',
    'optional_global_pos','painting_variant','sniffer_state','armadillo_state','vector3','quaternion'];
  const fields=Object.fromEntries(names.map(name=>[name,'void']));
  Object.assign(fields,{byte:'i8',int:'varint',long:'varlong',float:'f32',string:'string',component:'anonymousNbt',
    optional_component:['option','anonymousNbt'],boolean:'bool',block_pos:'position',optional_block_pos:['option','position'],
    optional_uuid:['option','UUID'],compound_tag:'anonymousNbt',particle:'Particle',
    particles:['array',{countType:'varint',type:'Particle'}],pose:'varint',optional_global_pos:['option','string']});
  return {...particleTypes(),string:['pstring',{countType:'varint'}],position:['bitfield',[
    {name:'x',size:26,signed:true},{name:'z',size:26,signed:true},{name:'y',size:12,signed:true}]],
    entityMetadataEntry:['container',[{name:'key',type:'u8'},{name:'type',type:['mapper',{type:'varint',mappings:Object.fromEntries(names.map((name,id)=>[id,name]))}]},
      {name:'value',type:['switch',{compareTo:'type',fields}]}]],
    entityMetadata:['entityMetadataLoop',{endVal:255,type:'entityMetadataEntry'}]};
}
export function metadataData() {
  return {version:{minecraftVersion:'1.21.1',version:767,dataVersion:3955},protocol:{types:metadataTypes(),play:{toClient:{types:{
    packetMetadata:['container',[{name:'entityId',type:'varint'},{name:'metadata',type:'entityMetadata'}]],
    packetEcho:['container',[{name:'value',type:'u8'}]],packet:['container',[
      {name:'name',type:['mapper',{type:'varint',mappings:{88:'entity_metadata',1:'echo'}}]},
      {name:'params',type:['switch',{compareTo:'name',fields:{entity_metadata:'packetMetadata',echo:'packetEcho'}}]}]]
  }}}}};
}
/** @param {number} value */
export function metadataVarInt(value) {
  const bytes=[];do{const part=value&127;value>>>=7;bytes.push(value?part|128:part);}while(value);return Buffer.from(bytes);
}
