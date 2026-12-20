import { types } from 'node:util';
import { ordinaryMerchantItem } from '../../contracts/merchant.js';
import { readDataRecord } from '../../contracts/data-record.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';

/** @typedef {import('../../contracts/item-rules.js').BuiltinItemDefaultsPort} Defaults */
/** @typedef {Readonly<{item:string,count:number}>} Goods */
/** @typedef {Readonly<{index:number,first:Goods,second:Goods|null,output:Goods,uses:number,maxUses:number,remaining:number,disabled:boolean}>} MerchantOffer */
/** @typedef {Readonly<{windowId:number,offers:readonly (MerchantOffer|null)[]}>} MerchantOffers */

const items=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item');
const componentTypes=new Set(minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:data_component_type'));
const costs=['itemId','itemCount','addedComponentCount','components'];
const resultFields=[...costs,'removedComponentCount','removeComponents'];
const tradeFields=['inputItem1','outputItem','inputItem2','tradeDisabled','nbTradeUses','maximumNbTradeUses',
  'xp','specialPrice','priceMultiplier','demand'];
/** @param {unknown} n @param {number} [min] @param {number} [max] */
function integer(n,min=0,max=2147483647){
  if(typeof n!=='number'||!Number.isInteger(n)||n<min||n>max)throw new TypeError('报价整数越界。');
  return n;
}

/** @param {unknown} raw @param {number} limit @returns {unknown[]} */
function list(raw,limit){
  if(types.isProxy(raw)||!Array.isArray(raw)||Object.getPrototypeOf(raw)!==Array.prototype||
     raw.length>limit||Reflect.ownKeys(raw).length!==raw.length+1)throw new TypeError('报价列表格式无效。');
  return Array.from({length:raw.length},(_,i)=>{
    const field=Object.getOwnPropertyDescriptor(raw,String(i));
    if(!field||!Object.hasOwn(field,'value'))throw new TypeError('报价列表必须为连续数据。');
    return field.value;
  });
}

/** 有组件要求的成本或有差量的产物保留空索引，不将其降级为同名默认物品。
 * @param {unknown} raw @param {unknown} count @param {boolean} removal @param {Set<string>} seen */
function components(raw,count,removal,seen){
  const entries=list(raw,componentTypes.size);
  if(integer(count,0,componentTypes.size)!==entries.length)throw new TypeError('报价组件数量不符。');
  for(const entry of entries){
    const {type}=readDataRecord(entry,removal?['type']:['type','data']);
    if(typeof type!=='string'||!componentTypes.has('minecraft:'+type)||seen.has(type))
      throw new TypeError('报价组件类型无效。');
    seen.add(type);
  }
}

/** 成本是专用 ItemCost，只有产物用 Slot。这里仅输出报价条款，不产生库存物品来源。
 * @param {unknown} raw @param {Defaults} defaults @param {boolean} output */
function goods(raw,defaults,output){
  const value=readDataRecord(raw,output?resultFields:costs);
  const id=integer(value.itemId,1),count=integer(value.itemCount,1,99);
  const seen=new Set();
  components(value.components,value.addedComponentCount,false,seen);
  if(output)components(value.removeComponents,value.removedComponentCount,true,seen);
  const item=items?.[id],base=item&&defaults.read(id);
  if(!item||!base||base.id!==item||base.networkId!==id||base.components['minecraft:max_stack_size']!==base.maxStackSize)
    throw new TypeError('报价物品与注册表或原型不符。');
  const max=integer(base.maxStackSize,1,99);
  if(seen.size||Object.hasOwn(base.components,'minecraft:max_damage')||Object.hasOwn(base.components,'minecraft:damage')||
     !ordinaryMerchantItem(item))return null;
  return {item,count,max};
}

/** @param {unknown} raw @param {number} index @param {Defaults} defaults @returns {MerchantOffer|null} */
function offer(raw,index,defaults){
  const entry=readDataRecord(raw,tradeFields);
  const maxUses=integer(entry.maximumNbTradeUses,1),used=integer(entry.nbTradeUses,0,maxUses);
  integer(entry.xp);
  const special=integer(entry.specialPrice,-2147483648),demand=integer(entry.demand,-2147483648);
  const rate=entry.priceMultiplier;
  if(typeof entry.tradeDisabled!=='boolean'||typeof rate!=='number'||rate<0||!Number.isFinite(Math.fround(rate)))
    throw new TypeError('报价价格或停用状态无效。');
  const first=goods(entry.inputItem1,defaults,false),output=goods(entry.outputItem,defaults,true);
  const second=entry.inputItem2==null?null:goods(entry.inputItem2,defaults,false);
  if(!first||!output||output.count>output.max||entry.inputItem2!=null&&!second||second&&second.count>second.max)return null;
  const adjustment=Math.fround(first.count*demand*Math.fround(rate));
  if(!Number.isFinite(adjustment))throw new TypeError('报价加价超出单精度范围。');
  const count=Math.max(1,Math.min(first.max,first.count+Math.max(0,Math.floor(adjustment))+special));
  const disabled=entry.tradeDisabled||used===maxUses;
  return Object.freeze({index,first:Object.freeze({item:first.item,count}),
    second:second&&Object.freeze({item:second.item,count:second.count}),
    output:Object.freeze({item:output.item,count:output.count}),uses:used,maxUses,remaining:disabled?0:maxUses-used,disabled});
}

/** 读取当前连接已接收的 trade_list 参数。窗口归属与代次由持有开窗动作的调用者核验。
 * @param {unknown} params @param {Defaults} itemDefaults @returns {MerchantOffers|null} */
export function readMerchantOffers(params,itemDefaults){
  try{
    const packet=readDataRecord(params,['windowId','trades','villagerLevel','experience','isRegularVillager','canRestock']);
    const windowId=integer(packet.windowId,1,255);
    integer(packet.villagerLevel,0,5);integer(packet.experience);
    if(typeof packet.isRegularVillager!=='boolean'||typeof packet.canRestock!=='boolean')return null;
    const offers=list(packet.trades,256).map((row,index)=>offer(row,index,itemDefaults));
    return Object.freeze({windowId,offers:Object.freeze(offers)});
  }catch{return null;}
}
