import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { createDirectRequests, directBudget } from '../src/application/directRequests.js';
import { chatResult, validChatMessage } from '../src/contracts/chat.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { playerResultText } from '../web/shared.js';

const args={intent:'send',message:'  小麦 🌾  ',channel:'public',confirmEcho:true};
const request=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});

test('普通消息保留正文与首尾空格，按原版 UTF-16 限长并拒绝命令、无效代理项和控制字符',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='send_chat');assert.ok(spec);
  const check=new Ajv2020({strict:true}).compile(spec.inputSchema);
  for(const message of ['x'.repeat(256),'🌾'.repeat(128),'A / B','<草地>',' 山/a',args.message]){
    const input={...args,message};assert.ok(check(input));assert.ok(validChatMessage(message));
    assert.deepEqual(validatePlayerParameters(input,spec.name),input);
  }
  for(const message of ['🌾'.repeat(129),'a'+'🌾'.repeat(128),'A'.repeat(257),'','  ','/spawn','  /help',
    'a\0b','a\nb','a\r','A\tB','A§b','x\x7f','\ud800','a\udfff']){
    assert.equal(validChatMessage(message),false);
    const input={...args,message};
    if([...message].length>256||message.length<=256)assert.ok(!check(input),JSON.stringify(input));
    assert.throws(()=>validatePlayerParameters(input,spec.name),{code:'invalidParameters'});
  }
  for(const input of [{...args,channel:'system'},{...args,command:'test'},{...args,confirmEcho:1},{...args,timeoutMs:0}]){
    assert.ok(!check(input));assert.throws(()=>validatePlayerParameters(input,spec.name),{code:'invalidParameters'});
  }
});

test('公共聊天仅由授权角色直发，同键并发与重放不会再发，回执不携带正文',async t=>{
  const f=playerApplicationFixture({defaultBot:null});t.after(f.close);
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},request('roles'))).data.roles;
  const roleRef=roles[0].roleRef;
  let calls=0;
  for(const bot of f.bots)Object.assign(bot,{chatControl:{async send(/** @type {any} */ input){
    calls++;assert.equal(bot.name,'A');assert.equal(input.message,args.message);
    assert.equal(input.channel,'public');assert.equal(input.timeoutMs,1000);assert.equal(input.confirmEcho,true);
    return chatResult(null,true);
  }}});
  const send=(/** @type {object} */ data)=>f.application.call('send_chat',data,request('public-message'));
  await assert.rejects(send(args),{code:'roleRequired'});
  const a={...args,roleRef};
  const [first,second]=await Promise.all([send(a),send(a)]);
  assert.deepEqual(first,{kind:'result',...chatResult(null,true)});
  assert.deepEqual(second,first);assert.deepEqual(await send(a),first);assert.equal(calls,1);
  await assert.rejects(send({...a,message:'另一个内容'}),{code:'requestConflict'});
  await assert.rejects(send({...a,roleRef:roles[1].roleRef}),{code:'requestConflict'});
  await assert.rejects(f.application.call('wait_for',{intent:'duration',roleRef,durationMs:20},request('public-message')),
    {code:'requestConflict'});
  assert.equal(calls,1);assert.equal(f.application.getAcceptedOperation?.('public-message'),null);
  assert.ok(!JSON.stringify(first).includes(args.message));assert.match(playerResultText(first),/已收到本人原文/);
  const list=/** @type {any} */(await f.application.call('inspect_operations',{intent:'list',roleRef},request('list')));
  assert.deepEqual(list.data.operations,[]);
});

test('消息写入、可见回显和未决状态不混淆，失败与未决回执均按原请求保留',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let calls=0;
  for(const reason of /** @type {const} */(['rateLimited','signedHistory','secureChatRequired','echoUnavailable','echoUnconfirmed','writeUnconfirmed'])){
    Object.assign(f.bots[0],{chatControl:{send:async()=>{calls++;return chatResult(reason,true);}}});
    const send=()=>f.application.call('send_chat',args,request('message-'+reason));
    const prior=calls,result=/** @type {any} */(await send());
    assert.deepEqual(await send(),result);assert.equal(calls,prior+1);
    if(reason==='echoUnconfirmed'||reason==='writeUnconfirmed'){
      assert.equal(result.outcome,'unknown');assert.equal(result.error.code,'EFFECT_UNCONFIRMED');
      assert.equal(result.error.retry,'inspect_first');assert.equal(result.data.echo,'unconfirmed');
      assert.equal(result.data.sentToServer,reason==='echoUnconfirmed'?true:null);
    }else{
      assert.equal(result.outcome,'unmet');assert.equal(result.data.sentToServer,false);assert.equal(result.data.echo,'not_sent');
    }
  }
  Object.assign(f.bots[0],{chatControl:{send:async()=>chatResult(null,false)}});
  await assert.rejects(f.application.call('send_chat',args,request('wrong')),{code:'invalidResult'});
  const plain=await f.application.call('send_chat',{intent:'send',message:'test'},request('plain'));
  assert.deepEqual(plain,{kind:'result',...chatResult(null)});
  await assert.rejects(f.application.call('send_chat',{...args,timeoutMs:1001},request('long')),{code:'invalidParameters'});
});

