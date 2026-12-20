import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { ItemRulesError } from '../src/contracts/item-rules.js';
import { materialsSchema,workstationSchema } from '../src/contracts/production-rules.js';
import { createRecipeQuery } from '../src/rules/recipeQuery.js';
import { queryMaterials,workstationRules } from '../src/rules/productionRules.js';
import { craftBatchCount } from '../src/inventory/crafting.js';
import { getPlayerToolSpecs, validatePlayerParameters, PlayerToolError } from '../src/application/playerTools.js';
import { createWorkerPlayerApplication } from '../src/application/workerPlayer.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { playerResultText,formArguments } from '../web/shared.js';

/** @typedef {import('../src/contracts/recipes.js').Recipe} Recipe */
/** @typedef {import('../src/contracts/recipes.js').RecipeSnapshot} Book */
/** @typedef {import('../src/contracts/recipe-query.js').RecipeQueryPort} Query */
/** @typedef {import('../src/contracts/production-rules.js').MaterialsRequest} Request */

const ajv=new Ajv2020({strict:true});
const materials=ajv.compile(materialsSchema),station=ajv.compile(workstationSchema);
const fail=(/** @type {string} */ code)=>(/** @type {unknown} */ error)=>error instanceof ItemRulesError&&error.code===code;
const max=2147483647;
/** @param {string} name @param {number} [count] */
const stack=(name,count=1)=>({id:'minecraft:'+name,count,patch:[],components:[]});
/** @param {...string} names */
function ingredient(...names){
  const alternatives=names.map(name=>stack(name));
  return {alternatives,itemIds:alternatives.map(item=>item.id)};
}
const bread={id:'minecraft:bread',type:'minecraft:crafting_shaped',kind:'shaped',width:3,height:1,
  result:stack('bread'),ingredients:[ingredient('wheat'),ingredient('wheat'),ingredient('wheat')]};
const planks={id:'minecraft:oak_planks',type:'minecraft:crafting_shapeless',kind:'shapeless',
  result:stack('oak_planks',4),ingredients:[ingredient('oak_log','stripped_oak_log')]};
/** @param {readonly Recipe[]} recipes @param {string[]} [unresolvedRecipeIds] @returns {Book} */
function book(recipes,unresolvedRecipeIds=[]){
  return {sessionEpoch:1,configurationEpoch:1,revision:1,received:true,complete:!unresolvedRecipeIds.length,
    recipes,unresolvedRecipeIds,budgetUsage:null};
}
/** @param {Query} query @param {Request} input */
function plan(query,input){
  const data=queryMaterials(input,query);
  assert.ok(materials(data),JSON.stringify(materials.errors));
  return data;
}

test('规则查询的目录、实际校验和表单保留批次与多产上限的依赖',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='query_rules');
  const check=ajv.compile(spec.inputSchema);
  const branch=spec.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='materials');
  const draft={intent:'materials',...formArguments(branch.properties,[['recipeId','oak_planks'],['minOutputCount','5'],
    ['maxExtraOutput','3']],branch.dependentRequired)};
  assert.deepEqual(draft,{intent:'materials',recipeId:'oak_planks',minOutputCount:5,maxExtraOutput:3});
  for(const value of [draft,{intent:'materials',recipeId:'bread',craftBatches:2},{intent:'workstation',workstation:'campfire'}]){
    assert.equal(check(value),true);assert.deepEqual(validatePlayerParameters(value,'query_rules'),value);
  }
  for(const value of [{...draft,craftBatches:0},{...draft,item:'stone'},{...draft,roleRef:''},{...draft,cursor:'x'},
    {intent:'materials',recipeId:'bread',maxExtraOutput:0},{intent:'workstation',workstation:'mill'},{intent:'workstation'}]){
    assert.equal(check(value),false,JSON.stringify(value));assert.throws(()=>validatePlayerParameters(value,'query_rules'));
  }
});

