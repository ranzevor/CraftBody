import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { createPlayerApplication, PlayerToolError } from '../src/application/playerTools.js';
import { createCraftingControl } from '../src/bootstrap/craftingControl.js';
import { snapshotBoundedJson } from '../src/contracts/bounded-json.js';
import { ItemRulesError } from '../src/contracts/item-rules.js';
import { createToolCatalogPages } from '../src/contracts/tool-catalog-pages.js';
import { createRecipeQuery } from '../src/rules/recipeQuery.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/recipes.js').Recipe} Recipe */
/** @typedef {import('../src/contracts/recipes.js').RecipeSnapshot} Book */
/** @typedef {import('../src/contracts/recipe-query.js').RecipeQueryRequest} Query */
/** @typedef {import('../src/contracts/recipe-query.js').RecipeQueryData} Data */

/** @param {string} name @param {number} [count] */
function stack(name,count=1) { return {id:'minecraft:'+name,count,patch:[],components:[]}; }
/** @param {string[]} names */
function ingredient(...names) {
  const alternatives = names.map(name=>stack(name));
  return {alternatives,itemIds:alternatives.map(item=>item.id)};
}
const brick = {id:'minecraft:stone_bricks',type:'minecraft:crafting_shaped',kind:'shaped',width:2,height:2,
  result:stack('stone_bricks',4),ingredients:Array.from({length:4},()=>ingredient('stone'))};
const paper = {id:'minecraft:paper',type:'minecraft:crafting_shaped',kind:'shaped',width:3,height:1,
  result:stack('paper',3),ingredients:Array.from({length:3},()=>ingredient('sugar_cane'))};
const planks = {id:'minecraft:oak_planks',type:'minecraft:crafting_shapeless',kind:'shapeless',
  result:stack('oak_planks',4),ingredients:[ingredient('oak_log','stripped_oak_log')]};
const cut = {id:'minecraft:stone_slab_from_stone_stonecutting',type:'minecraft:stonecutting',kind:'stonecutting',
  result:stack('stone_slab',2),ingredients:[ingredient('stone')]};
/** @param {readonly Recipe[]} recipes @param {Partial<Book>} [overrides] @returns {Book} */
function book(recipes,overrides={}) {
  return Object.freeze({sessionEpoch:1,configurationEpoch:1,revision:1,received:true,complete:true,recipes,
    unresolvedRecipeIds:[],budgetUsage:null,...overrides});
}
/** @param {string} code */
const error = code => (/** @type {unknown} */ e) => e instanceof ItemRulesError && e.code === code;
/** @param {Data} data */
function wire(data) {
  const value = {kind:'result',outcome:'achieved',data};
  const structuredContent = validatePlayerResult('query_rules',value,'recipes');
  assert.deepEqual(validatePlayerResult('query_rules',value),structuredContent);
  snapshotBoundedJson({jsonrpc:'2.0',id:'a'.repeat(200),result:{isError:false,structuredContent,
    content:[{type:'text',text:JSON.stringify(structuredContent)}]}});
}

