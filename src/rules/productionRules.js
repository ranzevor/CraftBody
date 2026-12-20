import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { ItemRulesError } from '../contracts/item-rules.js';
import { materialsParameters } from '../contracts/production-rules.js';
import { recipeChoiceLimit,recipeKinds,recipeStations } from '../contracts/recipe-query.js';
import { resourceLocation } from '../contracts/resource-location.js';

/** @typedef {import('../contracts/recipe-query.js').RecipeWorkstation} Station */
/** @typedef {import('../contracts/recipe-query.js').RecipeEntry} Recipe */
/** @typedef {import('../contracts/recipe-query.js').IngredientChoice} Choice */
/** @typedef {import('../contracts/production-rules.js').MaterialsRequest} Request */
/** @typedef {import('../contracts/production-rules.js').MaterialsData} Data */
/** @typedef {import('../contracts/production-rules.js').WorkstationData} Rules */

const fields = materialsParameters.properties;
const idPattern = new RegExp(fields.recipeId.pattern,'u');
const maximum = fields.craftBatches.maximum;
const smithingInputs = /** @type {const} */ (['template','base','addition']);

/** @param {string} id */
const itemId = id=>typeof id==='string'&&id.length<=200&&idPattern.test(id)&&id.includes(':');

/** 容量只计算放入原料的位置，不包括燃料、结果或背包映射。
 * @param {Station} workstation @returns {Rules} */
export function workstationRules(workstation){
  const base = /** @type {const} */ ({scope:'builtin_workstation',gameVersion:'1.21.1',windowOptions:'unobserved',workstation});
  switch(workstation){
    case 'crafting_table':return {...base,inputs:['material'],capacity:9,heat:'none'};
    case 'stonecutter':return {...base,inputs:['material'],capacity:1,heat:'none'};
    case 'smithing_table':return {...base,inputs:[...smithingInputs],capacity:3,heat:'none'};
    case 'furnace':case 'blast_furnace':case 'smoker':return {...base,inputs:['material','fuel'],capacity:1,heat:'fuel'};
    case 'campfire':return {...base,inputs:['material'],capacity:4,heat:'lit'};
    default:throw new ItemRulesError('invalidParameters','请指定可查询的工作站。');
  }
}

/** @returns {never} */
function invalid(){
  throw new ItemRulesError('invalidParameters','请填写配方 ID 和有效数量，额外产量上限需要同时指定最少产量。');
}

/** @returns {never} */
function unavailable(){
  throw new ItemRulesError('observationUnavailable','未能核对当前角色的配方，请重新查询。');
}

/** @param {Request} input @returns {Request} */
function parameters(input){
  let request;
  try{request=/** @type {Request} */(snapshotBoundedJson(input,{maxNodes:5,maxDepth:1,maxBytes:1024}));}
  catch{return invalid();}
  if(!request||typeof request!=='object'||Array.isArray(request)||Object.keys(request).some(k=>!Object.hasOwn(fields,k))||
    typeof request.recipeId!=='string'||request.recipeId.length>fields.recipeId.maxLength||!idPattern.test(request.recipeId)||
    request.maxExtraOutput!==undefined&&request.minOutputCount===undefined)invalid();
  for(const key of /** @type {const} */(['craftBatches','minOutputCount','maxExtraOutput'])){
    const value=request[key];
    if(value!==undefined&&(!Number.isSafeInteger(value)||value<fields[key].minimum||value>fields[key].maximum))invalid();
  }
  return request;
}

/** 未列全的备选项不能按相同前缀合并。锻造模板、基底和添加物保留各自的投入角色。
 * @param {Recipe} recipe @param {number} batches */