test('固定规则无需角色，材料使用指定角色最新的同步配方，均不发起操作',async t=>{
  const game=playerApplicationFixture({defaultBot:null});
  const local=createWorkerPlayerApplication({workers:[],allowedBotNames:[],defaultBotName:null});
  t.after(async()=>{await local.dispose();await game.close();});
  const req={requestKey:'station',signal:new AbortController().signal};
  const value=await local.call('query_rules',{intent:'workstation',workstation:'blast_furnace'},req);
  assert.equal(value.kind,'result');assert.deepEqual(value.data,workstationRules('blast_furnace'));
  const description=playerResultText(value);
  assert.match(description,/高炉/);assert.match(description,/需要燃料/);assert.match(description,/原料位　1 个/);
  const goal={intent:'materials',recipeId:'bread',craftBatches:2};
  await assert.rejects(local.call('query_rules',goal,req),e=>e instanceof PlayerToolError&&e.code==='roleRequired');
  const roles=/** @type {any} */(await game.application.call('get_game_context',{intent:'roles'},req)).data.roles;
  const books=[book([bread]),book([planks])];
  const before=game.bots.map(bot=>bot.queue.getRevision());
  for(const [i,bot] of game.bots.entries())Object.assign(bot,{openRecipeQuery:()=>createRecipeQuery(()=>books[i])});
  const read=async(/** @type {number} */ i)=>/** @type {any} */(await game.application.call('query_rules',{...goal,roleRef:roles[i].roleRef},req));
  const first=await read(0);
  assert.equal(first.data.status,'calculated');assert.equal(first.data.output.count,2);
  assert.equal(first.data.materials[0].count,6);
  assert.match(playerResultText(first),/minecraft:wheat.*共需 6 件/);assert.match(playerResultText(first),/预计产物　minecraft:bread × 2/);
  const absent=await read(1);
  assert.equal(absent.data.status,'not_found');assert.equal(absent.data.materials,null);
  assert.match(playerResultText(absent),/所需原料尚未确定/);
  books[0]={...book([planks]),revision:2};assert.equal((await read(0)).data.status,'not_found');
  assert.deepEqual(game.bots.map(bot=>bot.queue.getRevision()),before);
});

test('固定版本工作站独立于菜单和服务器配方，容量只含原料位置',()=>{
  for(const [workstation,capacity,inputs,heat] of /** @type {const} */([
    ['crafting_table',9,['material'],'none'],['campfire',4,['material'],'lit'],['stonecutter',1,['material'],'none'],
    ['smithing_table',3,['template','base','addition'],'none'],['furnace',1,['material','fuel'],'fuel'],
    ['smoker',1,['material','fuel'],'fuel'],['blast_furnace',1,['material','fuel'],'fuel']
  ])){
    const data=workstationRules(workstation);
    assert.deepEqual(data,{scope:'builtin_workstation',gameVersion:'1.21.1',windowOptions:'unobserved',workstation,capacity,inputs,heat});
    assert.ok(station(data));
    for(const change of [{scope:'server_recipes'},{inputs:[]},{capacity:10},{windowOptions:'available'},{internal:true}])
      assert.equal(station({...data,...change}),false);
  }
  assert.throws(()=>workstationRules(/** @type {any} */('toString')),fail('invalidParameters'));
});

test('同一配方按角色和当前声明读取，网格空位不消耗，重复原料按整批计数',()=>{
  let source=book([bread]);
  const a=createRecipeQuery(()=>source),b=createRecipeQuery(()=>book([planks]));
  const args={recipeId:'bread',craftBatches:2};
  assert.deepEqual(plan(a,args),{scope:'server_recipes',recipeId:'minecraft:bread',workstation:'crafting_table',kind:'shaped',
    status:'calculated',craftBatches:2,output:{item:'minecraft:bread',count:2,hasComponentChanges:false},
    materials:[{ingredient:{items:['minecraft:wheat'],total:1},count:6}]});
  assert.equal(plan(b,args).status,'not_found');
  source={...book([{...bread,ingredients:[ingredient('wheat'),ingredient(),ingredient('wheat')]}]),revision:2};
  assert.equal(plan(a,args).materials?.[0].count,4);
  a.dispose();
  assert.throws(()=>plan(a,args),fail('invalidRequest'));
});

