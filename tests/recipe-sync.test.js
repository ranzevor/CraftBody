import test from 'node:test';
import assert from 'node:assert/strict';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import publicWireData from '../src/adapters/minecraft/data/protocol-1.21.1.json' with {type:'json'};
import { createNetworkItemSources } from '../src/adapters/minecraft/networkItemSources.js';
import { createRecipeSync } from '../src/adapters/minecraft/recipeSync.js';
import { builtinItemDefaults } from '../src/rules/itemRules.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createRecipeDecodeBudget } from '../src/adapters/minecraft/recipeDecodeBudget.js';
import { networkItemWriteReference } from '../src/adapters/minecraft/networkItemStack.js';

/** @param {number} [id] @param {number} [count] @param {any[]} [components] */
function item(id=1,count=1,components=[]) {
  return {itemCount:count,itemId:id,addedComponentCount:components.length,removedComponentCount:0,components,removeComponents:[]};
}
/** @param {string} type @param {string} [name] @returns {any} */
function recipe(type,name=type) {
  const basic={name:'minecraft:'+name,type:'minecraft:'+type};
  if(type==='crafting_shaped')return {...basic,data:{group:'group',category:2,gridWidth:2,gridHeight:1,ingredients:[[[item(1)]],[[item(2)]]],result:item(3,2),showNotification:true}};
  if(type==='crafting_shapeless')return {...basic,data:{group:'group',category:3,ingredients:[[item(1)],[item(2)]],result:item(3,2)}};
  if(['smelting','blasting','smoking','campfire_cooking'].includes(type))return {...basic,data:{group:'hot',category:1,ingredient:[item(1)],result:item(3),experience:0.5,cookTime:200}};
  if(type==='stonecutting')return {...basic,data:{group:'cut',ingredient:[item(1)],result:item(3,2)}};
  if(type==='smithing_transform'||type==='smithing_trim')return {...basic,data:{template:[item(1)],base:[item(2)],addition:[item(3)],...(type==='smithing_transform'?{result:item(4)}:{})}};
  return {...basic,data:{category:0}};
}

/** @param {{sourceOptions?:object,wireData?:typeof minecraftProtocolData,registryEntries?:import('../src/adapters/minecraft/networkItemStack.js').RegistryEntries,
 * onRecipes?:(sync:ReturnType<typeof createRecipeSync>)=>void,candidate?:()=>void,
 * receiveRecipes?:(packet:any,stamp:any,source:any,sources:ReturnType<typeof createNetworkItemSources>)=>void}} [options] */
async function fixture({sourceOptions={},wireData=minecraftProtocolData,registryEntries,onRecipes=()=>{},candidate,receiveRecipes}={}) {
  let active=true,sequence=0;
  /** @type {import('../src/contracts/player-inventory.js').InventoryScope} */let scope=Object.freeze({sessionRef:'recipe-test',epoch:1,configurationEpoch:0,dimensionEpoch:1,entityRevision:1});
  const sources=createNetworkItemSources({getScope:()=>active?scope:null,...sourceOptions});
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:wireData,slotSources:sources,
    ...(candidate?{createDeserializer:()=>({destroy(){},parsePacketBuffer(){candidate();throw new Error('配方不得进入候选解码器。');}})}:{})});
  const clock=createMonotonicClock(),controller=new AbortController();
  const sync=createRecipeSync({sessionEpoch:1,signal:controller.signal,isCurrent:()=>active,wireSources:sources,itemDefaults:builtinItemDefaults,registryEntries});
  const protocol=createProtocolLifecycle({signal:controller.signal,clock,isCurrent:()=>active,endpoint:{host:'127.0.0.1',port:25565},username:'Recipes',
    clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:true},
    sendPacket:(_packet,guard)=>{assert.equal(guard(),true);},setCompressionThreshold:()=>true,getChunkRate:()=>1,onError(){},
    onConfiguration(event){scope=Object.freeze({...scope,configurationEpoch:event.configurationEpoch});sync.beginConfiguration(event);},
    onPacket(packet,stamp){sequence++;if(packet.data.name==='declare_recipes'){
      const source={scope,isCurrent:()=>active,sequence};
      if(receiveRecipes)receiveRecipes(packet,stamp,source,sources);else sync.accept(packet,stamp,source);
      onRecipes(sync);
    }}
  });
  await protocol.start();
  await protocol.receive({state:'login',direction:'toClient',data:{name:'success',params:{username:'Recipes',uuid:offlinePlayerUuid('Recipes'),properties:[]}}});
  await protocol.receive({state:'configuration',direction:'toClient',data:{name:'finish_configuration',params:{}}});
  return {sync,sources,boundary,
    /** @param {any[]} recipes */
    async declare(recipes){await protocol.receive(/** @type {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} */(boundary.decode(boundary.encode({name:'declare_recipes',params:{recipes}}))));return sync.snapshot();},
    /** @param {any[]} recipes */packet(recipes){return boundary.decode(boundary.encode({name:'declare_recipes',params:{recipes}}));},
    /** @param {any} packet */receive(packet){return protocol.receive(packet);},
    async reconfigure(){await protocol.receive({state:'play',direction:'toClient',data:{name:'start_configuration',params:{}}});
      await protocol.receive({state:'configuration',direction:'toClient',data:{name:'finish_configuration',params:{}}});},
    close(){active=false;protocol.close();controller.abort();sync.dispose();sources.dispose();boundary.dispose();clock.dispose();}
  };
}

