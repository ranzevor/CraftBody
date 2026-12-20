import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { aimAtBlock, traceBlockView } from '../src/world/blockInteractionRay.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftEntityMath as trig,minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { createWindowSession } from '../src/bootstrap/windowSession.js';
import { createBlockInteractionTransport } from '../src/bootstrap/blockInteractionTransport.js';
import { createInventoryActionTransport } from '../src/bootstrap/inventoryActionTransport.js';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { createPlayerApplication } from '../src/application/playerTools.js';

/** @typedef {import('../src/contracts/kernel.js').Position} Position */
/** @param {string} name */
function state(name){const rule=minecraftBlockRules.stateByName?.(name);assert.ok(rule);return {stateId:rule.stateId,rule};}
const air=state('air');
/** @param {Position} p */const key=p=>[p.x,p.y,p.z].join(',');
/** @param {Map<string,ReturnType<typeof state>|null>} data */
const reader=data=>/** @param {Position} p */p=>data.has(key(p))?data.get(key(p))??null:air;
const target={x:0,y:0,z:2},eye={x:0.5,y:1.62,z:-0.5};

test('箱子六个轮廓面、负坐标、箱内起点和最近表面的可达距离',()=>{
  const location={x:-2,y:0,z:-3},middle={x:-1.5,y:0.45,z:-2.5};
  const read=reader(new Map([[key(location),state('trapped_chest')]]));
  for(const [axis,offset,face] of /** @type {const} */([['x',-2,'west'],['x',2,'east'],['y',-2,'down'],['y',2,'up'],['z',-2,'north'],['z',2,'south']])){
    const aim=aimAtBlock(location,{...middle,[axis]:middle[axis]+offset},4.5,read,trig);
    assert.equal(aim.hit?.face,face);assert.deepEqual(aim.hit?.position,location);assert.equal(aim.hit?.inside,false);
  }
  assert.equal(traceBlockView(middle,0,0,4.5,read,trig).hit?.inside,true);
  const nearFace=aimAtBlock(location,{...middle,z:-7.39},4.5,read,trig);assert.equal(nearFace.hit?.face,'north');
  let reads=0;const far=aimAtBlock(location,{x:90,y:0,z:20},4.5,()=>{reads++;return air;},trig);
  assert.equal(far.reason,'outOfReach');assert.equal(reads,0);
});

test('无碰撞火把挡住穿过其轮廓的射线，旁边和液体可通过，未知轮廓及卸载格阻断',()=>{
  const above={x:0.5,y:0.4,z:-1},cell={x:0,y:0,z:0};
  const map=new Map([[key(target),state('chest')],[key(cell),state('torch')]]),read=reader(map);
  assert.equal(traceBlockView(above,0,0,4.5,read,trig).hit?.block,'minecraft:torch');
  assert.equal(traceBlockView({...above,x:0.1},0,0,4.5,read,trig).hit?.block,'minecraft:chest');
  map.set(key(cell),state('water'));assert.equal(traceBlockView(above,0,0,4.5,read,trig).hit?.block,'minecraft:chest');
  map.set(key(cell),state('short_grass'));assert.equal(traceBlockView(above,0,0,4.5,read,trig).reason,'unsupportedOutline');
  assert.equal(traceBlockView(above,0,0,4.5,p=>key(p)===key(cell)?null:read(p),trig).reason,'unavailableBlock');
  map.set(key(cell),state('glass'));assert.equal(traceBlockView(above,0,0,4.5,read,trig).hit?.block,'minecraft:glass');
});

test('60种原版半砖的上下、双层和含水状态按实际占据的半格选取', () => {
  const registry = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:block');
  assert.ok(registry);
  const slabNames = new Set(registry.filter(name => name.endsWith('_slab')));
  assert.equal(slabNames.size, 60);
  const states = new Set();
  const wall = {x: 0, y: 0, z: 0}, chest = state('chest');
  for (let id = 0; id < minecraftBlockRules.stateCount; id++) {
    const rule = minecraftBlockRules.stateById(id);
    if (!slabNames.has(rule.name)) continue;
    const {type, waterlogged} = rule.properties;
    assert.ok(['bottom', 'top', 'double'].includes(type));
    assert.ok(['true', 'false'].includes(waterlogged));
    const label = rule.name + '/' + type + '/' + waterlogged;
    states.add(label);
    const read = reader(new Map([[key(wall), {stateId: id, rule}], [key(target), chest]]));
    for (const y of [0.25, 0.75]) {
      const ray = traceBlockView({x: 0.5, y, z: -1}, 0, 0, 4.5, read, trig);
      const occupied = type === 'double' || type === (y < 0.5 ? 'bottom' : 'top');
      assert.equal(ray.hit?.stateId, occupied ? id : chest.stateId, label + ' y=' + y);
      assert.equal(ray.hit?.face, 'north');
    }
    const above = traceBlockView({x: 0.5, y: 2, z: 0.5}, 0, 90, 3, read, trig).hit;
    const below = traceBlockView({x: 0.5, y: -1, z: 0.5}, 0, -90, 3, read, trig).hit;
    assert.ok(above && below, label);
    assert.deepEqual([above.face, below.face], ['up', 'down']);
    assert.ok(Math.abs(above.point.y - (type === 'bottom' ? 0.5 : 1)) < 1e-7, label);
    assert.ok(Math.abs(below.point.y - (type === 'top' ? 0.5 : 0)) < 1e-7, label);
  }
  assert.equal(states.size, slabNames.size * 3 * 2);
});

