import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs,validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { bookResult,editableBook,matchesBook,signedBook } from '../src/contracts/book-writing.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { bookIdentity,planBook } from '../src/inventory/bookWriting.js';
import { savedBookText } from '../src/adapters/minecraft/bookObservation.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/book-writing.js').BookRequest} Request */
/** @typedef {import('../src/contracts/book-writing.js').BookData} Data */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
const tool='write_content';
const edit={intent:'edit',slot:9,text:'甲\n乙'},sign={intent:'sign',slot:45,title:'航海日志'};
const options=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});

test('书籍目录区分修改一页与签名，两种入口均拒绝混传和非法文字',()=>{
  const schema=getPlayerToolSpecs().find(row=>row.name===tool)?.inputSchema;assert.ok(schema);
  const check=new Ajv2020({strict:true}).compile(schema);
  for(const args of [edit,{...edit,text:'',page:100},{...edit,text:'🌙'.repeat(512),page:1,slot:44},
    {...edit,text:'行'.repeat(1024),slot:36},sign,{...sign,title:'🌙'.repeat(16)},{...sign,title:'卷'.repeat(32)}]){
    assert.ok(check(args),JSON.stringify(check.errors));assert.deepEqual(validatePlayerParameters(args,tool),args);
  }
  for(const args of [{...edit,slot:8},{...edit,slot:46},{...edit,page:0},{...edit,page:101},
    {...edit,page:1.5},{...edit,title:'错'},{...sign,text:''},{...sign,page:1},{intent:'edit',slot:9},
    {...edit,text:'甲\r乙'},{...edit,text:'\t'},{...edit,text:'\u0000'},{...edit,text:'\ud800'},
    {...edit,text:'§l'},{...edit,text:'行'.repeat(1025)},{...sign,title:''},{...sign,title:'卷'.repeat(33)},
    {...sign,title:'\n'},{...sign,title:' 书'},{...sign,title:'书 '},{...sign,title:'书\n名'},{...sign,windowRef:'old'}]){
    assert.equal(check(args),false,JSON.stringify(args));assert.throws(()=>validatePlayerParameters(args,tool),{code:'invalidParameters'});
  }
  for(const args of [{...edit,text:'🌙'.repeat(512)+'末'},{...sign,title:'🌙'.repeat(16)+'末'}])
    assert.throws(()=>validatePlayerParameters(args,tool),{code:'invalidParameters'});
});

/** @param {unknown[]} pages @returns {Stack} */
function source(pages){
  const name={type:'minecraft:custom_name',value:'名'};
  return {id:editableBook,count:1,components:[{type:editableBook+'_content',value:{pages}},name],patch:[{...name,removed:false}]};
}

test('改页不重排其他页或重建不可读正文，签名保留自定义组件',()=>{
  const old=source([{raw:'原'},{raw:'末',filtered:'末'}]);
  const request={slot:9,text:'新',page:1};
  const change=planBook(request,old);
  if(typeof change==='string')assert.fail(change);
  assert.deepEqual(change.pages,['新','末']);assert.deepEqual(change.original,['原','末']);
  assert.equal(planBook({...request,page:4},old),'pageGap');
  for(const invalid of [{raw:'原',filtered:'其他'},{raw:9},{raw:'\udfff'},{raw:'文'.repeat(1025)},null])
    assert.equal(planBook(request,source([{raw:'原'},invalid])),'unreadable');
  assert.equal(planBook(request,source(Array(101).fill({raw:''}))),'unreadable');
  assert.equal(planBook(request,{...old,count:2}),'notWritable');
  assert.equal(planBook(request,{...old,id:signedBook}),'notWritable');
  const good=source([{raw:'新'},{raw:'末'}]);
  assert.ok(bookIdentity(change,good,null));
  assert.ok(savedBookText(good,change.pages,null,'Writer'));
  assert.equal(savedBookText(good,['新'],null,'Writer'),false);
  assert.equal(savedBookText(source([{raw:'新',filtered:'旧'},{raw:'末'}]),change.pages,null,'Writer'),false);
  assert.equal(bookIdentity(change,{...good,components:good.components.slice(0,1)},null),false);
  const signing=planBook({slot:9,title:'日志'},old);
  if(typeof signing==='string')assert.fail(signing);
  const base={id:signedBook,count:1,components:[{type:'minecraft:max_stack_size',value:16}]};
  const signed={...base,components:[...base.components,old.components[1]]};
  assert.ok(bookIdentity(signing,signed,base));assert.equal(bookIdentity(signing,base,base),false);
  assert.equal(bookIdentity(signing,{...signed,count:2},base),false);
  const content={generation:0,author:'Writer',title:{raw:'日志'},pages:[]};
  /** @param {object} patch */
  const read=patch=>savedBookText({...signed,components:[{type:signedBook+'_content',value:{...content,...patch}}]},[],'日志','Writer');
  assert.ok(read({}));
  for(const bad of [{generation:1},{author:'Other'},{title:{raw:'其他'}},{title:{raw:'日志',filtered:'另一个标题'}},{pages:[{}]}])
    assert.equal(read(bad),false);
});

