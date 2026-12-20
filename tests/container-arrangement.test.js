import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { hasBeaconProperties,readBeaconSettings } from '../src/bootstrap/beaconMenu.js';
import { checkContainerLayout, createContainerArrangement } from '../src/bootstrap/containerArrangement.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { createWindowCleanup } from '../src/bootstrap/windowCleanup.js';
import { validCrafterResult } from '../src/contracts/crafter.js';
import { containerContents } from '../src/inventory/containerContents.js';
import { matchesContents } from '../src/contracts/container-contents.js';
import { validateStock } from '../src/contracts/stock.js';
import { windowCloseResult } from '../src/inventory/windowClosing.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { menuWindowLayout, playerWindowLayout } from '../src/inventory/windowLayout.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {Parameters<typeof createContainerArrangement>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
const position=Object.freeze({x:8,y:17,z:10});
const layout=[{slot:0,count:0},{slot:27,count:1,item:'bread',likeSlot:0}];

/** @param {number} [offset] */
function states(offset=27){
  const scope={sessionRef:'A',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  /** @param {number} windowId @param {number} slot @returns {import('../src/contracts/player-inventory.js').InventorySlot} */
  const empty=(windowId,slot)=>Object.freeze({kind:'empty',value:null,reason:null,source:{
    sequence:3,kind:/** @type {const} */('windowItems'),windowId,stateId:5,slot}});
  const cursor=empty(0,-1);
  /** @param {number} count @param {number} [cost] */
  const stack=(count,cost=0)=>Object.freeze({...empty(2,0),kind:'resolved',value:{id:'minecraft:bread',count,
    components:[{type:'minecraft:max_stack_size',value:64},{type:'minecraft:repair_cost',value:cost}]}});
  const slots=new Array(46).fill(null).map((_,i)=>empty(0,i)),opened=new Array(offset+36).fill(null).map((_,i)=>empty(2,i));
  opened[0]=stack(1);
  const player={scope,windowId:0,windowRef:null,lastFullSequence:3,lastSequence:3,generation:9,stateId:5,slots,cursor,
    layout:playerWindowLayout};
  const menu={...player,windowId:2,windowRef:'chest',generation:10,slots:opened,cursor:empty(2,-1),
    layout:menuWindowLayout(offset===27?'minecraft:generic_9x3':'minecraft:generic_9x6')};
  return {stack,slots,opened,player:/** @type {Snapshot} */(player),menu:/** @type {Snapshot} */(menu)};
}

for(const size of [27,54])test('容器布局按实际窗口偏移只核对已声明的背包和快捷栏槽 '+size,()=>{
  const {player,menu,slots,opened,stack}=states(size);
  const input={layout:[{slot:0,count:0},{slot:size,count:1,item:'bread'},{slot:size+35,count:2,item:'bread'}]};
  slots[44]=stack(2);opened[size+35]=stack(2);
  slots[10]=stack(1,2);
  assert.equal(checkContainerLayout(input,player,menu),null);
  opened[size+35]=stack(2,1);
  assert.equal(checkContainerLayout(input,player,menu),'inventoryChanged');
  opened[size+35]=stack(2);
  opened[size]=stack(1);
  assert.equal(checkContainerLayout(input,player,menu),'inventoryChanged');
  assert.equal(checkContainerLayout(input,player,{...menu,generation:11}),'windowChanged');
  assert.equal(checkContainerLayout(input,player,{...menu,scope:{...player.scope}}),'windowChanged');
  assert.equal(checkContainerLayout({layout:[{slot:size+36,count:0}]},player,menu),'invalidSlots');
});

for(const size of [27,54])test('读箱按槽位区分完整组件、空槽及未解析物品，排除玩家区域 '+size,()=>{
  const {menu,opened,stack}=states(size);
  /** @param {number} slot @param {number} count @param {number} cost */
  function fill(slot,count,cost){
    opened[slot]={...stack(count,cost),source:opened[slot].source};
  }
  fill(1,3,1);fill(size-1,4,0);fill(size,6,1);
  const read=containerContents(menu,menu);assert.equal(read.reason,null);
  assert.equal(read.contents?.length,size);
  assert.deepEqual(read.contents?.[0],{item:'minecraft:bread',count:1,likeSlot:0});
  assert.deepEqual(read.contents?.[1],{item:'minecraft:bread',count:3,likeSlot:1});
  assert.deepEqual(read.contents?.[size-1],{item:'minecraft:bread',count:4,likeSlot:0});
  assert.equal(read.contents?.[2],null);
  opened[2]={...opened[2],kind:'unresolved',reason:'itemStackUnavailable'};
  const partial=containerContents(menu,menu);
  assert.equal(partial.reason,'itemStackUnavailable');assert.equal(partial.contents?.[2],'unresolved');
  assert.deepEqual(partial.contents?.[0],read.contents?.[0]);
  assert.equal(read.contents?.[2],null);
  const received={...menu,slots:[...menu.slots]};
  fill(0,2,0);fill(0,1,0);
  assert.equal(containerContents(menu,received).reason,'inventoryChanged');
  assert.equal(containerContents(menu,{...menu,generation:menu.generation+1}).reason,'windowChanged');
  assert.equal(containerContents({...menu,layout:menuWindowLayout('minecraft:hopper')},menu).contents,null);
  for(const source of [{slot:1},{sequence:1},{windowId:0},{sequence:4},{kind:/** @type {const} */('setSlot')}]){
    const known=opened[0];
    opened[0]={...known,source:{...known.source,...source}};
    assert.equal(containerContents(menu,menu).reason,'inventoryChanged');
    opened[0]=known;
  }
});

test('信标只读本窗口的完整空支付槽和三个属性，缺失或错绑不能补成未激活',()=>{
  const {menu}=states(27);assert.ok(menu.slots[0]);
  const slot={...menu.slots[0],kind:/** @type {const} */('empty'),value:null,reason:null};
  const properties=[{property:0,value:4},{property:1,value:1},{property:2,value:10}];
  const current=/** @type {Snapshot} */({...menu,layout:menuWindowLayout('minecraft:beacon'),
    slots:[slot,...menu.slots.slice(1,37)],properties});
  assert.deepEqual(readBeaconSettings(current,current),{levels:4,primary:'minecraft:speed',secondary:'minecraft:regeneration'});
  assert.ok(hasBeaconProperties(current));
  const none={...current,properties:properties.map(({property})=>({property,value:0}))};
  assert.deepEqual(readBeaconSettings(none,none),{levels:0,primary:null,secondary:null});
  assert.equal(hasBeaconProperties({...current,properties:properties.slice(0,2)}),false);
  for(const patch of [{properties:properties.slice(0,2)},{properties:[...properties,properties[1]]},
      {properties:[properties[0],properties[1],properties[1]]},{properties:[{property:0,value:5},properties[1],properties[2]]},
      {properties:[properties[0],{property:1,value:2000},properties[2]]},{properties:[properties[0],{property:1,value:2},properties[2]]},
      {properties:[properties[0],{property:1,value:-1},properties[2]]},
      {generation:12},{windowId:4},{scope:{...current.scope}},{lastFullSequence:4},{layout:menu.layout},
      {slots:[{...slot},...current.slots.slice(1)]},{cursor:menu.slots[0]}])
    assert.equal(readBeaconSettings({...current,...patch},current),null);
});

test('信标先收到全量槽位时等待属性到齐，来源替换和取消不发布设置，也不关闭后开的菜单',async()=>{
  for(const phase of ['complete','cancel','replace','slot','decline','occupied','unsynced','after-read','cursor']){
    const {player,menu}=states();assert.ok(menu.slots[0]);
    const slot={...menu.slots[0],kind:/** @type {const} */('empty'),value:null,reason:null};
    const station=/** @type {Snapshot} */({...menu,layout:menuWindowLayout('minecraft:beacon'),
      slots:[slot,...menu.slots.slice(1,37)],properties:[]});
    const clock=new FakeClock(),abort=new AbortController(),context=/** @type {Context} */(/** @type {unknown} */({
      clock,deadlineMonoMs:200,signal:abort.signal,sessionRef:'A',epoch:1,dimensionEpoch:1}));
    const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */({});
    const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */({});
    let state=player,read=0,closes=0;
    const port=createContainerArrangement({snapshot:()=>state,getDomain:()=>domain,valid:()=>!abort.signal.aborted,canAct:()=>true,
      prepare:()=>assert.fail('读信标不能付款'),visit:async(point,owner,scope)=>{
        assert.equal(scope.accepts('minecraft:chest'),false);assert.ok(scope.accepts('minecraft:beacon'));
        return scope.run(lease,'minecraft:beacon',scope.current);
      },open:async()=>{
        state=station;port.observe();
        return createActionResult('achieved',{windowRef:'chest',sentToServer:true,block:'minecraft:beacon',
          confirmation:'ownMenuAtValidTarget',face:'north',hitPoint:{x:8.5,y:17.5,z:10}});
      },close:async(ref,owner,held)=>{
        assert.equal(held,lease);assert.equal(owner,context);closes++;
        return windowCloseResult('achieved',true,true,0,null);
      }});
    const run=port.prepareStation(position,true,value=>{
      assert.deepEqual(value,{levels:1,primary:'minecraft:speed',secondary:null});read++;
      if(phase==='after-read')state={...state,slots:menu.slots.slice(0,37)};
      if(phase==='cursor')state={...state,cursor:menu.slots[0]};
      return phase!=='decline';
    })(context);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(read,0);assert.equal(closes,0);
    if(phase==='cancel')abort.abort();
    state={...station,...(phase==='replace'?{generation:12}:phase==='slot'?{slots:[{...slot},...station.slots.slice(1)]}:
      phase==='occupied'?{slots:menu.slots.slice(0,37)}:phase==='unsynced'?{lastFullSequence:null}:{}),
      properties:[{property:0,value:1},{property:2,value:0}]};port.observe();
    await new Promise(resolve=>setImmediate(resolve));assert.equal(read,0);
    state={...state,properties:[...(state.properties??[]),{property:1,value:1}]};port.observe();
    if(phase==='unsynced')clock.advanceTo(200);
    const result=await run;
    assert.equal(result.outcome,phase==='complete'?'achieved':'partial');
    assert.equal(read,['complete','decline','after-read','cursor'].includes(phase)?1:0);
    assert.equal(closes,['complete','decline','slot'].includes(phase)?1:0,phase);
    if(['occupied','unsynced','after-read','cursor'].includes(phase))assert.equal(/** @type {{access:string}} */(result.data).access,'open');
    assert.equal(clock.pendingCount,0);
  }
});

test('最后一格已确认后期限届满，按独立收尾实际关闭的原窗口确认结果，换窗或未关仍为部分完成',async()=>{
  for(const phase of ['closed','changed','open','partial']){
    const {player,menu}=states();
    const clock=new FakeClock(),abort=new AbortController(),context=/** @type {Context} */(/** @type {unknown} */({
      clock,deadlineMonoMs:200,signal:abort.signal,sessionRef:'A',epoch:1,dimensionEpoch:1,operationRef:'config'}));
    const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */({});
    const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */({});
    const request={...position,slots:{0:false}};
    let state=player,closes=0;
    /** @type {ReturnType<Parameters<typeof createWindowCleanup>[0]['current']>} */
    let source=/** @type {any} */({ref:'chest',expires:null,closing:false});
    const clean=createWindowCleanup({current:()=>source,isClosing:()=>false,safe:()=>true,
      emptyCursor:()=>phase!=='open',register:()=>{},settle:async()=>assert.fail('无需抢占'),close:async ref=>{
        assert.equal(ref,'chest');closes++;source=null;
        return windowCloseResult('achieved',true,true,0,null);
      }});
    const port=createContainerArrangement({snapshot:()=>state,getDomain:()=>domain,valid:()=>!abort.signal.aborted,
      canAct:()=>true,closedByCleanup:clean.closedByCleanup,
      prepare:()=>assert.fail('配置不能移动物品'),visit:async(_point,_owner,scope)=>scope.run(lease,'minecraft:crafter',scope.current),
      open:async()=>{
        state={...menu,layout:menuWindowLayout('minecraft:crafter_3x3'),slots:menu.slots.slice(0,46)};
        const action=createActionResult('achieved',{windowRef:'chest',sentToServer:true});
        clean.opened(context,action);port.observe();return action;
      },close:async()=>assert.fail('不能借已过期的控制上下文关窗'),
      crafter:{available:()=>1,configure:async()=>{
        clock.advanceTo(200);abort.abort('deadline');
        return createActionResult(phase==='partial'?'partial':'achieved',{requestedSlots:1,matchedSlots:1,remainingSlots:[],
          changedSlots:[0],sentToServer:true,reason:phase==='partial'?'expired':null,message:null,access:'open'});
      }}});
    const before=clean.project(context,await port.prepareConfiguration(request)(context));
    assert.equal(before.outcome,'partial');
    if(phase==='changed')source=/** @type {any} */({ref:'chest',expires:null,closing:false});
    await clean.finish(context,{...context,signal:new AbortController().signal,cleanupDeadlineMonoMs:300});
    const final=settleActionResult(before,{status:'settled',unknownEffects:[],confirmedChanges:[],issues:[],releasedResources:[]});
    const closed=phase==='closed'||phase==='partial';
    assert.equal(closes,Number(closed));
    assert.equal(final.outcome,phase==='closed'?'achieved':'partial',phase);
    const data=/** @type {import('../src/contracts/arrangement.js').ArrangeData} */(final.data);
    assert.equal(data.access,closed?'closed':phase);assert.deepEqual(data.changedSlots,[0]);
    assert.ok(validCrafterResult(data,request,final.outcome));
  }
});

test('箱内书页只取已核实的容器槽，单箱窗口的背包段、换栈和不可读页均不交付',async()=>{
  for(const phase of ['book','double','player','other','replaced','empty','page','food','unchanged','reject','unreadable']){
    const size=phase==='double'?54:27,slot=phase==='player'?27:size-1;
    const {player,menu,opened}=states(size);
    const value={id:'minecraft:writable_book',count:1,components:[{type:'minecraft:max_stack_size',value:1},
      {type:'minecraft:writable_book_content',value:{pages:[{raw:'第一页'},{raw:'原文',filtered:'过滤后'}]}}]};
    if(phase!=='empty')opened[slot]={...opened[slot],kind:'resolved',
      value:phase==='food'?opened[0].value:phase==='unreadable'?{...value,components:value.components.slice(0,1)}:value};
    if(phase==='unchanged')opened[2]={...opened[2],kind:'unresolved',reason:'itemStackUnavailable'};
    const clock=new FakeClock(),context=/** @type {Context} */(/** @type {unknown} */({
      clock,deadlineMonoMs:200,signal:new AbortController().signal,sessionRef:'A',epoch:1,dimensionEpoch:1}));
    const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */({});
    const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */({});
    let state=player,received=0,closed=0;
    const port=createContainerArrangement({snapshot:()=>state,getDomain:()=>domain,filterText:true,
      valid:()=>true,canAct:()=>true,prepare:()=>assert.fail('取得书页不能触发库存点击'),
      visit:async(point,owner,scope)=>scope.run(lease,'minecraft:chest',scope.current),
      open:async()=>{
        state=menu;port.observe();
        if(phase==='other'||phase==='player')state={...menu,lastSequence:4,slots:opened.map((row,i)=>i===0?
          {...row,source:{...row.source,kind:'setSlot',sequence:4}}:row)};
        if(phase==='replaced')state={...menu,slots:opened.map((row,i)=>i===slot?{...row}:row)};
        return createActionResult('achieved',{windowRef:'chest',sentToServer:true,block:'minecraft:chest',
          confirmation:'targetBlockEventAndMenu',face:'north',hitPoint:{x:8.5,y:17.5,z:10.0625}});
      },
      close:async(ref,owner,held)=>{
        assert.equal(owner,context);assert.equal(held,lease);assert.equal(ref,'chest');closed++;
        return windowCloseResult('achieved',true,true,0,null);
      }});
    const result=await port.prepareContainer(position,true,{slot,page:phase==='page'?3:2,
      receive(page,count){
        received++;assert.equal(count,size);assert.equal(page.text,'过滤后');assert.equal(page.windowRef,null);
        return phase!=='reject';
      }})(context);
    const data=/** @type {import('../src/contracts/container-contents.js').ContainerData} */(result.data);
    const success=['book','double','unchanged','other'].includes(phase);
    assert.equal(received,success||phase==='reject'?1:0,phase);assert.equal(closed,1);
    assert.equal(result.outcome,success?'achieved':'partial',phase);
    assert.equal(data.contents,undefined);assert.equal(data.access,'closed');
    assert.equal(data.reason,success?null:phase==='replaced'?'inventoryChanged':
      phase==='player'?'bookSlotMissing':phase==='page'?'bookPageMissing':
      phase==='food'||phase==='empty'?'bookMissing':'bookUnreadable');
    assert.ok(matchesContents(data,result.outcome,position,{size:success?size:null,request:{slot}}));
    if(success)assert.equal(matchesContents(data,result.outcome,position),false);
  }
});

test('访问箱子只读取同代次全量回包，使用原租约关窗，遇到新窗口和光标不再关闭',async()=>{
  for(const phase of ['normal','queue','missing','cancel','replaced','cursor','closeFailed','held','revoked','mode']){
    const data=states(),clock=new FakeClock(),abort=new AbortController();
    const context=/** @type {Context} */(/** @type {unknown} */({clock,deadlineMonoMs:200,signal:abort.signal,
      sessionRef:'A',epoch:1,dimensionEpoch:1}));
    const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */({});
    const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */({});
    let state=phase==='held'?data.menu:data.player,opened=0,closed=0;
    let valid=true,canAct=true;
    const port=createContainerArrangement({snapshot:()=>state,getDomain:()=>domain,
      valid:()=>valid&&!abort.signal.aborted,canAct:()=>canAct,prepare:()=>assert.fail('读取不应准备库存点击'),
      visit:async(point,owner,scope)=>{
        assert.deepEqual(point,position);assert.equal(owner,context);assert.equal(scope.fixedPosition,true);
        assert.equal(scope.accepts('minecraft:furnace'),false);assert.ok(scope.current());
        return scope.run(lease,'minecraft:trapped_chest',scope.current);
      },
      open:async(point,owner,held)=>{
        assert.equal(owner,context);assert.equal(held,lease);opened++;
        state={...data.menu,lastFullSequence:null};
        return createActionResult('achieved',{windowRef:'chest',sentToServer:true,block:'minecraft:trapped_chest',
          confirmation:'targetBlockEventAndMenu',face:'north',hitPoint:{x:8.5,y:17.5,z:10.0625}});
      },
      close:async(ref,owner,held)=>{
        assert.equal(owner,context);assert.equal(held,lease);assert.equal(ref,'chest');closed++;
        if(phase==='closeFailed')throw new Error('未取得关闭回执');
        return windowCloseResult('achieved',true,true,0,null);
      }});
    const action=port.prepareContainer(position,true);
    if(phase==='queue')state={...state,generation:state.generation+2};
    const run=action(context);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(closed,0);
    if(phase==='missing')clock.advanceTo(200);
    else if(phase==='cancel')abort.abort();
    else if(phase==='replaced')state={...data.menu,generation:12};
    else if(phase==='cursor')state={...data.menu,cursor:data.menu.slots[0]};
    else state=data.menu;
    port.observe();
    if(phase==='revoked')valid=false;
    if(phase==='mode')canAct=false;
    const result=await run,details=/** @type {import('../src/contracts/container-contents.js').ContainerData} */(result.data);
    const entered=!['queue','held'].includes(phase),read=phase==='normal'||phase==='closeFailed';
    assert.equal(opened,entered?1:0,phase);assert.equal(closed,read||phase==='mode'?1:0,phase);
    assert.equal(details.sentToServer,entered,phase);assert.deepEqual(details.position,position);
    assert.equal(details.access,!entered?'not_sent':phase==='normal'||phase==='mode'?'closed':phase==='closeFailed'?'unconfirmed':
      phase==='replaced'?'changed':'open',phase);
    assert.equal(result.outcome,!entered?'unmet':phase==='normal'?'achieved':phase==='closeFailed'?'unknown':'partial',phase);
    if(read)assert.equal(details.contents?.[0]&&details.contents[0]!=='unresolved'&&details.contents[0].count,1);
    else assert.equal(details.contents,undefined);
    assert.ok(matchesContents(details,result.outcome,position),phase);
    assert.equal(clock.pendingCount,0);
  }
});

for(const kind of ['arrange','restock','container'])test('先收到内容、后确认开窗时只采信首次同步 '+kind,async()=>{
  for(const change of ['none','other','variant','back','full','revoked']){
    const {player,menu,stack}=states(),clock=new FakeClock();
    const context=/** @type {Context} */(/** @type {unknown} */({sessionRef:'A',epoch:1,dimensionEpoch:1,
      clock,signal:new AbortController().signal,deadlineMonoMs:200}));
    const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */({});
    const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */({});
    let state=player,valid=true,prepared=0,closed=0;
    function replace(slot=0,cost=0){
      const slots=[...state.slots],sequence=state.lastSequence+1;
      slots[slot]={...stack(1,cost),source:{windowId:2,kind:'setSlot',stateId:sequence,slot,sequence}};
      state={...state,slots,stateId:sequence,lastSequence:sequence};port.observe();
    }
    const port=createContainerArrangement({getDomain:()=>domain,snapshot:()=>state,canAct:()=>true,valid:()=>valid,
      visit:async(point,owner,access)=>access.run(lease,'minecraft:chest',access.current),
      async open(){
        state=menu;port.observe();
        if(change==='other')replace(15);
        if(change==='variant'||change==='back')replace(0,7);
        if(change==='back')replace();
        if(change==='full'){
          state={...menu,lastSequence:4,lastFullSequence:4,stateId:6,slots:menu.slots.map(row=>
            row&&{...row,source:{...row.source,sequence:4,stateId:6}})};port.observe();
        }
        if(change==='revoked')valid=false;
        return createActionResult('achieved',{windowRef:'chest',sentToServer:true,block:'minecraft:chest',
          confirmation:'targetBlockEventAndMenu',face:'north',hitPoint:{x:8.5,y:17.5,z:10.0625}});
      },
      prepare(){prepared++;return async()=>createActionResult('achieved',{sentToServer:false});},
      async close(){closed++;return windowCloseResult('achieved',true,true,0,null);}
    });
    const run=kind==='container'?port.prepareContainer(position,false):kind==='arrange'?port.prepare({layout,container:position}):
      port.prepare({kind:'restock',stock:[{item:'bread',count:1,likeSlot:0}],container:position,playerSlots:[27],containerSlots:[0]});
    const result=await run(context);
    const unchanged=change==='none'||change==='other'&&kind!=='container';
    assert.equal(prepared,kind!=='container'&&unchanged?1:0,change);
    assert.equal(closed,change==='revoked'?0:1,change);
    assert.equal(result.outcome,unchanged?'achieved':kind==='container'?'partial':'unmet',change);
    if(!unchanged)assert.equal(/** @type {any} */(result.data).reason,change==='revoked'?'windowChanged':'inventoryChanged',change);
    assert.equal(clock.pendingCount,0);
  }
});

test('自动访问需要完整坐标，保留窗口引用或普通背包两种原有输入，禁止混用两扇窗口',()=>{
  const spec=getPlayerToolSpecs().find(tool=>tool.name==='manage_inventory');assert.ok(spec);
  const accepts=new Ajv2020({strict:true}).compile(spec.inputSchema);
  const input={intent:'arrange',layout};
  for(const extra of [{},{windowRef:'A'},position,{...position,fixedPosition:false}]){
    const args={...input,...extra};
    assert.equal(accepts(args),true,JSON.stringify(accepts.errors));
    assert.deepEqual(validatePlayerParameters(args,'manage_inventory'),args);
  }
  for(const extra of [{x:1},{x:8,z:10},{fixedPosition:false},{...position,windowRef:'A'},{...position,x:0.5}]){
    const args={...input,...extra};
    assert.equal(accepts(args),false);
    assert.throws(()=>validatePlayerParameters(args,'manage_inventory'));
  }
});

for(const offset of [27,54])test('整理按实际箱子大小校对背包和快捷栏，只接受原范围的开窗全量回包 '+offset,()=>{
  const {player,menu,slots,opened,stack}=states(offset);
  /** @type {import('../src/contracts/stock.js').StockRequest} */
  const input={kind:'organize',stock:[{item:'minecraft:bread',count:0}],container:position};
  slots[44]=stack(1);opened[offset+35]=stack(1);
  assert.equal(checkContainerLayout(input,player,menu),null);
  opened[offset+35]=stack(1,2);
  assert.equal(checkContainerLayout(input,player,menu),'inventoryChanged');
  const selected={...input,playerSlots:[offset],containerSlots:[0]};
  assert.equal(checkContainerLayout(selected,player,menu),null);
  assert.equal(checkContainerLayout({...selected,playerSlots:[offset-1]},player,menu),'invalidSlots');
  assert.equal(checkContainerLayout({...selected,containerSlots:[offset]},player,menu),'invalidSlots');
  assert.equal(checkContainerLayout({...selected,playerSlots:[offset+36]},player,menu),'invalidSlots');
  const received={...menu,slots:[...opened]};
  opened[1]=stack(1);
  assert.equal(checkContainerLayout(selected,player,menu,received),null);
  opened[0]=stack(1);
  assert.equal(checkContainerLayout(selected,player,menu,received),'inventoryChanged');
});

test('坐标补货复用父上下文和同一租约，校对受理时库存并只关闭本次开的箱子',async()=>{
  for(const phase of ['normal','changed','replaced','invalid','outOfReach','closeError']){
    const data=states(54),clock=new FakeClock();
    /** @type {Context} */
    const context={sessionRef:'A',epoch:1,dimensionEpoch:1,executionGeneration:1,clock,
      contextRef:'stock-ctx',parentContextRef:null,authorizationScope:{botRef:'A',permissions:['interact','window','view']},
      deadlineMonoMs:200,operationDeadlineMonoMs:200,signal:new AbortController().signal,operationRef:'stock'};
    const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */({});
    const held=/** @type {import('../src/contracts/kernel.js').ControlLease} */({});
    const stock=[{item:'minecraft:bread',count:1,likeSlot:0}],playerSlots=[89],containerSlots=[0];
    let state=data.player,visited=0,moved=0,closed=0;
    const port=createContainerArrangement({getDomain:()=>domain,valid:()=>true,canAct:()=>true,snapshot:()=>state,
      async visit(point,owner,scope){
        visited++;assert.equal(owner,context);assert.equal(point,position);assert.equal(scope.fixedPosition,true);
        if(phase==='outOfReach')return scope.reject('outOfReach','unmet');
        if(phase==='changed'){
          const slots=[...state.slots];slots[44]=data.stack(2);state={...state,slots};
          data.opened[89]=data.stack(2);
        }
        return scope.run(held,'minecraft:chest',scope.current);
      },
      async open(_point,owner,lease){
        assert.equal(owner,context);assert.equal(lease,held);
        state=phase==='replaced'?{...data.menu,generation:12}:data.menu;
        return createActionResult('achieved',{windowRef:'chest',sentToServer:true});
      },
      prepare(input,lease){
        assert.equal(lease,held);assert.equal(validateStock(input),true);
        assert.deepEqual(input,{kind:'restock',stock,playerSlots,containerSlots,windowRef:'chest'});
        return async owner=>{
          moved++;assert.equal(owner,context);
          return createActionResult('achieved',{items:[{index:0,item:'minecraft:bread',requestedCount:1,
            plannedCount:1,movedCount:1,remainingCount:0,missingCount:0}],sentToServer:true,reason:null,message:null});
        };
      },
      async close(ref,owner,lease){
        assert.equal(ref,'chest');assert.equal(owner,context);assert.equal(lease,held);
        closed++;
        if(phase==='closeError'){clock.advanceTo(200);throw new Error('关闭窗口时已到期');}
        return windowCloseResult('achieved',true,true,0,null);
      }});
    const execute=port.prepare({kind:'restock',stock,container:position,fixedPosition:true,playerSlots,
      containerSlots:phase==='invalid'?[89]:containerSlots});
    const result=await execute(context),facts=/** @type {import('../src/contracts/stock.js').StockData} */(result.data);
    const stored=phase==='normal'||phase==='closeError';
    assert.equal(visited,phase==='invalid'?0:1);assert.equal(moved,stored?1:0);
    assert.equal(closed,stored||phase==='changed'?1:0);
    assert.equal(result.outcome,phase==='normal'?'achieved':phase==='closeError'?'unknown':'unmet');
    assert.equal(facts.access,phase==='invalid'?'not_sent':phase==='replaced'?'changed':phase==='outOfReach'?'out_of_reach':
      phase==='closeError'?'unconfirmed':'closed');
    assert.equal(facts.sentToServer,stored);
    assert.equal(facts.items[0].movedCount,moved);
    assert.equal(facts.items[0].plannedCount,stored?1:null);
    if(phase==='changed')assert.equal(facts.reason,'inventoryChanged');
    assert.equal(clock.pendingCount,0);
  }
});

for(const phase of ['normal','window','empty','playerChanged','cancel','slotOutside','foreignCursor','closeEarly','replaced','newGeneration','closeError']){
  test('先绑定玩家和窗口代次，再等待容器全量回包，最后使用同一个控制租约 '+phase,async()=>{
    const data=states(),clock=new FakeClock(),abort=new AbortController();
    /** @type {Context} */
    const context={sessionRef:'A',epoch:1,dimensionEpoch:1,executionGeneration:1,clock,
      contextRef:'arrange-ctx',parentContextRef:null,authorizationScope:{botRef:'A',permissions:['interact','window','view']},
      deadlineMonoMs:200,operationDeadlineMonoMs:200,signal:abort.signal,operationRef:'arrange'};
    const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */({});
    const held=/** @type {import('../src/contracts/kernel.js').ControlLease} */({});
    let state=data.player,entered=0,moved=0,closed=0;
    const port=createContainerArrangement({getDomain:()=>domain,valid:()=>!abort.signal.aborted,canAct:()=>true,
      snapshot:()=>state,
      async visit(point,owner,scope){
        assert.deepEqual(point,position);assert.equal(owner,context);
        if(!scope.current())return scope.reject('windowChanged','unmet');
        return scope.run(held,'minecraft:chest',scope.current);
      },
      async open(_point,owner,lease){
        assert.equal(owner,context);assert.equal(lease,held);entered++;
        state={...data.menu,lastFullSequence:null};
        return createActionResult('achieved',{windowRef:'chest',sentToServer:true});
      },
      prepare(input,lease){
        assert.equal(input.windowRef,'chest');assert.equal(lease,held);
        return async owner=>{
          assert.equal(owner,context);assert.equal(state.lastFullSequence,3);moved++;
          return createActionResult('achieved',{sentToServer:true,requestedSlots:2,matchedSlots:2,changedSlots:[0,27],
            remainingSlots:[],reason:null,message:null});
        };
      },
      async close(ref,owner,lease){
        assert.equal(owner,context);assert.equal(lease,held);assert.equal(ref,'chest');
        closed++;
        if(phase==='closeError'){clock.advanceTo(200);throw new Error('关闭窗口时已到期');}
        return windowCloseResult('achieved',true,true,0,null);
      }});
    const execute=port.prepare({layout:phase==='slotOutside'?[{slot:90,count:0}]:layout,container:position});
    if(phase==='window')state={...state,generation:11};
    const action=execute(context);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(moved,0);
    if(phase==='cancel')abort.abort();
    else if(phase==='empty')clock.advanceTo(200);
    else if(phase!=='window'){
      if(phase==='playerChanged')data.opened[27]=data.stack(2);
      state=data.menu;
      if(phase==='foreignCursor')state={...state,cursor:data.stack(1)};
      if(phase==='closeEarly')state={...data.player,generation:11};
      if(phase==='replaced')state={...state,windowRef:'other',generation:11};
      if(phase==='newGeneration')state={...state,generation:11};
      port.observe();
    }
    const result=await action;
    assert.equal(entered,['window','slotOutside'].includes(phase)?0:1);
    assert.equal(moved,['normal','closeError'].includes(phase)?1:0);
    assert.equal(closed,['playerChanged','normal','closeError'].includes(phase)?1:0);
    assert.equal(result.outcome,phase==='normal'?'achieved':phase==='closeError'?'unknown':'unmet');
    const facts=/** @type {import('../src/contracts/arrangement.js').ArrangeData} */(result.data);
    if(phase==='closeError'){
      assert.equal(facts.access,'unconfirmed');assert.equal(facts.sentToServer,true);
      assert.equal(facts.matchedSlots,2);assert.deepEqual(facts.changedSlots,[0,27]);
    }
    if(phase==='slotOutside'){
      assert.equal(facts.reason,'invalidSlots');assert.equal(facts.access,'not_sent');assert.equal(facts.sentToServer,false);
    }
    if(phase==='foreignCursor'){
      assert.equal(facts.reason,'cursorOccupied');assert.equal(facts.access,'open');assert.equal(facts.sentToServer,false);
    }
    if(['closeEarly','replaced','newGeneration'].includes(phase)){
      assert.equal(facts.reason,'windowChanged');assert.equal(facts.access,'changed');assert.equal(facts.sentToServer,false);
    }
    assert.equal(clock.pendingCount,0);
  });
}