test('工作台的完整轮廓覆盖顶部、侧边并遮住后方方块',()=>{
  const read=reader(new Map([[key(target),state('crafting_table')],[key({...target,z:3}),state('chest')]]));
  const front=traceBlockView({x:.5,y:.98,z:-.5},0,0,4.5,read,trig).hit;
  assert.ok(front);assert.equal(front.block,'minecraft:crafting_table');assert.equal(front.face,'north');assert.equal(front.point.z,2);
  const top=traceBlockView({x:.5,y:3,z:2.5},0,90,4.5,read,trig).hit;
  assert.ok(top);assert.equal(top.face,'up');assert.ok(Math.abs(top.point.y-1)<1e-7);
  const behind={...target,z:3};
  assert.equal(aimAtBlock(behind,{...eye,y:.5},4.5,read,trig).reason,'occluded');
  assert.equal(aimAtBlock(behind,eye,4.5,read,trig).hit?.block,'minecraft:chest');
});

class Socket extends EventEmitter {
  /** @type {Buffer[]} */writes=[];
  /** @param {Buffer} body @param {(error?:Error|null)=>void} done */
  write(body,done){this.writes.push(Buffer.from(body));done();return true;}
}

function fixture(sessionRef='one',mode=0,block='trapped_chest'){
  const clock=new FakeClock(),controller=new AbortController(),socket=new Socket();
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */(
    {sessionRef,epoch:1,dimensionEpoch:1,executionGeneration:1,operationRef:'open',clock,signal:controller.signal,deadlineMonoMs:2000,authorizationScope:{permissions:['interact','window','view']}}));
  const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */(/** @type {unknown} */({state:'granted',expiresAtMonoMs:2000}));
  const map=new Map([[key(target),state(block)]]),read=reader(map);
  /** @type {boolean[]} */const registered=[];
  /** @type {{effect:object,ref:string,revision:number}[]} */const confirmed=[];
  /** @type {{scope:any,generation:number,lastSequence:number,window:any}} */let win={scope:{},generation:0,lastSequence:10,window:null};
  let yaw=0,pitch=0,valid=true,uncertain=false,covered=true,handUsable=true,entitySequence=0;
  const binding={sessionRef,epoch:1,dimensionEpoch:1,configurationEpoch:1,worldRevision:1};
  const entities=createEntityClientStore({binding,types:minecraftEntityTypes,clock,isCurrent:()=>true,validateRead:ctx=>ctx===context,
    localEntityId:7,math:trig,shulkerSupplier:minecraftShulkerSupplier});
  /** @type {Map<string,number|null>} */const modes=new Map();
  /** @param {number} x @param {number} z @param {number|null} [gameMode] @param {string} [type] */
  function spawn(x,z,gameMode=0,type='player'){
    const entry=Array.from({length:130},(_,id)=>minecraftEntityTypes.typeById(id)).find(row=>row.name==='minecraft:'+type);assert.ok(entry);
    const uuid='01234567-89ab-4cde-8123-456789abcdef';modes.set(uuid,gameMode);
    entities.apply({kind:'spawn',sequence:++entitySequence,entityId:12,uuid,typeId:entry.typeId,position:{x,y:0,z},rotation:{yaw:0,pitch:0,headYaw:0},
      velocity:{x:0,y:0,z:0},spawnData:0,experience:null});
  }
  let didEncode=()=>{};const encoded=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{didEncode=resolve;});
  const domain=/** @type {import('../src/bootstrap/blockInteractionTransport.js').Domain} */(/** @type {unknown} */({
    entityPort:{readSnapshot:()=>covered?entities.readSnapshot(context):{value:null},readClientSnapshot:()=>entities.clientPort?.readSnapshot(context),
      readPlayerMode:/** @param {string} id */id=>modes.get(id)??null},
    playerPort:{snapshot:()=>({abilities:{gamemode:mode},identity:{entityId:7},body:{eyePosition:eye},attributes:{attributes:[{key:'player.block_interaction_range',value:4.5}]},
      coverage:{player:true},position:{replyCompleted:true,position:{yaw,pitch}}})},inventoryPort:{window:()=>win},
    worldPort:{readBorder:()=>({value:{bounds:{minX:-128,maxX:128,minZ:-128,maxZ:128}}}),readBlock:/** @param {Position} p */p=>({value:read(p)})}}));
  const wire=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  const sender=createOrderedPacketSender({socket,clock,signal:controller.signal,isCurrent:()=>true,isConnected:()=>true,encode:body=>Promise.resolve(body),onFailure:()=>{}});
  /** @type {import('../src/bootstrap/blockInteractionTransport.js').Game} */let game;
  /** @type {(()=>import('../src/adapters/minecraft/orderedPacketSender.js').WriteAcceptance)|null} */let writeNow=null;
  let inWriter=false,onWriteView=()=>{};
  const closings=/** @type {string[]} */([]);
  let failedClose=false,isolated=0;
  const windows=createWindowSession({getDomain:()=>domain,clock,rules:minecraftBlockRules,trig,
    close:async ref=>{closings.push(ref);if(!failedClose)win={...win,generation:win.generation+1,window:null};},
    isolate:()=>{isolated++;}});
  const blocks=createBlockInteractionTransport({getDomain:()=>domain,getGame:()=>game,canOpenWindow:windows.canOpen,expectWindow:windows.expect,captureWindow:windows.capture,
    viewReady:(y,p)=>{if(inWriter)onWriteView();return !uncertain&&y===yaw&&p===pitch;},canUseHand:()=>handUsable,trig,
    validate:(ctx,l)=>valid&&ctx===context&&l===lease&&!ctx.signal.aborted,register:(_i,_c,unconfirmed)=>{registered.push(unconfirmed);return Object.freeze({});},
    confirm:(effect,ref,revision)=>{confirmed.push({effect,ref,revision});return true;}});
  const actions=createInventoryActionTransport({clock,sessionRef,validateContext:ctx=>ctx===context?{valid:true}:{valid:false,reason:'stale'},
    validateLease:l=>l===lease?{valid:true}:{valid:false,reason:'lease'},getGamePort:()=>game,
    blockInteraction:{...blocks,write(intent,writer){inWriter=true;try{return blocks.write(intent,writer);}finally{inWriter=false;}}},
    onSubmitted:()=>({}),onUncertain:()=>({})});
  const guard=actions.createGameGuard(()=>{assert.ok(writeNow);return writeNow();});
  game=/** @type {typeof game} */({issuerPort:guard.issuerPort,transactionPort:guard.transactionPort,
    send:async(intent,ctx,l)=>{
      const body=wire.encode(actions.encodeEffect(intent,ctx));didEncode();
      return sender.enqueue(body,{signal:ctx.signal,deadlineMonoMs:ctx.deadlineMonoMs,commit:write=>{
        writeNow=write;
        try{const receipt=guard.sendPort.commit(intent,ctx,l);if(receipt.status!=='accepted')throw Error('拒绝写入');return receipt;}
        finally{writeNow=null;}
      }});
    }});
  /** @param {string} [expectedBlock] */
  const open=expectedBlock=>blocks.interact(target,context,lease,async(y,p)=>{yaw=y;pitch=p;return true;},expectedBlock);
  const menu=(layout='minecraft:generic_9x3')=>{win={...win,generation:win.generation+1,lastSequence:win.lastSequence+1,window:{windowRef:'owned-window',layout:{type:layout}}};blocks.observeWindow(domain);};
  return {open,wire,socket,map,controller,blocks,domain,menu,registered,confirmed,clock,encoded,spawn,
    windows,context,closings,failClose:()=>{failedClose=true;},isolations:()=>isolated,
    onWriteView:/** @param {()=>void} action */action=>{onWriteView=action;},
    secondaryUse:()=>{handUsable=false;},uncover:()=>{covered=false;},changeMode:/** @param {number} next */next=>{mode=next;},view:()=>({yaw,pitch}),
    stale:()=>{valid=false;},loseView:()=>{uncertain=true;},replacePlayer:()=>{win={...win,scope:{},generation:0,window:null};},
    close:async()=>{windows.reset();controller.abort();sender.stop();await sender.settle(2100);wire.dispose();entities.dispose();}};
}
const turn=()=>new Promise(resolve=>setImmediate(resolve));

