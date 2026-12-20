import test from 'node:test';
import assert from 'node:assert/strict';
import { readMerchantOffers } from '../src/adapters/minecraft/merchantOffers.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { builtinItemDefaults, readBuiltinItemPrototype } from '../src/rules/itemRules.js';

/** @param {string} name @param {number} [count] */
function cost(name,count=1){
  const item=readBuiltinItemPrototype('minecraft:'+name);assert.ok(item);
  return {itemId:item.networkId,itemCount:count,addedComponentCount:0,components:[]};
}
/** @param {string} name @param {number} [count] */
const output=(name,count=1)=>({...cost(name,count),removedComponentCount:0,removeComponents:[]});
/** @param {object} [patch] */
function row(patch={}){
  return {inputItem1:cost('wheat',20),inputItem2:undefined,outputItem:output('emerald'),tradeDisabled:false,
    nbTradeUses:2,maximumNbTradeUses:16,xp:2,specialPrice:0,priceMultiplier:Math.fround(0.05),demand:0,...patch};
}
/** @param {unknown[]} [trades] @param {object} [patch] */
const packet=(trades=[row()],patch={})=>({windowId:7,trades,villagerLevel:2,experience:12,isRegularVillager:true,canRestock:true,...patch});
/** @param {unknown[]} trades */
function offers(trades){
  const result=readMerchantOffers(packet(trades),builtinItemDefaults);assert.ok(result);
  return result.offers;
}

test('固定协议 trade_list 往返：首项成本、可选第二项和 Slot 产物按各自的包体读取',()=>{
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData});
  try{
    const second=row({inputItem1:cost('emerald',2),inputItem2:cost('book'),outputItem:output('bookshelf',3),
      demand:2,priceMultiplier:0.25,specialPrice:1});
    const wire=boundary.encode({name:'trade_list',params:packet([row(),second])});
    assert.equal(wire[0],0x2d);
    const decoded=boundary.decode(wire);
    assert.equal(decoded.data.name,'trade_list');
    const result=readMerchantOffers(decoded.data.params,builtinItemDefaults);
    assert.deepEqual(result,{windowId:7,offers:[
      {index:0,first:{item:'minecraft:wheat',count:20},second:null,output:{item:'minecraft:emerald',count:1},uses:2,maxUses:16,remaining:14,disabled:false},
      {index:1,first:{item:'minecraft:emerald',count:4},second:{item:'minecraft:book',count:1},
        output:{item:'minecraft:bookshelf',count:3},uses:2,maxUses:16,remaining:14,disabled:false}
    ]});
    assert.ok(result&&Object.isFrozen(result)&&Object.isFrozen(result.offers)&&Object.isFrozen(result.offers[1])&&
      Object.isFrozen(result.offers[1]?.first)&&Object.isFrozen(result.offers[1]?.second)&&Object.isFrozen(result.offers[1]?.output));
  }finally{boundary.dispose();}
});

test('单精度加价后再叠加特殊价格，仅首项按自身有效堆叠上限截断',()=>{
  // 0.29f 乘 100 的双精度中间值略小于 29，按单精度乘积落回 29。
  const result=offers([
    row({demand:5,priceMultiplier:Math.fround(0.29),specialPrice:-5}),
    row({demand:-4,priceMultiplier:0.5,specialPrice:-3}),
    row({demand:3,priceMultiplier:0.25,specialPrice:-100}),
    row({demand:200,priceMultiplier:0.5,specialPrice:50}),
    row({inputItem1:cost('egg',11),inputItem2:cost('carrot',3),outputItem:output('bread',2),specialPrice:10}),
    row({inputItem1:cost('cake'),specialPrice:10}),
    row({inputItem1:cost('emerald',3),demand:2,priceMultiplier:0.25})
  ]);
  assert.deepEqual(result.map(v=>v?.first.count),[44,17,1,64,16,1,4]);
  assert.deepEqual(result[4]?.second,{item:'minecraft:carrot',count:3});
  assert.deepEqual(result[4]?.output,{item:'minecraft:bread',count:2});
});