function groupMaterials(recipe,batches){
  const ingredients=recipe.ingredients;
  if(recipe.grid==='unsupported')return null;
  if(!Array.isArray(ingredients)||!ingredients.length||ingredients.length>9)unavailable();
  if(recipe.kind==='shaped'&&(!recipe.width||!recipe.height||recipe.width*recipe.height!==ingredients.length||
    recipe.width>3||recipe.height>3))unavailable();
  if((recipe.kind==='cooking'||recipe.kind==='stonecutting')&&ingredients.length!==1)unavailable();
  const smithing=recipe.kind==='smithingTransform'||recipe.kind==='smithingTrim';
  if(smithing&&ingredients.length!==smithingInputs.length)unavailable();
  /** @type {Map<string,{ingredient:Choice,count:number}>} */
  const groups=new Map();
  let truncated=false;
  for(const [index,choice] of ingredients.entries()){
    const {items,total,role}=choice;
    if(!Number.isInteger(total)||total<0||total>maximum||!Array.isArray(items)||items.length!==Math.min(total,recipeChoiceLimit)||
      new Set(items).size!==items.length||items.some(id=>!itemId(id))||
      role!==(smithing?smithingInputs[index]:undefined))unavailable();
    if(!total){
      if(recipe.kind!=='shaped')return null;
      continue;
    }
    const clipped=items.length<total;
    truncated||=clipped;
    const key=clipped?String(index):JSON.stringify([role,[...items].sort()]);
    const group=groups.get(key);
    if(group)group.count+=batches;
    else groups.set(key,{ingredient:{items:[...items],total,...(role?{role}:{})},count:batches});
  }
  return groups.size?{materials:[...groups.values()],truncated}:null;
}

/** 只按本次同步的配方计算投入和整批产量，不假定库存、燃料时长或窗口已可用。
 * @param {Request} input @param {import('../contracts/recipe-query.js').RecipeQueryPort} query @returns {Data} */
export function queryMaterials(input,query){
  const request=parameters(input),recipeId=resourceLocation(request.recipeId);
  const page=query.list({recipeId:request.recipeId});
  if(!page||page.scope!=='server_recipes'||page.gameVersion!=='1.21.1'||page.windowOptions!=='unobserved'||
    page.truncated!==false||page.nextCursor!==null||!Array.isArray(page.recipes)||page.matched!==page.recipes.length||
    ![0,1].includes(page.matched)||![0,1].includes(page.unknownMatches)||page.complete!==(page.unknownMatches===0)||
    page.matched+page.unknownMatches>1)unavailable();
  const recipe=page.recipes[0];
  const base={scope:page.scope,recipeId,kind:recipe?.kind??null,workstation:recipe?.workstation??null,
    craftBatches:null,output:null,materials:null};
  if(!page.matched)return {...base,status:page.unknownMatches?'unresolved':'not_found'};
  if(!recipe||recipe.recipeId!==recipeId||!recipeKinds.includes(recipe.kind)||!recipeStations.includes(recipe.workstation))unavailable();
  const {result}=recipe,{minOutputCount,maxExtraOutput=0}=request;
  const dynamic=recipe.kind==='smithingTrim'||recipe.kind==='special';
  if(dynamic?result!==null:!result||!itemId(result.item)||typeof result.hasComponentChanges!=='boolean'||
    !Number.isInteger(result.count)||result.count<1||result.count>maximum)unavailable();
  if(recipe.kind==='special'||dynamic&&minOutputCount!==undefined)return {...base,status:'dynamic'};
  const craftBatches=request.craftBatches??(result&&minOutputCount!==undefined?Math.ceil(minOutputCount/result.count):1);
  const count=result?craftBatches*result.count:0;
  if(count>maximum)return {...base,status:'overflow'};
  if(minOutputCount!==undefined&&(count<minOutputCount||count-minOutputCount>maxExtraOutput))return {...base,status:'output_mismatch'};
  const grouped=groupMaterials(recipe,craftBatches);
  if(!grouped)return {...base,status:'unsupported'};
  if(grouped.materials.some(group=>group.count>maximum))return {...base,status:'overflow'};
  const output=result?{item:result.item,count,hasComponentChanges:result.hasComponentChanges}:null;
  return {...base,status:dynamic?'dynamic':grouped.truncated?'truncated':'calculated',craftBatches,output,materials:grouped.materials};
}