/** @param {ReturnType<typeof fixture>} f @param {number} ms @param {string} [menu] */
async function heldWindow(f,ms,menu='minecraft:crafting'){
  const work=f.windows.open(f.context,ms,()=>f.open());
  await f.encoded;
  for(let i=0;i<3;i++)await turn();
  f.menu(menu);f.blocks.acknowledge(f.domain,1);
  return work;
}

for(const block of ['trapped_chest','furnace']){
  test('同代上一次开箱结果未决，下一次不能写出或借用迟到菜单 '+block,async t=>{
    const f=fixture('one',0,block);t.after(f.close);
    const first=f.domain.inventoryPort.window();
    assert.ok(first);
    f.windows.expect(f.domain,first.scope,first.generation+1,'minecraft:generic_9x3');
    const work=f.open();
    await turn();
    f.menu();
    f.blocks.acknowledge(f.domain,1);
    f.blocks.blockEvent(f.domain,target,state(block).rule.blockId,1,1);
    f.clock.advanceTo(2000);
    assert.equal((await work).outcome,'unmet');
    assert.equal(f.socket.writes.length,0);
    assert.equal(f.confirmed.length,0);
    assert.equal(f.windows.permits({...f.context,deadlineMonoMs:3000}),false);
    f.replacePlayer();
    assert.equal(f.windows.canOpen(),true);
    assert.equal(f.windows.permits({...f.context,deadlineMonoMs:3000}),true);
  });
}

for(const late of [false,true]){
  test('开窗写出后取消，未确认菜单只能查看或关闭，不能继续点击 '+(late?'迟到菜单':'迟到确认'),async t=>{
    const f=fixture();t.after(f.close);
    const work=f.windows.open(f.context,400,()=>f.open());
    await f.encoded;await turn();
    assert.equal(f.socket.writes.length,1);
    if(!late)f.menu();
    f.controller.abort();
    assert.equal((await work).outcome,'unknown');
    if(late)f.menu();
    f.blocks.acknowledge(f.domain,1);
    f.blocks.blockEvent(f.domain,target,state('trapped_chest').rule.blockId,1,1);
    const next={...f.context,signal:new AbortController().signal,operationRef:'move'};
    assert.equal(f.windows.permits(next),false);
    f.windows.invalidate('positionCorrection');
    assert.equal(f.windows.permits(next),false);
    f.menu();
    assert.equal(f.windows.permits(next),true);
    f.clock.advanceTo(500);await turn();
    assert.deepEqual(f.closings,[]);
  });
}

