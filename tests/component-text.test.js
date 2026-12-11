import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { readWireNbt } from '../src/adapters/minecraft/wireNbt.js';
import { createWireCursor } from '../src/adapters/minecraft/wireCursor.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { decodeComponentDomain,createComponentLiteralDomain } from '../src/adapters/minecraft/componentDomain.js';
import { decodeFlatComponentDomain } from '../src/adapters/minecraft/componentFlat.js';
import { loadComponentLanguage,setComponentLanguageTemplate } from '../src/adapters/minecraft/componentLanguage.js';
import { createComponentTextContext,expandComponentTextForDecode,replaceComponentTextLanguage,replaceComponentKeybindResolver } from '../src/adapters/minecraft/componentText.js';

/** @typedef {{name:string,mode?:string,input?:string,language?:Record<string,unknown>,keybinds?:Record<string,string>,throwKeybindFactory?:boolean,throwKeybindSupplier?:boolean,scenario?:string,cacheKey?:string,changedTemplate?:string}} Input */
/** @param {string} relative */
function fixed(relative) {
  const bytes=fs.readFileSync(new URL('../research/protocol/'+relative,import.meta.url));
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);assert.ok(text.endsWith('\n')&&!text.includes('\r'));return text;
}
/** @param {string} text */
function language(text){return loadComponentLanguage(text,createComponentDecodeBudget());}
/** @param {Input} row @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function decode(row,budget) {
  const mode=row.mode??'json',text=/** @type {string} */(row.input);let ops;
  if(mode==='nbt'){const parsed=readComponentSnbtValue(text,budget);assert.equal(text.slice(parsed.cursor).trim(),'');ops=createComponentDomainOps('nbt',parsed.tag,budget);}
  else if(mode==='wire'){const cursor=createWireCursor(Buffer.from(text,'hex'));const tag=readWireNbt(cursor,{materialize:true});cursor.expectEnd();ops=createComponentDomainOps('nbt',tag,budget);}
  else ops=createComponentDomainOps('json',parseComponentJson(mode==='flat'?JSON.stringify(text):text,budget),budget);
  return mode==='flat'?decodeFlatComponentDomain(ops,ops.root,32767):decodeComponentDomain(ops,ops.root);
}
/** @param {string} message */
function referenceFailure(message){const error=Object.assign(new Error(message),{javaClass:'java.lang.IllegalStateException'});return error;}

const itemLanguageFile=new URL('../var/item-rules/1.21.1/item-names-1.21.1.json',import.meta.url);
const casesUsingItemLanguage=new Set(['family.translation','siblings.mixed','siblings.sixFamilies',
  'argument.json.translationComponent','language.knownBeatsFallback','nbt.known']);