test('同一组可替代物顺序不影响用量，有交集但不同的候选组不可合并',()=>{
  const q=createRecipeQuery(()=>book([{...planks,ingredients:[ingredient('oak_log','stripped_oak_log'),
    ingredient('stripped_oak_log','oak_log'),ingredient('oak_log')]}]));
  const data=plan(q,{recipeId:planks.id,minOutputCount:5,maxExtraOutput:3});
  assert.equal(data.craftBatches,2);assert.equal(data.output?.count,8);
  assert.deepEqual(data.materials,[
    {ingredient:{items:['minecraft:oak_log','minecraft:stripped_oak_log'],total:2},count:4},
    {ingredient:{items:['minecraft:oak_log'],total:1},count:2}
  ]);
});

test('候选截断保留总数和数量，不因展示前缀相同认定两格等价',()=>{
  const first=Array.from({length:32},(_,i)=>'choice_'+i);
  const q=createRecipeQuery(()=>book([{...planks,ingredients:[ingredient(...first,'last_a'),ingredient(...first,'last_b')]}]));
  const data=plan(q,{recipeId:planks.id,craftBatches:7});
  assert.equal(data.status,'truncated');assert.equal(data.materials?.length,2);
  for(const group of data.materials??[]){
    assert.equal(group.count,7);assert.equal(group.ingredient.total,33);assert.equal(group.ingredient.items.length,32);
  }
});

test('按最少产量向上取整并执行多产约束，与同一配方实际合成的批次规则一致',()=>{
  const q=createRecipeQuery(()=>book([planks]));
  for(const [expected,quantity] of /** @type {const} */([
    [1,{}],[3,{craftBatches:3}],[2,{minOutputCount:8}],[0,{minOutputCount:7}],
    [2,{minOutputCount:7,maxExtraOutput:1}],[0,{minOutputCount:8,craftBatches:1}],
    [2,{minOutputCount:5,craftBatches:2,maxExtraOutput:3}],[0,{minOutputCount:5,craftBatches:2,maxExtraOutput:2}]
  ])){
    const request={recipeId:planks.id,...quantity},data=plan(q,request);
    assert.equal(craftBatchCount({...request,item:'minecraft:oak_planks'},4),expected);
    assert.equal(data.craftBatches,expected||null);
    assert.equal(data.status,expected?'calculated':'output_mismatch');
    if(!expected){assert.equal(data.materials,null);assert.equal(data.output,null);}
  }
});

test('材料组和产出分别在有符号整数边界拒绝溢出，避免截断或负数',()=>{
  const q=createRecipeQuery(()=>book([planks,bread]));
  for(const [recipeId,n] of /** @type {const} */([[bread.id,3],[planks.id,4]])){
    const batches=Math.floor(max/n);
    assert.equal(plan(q,{recipeId,craftBatches:batches}).status,'calculated');
    const data=plan(q,{recipeId,craftBatches:batches+1});
    assert.equal(data.status,'overflow');assert.equal(data.output,null);assert.equal(data.materials,null);
  }
});