test('开窗交接后只按原租约计时，过期时即使定时回调迟到也不准再点击',async t=>{
  const f=fixture('one',0,'crafting_table');t.after(f.close);
  assert.equal((await heldWindow(f,120)).outcome,'achieved');
  f.clock.advanceTo(119);assert.equal(f.windows.permits(f.context),true);
  f.clock.advanceTo(120,{deferCallbacks:true});
  assert.equal(f.windows.permits(f.context),false);
  assert.deepEqual(f.closings,[]);
  f.clock.advanceTo(120);await turn();
  assert.deepEqual(f.closings,['owned-window']);
  assert.equal(f.windows.observe(),null);
  assert.equal(f.isolations(),0);
  assert.equal(f.clock.pendingCount,0);
});

for(const change of ['generation','scope','death','executionReplaced','manual']){
  test('窗口释放后原定时器不影响后继窗口 '+change,async t=>{
    const f=fixture('one',0,'crafting_table');t.after(f.close);
    assert.equal((await heldWindow(f,100)).outcome,'achieved');
    if(change==='generation'){f.clock.advanceTo(100);f.menu('minecraft:crafting');}
    if(change==='scope'){f.replacePlayer();f.menu('minecraft:crafting');}
    if(change==='manual'){
      const finish=f.windows.closing('owned-window');
      assert.equal(f.windows.permits(f.context),false);
      f.clock.advanceTo(100);f.menu('minecraft:crafting');finish();
    }
    if(change==='death'||change==='executionReplaced'){f.windows.invalidate(change);f.menu('minecraft:crafting');}
    assert.equal(f.windows.observe(),null);
    f.clock.advanceTo(200);await turn();
    assert.deepEqual(f.closings,[]);
    assert.equal(f.isolations(),0);
    assert.equal(f.clock.pendingCount,0);
  });
}

test('已交接的窗口无法收敛时隔离，不再次发送关闭',async t=>{
  const f=fixture('one',0,'crafting_table');t.after(f.close);
  f.failClose();
  assert.equal((await heldWindow(f,100)).outcome,'achieved');
  f.clock.advanceTo(100);await turn();f.clock.advanceTo(1000);
  assert.equal(f.windows.permits(f.context),false);
  assert.equal(f.isolations(),1);
  assert.deepEqual(f.closings,['owned-window']);
});

test('窗口开着时重新核对视线和模式，确认后的同格替换或整列重载锁存到关窗',async t=>{
  for(const change of ['replace','column']){
    const f=fixture('one',0,'crafting_table');t.after(f.close);
    assert.equal((await heldWindow(f,1200)).outcome,'achieved');
    f.windows.invalidate('positionCorrection');
    assert.equal(f.windows.permits(f.context),true);
    const wall=[{x:0,y:0,z:1},{x:0,y:1,z:1}];
    for(const p of wall)f.map.set(key(p),state('stone'));
    assert.equal(f.windows.permits(f.context),false);
    for(const p of wall)f.map.delete(key(p));
    f.changeMode(3);assert.equal(f.windows.permits(f.context),false);f.changeMode(0);
    f.windows.observeColumn(f.domain,0,-1);
    f.windows.observeBlocks(f.domain,[{position:target,stateId:state('crafting_table').stateId}]);
    assert.equal(f.windows.permits(f.context),true);
    if(change==='replace')f.windows.observeBlocks(f.domain,[{position:target,stateId:air.stateId},
      {position:target,stateId:state('crafting_table').stateId}]);
    else f.windows.observeColumn(f.domain,0,0);
    assert.equal(f.windows.permits(f.context),false);
    await turn();
    assert.deepEqual(f.closings,['owned-window']);
    assert.equal(f.clock.pendingCount,0);
  }
});

test('同一熔炉切换点亮状态后仍可使用，朝向改变后旧来源失效',async t=>{
  const f=fixture('one',0,'furnace');t.after(f.close);
  assert.equal((await heldWindow(f,1200,'minecraft:furnace')).outcome,'achieved');
  const original=state('furnace').rule;
  const variants=Array.from({length:16},(_,i)=>minecraftBlockRules.stateById(original.stateId-8+i))
    .filter(row=>row.name===original.name);
  const lit=variants.find(row=>row.properties.facing===original.properties.facing&&row.properties.lit==='true');
  const turned=variants.find(row=>row.properties.facing!==original.properties.facing);
  assert.ok(lit&&turned);
  f.windows.observeBlocks(f.domain,[{position:target,stateId:lit.stateId}]);
  f.map.set(key(target),{rule:lit,stateId:lit.stateId});
  assert.equal(f.windows.permits(f.context),true);
  f.windows.observeBlocks(f.domain,[{position:target,stateId:turned.stateId}]);
  assert.equal(f.windows.permits(f.context),false);
  await turn();
  assert.deepEqual(f.closings,['owned-window']);
});

