import { randomUUID } from 'node:crypto';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { ItemRulesError } from '../contracts/item-rules.js';
import { recipeChoiceLimit, recipeQueryParameters } from '../contracts/recipe-query.js';
import { resourceLocation } from '../contracts/resource-location.js';
import { furnaceRecipeType } from './furnaceRules.js';

/** @typedef {import('../contracts/recipes.js').Recipe} Recipe */
/** @typedef {import('../contracts/recipes.js').RecipeSnapshot} Book */
/** @typedef {import('../contracts/recipes.js').RecipeIngredient} Ingredient */
/** @typedef {import('../contracts/recipe-query.js').RecipeWorkstation} Station */
/** @typedef {import('../contracts/recipe-query.js').RecipeEntry} Entry */
/** @typedef {import('../contracts/recipe-query.js').RecipeQueryRequest} Query */
/** @typedef {(book:Book,id:string)=>string|null} ReferenceFor */
/** @typedef {{query:Query,limit:number,offset:number,next?:string|null}} Page */
const fields = recipeQueryParameters.properties;
const selector = new RegExp(fields.item.pattern, 'u');

/** @returns {never} */
function invalid() { throw new ItemRulesError('invalidParameters','请使用有效的物品、配方或工作站名称，每页读取 1 至 20 项。'); }
/** @returns {never} */
function expired() { throw new ItemRulesError('cursorExpired','配方游标已过期或不属于当前角色，请从第一页重新查询。'); }
/** @returns {never} */
function unavailable() { throw new ItemRulesError('observationUnavailable','当前角色还没有可读取的服务端配方，请在连接并完成配方同步后重试。'); }

/** @param {Query} options @returns {Query} */
function parameters(options) {
  let input;
  try { input = /** @type {Query} */ (snapshotBoundedJson(options,{maxDepth:1,maxNodes:7,maxBytes:3072})); }
  catch { return invalid(); }
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !Object.hasOwn(fields,key))) invalid();
  const {item,ingredient,recipeId,workstation,limit,cursor} = input;
  for (const id of [item,ingredient,recipeId]) {
    if (id !== undefined && (typeof id !== 'string' || id.length > fields.item.maxLength || !selector.test(id))) invalid();
  }
  if (workstation !== undefined && !fields.workstation.enum.includes(workstation) ||
      limit !== undefined && (!Number.isSafeInteger(limit) || limit < fields.limit.minimum || limit > fields.limit.maximum) ||
      cursor !== undefined && (typeof cursor !== 'string' || !cursor.length || [...cursor].length > fields.cursor.maxLength)) invalid();
  return {item:item && resourceLocation(item),ingredient:ingredient && resourceLocation(ingredient),
    recipeId:recipeId && resourceLocation(recipeId),workstation,limit,cursor};
}

/** @param {Recipe} row @returns {Station} */
function station(row) {
  switch (row.kind) {
    case 'shaped': case 'shapeless': case 'special': return 'crafting_table';
    case 'stonecutting': return 'stonecutter';
    case 'smithingTransform': case 'smithingTrim': return 'smithing_table';
    case 'cooking':
      if (row.type === furnaceRecipeType('minecraft:furnace')) return 'furnace';
      if (row.type === furnaceRecipeType('minecraft:blast_furnace')) return 'blast_furnace';
      if (row.type === furnaceRecipeType('minecraft:smoker')) return 'smoker';
      if (row.type === 'minecraft:campfire_cooking') return 'campfire';
  }
  return unavailable();
}

/** 未声明的动态输出和特殊配方的原料不能作为不匹配的证据。 @param {Recipe} row @param {Query} query */
function matches(row, query) {
  if (query.recipeId && query.recipeId !== row.id || query.workstation && query.workstation !== station(row) ||
      query.item && row.result && row.result.id !== query.item) return false;
  if (query.ingredient) {
    const id = query.ingredient;
    if (row.kind === 'special') return null;
    if (!(row.ingredients ?? [row.template,row.base,row.addition]).some(value => value?.itemIds.includes(id))) return false;
  }
  return query.item && !row.result ? null : true;
}

/** @param {Recipe} row @returns {NonNullable<Entry['grid']>} */
function grid(row) {
  const cells = row.ingredients;
  if (!cells?.length || cells.length > 9) return 'unsupported';
  if (row.kind === 'shapeless') {
    if (cells.some(cell => !cell.itemIds.length)) return 'unsupported';
    return cells.length <= 4 ? '2x2' : '3x3';
  }
  const w = row.width ?? 0, h = row.height ?? 0;
  if (w < 1 || w > 3 || h < 1 || h > 3 || cells.length !== w*h || !cells.some(cell => cell.itemIds.length)) return 'unsupported';
  return w <= 2 && h <= 2 ? '2x2' : '3x3';
}