test('23种配方经实际包体及接收生命周期生成完整语义',async()=>{
  const value=await fixture();
  try {
    const types=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:recipe_serializer')??[];
    const state=await value.declare(types.map(type=>recipe(type.slice(10))));
    assert.equal(state.complete,true);assert.equal(state.recipes.length,23);
    const shaped=state.recipes.find(recipe=>recipe.kind==='shaped');assert.ok(shaped);
    assert.equal(shaped.width,2);assert.equal(shaped.height,1);assert.equal(shaped.category,'equipment');
    assert.deepEqual(shaped.ingredients?.map(ingredient=>ingredient.itemIds),[['minecraft:stone'],['minecraft:granite']]);
    assert.equal(shaped.result?.count,2);
    assert.throws(()=>networkItemWriteReference(shaped.result,1));
    assert.equal(state.recipes.find(recipe=>recipe.type==='minecraft:smelting')?.cookingTime,200);
    assert.equal(state.recipes.find(recipe=>recipe.kind==='smithingTrim')?.result,undefined);
    assert.equal(state.recipes.filter(recipe=>recipe.kind==='special').length,14);
    assert.ok((state.budgetUsage?.nodes??0)>0);assert.ok(Object.isFrozen(state.recipes));
  } finally {value.close();}
});

test('声明全集替换删除旧配方，空集合和配置重入状态明确',async()=>{
  const value=await fixture();
  try {
    assert.equal(value.sync.snapshot().received,false);
    await value.declare([recipe('smelting','old'),recipe('stonecutting','keep')]);
    const changed=await value.declare([recipe('stonecutting','keep')]);
    assert.deepEqual(changed.recipes.map(value=>value.id),['minecraft:keep']);
    const empty=await value.declare([]);assert.equal(empty.complete,true);assert.equal(empty.recipes.length,0);
    await value.declare([recipe('smelting')]);await value.reconfigure();
    assert.equal(value.sync.snapshot().received,false);assert.equal(value.sync.snapshot().recipes.length,0);
    assert.equal((await value.declare([recipe('stonecutting')])).configurationEpoch,2);
  } finally {value.close();}
});

test('未知物品组件引用保留未解析配方，静态原料空位保持完整',async()=>{
  const value=await fixture();
  try {
    const unknown=recipe('stonecutting');unknown.data.ingredient=[item(1,1,[{type:'enchantments',data:{enchantments:[{id:0,level:1}],showTooltip:true}}])];
    const state=await value.declare([unknown]);assert.equal(state.complete,false);
    assert.deepEqual(state.unresolvedRecipeIds,['minecraft:stonecutting']);assert.equal(state.recipes.length,0);
    const shaped=recipe('crafting_shaped');shaped.data.ingredients[1][0]=[];
    const resolved=await value.declare([shaped]);assert.equal(resolved.complete,true);
    assert.deepEqual(resolved.recipes[0].ingredients?.[1].alternatives,[]);
  } finally {value.close();}
});

test('即使公开描述符签发了可空Slot来源，空候选或AIR产物也不能替换已确认的配方',async()=>{
  for(const field of ['ingredient','result'])for(const empty of [{itemCount:0},item(0)]){
    const value=await fixture({wireData:publicWireData});
    try{
      const prior=await value.declare([recipe('crafting_shaped','old')]),bad=recipe('crafting_shaped','bad');
      if(field==='ingredient')bad.data.ingredients[0][0]=[empty];else bad.data.result=empty;
      await assert.rejects(value.declare([recipe('crafting_shaped','new'),bad]),error=>error instanceof Error&&
        /** @type {any} */(error.cause)?.code===(field==='ingredient'?'emptyRecipeIngredient':'emptyRecipeResult'));
      assert.equal(value.sync.snapshot().recipes,prior.recipes);
    }finally{value.close();}
  }
});