test('真实编码/守卫/FIFO只写一次主手命中，ACK、原箱事件与新窗口共同确认',async t=>{
  const f=fixture();t.after(f.close);
  const work=f.open();
  for(let i=0;i<4;i++)await turn();
  assert.equal(f.socket.writes.length,1);
  const p=f.wire.decode(f.socket.writes[0]).data;assert.equal(p.name,'block_place');
  assert.equal(p.params.hand,0);assert.equal(p.params.direction,2);assert.equal(p.params.cursorZ,1/16);assert.equal(p.params.sequence,1);
  assert.equal(p.params.insideBlock,false);assert.deepEqual(p.params.location,target);
  f.menu();f.blocks.acknowledge(f.domain,2);f.blocks.blockEvent(f.domain,{...target,x:1},state('trapped_chest').rule.blockId,1,1);
  assert.equal(f.confirmed.length,0);f.blocks.acknowledge(f.domain,1);
  assert.equal(f.confirmed.length,0);f.blocks.blockEvent(f.domain,target,state('trapped_chest').rule.blockId,1,1);
  const result=await work;assert.equal(result.outcome,'achieved');assert.equal(/** @type {any} */(result.data).windowRef,'owned-window');
  assert.equal(f.registered.length,1);assert.equal(f.confirmed.length,1);
});

test('近距打开菜单先核对视线，整墙后空气、石头、箱子和工作台同样不可见',async t=>{
  for(const name of ['air','stone','chest','crafting_table','furnace']){
    const f=fixture('wall-'+name,0,name);
    t.after(f.close);
    for(const y of [0,1])f.map.set(key({x:0,y,z:1}),state('stone'));
    const result=await f.open();
    const data=/** @type {any} */(result.data);
    assert.equal(result.outcome,'unmet');assert.equal(data.reason,'occluded',name);
    assert.equal(data.block,null);assert.equal(data.hitPoint,null);assert.equal(data.face,null);
    assert.equal(data.sentToServer,false);assert.equal(f.socket.writes.length,0);
    assert.deepEqual(f.view(),{yaw:0,pitch:0});
    if(name==='stone'||name==='air'){
      f.map.delete(key({x:0,y:0,z:1}));f.map.delete(key({x:0,y:1,z:1}));
      assert.equal(/** @type {any} */((await f.open()).data).reason,'unsupportedTarget');
    }
  }
});

test('准备开箱后半砖空隙被封住，写入前复核会阻止旧命中发包', async t => {
  const f = fixture();
  t.after(f.close);
  const barrier = key({x: 0, y: 0, z: 1});
  const bottom = state('stone_slab');
  let doubled;
  for (let id = 0; id < minecraftBlockRules.stateCount; id++) {
    const rule = minecraftBlockRules.stateById(id);
    if (rule.blockId === bottom.rule.blockId && rule.properties.type === 'double' && rule.properties.waterlogged === 'false') {
      doubled = {stateId: id, rule};
      break;
    }
  }
  assert.ok(doubled);
  f.map.set(barrier, bottom);
  const work = f.open();
  await Promise.race([f.encoded, work.then(() => assert.fail('空隙可见时应进入发送队列'))]);
  f.map.set(barrier, doubled);
  const result = await work;
  assert.equal(result.outcome, 'unmet');
  assert.ok(result.data && typeof result.data === 'object' && 'sentToServer' in result.data && 'reason' in result.data);
  assert.equal(result.data.reason, 'occluded');
  assert.equal(result.data.sentToServer, false);
  assert.equal(f.socket.writes.length, 0);
  assert.equal(f.confirmed.length, 0);
});

test('四种游戏模式在合法工作台上由匹配ACK和本角色新制作菜单确认',async t=>{
  for(const mode of [0,1,2,3]){
    const f=fixture('table-'+mode,mode,'crafting_table');t.after(f.close);
    if(mode===3)f.secondaryUse();
    const work=f.open();await f.encoded;await turn();
    assert.equal(f.socket.writes.length,1);
    const {name,params}=f.wire.decode(f.socket.writes[0]).data;
    assert.equal(name,'block_place');assert.deepEqual(params.location,target);
    assert.deepEqual([params.hand,params.direction,params.cursorZ,params.sequence],[0,2,0,1]);
    f.blocks.acknowledge(f.domain,2);
    if(mode%2===0)f.menu('minecraft:crafting');else f.blocks.acknowledge(f.domain,1);
    f.blocks.blockEvent(f.domain,target,state('crafting_table').rule.blockId,1,1);
    assert.equal(f.confirmed.length,0);
    if(mode%2===0)f.blocks.acknowledge(f.domain,1);else f.menu('minecraft:crafting');
    const result=await work,data=/** @type {any} */(result.data);
    assert.equal(result.outcome,'achieved');
    assert.deepEqual([data.block,data.windowRef,data.confirmation,data.sentToServer],['minecraft:crafting_table','owned-window','ownMenuAtValidTarget',true]);
    assert.equal(f.registered.length,1);assert.equal(f.confirmed.length,1);
  }
});

test('熔炉、高炉与烟熏炉完整方块轮廓必须等到各自的服务端菜单和 ACK',async t=>{
  for(const name of ['furnace','blast_furnace','smoker']){
    const f=fixture('open-'+name,0,name);t.after(f.close);
    const block='minecraft:'+name,work=f.open(block);await f.encoded;await turn();
    const packet=f.wire.decode(f.socket.writes[0]).data;
    assert.deepEqual([packet.name,packet.params.direction,packet.params.cursorZ],['block_place',2,0]);
    f.blocks.acknowledge(f.domain,1);assert.equal(f.confirmed.length,0);f.menu(block);
    const result=await work,d=/** @type {any} */(result.data);
    assert.deepEqual([result.outcome,d.block,d.confirmation],['achieved',block,'ownMenuAtValidTarget']);
  }
  const wrong=fixture('wrong-furnace-menu',0,'furnace');t.after(wrong.close);
  const work=wrong.open();await wrong.encoded;await turn();wrong.blocks.acknowledge(wrong.domain,1);wrong.menu('minecraft:smoker');
  wrong.clock.advanceTo(2000);assert.equal((await work).outcome,'unknown');assert.equal(wrong.confirmed.length,0);
});

