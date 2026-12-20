import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createDropStatistics } from '../src/adapters/minecraft/dropStatistics.js';
import { createOrderedPacketSender, readOrderedWriteAttempt } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} Packet */
/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').PacketStamp} Stamp */
/** @typedef {ReturnType<typeof createDropStatistics>} Tracker */
/** @typedef {NonNullable<ReturnType<Tracker['reserve']>>} Claim */
const bread='minecraft:bread',stone='minecraft:stone';
/** @param {number} value @param {number} [statisticId] @param {number} [categoryId] */
const row=(value,statisticId=855,categoryId=5)=>({categoryId,statisticId,value});
/** @param {number} value */
const events=value=>row(value,22,8);

class Socket extends EventEmitter{
  fail=false;
  /** @type {Buffer[]} */writes=[];
  /** @param {Buffer} frame @param {()=>void} done */
  write(frame,done){
    this.writes.push(frame);done();
    if(this.fail)throw new Error('写入后失去确认。');
    return true;
  }
}

/** @param {import('node:test').TestContext} t */
async function fixture(t){
  const clock=new FakeClock(),signal=new AbortController().signal;
  let sequence=0,current=true,connected=true;
  const tracker=createDropStatistics({isCurrent:()=>current,receiveSequence:()=>sequence});
  const socket=new Socket();
  const sender=createOrderedPacketSender({clock,signal,socket,isCurrent:()=>true,isConnected:()=>connected,
    encode:body=>body,onFailure(){}});
  const incoming=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData});
  const outgoing=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  const username='DropTest';
  /** @type {(packet:Packet,stamp:Stamp)=>boolean} */let reduce=tracker.receive;
  let accepted=false,acceptedError=false;
  const lifecycle=createProtocolLifecycle({clock,signal,isCurrent:()=>true,username,
    endpoint:{host:'127.0.0.1',port:25565},
    clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,
      enableTextFiltering:false,enableServerListing:true},
    sendPacket:(_packet,guard)=>{assert.ok(guard());},setCompressionThreshold:()=>true,onError(){},getChunkRate:()=>1,
    onConfiguration:event=>tracker.beginConfiguration(event.configurationEpoch),
    onPacket(packet,stamp){sequence++;if(packet.data.name==='statistics')accepted=reduce(packet,stamp);}
  });
  t.after(async()=>{
    tracker.dispose();lifecycle.close();sender.stop();await sender.settle(2000);
    incoming.dispose();outgoing.dispose();assert.equal(clock.pendingCount,0);
  });
  const finish=()=>lifecycle.receive({state:'configuration',direction:'toClient',data:{name:'finish_configuration',params:{}}});
  assert.equal(tracker.reserve(bread),null);
  await lifecycle.start();
  await lifecycle.receive({state:'login',direction:'toClient',data:{name:'success',params:{username,
    uuid:offlinePlayerUuid(username),properties:[]}}});
  await finish();
  /** @param {string} [item] */
  function claim(item=bread){
    const request=tracker.reserve(item);assert.ok(request);return request;
  }
  /** @param {Claim} request @param {'before'|'after'|'stale'|'ok'} [mode] */
  function send(request,mode='ok'){
    const body=outgoing.encode({name:'client_command',params:{actionId:'request_stats'}});
    return sender.enqueue(body,{deadlineMonoMs:1000,signal,commit:write=>{
      socket.fail=mode==='after';connected=mode!=='before';
      let receipt;
      try{receipt=write();}
      catch(error){
        assert.equal(readOrderedWriteAttempt(error),mode==='after');
        Object.freeze(error);
        acceptedError=request.written(error);request.cancel();throw error;
      }finally{connected=true;}
      assert.equal(request.written(receipt),mode!=='stale');
      return receipt;
    }});
  }
  /** @param {unknown[]} entries @param {boolean} [raw] */
  async function reply(entries,raw=false){
    const data={name:'statistics',params:{entries}};
    const packet=raw?{state:'play',direction:'toClient',data}:incoming.decode(incoming.encode(data));
    await lifecycle.receive(/** @type {Packet} */(packet));
    return accepted;
  }
  return {tracker,claim,send,reply,socket,acceptedError:()=>acceptedError,
    inspect:()=>socket.writes.map(frame=>outgoing.decode(frame).data),
    use:/** @param {typeof reduce} fn */fn=>{reduce=fn;},
    disconnect:()=>{current=false;},
    reconfigure:async()=>{
      await lifecycle.receive({state:'play',direction:'toClient',data:{name:'start_configuration',params:{}}});
      await finish();
    }};
}

