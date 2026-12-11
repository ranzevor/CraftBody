import { WireReadError } from './wireCursor.js';

/** 修正固定公开目录中两种边界时长字段，原目录保持不变。
 * @param {Record<string,any>} types @param {ReadonlyMap<string,string>} parameters */
export function prepareBorderWireCatalog(types,parameters) {
  const layouts={
    initialize_world_border:['x','z','oldDiameter','newDiameter','speed','portalTeleportBoundary','warningBlocks','warningTime'],
    world_border_lerp_size:['oldDiameter','newDiameter','speed']
  };
  /** @type {Map<string,string>} */const roots=new Map();
  let corrected={...types};
  for(const [name,names] of Object.entries(layouts)) {
    const root=parameters.get(name);if(root===undefined)continue;
    const descriptor=types[root],fields=descriptor?.[0]==='container'?descriptor[1]:null;
    if(!Array.isArray(descriptor)||descriptor.length!==2||!Array.isArray(fields)||fields.length!==names.length
      ||fields.some((field,index)=>field?.name!==names[index]||field.anon||field.type!==(index<(name==='initialize_world_border'?4:2)?'f64':'varint')))
      throw new WireReadError('invalidBorderCatalog','边界包字段与固定公开版本不匹配。');
    const replacement='craftBodyBorder_'+name;
    if(Object.hasOwn(types,replacement))throw new WireReadError('invalidBorderCatalog','边界专用描述符名称已被占用。');
    corrected[replacement]=['container',fields.map(field=>field.name==='speed'?{...field,type:'varlong'}:{...field})];
    roots.set(name,replacement);
  }
  if(roots.size) {
    const wrapper=types.packet,fields=wrapper?.[0]==='container'?wrapper[1]:null,branch=fields?.[1]?.type;
    if(!Array.isArray(fields)||fields.length!==2||fields[0]?.name!=='name'||fields[1]?.name!=='params'||branch?.[0]!=='switch')
      throw new WireReadError('invalidBorderCatalog','边界包需要具名参数入口。');
    corrected.packet=['container',fields.map(field=>field.name==='params'?{...field,type:['switch',{...branch[1],fields:{...branch[1].fields,...Object.fromEntries(roots)}}]}:{...field})];
  }
  return {types:corrected,roots};
}