test('工作台父动作锁定方块名称，准备或队头出现的箱子不会打开',async t=>{
  const expected='minecraft:crafting_table';
  const chest=fixture();t.after(chest.close);
  const mismatch=await chest.open(expected);
  assert.equal(mismatch.outcome,'unmet');assert.equal(/** @type {any} */(mismatch.data).reason,'targetChanged');
  assert.equal(chest.socket.writes.length,0);assert.deepEqual(chest.view(),{yaw:0,pitch:0});
  for(const phase of ['orient','queue']){
    const f=fixture('table-swap',0,'crafting_table');t.after(f.close);
    const work=f.open(expected);
    if(phase==='queue')await f.encoded;
    f.map.set(key(target),state('chest'));
    assert.equal((await work).outcome,'unmet');assert.equal(f.socket.writes.length,0);
  }
});

test('工作台最后写端读取视角期间重生或新开窗口，旧请求不能写包',async t=>{
  for(const phase of ['respawn','opened']){
    const f=fixture('table-scope',0,'crafting_table');t.after(f.close);
    f.onWriteView(()=>{if(phase==='respawn')f.replacePlayer();else f.menu('minecraft:crafting');});
    const result=await f.open('minecraft:crafting_table');
    assert.equal(result.outcome,'unmet');assert.equal(f.socket.writes.length,0);
  }
});

test('工作台拒绝跨角色、跨窗口代次、失效目标或视线的菜单归因',async t=>{
  for(const kind of ['role','menu','generation','respawn','target','entity','mode','lease','view']){
    const a=fixture('A',0,'crafting_table'),b=fixture('B',0,'crafting_table');t.after(a.close);t.after(b.close);
    const work=a.open();await a.encoded;await turn();
    assert.equal(a.socket.writes.length,1);
    if(kind==='respawn')a.replacePlayer();
    if(kind==='target')a.map.set(key(target),state('stone'));
    if(kind==='entity')a.spawn(.5,.5);
    if(kind==='mode')a.changeMode(3);
    if(kind==='lease')a.stale();
    if(kind==='view')a.loseView();
    if(kind==='generation')a.menu('minecraft:generic_9x3');
    if(kind==='role'){
      b.menu('minecraft:crafting');a.blocks.acknowledge(b.domain,1);
      a.menu('minecraft:crafting');
    }else{
      a.menu(kind==='menu'?'minecraft:crafter_3x3':'minecraft:crafting');a.blocks.acknowledge(a.domain,1);
    }
    assert.equal(a.confirmed.length,0,kind);a.controller.abort();
    const result=await work;assert.equal(result.outcome,'unknown',kind);assert.equal(/** @type {any} */(result.data).windowRef,null);
    assert.equal(a.socket.writes.length,1);assert.equal(b.socket.writes.length,0);
  }
  const f=fixture('secondary',0,'crafting_table');t.after(f.close);f.secondaryUse();
  const result=await f.open();assert.equal(/** @type {any} */(result.data).reason,'secondaryUse');assert.equal(f.socket.writes.length,0);
});

test('被遮挡、排队前失去资格和已写后取消分别返回未达成和未知，均不重发',async t=>{
  const blocked=fixture();t.after(blocked.close);
  for(const y of [0,1,2])blocked.map.set(key({x:0,y,z:1}),state('stone'));
  assert.equal((await blocked.open()).outcome,'unmet');assert.equal(blocked.socket.writes.length,0);
  const stale=fixture();t.after(stale.close);const pending=stale.open();stale.stale();
  assert.equal((await pending).outcome,'unmet');assert.equal(stale.socket.writes.length,0);
  const replaced=fixture();t.after(replaced.close);const queued=replaced.open();await replaced.encoded;
  replaced.map.set(key(target),state('stone'));assert.equal((await queued).outcome,'unmet');assert.equal(replaced.socket.writes.length,0);
  const cancelled=fixture();t.after(cancelled.close);const sent=cancelled.open();for(let i=0;i<4;i++)await turn();
  assert.equal(cancelled.socket.writes.length,1);cancelled.controller.abort();
  assert.equal((await sent).outcome,'unknown');assert.equal(cancelled.socket.writes.length,1);
});

test('初选、排队与写出后都锁存同格替换和整列重载，恢复原方块不复用旧回执',async t=>{
  for(const name of ['trapped_chest','crafting_table']){
    for(const step of ['orient','queued','sent','column']){
      const f=fixture('changed-'+name+'-'+step,0,name);
      t.after(f.close);
      const work=f.open();
      if(step!=='orient')await f.encoded;
      const sent=step==='sent'||step==='column';
      if(sent){await turn();assert.equal(f.socket.writes.length,1);}
      if(step==='column')f.blocks.observeColumn(f.domain,0,0);
      else{
        f.map.set(key(target),state('stone'));
        f.blocks.observeBlocks(f.domain,[{position:target,stateId:state('stone').stateId}],11);
        f.map.set(key(target),state(name));
        f.blocks.observeBlocks(f.domain,[{position:target,stateId:state(name).stateId}],12);
      }
      await turn();
      f.blocks.acknowledge(f.domain,1);f.menu(name==='crafting_table'?'minecraft:crafting':'minecraft:generic_9x3');
      f.blocks.blockEvent(f.domain,target,state(name).rule.blockId,1,1);
      f.controller.abort();
      const result=await work,data=/** @type {any} */(result.data);
      assert.equal(f.socket.writes.length,Number(sent),name+' '+step);
      assert.equal(result.outcome,sent?'unknown':'unmet');
      assert.equal(data.sentToServer,sent);assert.equal(data.windowRef,null);
      assert.equal(f.confirmed.length,0);assert.equal(f.registered.length,Number(sent));
    }
  }
});