test('整包预算跨子预算累积，下一项只能获得剩余额度',()=>{
  const initial=createComponentDecodeBudget(),pool=createRecipeDecodeBudget(initial,{maxNodes:10,maxTextBytes:20,maxSteps:100});
  initial.reserve(2,3);const first=pool.next();first.reserve(5,7);first.step(10);
  const second=pool.next();assert.equal(second.limits.maxNodes,3);assert.equal(second.limits.maxTextBytes,10);
  second.reserve(3,10);assert.equal(pool.usage().nodes,10);assert.throws(()=>second.reserve(1,0),isComponentDecodeBudgetError);
  const overspent=createComponentDecodeBudget();overspent.reserve(11,0);
  assert.throws(()=>createRecipeDecodeBudget(overspent,{maxNodes:10}).usage(),isComponentDecodeBudgetError);
  assert.throws(()=>createRecipeDecodeBudget(initial,Object.defineProperty({},'maxNodes',{get(){throw new Error('访问器不得执行');}})),TypeError);
});

test('1290项与9330个Slot的整包规模使用有界累计预算',async()=>{
  const value=await fixture();
  try {
    const inputs=Array.from({length:1290},(_,index)=>{
      const result=recipe('crafting_shapeless','scale_'+index);
      result.data.ingredients=[Array.from({length:index<300?7:6},(_,id)=>item(id+1))];return result;
    });
    const state=await value.declare(inputs);
    assert.equal(state.complete,true);assert.equal(state.recipes.length,1290);
    assert.ok((state.budgetUsage?.nodes??0)>262144);
    assert.ok((state.budgetUsage?.nodes??Infinity)<(state.budgetUsage?.limits.maxNodes??0));
  } finally {value.close();}
});

test('原包配方来源按索引只签发一次预算且拒绝跨项及外来预算',async()=>{
  let checked=false;
  const value=await fixture({receiveRecipes(packet,stamp,source,sources){
    sources.admit(packet,stamp,source.scope,source.sequence);
    const initial=createComponentDecodeBudget(),token=sources.beginUpdate({sequence:source.sequence,recipes:packet.data.params.recipes},source.scope,source.isCurrent,initial);
    try {
      const [first,second]=packet.data.params.recipes,budget=sources.useRecipeBudget(token,0);
      assert.equal(sources.requireRecord(token,first.data.result,budget),true);
      assert.throws(()=>sources.useRecipeBudget(token,0));
      assert.throws(()=>sources.requireRecord(token,second.data.result,budget));
      assert.throws(()=>sources.requireRecord(token,first.data.result,createComponentDecodeBudget()));
      const next=sources.useRecipeBudget(token,1);assert.notEqual(next,budget);
      assert.throws(()=>sources.requireRecord(token,first.data.result,next));
      assert.equal(sources.requireRecord(token,second.data.result,next),true);
      checked=true;
    } finally {sources.endUpdate(token);}
  }});
  try {await value.declare([recipe('stonecutting','a'),recipe('stonecutting','b')]);assert.equal(checked,true);}
  finally {value.close();}
});

test('配方整包额度耗尽不会发布部分替换，来源已完整收尾',async()=>{
  const value=await fixture({sourceOptions:{recipeLimits:{maxNodes:700}}});
  try {
    const before=await value.declare([recipe('stonecutting','before')]);
    await assert.rejects(value.declare(Array.from({length:20},(_,index)=>recipe('stonecutting','new_'+index))),
      error=>error instanceof Error&&isComponentDecodeBudgetError(error.cause));
    assert.equal(value.sync.snapshot().recipes,before.recipes);
  } finally {value.close();}
});

test('候选解码器不能覆盖配方字段，跨连接和旧配置包失效',async()=>{
  let calls=0;
  const value=await fixture({candidate:()=>{calls++;}}),other=await fixture();
  try {
    const packet=value.packet([recipe('stonecutting')]);
    await value.receive(packet);assert.equal(calls,0);
    await assert.rejects(other.receive(packet));
    const stale=value.packet([recipe('smelting')]);await value.reconfigure();
    await assert.rejects(value.receive(stale));
  } finally {value.close();other.close();}
});

test('配方重复名称原子拒绝，分类按原生整数策略处理',async()=>{
  const value=await fixture(),invalid=await fixture();
  try {
    const fallback=recipe('crafting_shapeless');fallback.data.category=-1;
    assert.equal((await value.declare([fallback])).recipes[0].category,'building');
    const prior=value.sync.snapshot().recipes;
    await assert.rejects(value.declare([recipe('stonecutting','same'),recipe('smelting','same')]));
    assert.equal(value.sync.snapshot().recipes,prior);
    const cooking=recipe('smelting');cooking.data.category=3;
    await assert.rejects(invalid.declare([cooking]));
    assert.equal(invalid.sync.snapshot().received,false);
  } finally {value.close();invalid.close();}
});