test('服务端有形配方保留网格空位和重复原料，无形配方每个位置显示可选物品',()=>{
  const custom = {...brick,id:'sample:corner',ingredients:[ingredient(),ingredient('stone'),ingredient('stone'),ingredient('stone')],
    result:{...stack('stone_bricks',2),patch:[{type:'minecraft:custom_name',removed:false,value:'private-data'}]}};
  const source = book([brick,custom,paper,planks,cut]);
  const query = createRecipeQuery(()=>source);
  const data = query.list();
  wire(data);
  assert.equal(data.scope,'server_recipes');assert.equal(data.gameVersion,'1.21.1');assert.equal(data.windowOptions,'unobserved');
  assert.equal(data.complete,true);assert.equal(data.nextCursor,null);assert.equal(data.matched,5);
  assert.deepEqual(data.recipes.map(row=>row.grid),['2x2','2x2','3x3','2x2',undefined]);
  assert.deepEqual(data.recipes[1].ingredients?.map(value=>value.items),[[],['minecraft:stone'],['minecraft:stone'],['minecraft:stone']]);
  assert.deepEqual(data.recipes[1].result,{item:'minecraft:stone_bricks',count:2,hasComponentChanges:true});
  assert.deepEqual(data.recipes[3].ingredients,[{items:['minecraft:oak_log','minecraft:stripped_oak_log'],total:2}]);
  assert.doesNotMatch(JSON.stringify(data),/private-data|sessionEpoch|configurationEpoch|budgetUsage|revision|showNotification/);
  assert.deepEqual(query.list({recipeId:'sample:corner',item:'stone_bricks',ingredient:'stone'}).recipes,[data.recipes[1]]);
  assert.equal(query.list({recipeId:'sample:corner',ingredient:'oak_log'}).matched,0);
  assert.deepEqual(query.list({workstation:'stonecutter',ingredient:'stone'}).recipes,[data.recipes[4]]);
  assert.equal(query.list({workstation:'crafting_table',item:'stone_slab'}).matched,0);
  assert.throws(()=>wire({...data,recipes:[{...data.recipes[0],...{internal:'hidden'}}]}));
});

test('炉类按序列化器区分设备，保留烹饪刻数和经验，非有限经验不冒充零',()=>{
  const names = ['smelting','blasting','smoking','campfire_cooking'];
  const source = book(names.map((name,index)=>({type:'minecraft:'+name,kind:'cooking',id:'sample:'+name,
    result:stack('cooked'),ingredients:[ingredient('raw')],cookingTime:100+index,experience:index===3?NaN:0.5})));
  const query = createRecipeQuery(()=>source);
  const data = query.list({item:'cooked'});
  wire(data);
  assert.deepEqual(data.recipes.map(row=>row.workstation),['furnace','blast_furnace','smoker','campfire']);
  assert.deepEqual(data.recipes.map(row=>row.cookingTime),[100,101,102,103]);
  assert.deepEqual(data.recipes.map(row=>row.experience),[0.5,0.5,0.5,null]);
  assert.equal(query.list({workstation:'smoker',ingredient:'raw'}).recipes[0].type,'minecraft:smoking');
});

test('锻造三类原料按角色保留，纹饰及特殊合成的动态产物不作静态未命中判断',()=>{
  const smith = {template:ingredient('template'),base:ingredient('base'),addition:ingredient('addition')};
  const types = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:recipe_serializer') ?? [];
  const specials = types.filter(type=>type.startsWith('minecraft:crafting_special_')||type==='minecraft:crafting_decorated_pot');
  assert.equal(specials.length,14);
  const source = book([
    {...smith,id:'sample:transform',kind:'smithingTransform',type:'minecraft:smithing_transform',result:stack('finished')},
    {...smith,id:'sample:trim',kind:'smithingTrim',type:'minecraft:smithing_trim'},
    ...specials.map(type=>({type,id:type,kind:'special'}))
  ]);
  const query = createRecipeQuery(()=>source);
  const data = query.list({limit:20});wire(data);
  assert.deepEqual(data.recipes[0].ingredients?.map(value=>value.role),['template','base','addition']);
  assert.equal(data.recipes[1].result,null);
  assert.ok(data.recipes.slice(2).every(row=>row.result===null&&row.ingredients===null&&row.recipeRef===null));
  assert.throws(()=>wire({...data,recipes:[{...data.recipes[2],result:data.recipes[0].result}]}));
  assert.throws(()=>wire({...data,recipes:[{...data.recipes[1],recipeRef:'unsupported'}]}));
  assert.throws(()=>wire({...data,recipes:[{...data.recipes[0],ingredients:[...data.recipes[0].ingredients??[]].reverse()}]}));
  assert.equal(query.list({workstation:'smithing_table',ingredient:'base'}).matched,2);
  const unknown = query.list({item:'finished'});
  assert.equal(unknown.matched,1);assert.equal(unknown.unknownMatches,15);
  assert.equal(unknown.truncated,false);assert.equal(unknown.complete,false);
  assert.throws(()=>wire({...unknown,complete:true}));
  assert.equal(query.list({item:'other',ingredient:'missing'}).unknownMatches,14);
  const result = query.list({recipeId:'sample:trim',item:'finished'});
  assert.equal(result.matched,0);assert.equal(result.unknownMatches,1);assert.equal(result.complete,false);
  assert.equal(query.list({recipeId:'sample:transform',item:'other'}).complete,true);
});

