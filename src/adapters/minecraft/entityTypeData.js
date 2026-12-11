import data from './data/entity-types-1.21.1.json' with {type:'json'};
import { componentSelectorEntityTypes } from './componentSelectorEntityTypes.js';
import { EntityNetworkError } from '../../contracts/entity-network.js';
if(data.gameVersion!=='1.21.1'||data.protocolVersion!==767||data.dataVersion!==3955||data.types.length!==componentSelectorEntityTypes.length)
  throw new EntityNetworkError('invalidEntityCatalog','实体类型目录与1.21.1不匹配。');
const catalog=Object.freeze(data.types.map((row,index)=>{
  if(row.typeId!==index||row.name!==componentSelectorEntityTypes[index]||typeof row.fixed!=='boolean'
    ||![row.width,row.height].every(value=>Number.isFinite(value)&&value>=0&&value<=1024&&Object.is(value,Math.fround(value))))
    throw new EntityNetworkError('invalidEntityCatalog','实体类型序号或原生尺寸无效。');
  return Object.freeze({typeId:row.typeId,name:row.name,width:row.width,height:row.height,fixed:row.fixed});
}));
if(!Number.isInteger(data.defaultTypeId)||catalog[data.defaultTypeId]?.name!=='minecraft:pig')throw new EntityNetworkError('invalidEntityCatalog','实体默认类型与1.21.1不匹配。');
export const minecraftEntityTypes=Object.freeze({gameVersion:/** @type {const} */('1.21.1'),protocolVersion:767,typeCount:catalog.length,defaultTypeId:data.defaultTypeId,
  /** @param {number} typeId */
  typeById:typeId=>{if(!Number.isInteger(typeId)||typeId<0||typeId>=catalog.length)throw new EntityNetworkError('invalidEntityType','实体类型不属于固定目录。');return catalog[typeId];}
});