test('特殊合成未知投入，动态纹饰按模板、基底与添加物分列，不凭目标件数虚构批次',()=>{
  const smith={template:ingredient('same'),base:ingredient('same'),addition:ingredient('same')};
  const q=createRecipeQuery(()=>book([{
    kind:'special',type:'minecraft:crafting_special_bookcloning',id:'test:books'
  },{...smith,kind:'smithingTrim',type:'minecraft:smithing_trim',id:'test:trim'},
  {...smith,kind:'smithingTransform',type:'minecraft:smithing_transform',id:'test:transform',
    result:{...stack('result'),patch:[{type:'minecraft:custom_name',removed:false,value:'private'}]}}]));
  const books=plan(q,{recipeId:'test:books'}),trim=plan(q,{recipeId:'test:trim',craftBatches:2});
  assert.equal(books.status,'dynamic');assert.equal(books.materials,null);assert.equal(books.output,null);
  assert.equal(trim.status,'dynamic');assert.equal(trim.output,null);
  assert.deepEqual(trim.materials?.map(row=>[row.ingredient.role,row.count]),[['template',2],['base',2],['addition',2]]);
  const unknown=plan(q,{recipeId:'test:trim',minOutputCount:1});
  assert.equal(unknown.status,'dynamic');assert.equal(unknown.craftBatches,null);assert.equal(unknown.materials,null);
  const known=plan(q,{recipeId:'test:transform'});
  assert.equal(known.output?.hasComponentChanges,true);assert.doesNotMatch(JSON.stringify(known),/private/);
});

test('尚未解析的精确配方有别于未找到，已知的炉类与切石需求仍可计算',()=>{
  const q=createRecipeQuery(()=>book([{id:'test:food',kind:'cooking',type:'minecraft:smoking',result:stack('cooked'),
    ingredients:[ingredient('raw')],cookingTime:100,experience:0.1},
  {id:'test:slab',kind:'stonecutting',type:'minecraft:stonecutting',result:stack('slab',2),ingredients:[ingredient('stone')]},
  {...planks,ingredients:[]}, {...bread,ingredients:[],width:0}],['test:lost']));
  assert.equal(plan(q,{recipeId:'test:lost'}).status,'unresolved');
  assert.equal(plan(q,{recipeId:'test:missing'}).status,'not_found');
  for(const recipeId of [planks.id,bread.id])assert.equal(plan(q,{recipeId}).status,'unsupported');
  const food=plan(q,{recipeId:'test:food',minOutputCount:2});
  assert.equal(food.workstation,'smoker');assert.equal(food.materials?.length,1);assert.equal(food.materials?.[0].count,2);
  const slab=plan(q,{recipeId:'test:slab',minOutputCount:6});
  assert.equal(slab.craftBatches,3);assert.equal(slab.output?.count,6);assert.equal(slab.workstation,'stonecutter');
});

test('材料参数在读取配方前拒绝异常，来源返回其他配方或坏候选时不能列出需求',()=>{
  let calls=0;
  const source=createRecipeQuery(()=>book([bread]));
  const query={list:()=>{calls++;return source.list();},dispose(){}};
  for(const fields of [{recipeId:''},{recipeId:'Bad ID'},{recipeId:'planks\n'},{craftBatches:0},{minOutputCount:1.5},
    {maxExtraOutput:1},{minOutputCount:4,maxExtraOutput:-1},{craftBatches:max+1},{debug:true}]){
    assert.throws(()=>queryMaterials({recipeId:'bread',...fields},query),fail('invalidParameters'));
  }
  const request=Object.defineProperty({recipeId:'bread'},'minOutputCount',{get(){calls++;return 1;}});
  assert.throws(()=>queryMaterials(request,query),fail('invalidParameters'));
  assert.equal(calls,0);
  assert.throws(()=>queryMaterials({recipeId:planks.id},query),fail('observationUnavailable'));
  const page=source.list();
  const broken={...page,recipes:[{...page.recipes[0],ingredients:[{items:['minecraft:wheat'],total:0}]}]};
  assert.throws(()=>queryMaterials({recipeId:'bread'},{...query,list:()=>broken}),fail('observationUnavailable'));
  const wrongTotal={...broken,recipes:[{...broken.recipes[0],width:1}]};
  assert.throws(()=>queryMaterials({recipeId:'bread'},{...query,list:()=>wrongTotal}),fail('observationUnavailable'));
  const valid=plan(query,{recipeId:bread.id});
  for(const change of [{craftBatches:0},{materials:[]},{status:'success'},{debug:true},
    {materials:[{ingredient:{items:['minecraft:wheat'],total:1},count:0}]},{output:{...valid.output,extra:true}}])
    assert.equal(materials({...valid,...change}),false);
});