test('同状态回包和相邻方块变化不影响原菜单确认',async t=>{
  const f=fixture();t.after(f.close);
  const work=f.open();await f.encoded;
  f.blocks.observeBlocks(f.domain,[{position:target,stateId:state('trapped_chest').stateId},
    {position:{...target,x:1},stateId:state('stone').stateId}],11);
  f.blocks.observeColumn(f.domain,-1,0);
  await turn();f.menu();f.blocks.acknowledge(f.domain,1);
  f.blocks.blockEvent(f.domain,target,state('trapped_chest').rule.blockId,1,1);
  assert.equal((await work).outcome,'achieved');assert.equal(f.confirmed.length,1);
});

test('已写入的交互不由同连接重生后恰好同代数、同种类的窗口确认',async t=>{
  const f=fixture();t.after(f.close);const work=f.open();await f.encoded;for(let i=0;i<3;i++)await turn();
  assert.equal(f.socket.writes.length,1);f.replacePlayer();f.menu();f.blocks.acknowledge(f.domain,1);
  f.blocks.blockEvent(f.domain,target,state('trapped_chest').rule.blockId,1,1);
  assert.equal(f.confirmed.length,0);f.controller.abort();assert.equal((await work).outcome,'unknown');
});

test('正常玩家挡住全部射线时拒绝，旁边可见的箱面、旁观实体和已知不可选物品仍可操作',async t=>{
  const blocked=fixture();t.after(blocked.close);blocked.spawn(0.5,0.5);
  const attempt=blocked.open();for(let i=0;i<3;i++)await turn();assert.equal(blocked.socket.writes.length,0);
  const failure=await attempt;assert.equal(failure.outcome,'unmet');assert.equal(/** @type {any} */(failure.data).reason,'entityOccluded');assert.equal(blocked.socket.writes.length,0);
  const baseline=fixture();t.after(baseline.close);const clean=baseline.open();await baseline.encoded;
  for(const [x,z,mode,type] of /** @type {const} */([[0.76,1.5,0,'player'],[0.5,0.5,3,'player'],[0.5,0.5,0,'item'],[0.5,4,0,'player']])){
    const f=fixture();t.after(f.close);f.spawn(x,z,mode,type);const work=f.open();await f.encoded;
    if(x===0.76)assert.notEqual(f.view().yaw,baseline.view().yaw);
    for(let i=0;i<3;i++)await turn();assert.equal(f.socket.writes.length,1);f.controller.abort();await work;
  }
  baseline.controller.abort();await clean;
});

test('远处盔甲架、僵尸和小鸡的可能身体均不截断本箱射线，近处覆盖交叉时仍阻止写入',async t=>{
  for(const [x,z,type] of /** @type {const} */([[90,90,'armor_stand'],[40,40,'zombie'],[-6,2,'chicken'],[0.97,1.5,'armor_stand']])){
    const f=fixture();t.after(f.close);f.spawn(x,z,null,type);const work=f.open();for(let i=0;i<3;i++)await turn();
    assert.equal(f.socket.writes.length,1,type);f.controller.abort();await work;
  }
  const f=fixture();t.after(f.close);f.spawn(0.5,0.5,null,'armor_stand');const result=await f.open();
  assert.equal(/** @type {any} */(result.data).reason,'entityOccluded');assert.equal(f.socket.writes.length,0);
});

test('入队后出现可选实体、实体覆盖缺失及另一连接的确认不能取得写入资格',async t=>{
  const moved=fixture('A');t.after(moved.close);const queued=moved.open();await moved.encoded;moved.spawn(0.5,0.5);
  const rejected=await queued;assert.equal(rejected.outcome,'unmet');assert.equal(/** @type {any} */(rejected.data).reason,'entityOccluded');assert.equal(moved.socket.writes.length,0);
  for(const kind of ['missing','unknownMode','unsupported']){
    const f=fixture();t.after(f.close);if(kind==='missing')f.uncover();else f.spawn(0.5,0.5,null,kind==='unknownMode'?'player':'zombie');
    assert.equal(/** @type {any} */((await f.open()).data).reason,'entityCoverageUnavailable');assert.equal(f.socket.writes.length,0);
  }
  const a=fixture('A',3),b=fixture('B',3);t.after(a.close);t.after(b.close);
  b.spawn(0.5,0.5);assert.equal((await b.open()).outcome,'unmet');const work=a.open();await a.encoded;for(let i=0;i<3;i++)await turn();
  b.menu();a.blocks.acknowledge(b.domain,1);assert.equal(a.confirmed.length,0);a.menu();assert.equal(a.confirmed.length,0);
  a.blocks.acknowledge(a.domain,1);const result=await work;assert.equal(result.outcome,'achieved');
  assert.equal(/** @type {any} */(result.data).confirmation,'ownMenuAtValidTarget');assert.equal(a.socket.writes.length,1);assert.equal(b.socket.writes.length,0);
});