test('禁用标记与耗尽次数都阻止交易，未知组件、差量与特殊物品不改变后行索引',()=>{
  const added={addedComponentCount:1,components:[{type:'custom_model_data',data:5}]};
  const result=offers([
    row({tradeDisabled:true}),
    row({inputItem1:{...cost('wheat'),...added}}),
    row({inputItem2:{...cost('book'),...added}}),
    row({outputItem:{...output('apple'),...added}}),
    row({outputItem:{...output('apple'),removedComponentCount:1,removeComponents:[{type:'lore'}]}}),
    row({outputItem:output('shears')}),row({outputItem:output('suspicious_stew')}),
    row({nbTradeUses:16}),row({nbTradeUses:15,inputItem2:null})
  ]);
  assert.deepEqual(result.slice(1,7),Array(6).fill(null));
  assert.deepEqual([result[0],result[7],result[8]].map(v=>[v?.index,v?.disabled,v?.remaining]),
    [[0,true,0],[7,true,0],[8,false,1]]);
  assert.equal(result[8]?.second,null);
  const sameLeft=offers([row(),row({nbTradeUses:3,maximumNbTradeUses:17})]);
  assert.deepEqual(sameLeft.map(v=>[v?.remaining,v?.uses,v?.maxUses]),[[14,2,16],[14,3,17]]);
});

test('生活材料与染料羊毛使用固定注册项；不能以空物、错配原型或超量产物冒充普通报价',()=>{
  for(const id of ['potato','beetroot','pumpkin','melon','paper','book','clay_ball','brick','bricks','glass','stick',
    'stone','cobblestone','coal','lime_dye','light_blue_wool']){
    const [offer]=offers([row({inputItem1:cost(id)})]);
    assert.equal(offer?.first.item,'minecraft:'+id);
  }
  assert.deepEqual(offers([row({outputItem:output('cake',2)}),row({inputItem2:cost('egg',17)})]),[null,null]);
  assert.equal(readMerchantOffers(packet(),{read:()=>null}),null);
  assert.equal(readMerchantOffers(packet(),{read:()=>readBuiltinItemPrototype('minecraft:emerald')}),null);
  for(const input of [row({outputItem:{itemCount:0}}),row({inputItem1:{...cost('wheat'),itemId:0}}),
    row({inputItem1:{...cost('wheat'),itemId:2147483647}}),row({inputItem1:cost('wheat',0)})])
    assert.equal(readMerchantOffers(packet([input]),builtinItemDefaults),null);
});

test('窗口号和报价数量有界，列表保持原始零基编号且不依赖输入对象后续修改',()=>{
  const trades=Array.from({length:256},()=>row());
  const result=readMerchantOffers(packet(trades,{windowId:255}),builtinItemDefaults);
  assert.ok(result);assert.equal(result.windowId,255);assert.equal(result.offers[255]?.index,255);
  trades[255].inputItem1.itemCount=1;trades[255].tradeDisabled=true;
  assert.equal(result.offers[255]?.first.count,20);assert.equal(result.offers[255]?.disabled,false);
  assert.equal(readMerchantOffers(packet([...trades,row()]),builtinItemDefaults),null);
  assert.deepEqual(readMerchantOffers(packet([],{windowId:1,villagerLevel:0,isRegularVillager:false}),builtinItemDefaults),
    {windowId:1,offers:[]});
  for(const patch of [{windowId:0},{windowId:-1},{windowId:256},{windowId:1.5},{villagerLevel:6},
    {experience:-1},{isRegularVillager:1},{canRestock:0},{extra:true}])
    assert.equal(readMerchantOffers(packet([],patch),builtinItemDefaults),null);
});

test('坏整数、非有限倍率、组件长度冲突和错误条款结构拒绝整包',()=>{
  for(const patch of [{nbTradeUses:-1},{nbTradeUses:17},{maximumNbTradeUses:0},{maximumNbTradeUses:2147483648},
    {tradeDisabled:1},{priceMultiplier:-0.1},{priceMultiplier:NaN},{priceMultiplier:Infinity},{priceMultiplier:1e50},
    {demand:2147483648},{specialPrice:-2147483649},{xp:-1},{xp:1.2},{debug:1},
    {inputItem1:{...cost('wheat'),addedComponentCount:1}},
    {outputItem:{...output('emerald'),removedComponentCount:1}},
    {inputItem2:output('emerald')},{outputItem:cost('wheat')}])
    assert.equal(readMerchantOffers(packet([row(),row(patch)]),builtinItemDefaults),null);
});

test('不读取访问器、代理或稀疏数组中的伪造报价',()=>{
  let reads=0;
  const getter=()=>{reads++;return 1;};
  const bad=Object.defineProperty(row(),'demand',{get:getter});
  const partial=Object.defineProperty(cost('wheat'),'itemId',{get:getter});
  const rows=Object.defineProperty([row()],'0',{get:getter});
  for(const raw of [packet([bad]),packet([row({inputItem1:partial})]),packet(rows),packet(new Array(1)),
    packet(Object.assign([row()],{extra:true})),new Proxy(packet(),{get:getter})])
    assert.equal(readMerchantOffers(raw,builtinItemDefaults),null);
  assert.equal(reads,0);
});
