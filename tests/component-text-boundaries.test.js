import test from 'node:test';
import assert from 'node:assert/strict';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { ComponentCodecDataError,ComponentCodecCallbackError,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { decodeComponentDomain,createComponentLiteralDomain,requireCompleteComponentDomain } from '../src/adapters/minecraft/componentDomain.js';
import { decodeFlatComponentDomain } from '../src/adapters/minecraft/componentFlat.js';
import { loadComponentLanguage,requireComponentLanguage,setComponentLanguageTemplate,componentLanguageTemplate,ComponentLanguageError } from '../src/adapters/minecraft/componentLanguage.js';
import { createComponentTextContext,replaceComponentTextLanguage,replaceComponentKeybindResolver,expandComponentText,expandComponentTextForDecode } from '../src/adapters/minecraft/componentText.js';

/** @param {string} text @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function decode(text,budget){const ops=createComponentDomainOps('json',parseComponentJson(text,budget),budget);return decodeComponentDomain(ops,ops.root);}
/** @param {string} [text] */
function language(text='{}'){return loadComponentLanguage(text,createComponentDecodeBudget());}
/** @param {number[]} units */
function units(units){return String.fromCharCode(...units);}

test('语言加载保留primitive词素并归一数字格式，缺省文本及同身份直接更新不归一',()=>{
  const init=createComponentDecodeBudget(),lang=loadComponentLanguage('{"number":1e2147483648,"boolean":true,"format":"%%d %2$03.4f %d"}',init);
  const request=createComponentDecodeBudget();
  assert.equal(componentLanguageTemplate(lang,'number','fallback',request),'1e2147483648');
  assert.equal(componentLanguageTemplate(lang,'boolean','fallback',request),'true');
  assert.equal(componentLanguageTemplate(lang,'format','fallback',request),'%%s %2$s %s');
  assert.equal(componentLanguageTemplate(lang,'missing','%d',request),'%d');
  setComponentLanguageTemplate(lang,'format','%d');assert.equal(componentLanguageTemplate(lang,'format','F',request),'%d');
  for(const source of ['{"unused":null}','{"unused":[]}','{"unused":{}}'])assert.throws(()=>loadComponentLanguage(source,createComponentDecodeBudget()),ComponentLanguageError);
  assert.throws(()=>loadComponentLanguage('null',createComponentDecodeBudget()),{javaClass:'java.lang.NullPointerException'});
});

test('翻译在访问子组件前完整分解，非法模板不调用供应者，有效模板按次数访问且不遍历separator',()=>{
  const budget=createComponentDecodeBudget(),lang=language();let factories=0,suppliers=0;
  const ctx=createComponentTextContext(lang,name=>{factories++;return current=>{suppliers++;return createComponentLiteralDomain(name,current);};});
  const bad=decode('{"translate":"missing","fallback":"%s %q","with":[{"keybind":"key"}]}',budget);
  assert.equal(expandComponentTextForDecode(bad,ctx,budget),'%s %q');assert.equal(factories,0);assert.equal(suppliers,0);
  const repeated=decode('{"translate":"missing","fallback":"%1$s/%1$s","with":[{"keybind":"key"}]}',budget);
  assert.equal(expandComponentTextForDecode(repeated,ctx,budget),'key/key');assert.equal(factories,1);assert.equal(suppliers,2);
  const ignored=decode('{"selector":"@e","separator":{"keybind":"ignored"},"extra":[{"nbt":"x","entity":"@s","separator":{"keybind":"ignored"}}]}',budget);
  assert.equal(expandComponentTextForDecode(ignored,ctx,budget),'@e');assert.equal(suppliers,2);
});

test('独立展开持有完整值和旧缓存，原来源预算保持不变，partial只允许同解码预算使用',()=>{
  const initial=createComponentDecodeBudget(),root=decode('{"translate":"k","fallback":"a%s","with":["b"]}',initial),ctx=createComponentTextContext(language());
  assert.equal(expandComponentTextForDecode(root,ctx,initial),'ab');const before=initial.usage();
  for(let index=0;index<3;index++)assert.equal(expandComponentText(root,ctx,createComponentDecodeBudget()),'ab');
  assert.deepEqual(initial.usage(),before);
  const failedOps=createComponentDomainOps('json',parseComponentJson('{"text":"x","color":"RED"}',initial),initial);
  /** @type {unknown} */let partial;
  assert.throws(()=>failedOps.control.map(()=>decodeComponentDomain(failedOps,failedOps.root),value=>{partial=value;return value;}),isComponentCodecDataError);
  assert.throws(()=>requireCompleteComponentDomain(partial),TypeError);
  assert.throws(()=>expandComponentText(partial,ctx,createComponentDecodeBudget()),TypeError);
  assert.equal(expandComponentTextForDecode(partial,ctx,initial),'x');
});

test('UTF16拼接在组件边界形成代理对，精确UTF8输出额度不按碎片错误相加',()=>{
  const high=units([0xd800]),low=units([0xdc00]),budget=createComponentDecodeBudget(),ctx=createComponentTextContext(language());
  const root=decode(JSON.stringify([high,{text:'',extra:[low]}]),budget),result=expandComponentTextForDecode(root,ctx,budget);
  assert.equal(result,high+low);assert.equal(Buffer.byteLength(result,'utf8'),4);
  const lone=decode(JSON.stringify([low,high]),budget);assert.equal(expandComponentTextForDecode(lone,ctx,budget),low+high);
  const fresh=createComponentDecodeBudget(),held=expandComponentText(root,ctx,fresh),used=fresh.usage();
  assert.equal(expandComponentText(root,ctx,createComponentDecodeBudget({maxTextBytes:used.textBytes})),held);
  assert.throws(()=>expandComponentText(root,ctx,createComponentDecodeBudget({maxTextBytes:used.textBytes-1})),ComponentDecodeBudgetError);
});

test('语言身份及按键Supplier缓存分别隔离，跨上下文不共用可变状态',()=>{
  const budget=createComponentDecodeBudget(),lang=language('{"k":"A%s"}'),root=decode('{"translate":"k","with":["x"]}',budget);
  const first=createComponentTextContext(lang),second=createComponentTextContext(language('{"k":"C%s"}'));
  assert.equal(expandComponentTextForDecode(root,first,budget),'Ax');
  setComponentLanguageTemplate(lang,'k','B%s');assert.equal(expandComponentTextForDecode(root,first,budget),'Ax');
  assert.equal(expandComponentTextForDecode(root,second,budget),'Cx');
  replaceComponentTextLanguage(first,language('{"k":"B%s"}'));assert.equal(expandComponentTextForDecode(root,first,budget),'Bx');
  const key=decode('{"keybind":"key"}',budget);let factories=0;
  const oldMap=new Map([['key','old']]);
  const oldResolver=/** @param {string} name */name=>{factories++;return /** @param {ReturnType<typeof createComponentDecodeBudget>} current */current=>createComponentLiteralDomain(oldMap.get(name)??name,current);};
  replaceComponentKeybindResolver(first,oldResolver);assert.equal(expandComponentTextForDecode(key,first,budget),'old');
  oldMap.set('key','changed');replaceComponentKeybindResolver(first,()=>current=>createComponentLiteralDomain('new',current));
  assert.equal(expandComponentTextForDecode(key,first,budget),'changed');assert.equal(factories,1);
  assert.equal(expandComponentTextForDecode(decode('{"keybind":"key"}',budget),first,budget),'new');
  assert.equal(expandComponentTextForDecode(key,second,budget),'key');
});

test('供应者故障不变成数据回退，重入/异步/伪签发结果硬拒绝并释放scope',()=>{
  const budget=createComponentDecodeBudget(),root=decode('{"keybind":"key"}',budget),lang=language();
  const data=createComponentTextContext(lang,()=>{throw new ComponentCodecDataError('provider');});
  assert.throws(()=>expandComponentTextForDecode(root,data,budget),ComponentCodecCallbackError);assert.equal(budget.usage().depth,0);
  const fake=createComponentTextContext(lang,/** @type {any} */(()=>()=>Object.freeze({})));
  assert.throws(()=>expandComponentTextForDecode(root,fake,budget),TypeError);assert.equal(budget.usage().depth,0);
  assert.throws(()=>createComponentTextContext(lang,/** @type {any} */(async()=>()=>root)),TypeError);
  /** @type {Readonly<object>} */let reentrant;
  reentrant=createComponentTextContext(lang,()=>current=>{expandComponentTextForDecode(root,reentrant,current);return root;});
  assert.throws(()=>expandComponentTextForDecode(root,reentrant,budget),TypeError);assert.equal(budget.usage().depth,0);
  const cycle=createComponentTextContext(lang,()=>()=>root);
  assert.throws(()=>expandComponentTextForDecode(root,cycle,budget),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');assert.equal(budget.usage().depth,0);
});

test('签发检查先于读取，语言/上下文/完整组件的复制及代理不运行访问器',()=>{
  const lang=language(),ctx=createComponentTextContext(lang),root=createComponentLiteralDomain('x',createComponentDecodeBudget());let calls=0;
  const trap=()=>{calls++;throw Error('trap');};const getter=Object.defineProperty({},'language',{get:trap});
  for(const fake of [{...lang},getter,new Proxy(lang,{get:trap,getPrototypeOf:trap})])assert.throws(()=>requireComponentLanguage(fake),TypeError);
  for(const fake of [{...ctx},getter,new Proxy(ctx,{get:trap,getPrototypeOf:trap})])assert.throws(()=>expandComponentText(root,fake,createComponentDecodeBudget()),TypeError);
  for(const fake of [{...root},getter,new Proxy(root,{get:trap,getPrototypeOf:trap})])assert.throws(()=>expandComponentText(fake,ctx,createComponentDecodeBudget()),TypeError);
  assert.equal(calls,0);
});

test('FLAT使用UTF16原文长度与同预算JSON，范围/语法数据失败不吞掉硬异常',()=>{
  for(const maxLength of [32767,2147483647]){
    const budget=createComponentDecodeBudget(),raw='"'+'a'.repeat(32766)+'"',ops=createComponentDomainOps('json',parseComponentJson(JSON.stringify(raw),budget),budget);
    if(maxLength===32767)assert.throws(()=>decodeFlatComponentDomain(ops,ops.root,maxLength),isComponentCodecDataError);
    else assert.equal(decodeFlatComponentDomain(ops,ops.root,maxLength).contents.type,'text');
  }
  const budget=createComponentDecodeBudget(),tag={type:'string',value:'{"bold":1,"text":"x"}'},ops=createComponentDomainOps('nbt',tag,budget);
  assert.throws(()=>decodeFlatComponentDomain(ops,ops.root),isComponentCodecDataError);assert.equal(budget.usage().depth,0);
  const syntax=createComponentDomainOps('json',parseComponentJson('"{broken"',budget),budget);
  assert.throws(()=>decodeFlatComponentDomain(syntax,syntax.root),isComponentCodecDataError);
  for(const value of [-1,1.5,2147483648,NaN])assert.throws(()=>decodeFlatComponentDomain(ops,ops.root,value),TypeError);
});

test('请求额度覆盖生成和旧缓存持有，重复失败累计且异常后可使用另一个有效请求',()=>{
  const source=createComponentDecodeBudget(),root=decode('{"translate":"k","with":["x",1]}',source),ctx=createComponentTextContext(language('{"k":"%s/%s"}'));
  expandComponentTextForDecode(root,ctx,source);
  const baseline=createComponentDecodeBudget(),expected=expandComponentText(root,ctx,baseline),used=baseline.usage();
  for(const [key,amount] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([['maxNodes',used.nodes],['maxTextBytes',used.textBytes],['maxSteps',used.steps]])){
    assert.equal(expandComponentText(root,ctx,createComponentDecodeBudget({[key]:amount})),expected);
    const short=createComponentDecodeBudget({[key]:amount-1});assert.throws(()=>expandComponentText(root,ctx,short),ComponentDecodeBudgetError);assert.equal(short.usage().depth,0);
  }
  const limited=createComponentDecodeBudget({maxSteps:10});
  assert.throws(()=>expandComponentText(root,ctx,limited),ComponentDecodeBudgetError);const first=limited.usage();
  assert.throws(()=>expandComponentText(root,ctx,limited),ComponentDecodeBudgetError);assert.ok(limited.usage().steps>=first.steps);
  assert.equal(expandComponentText(root,ctx,createComponentDecodeBudget()),expected);assert.deepEqual(source.usage().depth,0);
});