test('协议 767 仅用本人绝对丢弃计数，缺键保留旧值，换物品沿用先前一并收到的统计',async t=>{
  const f=await fixture(t);
  for(const item of ['minecraft:air','bread','other:bread','minecraft:not_an_item'])assert.equal(f.tracker.reserve(item),null);
  const a=f.claim();assert.equal(f.tracker.reserve(stone),null);
  await f.send(a);assert.equal(f.tracker.reserve(stone),null);
  assert.equal(f.inspect()[0].name,'client_command');assert.equal(f.inspect()[0].params.actionId,'request_stats');
  assert.ok(await f.reply([row(4),row(9,1),events(11),row(99,855,4),row(23,23,8)]));
  assert.deepEqual(await a.result,{dropped:4,events:11,sequence:3});
  const b=f.claim(stone);a.cancel();await f.send(b);
  assert.ok(await f.reply([row(7),events(12)]));
  assert.deepEqual(await b.result,{dropped:9,events:12,sequence:4});
  const c=f.claim();await f.send(c);assert.ok(await f.reply([]));
  assert.deepEqual(await c.result,{dropped:7,events:12,sequence:5});
  const d=f.claim();await f.send(d);assert.ok(await f.reply([row(8)]));
  assert.deepEqual(await d.result,{dropped:8,events:12,sequence:6});
});

test('首回包确实为空时可以从零开始，只有明确未写出的请求可重新预约',async t=>{
  const f=await fixture(t),a=f.claim();
  a.cancel();assert.equal(await a.result,null);
  const b=f.claim();await assert.rejects(f.send(b,'before'));
  assert.equal(f.acceptedError(),false);
  assert.equal(await b.result,null);assert.equal(f.socket.writes.length,0);
  const c=f.claim();await f.send(c);assert.ok(await f.reply([]));
  assert.deepEqual(await c.result,{dropped:0,events:0,sequence:3});
  const d=f.claim();await f.send(d);assert.ok(await f.reply([row(1),events(1)]));
  assert.deepEqual(await d.result,{dropped:1,events:1,sequence:4});
});

test('已尝试写入、来源不明、首份丢失或提前响应时，迟到增量不能当成首次全量',async t=>{
  for(const phase of ['after','unknown','forged','cancelled','early','closed','lost']){
    const f=await fixture(t),a=f.claim();
    if(phase==='after'){await assert.rejects(f.send(a,'after'));assert.equal(f.acceptedError(),false);}
    else if(phase==='early')assert.equal(await f.reply([row(99)]),false);
    else if(phase==='unknown'||phase==='forged'){
      assert.equal(a.written(phase==='unknown'?new Error('写入结果未知'):Object.freeze({status:'accepted',backpressured:false})),false);
      a.cancel();
    }else{
      await f.send(a);
      if(phase==='closed')f.tracker.dispose();
      else if(phase==='lost'){f.disconnect();assert.equal(await f.reply([]),false);}
      else a.cancel();
    }
    assert.equal(await a.result,null,phase);
    assert.equal(f.tracker.reserve(stone),null,phase);
    assert.equal(await f.reply([]),false,phase);
  }
});

