import { types } from 'node:util';
import { readDataRecord } from '../../contracts/data-record.js';
import { hasTreatmentOutline } from '../../contracts/treatment.js';
import { BlockRulesError } from '../../contracts/block-rules.js';
import { resourceLocation } from '../../contracts/resource-location.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { fixedCollisionCoordinates, translatedCollisionCoordinates } from './collisionCoordinateData.js';

/** @typedef {import('../../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../../contracts/block-rules.js').BlockCollisionContext} Context */
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message){throw new BlockRulesError(code,message);}
/** @param {unknown} value @param {number} min @param {number} max @returns {number} */
function integer(value,min,max) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)reject('invalidBlockRules','方块规则整数超出范围。');
  return value;
}
/** @param {unknown} raw @param {readonly string[]} keys @param {boolean} [publicVersion] */
function select(raw,keys,publicVersion=false) {
  if(!raw||typeof raw!=='object'||types.isProxy(raw)||Array.isArray(raw)||!publicVersion&&![Object.prototype,null].includes(Object.getPrototypeOf(raw)))reject('invalidBlockRules','方块规则需要普通数据对象。');
  /** @type {Record<string,any>} */const copy={};
  for(const key of keys) {
    const value=Object.getOwnPropertyDescriptor(raw,key);
    if(!value||!Object.hasOwn(value,'value'))reject('invalidBlockRules','方块规则字段缺失或包含访问器。');
    Object.defineProperty(copy,key,{value:value.value,enumerable:true});
  }
  return copy;
}
/** @param {unknown} raw @param {number} maximum @returns {unknown[]} */
function array(raw,maximum) {
  if(!Array.isArray(raw)||types.isProxy(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length>maximum)reject('invalidBlockRules','方块规则数组必须有界且连续。');
  const keys=Reflect.ownKeys(raw);
  if(keys.length!==raw.length+1||keys[raw.length]!=='length')reject('invalidBlockRules','方块规则数组不能含空缺或额外字段。');
  return Array.from({length:raw.length},(_,index)=>{
    const value=Object.getOwnPropertyDescriptor(raw,String(index));
    if(!value||!Object.hasOwn(value,'value'))reject('invalidBlockRules','方块规则数组不能包含访问器。');
    return value.value;
  });
}
/** @param {unknown} raw @returns {readonly Box[]} */
function boxes(raw) {
  return Object.freeze(array(raw,128).map(raw=>{
    const values=array(raw,6);
    if(values.length!==6||values.some(value=>typeof value!=='number'||!Number.isFinite(value)||value< -1||value>2))reject('invalidBlockShape','方块形状需要六个有界有限坐标。');
    const [minX,minY,minZ,maxX,maxY,maxZ]=/** @type {number[]} */(values);
    if(minX>=maxX||minY>=maxY||minZ>=maxZ)reject('invalidBlockShape','方块形状必须有正体积。');
    return Object.freeze({minX,minY,minZ,maxX,maxY,maxZ});
  }));
}
/** @param {readonly Box[]} shapes @param {number} x @param {number} y @param {number} z */
function translated(shapes,x,y,z) {
  return Object.freeze(shapes.map(box=>Object.freeze({minX:box.minX+x,minY:box.minY+y,minZ:box.minZ+z,maxX:box.maxX+x,maxY:box.maxY+y,maxZ:box.maxZ+z})));
}
/** @param {unknown} raw @param {number} length */
function property(raw,length) {
  const value=select(raw,['name','type','num_values']);
  if(typeof value.name!=='string'||!/^[a-z][a-z0-9_]*$/.test(value.name)||!['bool','int','enum'].includes(value.type))reject('invalidBlockProperty','方块属性名称或类型无效。');
  const count=integer(value.num_values,1,length);
  const values=value.type==='bool'?['true','false']:array(select(raw,['values']).values,count).map(value=>{
    if(typeof value!=='string'||!value.length)reject('invalidBlockProperty','方块属性值需要非空文本。');
    return value;
  });
  if(values.length!==count||new Set(values).size!==count)reject('invalidBlockProperty','方块属性值数量或唯一性无效。');
  return Object.freeze({name:value.name,values:Object.freeze(values)});
}
/** @param {Context} raw @returns {Context} */
function collisionContext(raw) {
  const input=select(raw,['entityBottom','descending','fallDistance','canWalkOnPowderSnow','canStandOnWater','canStandOnLava']);
  for(const name of ['entityBottom','fallDistance'])if(input[name]!==null&&(typeof input[name]!=='number'||!Number.isFinite(input[name])||name==='fallDistance'&&input[name]<0))reject('invalidCollisionContext','碰撞上下文数值无效。');
  for(const name of ['descending','canWalkOnPowderSnow','canStandOnWater','canStandOnLava'])if(input[name]!==null&&typeof input[name]!=='boolean')reject('invalidCollisionContext','碰撞上下文布尔来源无效。');
  const fluid=Object.getOwnPropertyDescriptor(raw,'aboveFluidKind'),entity=Object.getOwnPropertyDescriptor(raw,'blockEntityShape');
  if(fluid){if(!Object.hasOwn(fluid,'value')||![undefined,null,'water','lava'].includes(fluid.value))reject('invalidCollisionContext','上方流体来源无效。');input.aboveFluidKind=fluid.value;}
  if(entity){
    if(!Object.hasOwn(entity,'value'))reject('invalidCollisionContext','方块实体形状不能使用访问器。');
    if(entity.value===undefined||entity.value===null)input.blockEntityShape=entity.value;
    else input.blockEntityShape=boxes(array(entity.value,128).map(raw=>{
      const value=select(raw,['minX','minY','minZ','maxX','maxY','maxZ']);return [value.minX,value.minY,value.minZ,value.maxX,value.maxY,value.maxZ];
    }));
  }
  return Object.freeze(/** @type {Context} */(/** @type {unknown} */(input)));
}
/** @param {number} x @param {number} z @param {number} limit */
function offset(x,z,limit) {
  const seed=BigInt(Math.imul(x,3129871))^BigInt.asIntN(64,BigInt(z)*116129781n);
  const mixed=BigInt.asIntN(64,seed*seed*42317861n+seed*11n)>>16n;
  const component=/** @param {number} shift */shift=>Math.max(-limit,Math.min(limit,(Math.fround(Number((mixed>>BigInt(shift))&15n)/15)-0.5)*0.5));
  return {x:component(0),z:component(8)};
}
const blockNames = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:block');
const cube=boxes([[0,0,0,1,1,1]]);
const powderFall=boxes([[0,0,0,1,0.8999999761581421,1]]);
const scaffoldingBottom=boxes([[0,0,0,1,0.125,1]]);
const liquidSurface=boxes([[0,0,0,1,0.8888888888888888,1]]);
const empty=Object.freeze(/** @type {Box[]} */([]));
// 这些 1.21.1 设施的选取轮廓与静态碰撞形状相同。砂轮的两个入口也按同一朝向取形状。
const stationShapes=new Set(['stonecutter','smithing_table','brewing_stand','crafter',
  'anvil','chipped_anvil','damaged_anvil','grindstone','loom','beacon','cartography_table','enchanting_table']
  .map(name=>'minecraft:'+name));
const waterPlants=new Set(['minecraft:seagrass','minecraft:tall_seagrass','minecraft:kelp','minecraft:kelp_plant','minecraft:bubble_column']);

/** 复制公开版本数据；库对象和可变原数据不进入世界核心。 @param {{version:unknown,blocks:unknown,collisionShapes:unknown}} source @returns {import('../../contracts/block-rules.js').BlockRulesPort} */
export function createMinecraftBlockRules(source) {
  const input=readDataRecord(source,['version','blocks','collisionShapes']),version=select(input.version,['type','minecraftVersion','version','dataVersion'],true);
  if(version.type!=='pc'||version.minecraftVersion!=='1.21.1'||version.version!==767||version.dataVersion!==3955)reject('unsupportedBlockRulesVersion','方块规则必须来自Java 1.21.1固定数据。');
  const shapeSource=readDataRecord(input.collisionShapes,['blocks','shapes']);
  /** @type {Map<number,readonly Box[]>} */const shapeCache=new Map();
  /** @param {number} id */
  function shape(id) {
    let existing=shapeCache.get(id);
    if(!existing){existing=boxes(select(shapeSource.shapes,[String(id)])[String(id)]);shapeCache.set(id,existing);}
    return existing;
  }
  const definitions=array(input.blocks,4096).map(raw=>{
    const data=select(raw,['id','name','minStateId','maxStateId','defaultState','states','hardness','resistance','diggable','material','drops']);
    const id=integer(data.id,0,4095),minStateId=integer(data.minStateId,0,131071),maxStateId=integer(data.maxStateId,minStateId,131071),name=resourceLocation(data.name);
    integer(data.defaultState,minStateId,maxStateId);
    const properties=Object.freeze(array(data.states,16).map(raw=>property(raw,maxStateId-minStateId+1)));
    if(new Set(properties.map(value=>value.name)).size!==properties.length||properties.reduce((n,value)=>n*value.values.length,1)!==maxStateId-minStateId+1)reject('invalidBlockProperty','方块属性布局不能覆盖状态区间。');
    if(typeof data.hardness!=='number'||!Number.isFinite(data.hardness)||data.hardness< -1||typeof data.resistance!=='number'||!Number.isFinite(data.resistance)||data.resistance<0||typeof data.diggable!=='boolean'||typeof data.material!=='string')reject('invalidBlockRules','方块采掘数据无效。');
    const drops=Object.freeze(array(data.drops,4096).map(value=>integer(value,0,2147483647)));
    const harvestField=Object.getOwnPropertyDescriptor(raw,'harvestTools');
    /** @type {number[]} */let harvestTools=[];
    if(harvestField) {
      if(!Object.hasOwn(harvestField,'value'))reject('invalidBlockRules','方块工具数据不能包含访问器。');
      const tools=harvestField.value;
      if(!tools||typeof tools!=='object'||types.isProxy(tools)||![Object.prototype,null].includes(Object.getPrototypeOf(tools)))reject('invalidBlockRules','方块工具数据需要普通对象。');
      harvestTools=Reflect.ownKeys(tools).map(key=>{
        if(typeof key!=='string'||!/^(0|[1-9]\d*)$/.test(key)||Object.getOwnPropertyDescriptor(tools,key)?.value!==true)reject('invalidBlockRules','采掘工具序号或值无效。');
        return integer(Number(key),0,2147483647);
      });
    }
    const ids=select(shapeSource.blocks,[data.name])[data.name];
    const shapeIds=Object.freeze(typeof ids==='number'?Array(maxStateId-minStateId+1).fill(integer(ids,0,131071)):array(ids,maxStateId-minStateId+1).map(value=>integer(value,0,131071)));
    if(shapeIds.length!==maxStateId-minStateId+1)reject('missingBlockShape','每个方块状态都需要明确形状，不能回退到其他状态。');
    for(const id of shapeIds)shape(id);
    return Object.freeze({id,minStateId,maxStateId,defaultStateId:data.defaultState,name,properties,shapeIds,hardness:Math.fround(data.hardness),resistance:Math.fround(data.resistance),diggable:data.diggable,material:data.material,
      harvestTools:Object.freeze(harvestTools),drops});
  });
  if(!definitions.length)reject('invalidBlockRules','方块规则目录不能为空。');
  let next=0;
  const names=new Set();
  for(let index=0;index<definitions.length;index++) {
    const row=definitions[index];
    if(row.id!==index||row.minStateId!==next||names.has(row.name))reject('invalidBlockRules','方块与状态目录必须有序、连续且名称唯一。');
    names.add(row.name);next=row.maxStateId+1;
  }
  const stateCount=next;
  if(stateCount!==fixedCollisionCoordinates.stateCount)reject('invalidBlockRules','方块状态数量与1.21.1固定碰撞网格不匹配。');
  for(let stateId=0;stateId<stateCount;stateId++){const data=definition(stateId),grid=fixedCollisionCoordinates.state(stateId);if(!data)reject('invalidBlockRules','方块状态目录缺失。');
    for(const box of shape(data.shapeIds[stateId-data.minStateId]))for(const [axis,min,max] of /** @type {readonly ['x'|'y'|'z',keyof Box,keyof Box][]} */([['x','minX','maxX'],['y','minY','maxY'],['z','minZ','maxZ']]))
      if(!grid[axis].includes(box[min])||!grid[axis].includes(box[max]))reject('invalidBlockShape','方块形状端点与固定Voxel网格不匹配。');
  }
  /** @type {Map<number,Rule>} */const states=new Map();
  /** @param {number} stateId */
  function definition(stateId) {
    integer(stateId,0,stateCount-1);
    let low=0,high=definitions.length-1;
    while(low<high){const middle=Math.floor((low+high)/2);if(definitions[middle].maxStateId<stateId)low=middle+1;else high=middle;}
    return definitions[low];
  }
  /** @param {number} stateId @returns {Rule} */
  function stateById(stateId) {
    const data=definition(stateId),existing=states.get(stateId);if(existing)return existing;
    let ordinal=stateId-data.minStateId;
    /** @type {Record<string,string>} */const properties={};
    for(let index=data.properties.length-1;index>=0;index--){const prop=data.properties[index];properties[prop.name]=prop.values[ordinal%prop.values.length];ordinal=Math.floor(ordinal/prop.values.length);}
    const waterlogged=properties.waterlogged==='true',liquid=data.name==='minecraft:water'||data.name==='minecraft:lava';
    const level=liquid?Number(properties.level):0;
    if(liquid&&(!Number.isInteger(level)||level<0||level>15))reject('invalidBlockProperty','流体方块level属性无效。');
    const fluid=liquid||waterlogged||waterPlants.has(data.name)?Object.freeze({kind:/** @type {'water'|'lava'} */(data.name==='minecraft:lava'?'lava':'water'),amount:liquid?(level>=8?8:8-level):8,falling:liquid?level>=8:waterlogged&&data.name.endsWith('copper_grate'),source:!liquid||level===0}):null;
    const collisionFamily=/** @type {Rule['collisionFamily']} */(data.name==='minecraft:bamboo'||data.name==='minecraft:pointed_dripstone'?'offset':
      data.name==='minecraft:scaffolding'?'scaffolding':data.name==='minecraft:powder_snow'?'powderSnow':liquid?'liquid':
      data.name==='minecraft:moving_piston'||/(^|:)\w*shulker_box$/.test(data.name)?'blockEntity':'static');
    // 固定的 1.21.1 注册目录中，_slab 方块均使用 SlabBlock 的三种选取轮廓。
    const type = properties.type;
    const slabType = data.name.endsWith('_slab') && blockNames?.[data.id] === data.name &&
      (type === 'bottom' || type === 'top' || type === 'double') ? type : undefined;
    const value=Object.freeze({stateId,blockId:data.id,defaultStateId:data.defaultStateId,name:data.name,properties:Object.freeze(properties),isAir:['minecraft:air','minecraft:cave_air','minecraft:void_air'].includes(data.name),
      hardness:data.hardness,resistance:data.resistance,diggable:data.diggable,material:data.material,harvestTools:data.harvestTools,drops:data.drops,fluid,collisionFamily,
      ...((stationShapes.has(data.name)||hasTreatmentOutline(data.name))&&blockNames?.[data.id]===data.name&&collisionFamily==='static'?
        {observationShape:shape(data.shapeIds[stateId-data.minStateId])}:{}),
      ...(slabType === undefined ? {} : {slabType})});
    states.set(stateId,value);return value;
  }
  /** @param {number} stateId @param {import('../../contracts/kernel.js').Position} location @param {Context|null} context @returns {import('../../contracts/block-rules.js').BlockCollisionShape} */
  function collisionAt(stateId,location,context) {
    const rule=stateById(stateId),data=definition(stateId),position=readDataRecord(location,['x','y','z']);
    const x=integer(position.x,-33554432,33554431),y=integer(position.y,-2048,2047),z=integer(position.z,-33554432,33554431);
    const stateGrid=fixedCollisionCoordinates.state(stateId),special=fixedCollisionCoordinates.special;
    const known=/** @param {readonly Box[]} shapes @param {import('../../contracts/movement-collision.js').VoxelCoordinates|null} [coordinates] */(shapes,coordinates=stateGrid)=>Object.freeze({boxes:shapes,coordinates:shapes.length?coordinates:special.empty,reason:null});
    const unknown=/** @param {'contextUnavailable'|'blockEntityShapeUnavailable'} reason */reason=>Object.freeze({boxes:null,coordinates:null,reason});
    const base=shape(data.shapeIds[stateId-data.minStateId]);
    if(rule.collisionFamily==='static')return known(base);
    if(rule.collisionFamily==='offset'){const limit=rule.name==='minecraft:bamboo'?0.25:Math.fround(0.125),delta=offset(x,z,limit);return known(translated(base,delta.x+limit,0,delta.z+limit),translatedCollisionCoordinates(stateGrid,delta.x+limit,0,delta.z+limit));}
    if(!context)return unknown(rule.collisionFamily==='blockEntity'?'blockEntityShapeUnavailable':'contextUnavailable');
    context=collisionContext(context);
    const above=/** @param {number} top */top=>context.entityBottom!==null&&Number.isFinite(context.entityBottom)&&context.entityBottom>y+top-9.999999747378752e-6;
    if(rule.collisionFamily==='blockEntity'){
      if(!context.blockEntityShape)return unknown('blockEntityShapeUnavailable');
      return known(boxes(context.blockEntityShape.map(box=>[box.minX,box.minY,box.minZ,box.maxX,box.maxY,box.maxZ])),null);
    }
    if(rule.collisionFamily==='scaffolding'){
      if(context.entityBottom===null||context.descending===null)return unknown('contextUnavailable');
      if(above(1)&&!context.descending)return known(base);
      return known(rule.properties.distance!=='0'&&rule.properties.bottom==='true'&&above(0)?scaffoldingBottom:empty,special.scaffoldingBottom);
    }
    if(rule.collisionFamily==='powderSnow'){
      if(context.fallDistance===null)return unknown('contextUnavailable');
      if(Math.fround(context.fallDistance)>2.5)return known(powderFall,special.powderFall);
      if(context.canWalkOnPowderSnow===null)return unknown('contextUnavailable');
      if(!context.canWalkOnPowderSnow)return known(empty);
      if(context.entityBottom===null||context.descending===null)return unknown('contextUnavailable');
      return known(above(1)&&!context.descending?cube:empty,special.cube);
    }
    const stand=rule.fluid?.kind==='lava'?context.canStandOnLava:context.canStandOnWater;
    if(rule.properties.level!=='0'||stand===false)return known(empty);
    if(stand===null)return unknown('contextUnavailable');
    if(context.aboveFluidKind===undefined)return unknown('contextUnavailable');
    return known(context.aboveFluidKind===rule.fluid?.kind?empty:liquidSurface,special.liquidSurface);
  }
  /** @param {string} name */
  function propertiesByName(name) {
    const canonical = resourceLocation(name);
    const block = definitions.find(block => block.name === canonical);
    return block ? Object.freeze(Object.fromEntries(block.properties.map(property => [property.name, property.values]))) : null;
  }
  /** @param {string} name */
  function stateByName(name) {
    const canonical = resourceLocation(name);
    const block = definitions.find(block => block.name === canonical);
    return block ? stateById(block.defaultStateId) : null;
  }
  return Object.freeze({gameVersion:'1.21.1',protocolVersion:767,stateCount,blockCount:definitions.length,stateById,stateByName,propertiesByName,collisionAt});
}