test('书籍结果区分已确认页数、未决写出和原有同文，签名不可借用编辑或异槽结果',()=>{
  const request={slot:9,text:'新',page:2};
  const result=bookResult(request,null,true,2),data=/** @type {Data} */(result.data);
  const reply={kind:'result',operation:{ref:'book',state:'completed'},...result};
  assert.ok(matchesBook(data,result.outcome,request));
  validatePlayerResult(tool,reply,'edit');validatePlayerResult(tool,reply);
  assert.throws(()=>validatePlayerResult(tool,reply,'sign'));
  assert.equal(matchesBook(data,'achieved',{slot:9}),false);
  assert.equal(matchesBook(data,'achieved',{slot:9,page:3}),false);
  assert.equal(matchesBook(data,'achieved',{slot:10,page:2}),false);
  for(const invalid of [{confirmedCount:101},{confirmedCount:0},{fromSlot:8},{fromSlot:46},{sentToServer:null},{item:null},
    {message:'内部信息'},{text:'泄漏'},{item:'minecraft:book'},{item:signedBook}]){
    assert.throws(()=>validatePlayerResult(tool,{...reply,data:{...data,...invalid}},'edit'));
  }
  const signed=bookResult({slot:45,title:'日志'},null,true,0);
  validatePlayerResult(tool,{...reply,...signed},'sign');
  assert.throws(()=>validatePlayerResult(tool,{...reply,...signed},'edit'));
  assert.equal(matchesBook({...data,item:signedBook,sentToServer:false},'achieved'),false);
  assert.ok(matchesBook({...data,sentToServer:false},'achieved',request));
  const unknown=bookResult(request,'unknown',null,null,'unknown');
  assert.ok(matchesBook(/** @type {Data} */(unknown.data),'unknown',request));
  const final=settleActionResult(result,{status:'settled',releasedResources:[],unknownEffects:[{effectRef:{},description:{kind:'itemUse',targetRef:'book:0'},submission:'accepted'}],confirmedChanges:[],issues:[]});
  assert.equal(final.outcome,'unknown');assert.equal(/** @type {Data} */(final.data).confirmedCount,2);
});

test('受理时绑定书籍和窗口，操作重放不重签，异槽结果不能展示为成功',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
  const call=f.application.call,bot=f.bots[0];
  let generation=1,runs=0,prepared=0;
  Object.assign(bot,{itemActions:{currentWindowGeneration:()=>generation},bookControl:{prepare(/** @type {Request} */ input){
    prepared++;assert.ok(Object.isFrozen(input));
    return async()=>{
      runs++;
      if(input.title===undefined)assert.equal(input.page,1);
      return bookResult({...input,slot:runs===3?10:input.slot},null,true,1);
    };
  }}});
  const start=async(/** @type {object} */ args,/** @type {string} */ key)=>/** @type {any} */(await call(tool,args,options(key)));
  const status=async(/** @type {string} */ ref)=>/** @type {any} */(await call('inspect_operations',
    {intent:'status',operationRef:ref},options('read-'+ref))).data.operation;
  await call('wait_for',{intent:'duration',durationMs:100},options('wait'));
  const held=await start(edit,'held');generation++;await turn();clock.advanceTo(100);await turn();
  assert.equal((await status(held.operation.ref)).outcome,'unmet');assert.equal(runs,0);
  const edited=await start(edit,'first');await turn();
  assert.equal((await status(edited.operation.ref)).data.item,editableBook);
  const signed=await start(sign,'book');await turn();
  assert.equal((await status(signed.operation.ref)).data.item,signedBook);
  assert.deepEqual(await start(sign,'book'),signed);assert.equal(runs,2);assert.equal(prepared,3);
  await assert.rejects(start({...sign,title:'改签'},'book'),{code:'requestConflict'});
  const wrong=await start(edit,'other-slot');await turn();
  await assert.rejects(status(wrong.operation.ref),{code:'invalidResult'});
});
