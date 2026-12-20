import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createBotSession } from '../src/sessions/botSession.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { createMinecraftDomain } from '../src/adapters/minecraft/minecraftDomain.js';
import { createOrderedPacketSender, readOrderedWriteAttempt } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { synchronizedRegistryIds } from '../src/adapters/minecraft/configurationRegistry.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {ReturnType<typeof createMinecraftDomain>} Domain */
/** @typedef {ReturnType<typeof createProtocolLifecycle>} Lifecycle */
/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} Packet */
/** @typedef {Extract<ReturnType<Domain['chatPort']['reserve']>,{ok:true}>['delivery']} Delivery */
const username='LocalChat',uuid=offlinePlayerUuid('ActualProfile'),msg='农场已收获 🌾';
/** @param {string} value */
const text=value=>({type:'string',value});
/** @param {Record<string,unknown>} value */
const compound=value=>({type:'compound',value});

class Channel extends EventEmitter{
  failed=false;
  /** @param {Buffer} _body @param {()=>void} done */
  write(_body,done){done();if(this.failed)throw new Error('写入后丢失回执。');return true;}
}

/** @param {import('node:test').TestContext} t @param {boolean} [secure] */
async function fixture(t,secure=false){
  const clock=new FakeClock(),channel=new Channel(),signal=new AbortController().signal;
  let connected=true;
  const sender=createOrderedPacketSender({clock,socket:channel,signal,isCurrent:()=>true,
    isConnected:()=>connected,encode:body=>body,onFailure(){}});
  const out=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  const incoming=new Map(/** @type {const} */(['login','configuration','play']).map(state=>
    [state,createPacketBoundary({state,direction:'toClient',data:minecraftProtocolData})]));
  /** @type {{domain:Domain,lifecycle:Lifecycle,started?:Promise<void>}[]} */const lanes=[];
  const session=createBotSession({clock,sessionRef:'chat',connectionKey:'chat',connectTimeoutMs:300000,cleanupTimeoutMs:100,
    driver:{createConnection({context,sessionPort}){
      const scope=sessionPort.read();assert.ok(scope);
      const domain=createMinecraftDomain({context,sessionPort,sessionEpoch:scope.epoch,clock,createPlayer:createPlayerEntity});
      const lifecycle=createProtocolLifecycle({signal:context.signal,clock,isCurrent:()=>sessionPort.read()!==null,username,
        endpoint:{host:'127.0.0.1',port:25565},setCompressionThreshold:()=>true,getChunkRate:()=>1,
        clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,
          enableTextFiltering:false,enableServerListing:true},
        sendPacket:(_packet,allowed)=>assert.ok(allowed()),onError(){},
        onConfiguration:event=>{assert.ok(sessionPort.beginConfiguration(event));domain.beginConfiguration(event);},
        onPacket:(packet,stamp)=>domain.reduce(packet,stamp)});
      const lane=/** @type {typeof lanes[number]} */({domain,lifecycle});lanes.push(lane);
      return {start:()=>{lane.started=lifecycle.start();return lane.started;},
        close:deadline=>{lifecycle.close();domain.close(deadline);}};
    }}});
  t.after(async()=>{
    await session.dispose();sender.stop();await sender.settle(clock.nowMonoMs()+1000);
    out.dispose();for(const boundary of incoming.values())boundary.dispose();
    assert.equal(clock.pendingCount,0);
  });
  session.connect();const lane=lanes[0];assert.ok(lane);await lane.started;
  const {domain,lifecycle}=lane,{reserve}=domain.chatPort;
  /** @param {string} name @param {Record<string,unknown>} params @param {'login'|'configuration'|'play'} [state] */
  function receive(name,params,state='play'){
    const codec=incoming.get(state);assert.ok(codec);
    return lifecycle.receive(/** @type {Packet} */(codec.decode(codec.encode({name,params}))));
  }
  /** @param {boolean} enforce */
  async function configure(enforce){
    const decoration=compound({translation_key:text('chat.type.text'),
      parameters:{type:'list',value:{type:'string',value:['sender','content']}}});
    for(const id of synchronizedRegistryIds){
      const entries=id==='minecraft:chat_type'?['minecraft:chat','craftbody:other'].map(key=>({key,
        value:compound({chat:decoration,narration:decoration})})):id==='minecraft:dimension_type'?
        [{key:'minecraft:overworld',value:compound({min_y:{type:'int',value:-64},height:{type:'int',value:384},
          logical_height:{type:'int',value:384}})}]:[{key:'minecraft:entry',value:compound({})}];
      await receive('registry_data',{id,entries},'configuration');
    }
    await receive('finish_configuration',{},'configuration');
    assert.deepEqual(reserve(msg,true),{ok:false,reason:'chatUnavailable'});
    await receive('login',{entityId:7,isHardcore:false,worldNames:['minecraft:overworld'],maxPlayers:20,viewDistance:8,
      simulationDistance:8,reducedDebugInfo:false,enableRespawnScreen:true,doLimitedCrafting:false,enforcesSecureChat:enforce,
      worldState:{dimension:0,name:'minecraft:overworld',hashedSeed:0n,gamemode:'survival',previousGamemode:-1,
        isDebug:false,isFlat:false,death:undefined,portalCooldown:0}});
  }
  assert.deepEqual(reserve(msg,true),{ok:false,reason:'chatUnavailable'});
  await receive('success',{username,uuid,properties:[],strictErrorHandling:false},'login');
  await configure(secure);
  /** @param {string} [message] @param {Record<string,unknown>} [fields] */
  function echo(message=msg,fields={}){
    return receive('player_chat',{senderUuid:uuid,index:0,signature:undefined,plainMessage:message,
      timestamp:1700000000100n,salt:0n,previousMessages:[],unsignedChatContent:undefined,filterType:0,
      filterTypeMask:undefined,type:{chatType:0},networkName:text(username),networkTargetName:undefined,...fields});
  }
  /** @param {string} [message] @param {boolean} [confirm] */
  function claim(message=msg,confirm=true){
    const result=reserve(message,confirm);assert.ok(result.ok,JSON.stringify(result));
    assert.equal(result.delivery.valid(),true);return result.delivery;
  }
  /** @param {Delivery} d @param {string} [message] @param {'before'|'after'|'ok'} [mode] */
  function send(d,message=msg,mode='ok'){
    const body=out.encode({name:'chat_message',params:{message,timestamp:1700000000000n,salt:1234n,
      signature:undefined,offset:0,acknowledged:Buffer.alloc(3)}});
    return sender.enqueue(body,{deadlineMonoMs:clock.nowMonoMs()+1000,signal,commit:write=>{
      assert.equal(d.valid(),true);
      channel.failed=mode==='after';connected=mode!=='before';
      let receipt;
      try{receipt=write();}
      catch(error){
        assert.equal(readOrderedWriteAttempt(error),mode==='after');
        assert.equal(d.written(error),false);
        throw error;
      }finally{connected=true;}
      assert.equal(d.written(receipt),true);return receipt;
    }});
  }
  return {clock,claim,send,reserve,receive,configure,echo,session,domain};
}