test('聊天回执保留按完成顺序计算，等待中的原请求既不被挤掉也不挤掉已完成回执',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const cache=createDirectRequests();t.after(cache.dispose);
  const controller=new AbortController();
  let writes=0,finish=()=>{};
  const echo=new Promise(/** @param {(value?:void)=>void} resolve */ resolve=>{finish=resolve;});
  /** @param {string} key */
  function submit(key){
    return cache.submit(key,f.bots[0],{message:key},controller.signal,async()=>{
      writes++;
      if(key==='delayed')await echo;
      return /** @type {import('../src/contracts/player-application.js').PlayerResult} */({kind:'result',...chatResult(null)});
    });
  }
  const slow=submit('delayed');
  for(let i=0;i<4096;i++)await submit('fast-'+i);
  assert.ok(cache.has('fast-0'));assert.equal(submit('delayed'),slow);
  finish();await slow;await submit('new');
  assert.ok(!cache.has('fast-0'));assert.ok(!cache.has('fast-1'));assert.ok(cache.has('fast-2'));
  assert.equal(submit('delayed'),slow);assert.equal(writes,4098);
});

test('结果未知的聊天不随完成记录轮换失去原键，达到本角色未决上限也不拦住其他角色',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const cache=createDirectRequests();t.after(cache.dispose);
  let writes=0;
  const signal=new AbortController().signal;
  const send=(/** @type {string} */ key,index=0,known=false)=>cache.submit(key,f.bots[index],{message:key},signal,async()=>{
    writes++;
    return /** @type {import('../src/contracts/player-application.js').PlayerResult} */(
      {kind:'result',...chatResult(known?null:'echoUnconfirmed',true)});
  });
  assert.ok(f.bots[1]);
  const first=send('unknown');await first;
  for(let i=0;i<4096;i++)await send('known-'+i,0,true);
  assert.equal(send('unknown'),first);
  for(let i=1;i<4096;i++)await send('unknown-'+i);
  assert.equal(send('full'),'full');
  const other=send('other',1,true);
  assert.ok(other instanceof Promise);await other;
  assert.equal(writes,8193);
});

test('聊天回显沿用当前请求余量，同键重放不按新的接纳期限重新发送',async t=>{
  const f=playerApplicationFixture({maxTimeoutMs:120000});t.after(f.close);
  /** @type {number[]} */const budgets=[];
  Object.assign(f.bots[0],{chatControl:{send:async(/** @type {{timeoutMs:number}} */ input)=>{
    budgets.push(input.timeoutMs);return chatResult('echoUnconfirmed',true);
  }}});
  await f.application.call('send_chat',args,request('default'));
  const input={...args,timeoutMs:30000};
  const first=await f.application.call('send_chat',input,{...request('deadline'),deadlineNanos:process.hrtime.bigint()+8000000000n});
  assert.deepEqual(await f.application.call('send_chat',input,request('deadline')),first);
  assert.equal(budgets.length,2);assert.equal(budgets[0],5000);assert.ok(budgets[1]>0&&budgets[1]<=7500);
  assert.equal(directBudget(5000,1001000000n,1000000000n),0);
  assert.equal(directBudget(1000,1100000000n,1000000000n),90);
  assert.equal(directBudget(20,1100000000n,1000000000n),20);
});

test('取消或释放应用唤醒回显等待，写出后的取消不再发一次',async()=>{
  for(const command of ['cancel','dispose','signal']){
    const f=playerApplicationFixture(),controller=new AbortController();
    let calls=0;
    Object.assign(f.bots[0],{chatControl:{send:(/** @type {object} */ _,/** @type {AbortSignal} */ signal)=>{
      calls++;
      return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(chatResult('echoUnconfirmed',true)),{once:true}));
    }}});
    try{
      const pending=f.application.call('send_chat',args,{requestKey:'pending',signal:controller.signal});
      await new Promise(resolve=>setImmediate(resolve));
      if(command==='cancel')assert.ok(f.application.cancelRequest('pending'));
      else if(command==='dispose')await f.application.dispose?.();
      else controller.abort();
      const value=/** @type {any} */(await pending);
      assert.equal(value.outcome,'unknown');assert.equal(value.data.sentToServer,true);
      assert.equal(f.application.cancelRequest('pending'),false);
      if(command!=='dispose')assert.deepEqual(await f.application.call('send_chat',args,request('pending')),value);
      assert.equal(calls,1);
    }finally{await f.close();}
  }
});