/** @param {boolean} useItemLanguage */
function compareTextCases(useItemLanguage){
  fixed('probes/ComponentTextProbe.java');
  const base='reference/component-text-java-1.21.1-';
  const inputs=/** @type {Input[]} */(JSON.parse(fixed(base+'inputs.json')));
  const refs=/** @type {any[]} */(fixed(base+'results.jsonl').trimEnd().split('\n').map(row=>JSON.parse(row)));
  const sources=JSON.parse(fixed(base+'sources.json'));
  assert.equal(sources.minecraftVersion,'1.21.1');
  let defaultLanguage=language('{}');
  if(useItemLanguage){
    const catalog=JSON.parse(fs.readFileSync(itemLanguageFile,'utf8'));
    const stone=catalog.items.find((/** @type {{id:string}} */ item)=>item.id==='minecraft:stone');
    assert.equal(stone?.translationKey,'block.minecraft.stone');
    assert.equal(typeof stone.names.en_us,'string');
    defaultLanguage=language(JSON.stringify({[stone.translationKey]:stone.names.en_us}));
  }
  const counts={cases:0,contextHard:0,decodeData:0,decodeHard:0,expandSuccess:0,expandHard:0,steps:0,flat:0};
  for(let index=0;index<inputs.length;index++) {
    const row=inputs[index],ref=refs[index];assert.equal(row.name,ref.name);
    if(row.mode==='direct'||row.input?.includes('hoverEvent')||['nbt.heterogeneousList','wire.invalid.endWrapperTrailingBytes'].includes(row.name))continue;
    if(casesUsingItemLanguage.has(row.name)!==useItemLanguage)continue;
    counts.cases++;if(row.mode==='flat')counts.flat++;
    const budget=createComponentDecodeBudget();let phase='context',factory=0,supplier=0;
    /** @param {Map<string,string>} map @returns {import('../src/adapters/minecraft/componentText.js').Resolver} */
    function resolver(map) {
      return name=>{
        factory++;if(row.throwKeybindFactory)throw referenceFailure('factory');
        return current=>{
          supplier++;if(row.throwKeybindSupplier)throw referenceFailure('supplier');
          return createComponentLiteralDomain(map.get(name)??name,current);
        };
      };
    }
    const map=new Map(Object.entries(row.keybinds??{}));let selected=defaultLanguage;
    /** @type {unknown} */let textContext;
    try {
      if(row.language)selected=language(JSON.stringify(row.language));
      textContext=row.keybinds||row.throwKeybindFactory||row.throwKeybindSupplier?createComponentTextContext(selected,resolver(map)):createComponentTextContext(selected);
      phase='decode';let value=decode(row,budget);phase='expand';
      /** @param {any} reference */
      function render(reference) {
        const text=expandComponentTextForDecode(value,textContext,budget);
        assert.equal(reference.expandStatus,'success',row.name);assert.equal(text,reference.text,row.name);
        assert.deepEqual(Array.from({length:text.length},(_,position)=>text.charCodeAt(position)),reference.textUnits,row.name);
        assert.equal(factory,reference.factoryCalls,row.name);assert.equal(supplier,reference.supplierCalls,row.name);
      }
      if(row.scenario==='languageCache') {
        render(ref.steps[0]);setComponentLanguageTemplate(selected,row.cacheKey,row.changedTemplate);render(ref.steps[1]);
        replaceComponentTextLanguage(textContext,language(JSON.stringify({...row.language,[/** @type {string} */(row.cacheKey)]:row.changedTemplate})));render(ref.steps[2]);counts.steps+=3;
      } else if(row.scenario==='keybindCache') {
        const key=/** @type {string} */(row.cacheKey);render(ref.steps[0]);map.set(key,'second');render(ref.steps[1]);
        replaceComponentKeybindResolver(textContext,resolver(new Map([[key,'third']])));render(ref.steps[2]);
        value=decode({name:row.name,input:JSON.stringify({keybind:key})},budget);render(ref.steps[3]);counts.steps+=4;
      } else render(ref);
      counts.expandSuccess++;
    }catch(error){
      if(phase==='context'){assert.equal(ref.contextStatus,'hardException',row.name);assert.equal(/** @type {any} */(error).javaClass,ref.contextException.class,row.name);counts.contextHard++;}
      else if(phase==='decode') {
        if(isComponentCodecDataError(error)){assert.equal(ref.decodeStatus,'dataError',row.name);counts.decodeData++;}
        else{assert.equal(ref.decodeStatus,'hardException',row.name);assert.equal(/** @type {any} */(error).javaClass,ref.decodeException.class,row.name);counts.decodeHard++;}
      } else {
        assert.equal(ref.expandStatus,'hardException',row.name);
        assert.equal(/** @type {any} */(error).javaClass,ref.expandException.class,row.name);counts.expandHard++;
        assert.equal(factory,ref.factoryCalls,row.name);assert.equal(supplier,ref.supplierCalls,row.name);
      }
    }
    assert.equal(budget.usage().depth,0,row.name);
  }
  assert.deepEqual(counts,useItemLanguage ?
    {cases:6,contextHard:0,decodeData:0,decodeHard:0,expandSuccess:6,expandHard:0,steps:0,flat:0} :
    {cases:252,contextHard:3,decodeData:51,decodeHard:9,expandSuccess:185,expandHard:4,steps:10,flat:16});
}

test('252项文本与FLAT对照保留UTF16、缓存身份、供应者时点及失败分类',()=>compareTextCases(false));
test('6项官方默认语言对照使用本机生成的物品英文名称',{
  skip:fs.existsSync(itemLanguageFile)?false:'需要自备客户端生成的数据：npm run rules:generate'
},()=>compareTextCases(true));