/** @param {Delivery} delivery */
async function pending(delivery){
  const result=await Promise.race([delivery.result,Promise.resolve('waiting')]);
  assert.equal(result,'waiting');
}

test('公共聊天只有实际写出后、收到本人可见原文才确认，不采用客户端时间戳或离线推导身份',async t=>{
  const f=await fixture(t),d=f.claim();
  assert.deepEqual(f.reserve('另一条',false),{ok:false,reason:'chatBusy'});
  await f.echo();await pending(d);
  await f.send(d);assert.equal(d.valid(),false);
  await f.receive('system_chat',{content:text(msg),isActionBar:false});
  await f.receive('profileless_chat',{type:{chatType:0},name:text(username),message:text(msg),target:undefined});
  for(const patch of [{senderUuid:offlinePlayerUuid(username)},{filterType:1},{filterType:2,filterTypeMask:[5n]},
    {unsignedChatContent:text('改写')},{type:{chatType:1}},{unsignedChatContent:compound({text:text(msg),obfuscated:{type:'byte',value:1}})}]){
    await f.echo(msg,patch);await pending(d);
  }
  await f.echo('其他正文',{unsignedChatContent:text(msg)});await pending(d);
  await f.echo();assert.equal(await d.result,true);
  assert.equal(JSON.stringify(f.domain.readMessages({})).includes(uuid),false);
});

test('未等待回显、等待中取消和可能写出时均保留同文待收位置，不占用其他文本的确认',async t=>{
  const f=await fixture(t);
  const a=f.claim(msg,false);await f.send(a);assert.equal(await a.result,false);
  const b=f.claim();await f.send(b);b.cancel();assert.equal(await b.result,false);
  const c=f.claim();assert.equal(c.written(new Error('未知')),false);assert.equal(await c.result,false);
  const other=f.claim('不同');await f.send(other,'不同');await f.echo('不同');assert.equal(await other.result,true);
  const d=f.claim();await f.send(d);
  for(let i=0;i<3;i++){await f.echo();await pending(d);}
  await f.echo();assert.equal(await d.result,true);
});