test('未同步、端口解绑、部分无法解码和服务端明确声明零项分别处理',()=>{
  /** @type {Book|null} */ let source = null;
  const query = createRecipeQuery(()=>source);
  assert.throws(()=>query.list(),error('observationUnavailable'));
  source = book([],{received:false,complete:false});
  assert.throws(()=>query.list(),error('observationUnavailable'));
  assert.throws(()=>createRecipeQuery(()=>{throw Error('internal');}).list(),error('observationUnavailable'));
  source = book([brick],{complete:false,unresolvedRecipeIds:['sample:extra']});
  const partial = query.list({item:'unlisted'});wire(partial);
  assert.equal(partial.matched,0);assert.equal(partial.unknownMatches,1);assert.equal(partial.unresolvedCount,1);
  assert.equal(partial.complete,false);assert.equal(query.list({recipeId:'stone_bricks'}).complete,true);
  assert.equal(query.list({recipeId:'sample:extra'}).complete,false);
  source = book([]);
  const empty = query.list();assert.equal(empty.complete,true);assert.equal(empty.matched,0);wire(empty);
});

test('游标绑定角色、完整声明、配置和会话，续页不得更换筛选及数量',()=>{
  const recipes = [brick,{...brick,id:'sample:second'},{...brick,id:'sample:third'},planks];
  let source = book(recipes);
  const a = createRecipeQuery(()=>source), b = createRecipeQuery(()=>source);
  const first = () => a.list({item:'stone_bricks',limit:1});
  const page = first();wire(page);
  assert.equal(page.matched,3);assert.equal(page.truncated,true);
  const cursor = /** @type {string} */(page.nextCursor);
  assert.throws(()=>b.list({cursor}),error('cursorExpired'));
  assert.throws(()=>a.list({cursor,item:'oak_planks'}),error('invalidParameters'));
  assert.throws(()=>a.list({cursor,ingredient:'stone'}),error('invalidParameters'));
  assert.throws(()=>a.list({cursor,limit:2}),error('invalidParameters'));
  const second = a.list({cursor,item:'minecraft:stone_bricks',limit:1});
  assert.equal(second.recipes[0].recipeId,'sample:second');assert.deepEqual(a.list({cursor}),second);
  assert.equal(a.list({cursor:/** @type {string} */(second.nextCursor)}).recipes[0].recipeId,'sample:third');
  for (const next of [book([...recipes]),book(recipes),book(recipes,{revision:2}),
    book(recipes,{revision:2,configurationEpoch:2}),book(recipes,{revision:2,configurationEpoch:2,sessionEpoch:2}),
    book(recipes,{received:false,complete:false})]) {
    const stale = first().nextCursor;
    source = next;
    assert.throws(()=>a.list({cursor:/** @type {string} */(stale)}),error('cursorExpired'));
  }
  source = book(recipes);
  const old = first().nextCursor;
  for (let index=0;index<128;index++) first();
  assert.throws(()=>a.list({cursor:/** @type {string} */(old)}),error('cursorExpired'));
  a.dispose();assert.throws(()=>a.list(),error('invalidRequest'));assert.equal(b.list().matched,4);
});