test('重复、跨请求、跨连接与复制的收据不能再用，过期配置不能转交统计',async t=>{
  const f=await fixture(t),first=f.claim(),receipt=await f.send(first);
  const other=await fixture(t),parallel=other.claim();
  assert.equal(parallel.written(receipt.commitResult),false);
  assert.equal(await parallel.result,null);
  const stale=await fixture(t),old=stale.claim();
  assert.equal(old.written(receipt),false);assert.equal(await old.result,null);
  const copy=await fixture(t),copied=copy.claim();
  assert.equal(copied.written({.../** @type {object} */(receipt.commitResult)}),false);
  assert.equal(await copied.result,null);
  const second=await fixture(t),pending=second.claim();
  await second.send(pending);
  f.use((packet,stamp)=>{
    const ok=f.tracker.receive(packet,stamp);
    assert.equal(second.tracker.receive(packet,stamp),false);
    assert.equal(f.tracker.receive(packet,stamp),false);
    return ok;
  });
  assert.ok(await f.reply([row(3)]));
  assert.deepEqual(await first.result,{dropped:3,events:0,sequence:3});assert.equal(await pending.result,null);
  assert.equal(f.tracker.reserve(bread),null);
  const next=await fixture(t),a=next.claim();
  await next.reconfigure();assert.equal(await a.result,null);
  const b=next.claim();await next.send(b);await next.reconfigure();
  assert.equal(await b.result,null);assert.equal(next.tracker.reserve(bread),null);
  const done=await fixture(t),d=done.claim();
  await done.send(d);await done.reply([events(2)]);await done.reconfigure();
  assert.equal(done.tracker.reserve(bread),null);
});

test('真实活动戳只能认证原包，空闲统计和非当前线序拒绝归因',async t=>{
  for(const changed of ['packet','stamp','idle','sequence']){
    const f=await fixture(t);
    const a=changed==='idle'?null:f.claim();if(a)await f.send(a);
    const tracker=changed==='sequence'?createDropStatistics({isCurrent:()=>true,receiveSequence:()=>1}):f.tracker;
    if(changed==='sequence')tracker.beginConfiguration(1);
    const b=changed==='sequence'?tracker.reserve(bread):null;if(b)await f.send(b);
    f.use((packet,stamp)=>tracker.receive(changed==='packet'?{...packet}:packet,changed==='stamp'?{...stamp}:stamp));
    assert.equal(await f.reply([]),false,changed);
    assert.equal(tracker.reserve(bread),null);
    if(b)assert.equal(await b.result,null);
    if(a){a.cancel();assert.equal(await a.result,null);}
    tracker.dispose();
  }
});

test('预约至写出之间接收线序回退不能把另一连接的统计作为基线',async t=>{
  const f=await fixture(t);
  let sequence=41;
  const other=createDropStatistics({isCurrent:()=>true,receiveSequence:()=>sequence});
  other.beginConfiguration(1);
  const request=other.reserve(stone);assert.ok(request);
  sequence=1;
  await f.send(request,'stale');
  assert.equal(await request.result,null);
  assert.equal(other.reserve(bread),null);
});

test('统计按注册键严格核对，拒绝重复、回退、溢出、非法条目和读取访问器',async t=>{
  let called=false;
  const getter={...row(5),get value(){called=true;return 5;}};
  for(const entries of [[row(3),row(3)],[events(4),events(5)],[row(1)],[events(2)],[row(-1)],[row(2147483648)],
    [row(1,1333)],[row(2,75,8)],[row(1,1,9)],[{...row(1),extra:0}],[getter],Array(1),Array(9000)]){
    const f=await fixture(t),a=f.claim();await f.send(a);assert.ok(await f.reply([row(2),events(3)]));
    const b=f.claim();await f.send(b);assert.equal(await f.reply(entries,true),false);
    assert.equal(await b.result,null);assert.equal(f.tracker.reserve(bread),null);
  }
  assert.equal(called,false);
  const f=await fixture(t),a=f.claim();await f.send(a);assert.ok(await f.reply([row(2147483647),events(2147483647)]));
  assert.deepEqual(await a.result,{dropped:2147483647,events:2147483647,sequence:3});
});
