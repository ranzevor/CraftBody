import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { createComponentDecodeBudget } from './componentDecodeBudget.js';
import { createComponentDomainOps } from './componentDomainOps.js';
import { decodeFlatComponentDomain } from './componentFlat.js';
import { literalGameText } from './gameText.js';

/** @typedef {import('../../contracts/nbt-data.js').NbtData} Tag */
/** @typedef {import('../../contracts/world-state.js').WorldBlockValue} Cell */
/** @typedef {import('../../contracts/player-content.js').SignSide} Side */
const types=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:block_entity_type');

/** @param {Tag|undefined} tag @returns {string[]|null} */
function linesOf(tag){
  const rows=tag?.value?.value;
  return tag?.type==='list'&&tag.value?.type==='string'&&Array.isArray(rows)&&rows.length===4&&
    rows.every(row=>typeof row==='string')?rows:null;
}

/** 只解码本次视线已经确认的那一面。服务端告示牌更新包的根标签可以不含坐标和方块实体名。
 * @param {Cell} cell @param {Side} side @param {boolean} filterText */
export function readSignLines(cell,side,filterText){
  const input=cell.blockEntityInput,name=cell.rule?.name;
  if(!name?.endsWith('_sign')||cell.blockEntityInputCoverage!=='received'||input?.nbt?.type!=='compound'||
    input.position.x!==cell.position.x||input.position.y!==cell.position.y||input.position.z!==cell.position.z||
    (side!=='front'&&side!=='back')||side==='back'&&name.endsWith('_wall_sign'))return null;
  const hanging=name.endsWith('_hanging_sign');
  if(types?.[input.typeId]!== (hanging?'minecraft:hanging_sign':'minecraft:sign'))return null;
  const face=input.nbt.value?.[side+'_text'];
  if(face?.type!=='compound'||!face.value)return null;
  const messages=linesOf(face.value.messages);
  if(!messages)return null;
  const selected=filterText&&Object.hasOwn(face.value,'filtered_messages')?linesOf(face.value.filtered_messages):messages;
  if(!selected)return null;
  const lines=[],budget=createComponentDecodeBudget();
  let truncated=false;
  try{
    for(const value of selected){
      const ops=createComponentDomainOps('nbt',{type:'string',value},budget);
      const row=literalGameText(decodeFlatComponentDomain(ops,ops.root),hanging?60:90);
      if(!row)return null;
      const line=row.text.split(/[\r\n\u2028\u2029]/u,1)[0];
      lines.push(line);
      truncated||=row.truncated||line!==row.text;
    }
  }catch{return null;}
  return Object.freeze({lines:Object.freeze(lines),truncated});
}