test('筛选严格拒绝未知参数和访问器，合法边界数量可用',()=>{
  const source = book([brick]), query = createRecipeQuery(()=>source);
  let reads = 0;
  for (const value of [null,[],{item:'x::bad'},{item:'A'},{item:'air:'},{ingredient:''},{recipeId:'a'.repeat(201)},
    {workstation:'anvil'},{limit:0},{limit:21},{limit:1.25},{cursor:''},{cursor:null},{windowRef:'unsupported'},
    {get item(){reads++;return 'stone';}}]) {
    assert.throws(()=>query.list(/** @type {Query} */(value)),error('invalidParameters'));
  }
  assert.equal(reads,0);assert.equal(query.list({limit:20}).matched,1);
});

test('大配方按响应预算续页，原料候选显示总数且保留筛选命中，超出工作台网格不签发引用',()=>{
  const alternatives = Array.from({length:60},(_,index)=>'block_'+index+'_'+'a'.repeat(170));
  const cells = Array.from({length:9},()=>ingredient(...alternatives));
  const source = book(Array.from({length:20},(_,index)=>({...brick,id:'sample:wide_'+index,width:3,height:3,ingredients:cells})));
  const query = createRecipeQuery(()=>source);
  let page = query.list({ingredient:alternatives[59],limit:20});
  assert.equal(page.matched,20);assert.ok(page.truncated);
  const ids = new Set();
  for (;;) {
    wire(page);
    for (const row of page.recipes) {
      assert.ok(!ids.has(row.recipeId));ids.add(row.recipeId);
      const cell = row.ingredients?.[0];assert.equal(cell?.total,60);assert.equal(cell?.items.length,32);
      assert.ok(cell?.items.includes('minecraft:'+alternatives[59]));
    }
    if (!page.nextCursor) break;
    page = query.list({cursor:page.nextCursor});
  }
  assert.equal(ids.size,20);
  const invalid = book([{...brick,width:4,height:1},{...planks,ingredients:Array.from({length:10},()=>ingredient('oak_log'))}]);
  const rows = createRecipeQuery(()=>invalid,()=>{throw Error('不应签发引用');}).list();
  assert.ok(rows.recipes.every(row=>row.grid==='unsupported'&&row.recipeRef===null));wire(rows);
});

test('查询签发的合成引用可被同角色工作台消费，重载、换角色、断线和旧快照不能复用',async()=>{
  let source = book([brick,cut]);
  let connected = true;
  const domain = /** @type {any} */ ({
    recipePort:{snapshot:()=>source},
    playerPort:{snapshot:()=>({abilities:{gamemode:0}})},
    inventoryPort:{window:()=>({window:{windowRef:'table',layout:{type:'minecraft:crafting'},lastFullSequence:7}})}
  });
  function actor() {
    let calls = 0;
    const control = createCraftingControl({
      getDomain:()=>connected ? domain : null,valid:()=>true,confirm:()=>{},
      open:async()=>{throw Error('工作台已打开');},close:async()=>{throw Error('不得关闭既有工作台');},
      transactions:{craft:async request=>{
        calls++;assert.equal(request.recipeId,brick.id);
        return {status:'completed',item:brick.result.id,recipeId:brick.id,requestedBatches:1,completedBatches:1,
          craftedCount:4,storedCount:4,consumed:[{item:'minecraft:stone',count:4}],remainders:[],reason:null,clicks:[]};
      }}
    });
    const query = createRecipeQuery(()=>connected ? source : null,control.referenceFor);
    /** @param {string} recipeRef @param {string} [recipeId] */
    const craft = async (recipeRef,recipeId) => {
      const result = await control.craft({item:brick.result.id,recipeRef,recipeId},
        /** @type {any} */({}),/** @type {any} */({}));
      return {outcome:result.outcome,data:/** @type {{recipeRef:string|null,reason:string|null}} */(result.data)};
    };
    return {control,query,craft,calls:()=>calls};
  }
  const a = actor(), b = actor(), original = source;
  const initial = a.query.list();wire(initial);
  const ref = initial.recipes[0].recipeRef;
  assert.ok(ref);assert.equal(initial.recipes[1].recipeRef,null);
  assert.equal(a.control.referenceFor(source,cut.id),null);
  assert.equal(a.control.referenceFor(source,'minecraft:missing'),null);
  assert.equal(a.query.list({recipeId:brick.id}).recipes[0].recipeRef,ref);
  assert.equal((await a.craft(ref)).data.recipeRef,ref);assert.equal(a.calls(),1);
  assert.equal((await a.craft(ref,cut.id)).data.reason,'staleRecipeRef');assert.equal(a.calls(),1);
  assert.equal((await b.craft(ref)).data.reason,'staleRecipeRef');assert.equal(b.calls(),0);
  source = book(source.recipes,{revision:2});
  const newRef = a.query.list().recipes[0].recipeRef;
  assert.ok(newRef);assert.notEqual(newRef,ref);
  assert.equal(a.control.referenceFor(original,brick.id),null);
  assert.equal((await a.craft(ref)).data.reason,'staleRecipeRef');
  assert.equal((await a.craft(newRef)).outcome,'achieved');assert.equal(a.calls(),2);
  connected = false;a.control.disconnect();
  assert.equal(a.control.referenceFor(source,brick.id),null);
  connected = true;
  assert.equal((await a.craft(newRef)).data.reason,'staleRecipeRef');
  source = book([brick],{complete:false,unresolvedRecipeIds:['sample:unknown']});
  assert.equal(a.query.list().recipes[0].recipeRef,null);
  assert.equal(a.calls(),2);
});