test('旁观收据要求原目标仍有效及本 Bot 新菜单；生存模式还要求箱体人数事件',async t=>{
  for(const kind of ['target','scope','menu','mode','survival']){
    const f=fixture('spectator',kind==='survival'?0:3);t.after(f.close);const work=f.open();await f.encoded;for(let i=0;i<3;i++)await turn();
    if(kind==='target')f.map.set(key(target),state('stone'));else if(kind==='scope')f.replacePlayer();else if(kind==='mode')f.changeMode(0);
    f.menu(kind==='menu'?'minecraft:generic_9x6':'minecraft:generic_9x3');f.blocks.acknowledge(f.domain,1);
    assert.equal(f.confirmed.length,0);f.controller.abort();const result=await work;assert.equal(result.outcome,'unknown');assert.equal(/** @type {any} */(result.data).confirmation,null);
  }
  const f=fixture('unknown',-1);t.after(f.close);assert.equal(/** @type {any} */((await f.open()).data).reason,'playerModeUnavailable');assert.equal(f.socket.writes.length,0);
});

test('主动持有使用排队回执，按原请求查询与重放，显式持有期和原站位约束传入角色',async t=>{
  const p=playerApplicationFixture(),f=fixture('one',0,'crafting_table');
  let calls=0;
  /** @type {NonNullable<import('../src/contracts/player-application.js').OwnedPlayerBot['windowControl']>} */
  const control={
    close:async()=>assert.fail('开窗操作不直接调用手动关闭'),
    async open(point,context,ms,fixed){
      assert.deepEqual(point,target);assert.equal(fixed,true);assert.equal(ms,400);
      calls++;
      return f.windows.open(f.context,ms,()=>f.open());
    }
  };
  const bots=p.bots.map((bot,i)=>i?bot:{...bot,windowControl:control});
  const app=createPlayerApplication({bots,allowedBotNames:bots.map(bot=>bot.name),defaultBotName:bots[0].name});
  t.after(async()=>{await app.dispose();await p.close();await f.close();});
  const signal=new AbortController().signal;
  const args={intent:'open',...target,leaseMs:400,timeoutMs:1000,fixedPosition:true};
  const call=()=>/** @type {Promise<any>} */(app.call('access_object',args,{signal,requestKey:'active-window'}));
  for(const bad of [{leaseMs:1},{leaseMs:120001},{leaseMs:5.5},{windowRef:'other'}])
    await assert.rejects(app.call('access_object',{...args,...bad},{signal,requestKey:'bad'}));
  const receipt=await call();
  assert.equal(receipt.kind,'accepted');
  assert.deepEqual(await call(),receipt);
  await f.encoded;await turn();
  f.menu('minecraft:crafting');f.blocks.acknowledge(f.domain,1);
  let op;
  for(let i=0;i<6;i++){
    await turn();
    const read=/** @type {any} */(await app.call('inspect_operations',{intent:'status',operationRef:receipt.operation.ref},{signal,requestKey:'window-status-'+i}));
    op=read.data.operation;if(op.state==='completed')break;
  }
  assert.equal(op.outcome,'achieved');assert.equal(op.data.windowRef,'owned-window');
  assert.equal((await call()).operation.ref,op.ref);
  assert.equal(calls,1);assert.equal(f.socket.writes.length,1);
  f.clock.advanceTo(400);await turn();
  assert.deepEqual(f.closings,['owned-window']);
});

for(const [block,menu,confirmation] of /** @type {const} */([['trapped_chest','minecraft:generic_9x3','targetBlockEventAndMenu'],['crafting_table','minecraft:crafting','ownMenuAtValidTarget']]))
 test('玩家精确方块参数进入对应角色队列，终态保留服务器确认窗口及命中面 '+block,async t=>{
  const p=playerApplicationFixture(),f=fixture('one',0,block);let calls=0;
  const bots=p.bots.map((bot,i)=>i?bot:{...bot,blockActions:{interact:/** @param {Position} point */point=>{
    assert.deepEqual(point,target);calls++;return f.open();
  }}});
  const app=createPlayerApplication({bots,allowedBotNames:bots.map(bot=>bot.name),defaultBotName:bots[0].name});
  t.after(async()=>{await app.dispose();await p.close();await f.close();});
  const signal=new AbortController().signal;
  const receipt=/** @type {any} */(await app.call('operate_block',{intent:'interact',...target,timeoutMs:1000},{requestKey:'block-call',signal}));
  assert.equal(receipt.kind,'accepted');
  await f.encoded;for(let i=0;i<3;i++)await turn();
  f.blocks.acknowledge(f.domain,1);f.menu(menu);
  if(block==='trapped_chest')f.blocks.blockEvent(f.domain,target,state(block).rule.blockId,1,1);
  let status;
  for(let i=0;i<5;i++){await turn();status=/** @type {any} */(await app.call('inspect_operations',{intent:'status',operationRef:receipt.operation.ref},{requestKey:'read-'+i,signal}));if(status.data.operation.state==='completed')break;}
  assert.equal(calls,1);assert.equal(status.data.operation.outcome,'achieved');assert.equal(status.data.operation.data.face,'north');
  assert.equal(status.data.operation.data.windowRef,'owned-window');assert.equal(status.data.operation.data.confirmation,confirmation);
  await assert.rejects(app.call('operate_block',{intent:'interact',...target,sequence:99},{requestKey:'bad',signal}),/参数/);
});
