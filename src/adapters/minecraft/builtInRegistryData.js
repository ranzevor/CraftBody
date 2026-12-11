import data from './data/built-in-registries-1.21.1.json' with { type:'json' };
import { resourceLocation } from '../../contracts/resource-location.js';

if(data.gameVersion!=='1.21.1'||data.protocolVersion!==767||data.dataVersion!==3955||data.registries.length<1||data.registries.length>512)
  throw new TypeError('内置注册目录与Java 1.21.1不匹配。');
/** @type {Map<string,readonly string[]>} */const entries=new Map();
for(const table of data.registries){
  if(resourceLocation(table.registryRef)!==table.registryRef||entries.has(table.registryRef)||table.entryRefs.length>131072
    ||new Set(table.entryRefs).size!==table.entryRefs.length||table.entryRefs.some(ref=>resourceLocation(ref)!==ref))
    throw new TypeError('内置注册目录缺少唯一且完整的资源位置。');
  entries.set(table.registryRef,Object.freeze([...table.entryRefs]));
}
/** @type {import('../../contracts/server-tags.js').BuiltInRegistryCatalog} */
export const minecraftBuiltInRegistryCatalog=Object.freeze({gameVersion:'1.21.1',protocolVersion:767,dataVersion:3955,
  registryRefs:Object.freeze([...entries.keys()]),entriesByRegistry:registryRef=>entries.get(registryRef)??null});