test('实际玩家应用按角色选择同步配方，续页与角色隔离，工具目录包含封闭查询参数',async t=>{
  const f = playerApplicationFixture(), signal = new AbortController().signal;
  const books = [book([brick,cut]),book([paper,planks])];
  let closed = 0, id = 0;
  const bots = f.bots.map((bot,index)=>({...bot,openRecipeQuery(){
    const query = createRecipeQuery(()=>books[index]);
    return {list:query.list,dispose(){closed++;query.dispose();}};
  }}));
  const app = createPlayerApplication({bots,allowedBotNames:['A','B'],defaultBotName:null});
  t.after(async()=>{await app.dispose();await f.close();});
  const pages = createToolCatalogPages(app.listTools());
  /** @type {any[]} */ const tools = [];
  let page = pages.read();
  for (;;) {
    tools.push(...page.tools);
    if (!page.nextCursor) break;
    page = pages.read(page.nextCursor);
  }
  const rules = tools.find(tool=>tool.name==='query_rules');
  const schema = rules.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='recipes');
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(Object.keys(schema.properties).sort(),['cursor','ingredient','intent','item','limit','recipeId','roleRef','workstation']);
  const request = () => ({requestKey:'recipe-query-'+(++id),signal});
  const response = await app.call('get_game_context',{intent:'roles'},request());
  const [a,b] = /** @type {any} */(response).data.roles;
  /** @param {string} roleRef @param {Record<string,unknown>} input */
  const list = (roleRef,input) => app.call('query_rules',{intent:'recipes',roleRef,...input},request());
  const first = /** @type {any} */(await list(a.roleRef,{limit:1})).data;
  assert.equal(first.recipes[0].recipeId,brick.id);
  const cursor = first.nextCursor;
  await assert.rejects(list(b.roleRef,{cursor}),e=>e instanceof PlayerToolError&&e.code==='cursorExpired');
  assert.equal(/** @type {any} */(await list(b.roleRef,{workstation:'crafting_table'})).data.recipes[0].recipeId,paper.id);
  assert.equal(/** @type {any} */(await list(a.roleRef,{cursor})).data.recipes[0].recipeId,cut.id);
  for (const bad of [{item:'A'},{workstation:'hopper'},{ingredient:'air:'},{slot:12},{limit:21}]) {
    await assert.rejects(list(a.roleRef,bad),e=>e instanceof PlayerToolError&&e.code==='invalidParameters');
  }
  books[0] = book([],{received:false,complete:false});
  await assert.rejects(list(a.roleRef,{}),e=>e instanceof PlayerToolError&&e.code==='observationUnavailable');
  await app.dispose();assert.equal(closed,2);
});