/** @param {Book} book @param {Recipe} row @param {Query} query @param {ReferenceFor} referenceFor @returns {Entry} */
function describe(book, row, query, referenceFor) {
  /** @param {Ingredient} ingredient @param {'template'|'base'|'addition'} [role] */
  function choice({itemIds}, role) {
    const items = itemIds.slice(0,recipeChoiceLimit);
    if (query.ingredient && !items.includes(query.ingredient) && itemIds.includes(query.ingredient)) items[items.length-1] = query.ingredient;
    return {items,total:itemIds.length,...(role ? {role} : {})};
  }
  const result = row.result && {item:row.result.id,count:row.result.count,hasComponentChanges:row.result.patch.length > 0};
  const base = {recipeId:row.id,type:row.type,kind:row.kind,workstation:station(row),recipeRef:null};
  if (row.kind === 'special') return {...base,result:null,ingredients:null};
  if (row.kind === 'smithingTransform' || row.kind === 'smithingTrim') {
    if (!row.template || !row.base || !row.addition || row.kind === 'smithingTransform' && !result) unavailable();
    return {...base,result:result ?? null,ingredients:[choice(row.template,'template'),choice(row.base,'base'),choice(row.addition,'addition')]};
  }
  if (!result || !row.ingredients) unavailable();
  const ingredients = row.ingredients.length > 9 ? null : row.ingredients.map(value => choice(value));
  if (row.kind === 'shaped' || row.kind === 'shapeless') {
    const size = grid(row);
    return {...base,result,ingredients,grid:size,...(row.kind === 'shaped' ? {width:row.width,height:row.height} : {}),
      recipeRef:book.complete && size !== 'unsupported' ? referenceFor(book,row.id) : null};
  }
  if (row.kind === 'cooking') return {...base,result,ingredients,cookingTime:row.cookingTime,
    experience:Number.isFinite(row.experience) ? row.experience : null};
  return {...base,result,ingredients,recipeRef:book.complete&&row.kind==='stonecutting'?referenceFor(book,row.id):null};
}

/** 游标只持有筛选条件和偏移，不保留旧连接整份配方及物品组件。
 * @param {()=>Book|null} readBook @param {ReferenceFor} [referenceFor]
 * @returns {import('../contracts/recipe-query.js').RecipeQueryPort} */
export function createRecipeQuery(readBook, referenceFor = () => null) {
  /** @type {Map<string,Page>} */ const pages = new Map();
  /** @type {WeakRef<Book['recipes']>|null} */ let source = null;
  let version = '', disposed = false;
  /** @param {Query} input @returns {Page} */
  function resume(input) {
    if (!input.cursor) return {query:input,limit:input.limit ?? 10,offset:0};
    const page = pages.get(input.cursor);
    if (!page) expired();
    for (const field of /** @type {const} */ (['item','ingredient','recipeId','workstation'])) {
      if (input[field] !== undefined && input[field] !== page.query[field]) invalid();
    }
    if (input.limit !== undefined && input.limit !== page.limit) invalid();
    return page;
  }
  /** @param {Query} [options] @returns {import('../contracts/recipe-query.js').RecipeQueryData} */
  function list(options = {}) {
    if (disposed) throw new ItemRulesError('invalidRequest','配方查询应用已经关闭。');
    const input = parameters(options);
    let book;
    try { book = readBook(); } catch { book = null; }
    if (!book?.received || !book.complete && !book.unresolvedRecipeIds.length) {
      pages.clear(); source = null;
      if (input.cursor) expired();
      unavailable();
    }
    const revision = [book.sessionEpoch,book.configurationEpoch,book.revision].join(':');
    if (source?.deref() !== book.recipes || version !== revision) {
      pages.clear(); source = new WeakRef(book.recipes); version = revision;
    }
    const page = resume(input), query = page.query;
    const unresolvedCount = book.unresolvedRecipeIds.length;
    let unknownMatches = query.recipeId ? Number(book.unresolvedRecipeIds.includes(query.recipeId)) : unresolvedCount;
    /** @type {Entry[]} */ const recipes = [];
    // MCP 同时发送结构化结果与转义后的文本。为这两份内容和角色、请求外壳留出预算。
    let matched = 0, bytes = 0, nodes = 0, full = false;
    for (const row of book.recipes) {
      const found = matches(row, query);
      if (found === null) { unknownMatches++; continue; }
      if (!found || matched++ < page.offset || full || recipes.length >= page.limit) continue;
      const entry = describe(book,row,query,referenceFor);
      bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
      nodes += 20 + (entry.ingredients?.reduce((n, value) => n + 4 + value.items.length, 0) ?? 0);
      if (bytes > 98304 || nodes > 3500) {
        if (!recipes.length) unavailable();
        full = true;
      } else recipes.push(entry);
    }
    const offset = page.offset + recipes.length, truncated = offset < matched;
    if (truncated && (!page.next || !pages.has(page.next))) {
      page.next = randomUUID();
      pages.set(page.next,{query,limit:page.limit,offset});
      while (pages.size > 128) pages.delete(/** @type {string} */(pages.keys().next().value));
    }
    return {scope:'server_recipes',gameVersion:'1.21.1',windowOptions:'unobserved',matched,unresolvedCount,unknownMatches,
      complete:!truncated && !unknownMatches,truncated,nextCursor:page.next ?? null,recipes};
  }
  return Object.freeze({list,dispose() { disposed = true; pages.clear(); source = null; }});
}