test('限频只在实际尝试或结果不明时扣除，单调时钟每 50 毫秒回落一点',async t=>{
  const f=await fixture(t);
  const rejected=f.claim();await assert.rejects(f.send(rejected,msg,'before'));assert.equal(await rejected.result,false);
  for(let i=0;i<12;i++)f.claim().cancel();
  const lost=f.claim();assert.equal(lost.written({status:'accepted',backpressured:false}),false);
  f.clock.advanceTo(17);
  for(let i=0;i<9;i++){const d=f.claim(msg,false);await f.send(d);}
  assert.deepEqual(f.reserve(msg,true),{ok:false,reason:'rateLimited'});
  for(const ms of [49,50,99,950,999]){f.clock.advanceTo(ms);assert.deepEqual(f.reserve(msg,true),{ok:false,reason:'rateLimited'});}
  f.clock.advanceTo(1000);const a=f.claim();await f.send(a);
  assert.deepEqual(f.reserve(msg,true),{ok:false,reason:'chatBusy'});
  a.cancel();assert.deepEqual(f.reserve(msg,true),{ok:false,reason:'rateLimited'});
  f.clock.advanceTo(2000);f.claim().cancel();
});

test('收到签名消息、签名引用或撤回包后阻止未签名路径，配置切换不重置签名历史',async t=>{
  const secure=await fixture(t,true);
  assert.deepEqual(secure.reserve(msg,false),{ok:false,reason:'secureChatRequired'});
  for(const kind of ['signed','references','hide']){
    const f=await fixture(t),d=f.claim();
    if(kind==='signed'){await f.send(d);await f.echo(msg,{signature:Buffer.alloc(256,4)});}
    else if(kind==='references')await f.echo(msg,{previousMessages:[{id:1,signature:undefined}]});
    else await f.receive('hide_message',{id:0,signature:Buffer.alloc(256,9)});
    assert.equal(await d.result,false);assert.equal(d.valid(),false);
    assert.deepEqual(f.reserve(msg,false),{ok:false,reason:'signedHistory'});
    await f.receive('start_configuration',{});await f.configure(false);
    assert.deepEqual(f.reserve(msg,true),{ok:false,reason:'signedHistory'});
  }
});

test('换配置和连接终止都收敛当前等待，旧回包不确认新配置的同文请求',async t=>{
  const f=await fixture(t),old=f.claim();
  await f.send(old);await f.receive('start_configuration',{});
  assert.equal(await old.result,false);assert.equal(old.valid(),false);
  await f.configure(true);
  assert.deepEqual(f.reserve(msg,true),{ok:false,reason:'secureChatRequired'});
  await f.receive('start_configuration',{});await f.configure(false);
  const next=f.claim();await f.send(next);
  await f.echo();await pending(next);await f.echo();assert.equal(await next.result,true);
  const final=f.claim();await f.send(final);await f.session.dispose();
  assert.equal(await final.result,false);assert.equal(final.valid(),false);
  assert.deepEqual(f.reserve(msg,false),{ok:false,reason:'chatUnavailable'});
});

test('未决回显达到容量后保留旧指纹，迟到回包释放位置后仍按同文顺序确认',async t=>{
  const f=await fixture(t);
  for(let i=0;i<64;i++){
    f.clock.advanceTo(1000*i);
    const d=f.claim(i===0?msg:'消息'+i,false);await f.send(d,i===0?msg:'消息'+i);
  }
  assert.deepEqual(f.reserve(msg,true),{ok:false,reason:'echoUnavailable'});
  await f.echo('消息1');
  const next=f.claim();await f.send(next);
  await f.echo();await pending(next);
  await f.echo();assert.equal(await next.result,true);
});

test('实际尝试写入后出错不计为已写出，过长正文和命令不能取得聊天资格',async t=>{
  const f=await fixture(t);
  for(const value of ['',' /help','a\nb','a\u00a7b','\ud800','🌾'.repeat(129)])
    assert.deepEqual(f.reserve(value,false),{ok:false,reason:'chatUnavailable'});
  f.claim('🌾'.repeat(128)).cancel();
  const d=f.claim();await assert.rejects(f.send(d,msg,'after'));
  assert.equal(await d.result,false);
  await f.echo();assert.equal(await d.result,false);
});
