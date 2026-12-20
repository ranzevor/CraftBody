import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { classificationProperties, classificationSchema, classificationSlotLimit } from '../src/contracts/inventory-classification.js';
import { createMcpStdioServer, mcpProtocolVersion } from '../src/adapters/mcp/stdio.js';
import { createWebRequestJournal, webRequestFingerprint } from '../src/management/requestJournal.js';
import { PlayerToolError } from '../src/application/playerTools.js';
import { classifyInventory } from '../src/inventory/classification.js';
import { inventoryTransactionSnapshot } from '../src/inventory/inventoryTransactionSnapshot.js';
import { planArrangement } from '../src/inventory/arrangement.js';
import { createWindowInventory } from '../src/inventory/windowInventory.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/player-inventory.js').PlayerInventorySnapshot} Player */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {Record<number,Stack|'unknown'>} Contents */
const scope = {sessionRef:'inventory',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
const closed = {scope,generation:0,revision:0,lastSequence:1,window:null};
const ajv = new Ajv2020({strict:true});
const valid = ajv.compile(classificationSchema);
const accepts = ajv.compile({type:'object',properties:classificationProperties,additionalProperties:false});

/** @param {string} name @param {number} count @param {Record<string,unknown>} [components] @returns {Stack} */
function stack(name,count,components={max_stack_size:64}) {
  return Object.freeze({id:name.includes(':') ? name : 'minecraft:'+name,count,patch:[],
    components:Object.entries(components).map(([key,value])=>({type:'minecraft:'+key,value}))});
}
/** @param {number} slot @param {Stack|'unknown'|undefined} value @param {number} [windowId] @param {number} [sequence] @returns {Slot} */
function entry(slot,value,windowId=0,sequence=2) {
  const source = Object.freeze({sequence,kind:/** @type {const} */('windowItems'),windowId,stateId:0,slot});
  if (value === 'unknown') return Object.freeze({kind:'unresolved',value:null,reason:'itemStackUnavailable',source});
  if (!value) return Object.freeze({kind:'empty',value:Object.freeze({kind:'empty'}),reason:null,source});
  return Object.freeze({kind:'resolved',value,reason:null,source});
}
/** @param {Contents} [items] @param {number|null} [externalWindowId] @returns {Player} */
function inventory(items={},externalWindowId=null) {
  const slots = Object.freeze(Array.from({length:46},(_,i)=>entry(i,items[i])));
  const unresolvedSlots = slots.flatMap((value,index)=>value.kind==='unresolved' ? [index] : []);
  return Object.freeze({scope,revision:1,lastSequence:2,lastFullSequence:2,stateId:0,externalWindowId,
    slots,cursor:entry(-1,undefined),selected:0,lastSelectedInput:null,unresolvedSlots,
    complete:!unresolvedSlots.length,cursorResolved:true});
}
/** @param {Contents} items @param {string|number} [menu] @param {typeof scope} [owner] */
function storage(items,menu='generic_9x3',owner=scope) {
  const port = createWindowInventory({scope:owner,isCurrent:()=>true});
  const kind = typeof menu === 'string' ? {kind:'menu',menuType:'minecraft:'+menu,columns:null,entityId:null} :
    {kind:'horse',menuType:null,columns:menu,entityId:42};
  const opened = port.open({...kind,windowId:7,sequence:1,title:null});
  assert.ok(opened.window);
  const request = {windowRef:opened.window.windowRef};
  const contents = Array.from({length:opened.window.layout.slotCount},(_,i)=>entry(i,items[i],7));
  const windows = port.applyItems({windowId:7,sequence:2,stateId:0,items:contents,cursor:entry(-1,stack('stone',7),7)});
  return {port,opened,windows,request,player:{...inventory({9:stack('stone',28)},7),scope:owner}};
}

test('按有效组件而非差量和数量分组，保留逐槽数量，样本直接用于排列',()=>{
  const left = stack('stone',2,{max_stack_size:16,custom_name:{text:'甲'}});
  const right = stack('stone',4,{custom_name:{text:'甲'},max_stack_size:16});
  const player = inventory({0:stack('stone',5),8:stack('stone',6),9:left,10:stack('stone',3,{max_stack_size:16,custom_name:{text:'乙'}}),
    44:{...right,patch:[{type:'minecraft:repair_cost',removed:true}]},45:stack('apple',1,{max_stack_size:64,food:{nutrition:4}})});
  const data = classifyInventory({},player,closed);
  assert.ok(valid(data));
  assert.equal(data.status,'complete');
  assert.equal(data.windowRef,null);
  assert.equal(data.groups.length,3);
  assert.deepEqual(data.emptySlots,Array.from({length:33},(_,i)=>11+i));
  assert.deepEqual(data.unknownSlots,[]);
  const [a,b,apple] = data.groups;
  assert.deepEqual(a,{item:'minecraft:stone',count:6,maxStackSize:16,likeSlot:9,food:false,stackable:true,
    durable:false,container:false,stacks:[{slot:9,count:2},{slot:44,count:4}]});
  assert.deepEqual([b.likeSlot,b.count,apple.likeSlot,apple.food],[10,3,null,true]);
  assert.ok(a.likeSlot !== null && b.likeSlot !== null);
  const plan = planArrangement({layout:[{slot:9,item:b.item,count:b.count,likeSlot:b.likeSlot},
    {slot:10,item:a.item,count:a.count,likeSlot:a.likeSlot},{slot:44,count:0}]},inventoryTransactionSnapshot(player,closed));
  assert.ok(plan.ok);
  assert.equal(player.slots[9]?.value,left);
  assert.ok(Object.isFrozen(a.stacks) && Object.isFrozen(a.stacks[0]));
  assert.ok(!JSON.stringify(data).includes('甲'));
  assert.equal(valid({...data,groups:[{...a,components:left.components}]}),false);
});

test('精确筛选不跨命名空间，嵌套组件和附魔次序沿用库存等价规则',()=>{
  const levels = [{id:'minecraft:fortune',level:1},{id:'minecraft:mending',level:1}];
  /** @param {number} amount @param {boolean} reverse */
  const box = (amount,reverse)=>stack('shulker_box',1,{max_stack_size:1,container:[stack('stone',amount)],
    enchantments:{levels:reverse ? [...levels].reverse() : levels,showInTooltip:true}});
  const player = inventory({9:box(2,false),10:box(2,true),11:box(1,false),12:stack('other:shulker_box',1)});
  const data = classifyInventory({item:'shulker_box'},player,closed);
  assert.equal(data.status,'complete');
  assert.deepEqual(data.groups.map(g=>[g.item,g.count,g.likeSlot,g.container]),[
    ['minecraft:shulker_box',2,9,true],['minecraft:shulker_box',1,11,true]]);
  assert.ok(!data.emptySlots.includes(12));
  assert.deepEqual(classifyInventory({item:'minecraft:shulker_box'},player,closed),data);
  assert.equal(classifyInventory({item:'other:shulker_box'},player,closed).groups?.length,1);
  assert.deepEqual(classifyInventory({item:'box'},player,closed).groups,[]);
  for (const input of [{item:''},{item:'*'},{item:'stone '},{windowRef:''},{slot:9},{item:null}]) assert.equal(accepts(input),false);
  assert.ok(accepts({}) && accepts({item:'other:box',windowRef:'chest'}));
});

test('由有效组件判定食物、耐久、堆叠和收纳，不推断当前能吃或可移动',()=>{
  const data = classifyInventory({},inventory({
    9:stack('apple',1,{}),10:stack('stone',1,{max_stack_size:1,food:{nutrition:3}}),
    11:stack('stone',1,{max_stack_size:1,max_damage:50,damage:0}),
    12:stack('stone',1,{max_stack_size:1,max_damage:50,damage:0,unbreakable:{}}),
    13:stack('stone',2,{max_stack_size:16,bundle_contents:[]}),
    14:stack('dirt',100),15:stack('dirt',6),16:stack('stone',1,{max_stack_size:0}),
    17:{...stack('wheat',1),components:[{type:'minecraft:damage',value:0},{type:'minecraft:damage',value:1}]}
  }),closed);
  assert.equal(data.status,'partial');
  assert.ok(valid(data));
  assert.deepEqual(data.unknownSlots,[16,17]);
  assert.deepEqual(data.groups.map(g=>[g.food,g.durable,g.stackable,g.container]),[
    [false,false,false,false],[true,false,false,false],[false,true,false,false],
    [false,false,false,false],[false,false,true,true],[false,false,true,false]]);
  assert.deepEqual([data.groups[0].maxStackSize,data.groups[5].count,data.groups[5].likeSlot],[1,106,15]);
});

test('未同步、部分覆盖与完整空库存分开表达，筛选不能消除未知槽',()=>{
  const player = inventory({4:'unknown',9:stack('stone',3),10:'unknown'});
  const absent = classifyInventory({},null,null);
  assert.ok(valid(absent));
  assert.deepEqual(absent,{status:'unavailable',reason:'inventoryUnavailable',windowRef:null,groups:null,emptySlots:null,unknownSlots:null});
  assert.deepEqual(classifyInventory({},{...player,lastFullSequence:null},closed),absent);
  const partial = classifyInventory({item:'apple'},player,closed);
  assert.equal(partial.status,'partial');
  assert.deepEqual([partial.reason,partial.groups,partial.unknownSlots],['itemStackUnavailable',[],[10]]);
  assert.equal(partial.emptySlots.length,35);
  assert.ok(valid(partial));
  assert.equal(valid({...partial,status:'complete',reason:null}),false);
  assert.equal(valid({...partial,unknownSlots:[]}),false);
  const empty = classifyInventory({},inventory({4:'unknown'}),closed);
  assert.deepEqual([empty.status,empty.groups,empty.emptySlots?.length],['complete',[],37]);
});

test('只读当前具名存储窗口，拒绝其他角色、已关窗口和复用编号的旧引用',()=>{
  const {port,opened,windows,request,player} = storage({0:stack('stone',3),26:stack('stone',5),27:stack('stone',28),62:'unknown'});
  assert.equal(classifyInventory({},player,windows).reason,'externalWindowActive');
  assert.equal(classifyInventory({},player,closed).reason,'externalWindowActive');
  assert.equal(classifyInventory(request,player,opened).reason,'inventoryUnavailable');
  const data = classifyInventory(request,player,windows);
  assert.equal(data.status,'complete');
  assert.equal(data.windowRef,request.windowRef);
  assert.deepEqual(data.groups.map(g=>[g.likeSlot,g.count,g.stacks]),[[0,8,[{slot:0,count:3},{slot:26,count:5}]]]);
  assert.equal(data.emptySlots.length,25);
  assert.equal(port.snapshot(),windows);
  assert.equal(classifyInventory(request,{...player,externalWindowId:9},windows).reason,'windowChanged');
  for (const changed of [{sessionRef:'other'},{epoch:2},{configurationEpoch:2},{dimensionEpoch:2},{entityRevision:2}]) {
    const result = classifyInventory(request,player,{...windows,scope:{...scope,...changed}});
    assert.equal(result.reason,'windowChanged');
    assert.equal(result.groups,null);
  }
  assert.equal(classifyInventory(request,player,port.close({sequence:3,windowId:7})).reason,'windowChanged');
  const next = port.open({sequence:4,windowId:7,kind:'menu',menuType:'minecraft:generic_9x3',columns:null,entityId:null,title:null});
  assert.equal(classifyInventory(request,player,next).reason,'windowChanged');
  assert.ok(next.window);
  const synced = port.applyItems({sequence:5,windowId:7,stateId:0,cursor:entry(-1,undefined,7,5),
    items:Array.from({length:next.window.layout.slotCount},(_,i)=>entry(i,i===2 ? stack('apple',6) : undefined,7,5))});
  assert.equal(classifyInventory(request,player,synced).reason,'windowChanged');
  const current = classifyInventory({windowRef:next.window.windowRef},player,synced);
  assert.equal(current.status,'complete');
  assert.deepEqual(current.groups.map(group=>[group.item,group.count]),[['minecraft:apple',6]]);
  port.dispose();
});

test('排除工作站、马匹鞍具与重复背包，容器未解析槽单独报告',()=>{
  for (const menu of ['crafting','furnace','crafter_3x3','merchant','lectern']) {
    const {request,player,windows} = storage({0:stack('stone',10)},menu);
    assert.equal(classifyInventory(request,player,windows).reason,'unsupportedWindow');
  }
  const horse = storage({0:stack('saddle',1),1:stack('leather_horse_armor',1),2:stack('stone',6),4:'unknown',5:stack('apple',2)},1);
  const data = classifyInventory(horse.request,horse.player,horse.windows);
  assert.equal(data.status,'partial');
  assert.deepEqual([data.groups.map(g=>[g.likeSlot,g.count]),data.emptySlots,data.unknownSlots],[[[2,6]],[3],[4]]);
  const large = storage({},31);
  assert.equal(classifyInventory(large.request,large.player,large.windows).reason,'windowTooLarge');
  const box = storage({0:stack('red_shulker_box',1,{container:[]}),1:stack('stone',2)},'shulker_box');
  const samples = classifyInventory(box.request,box.player,box.windows);
  assert.deepEqual(samples.groups?.map(group=>group.likeSlot),[null,1]);
});

test('大量同名变体耗尽比较预算后保留已知槽，组件正文不进入玩家结果',()=>{
  const text = 'x'.repeat(9000);
  /** @type {Contents} */ const items = {44:stack('apple',4)};
  for (let slot=9;slot<44;slot++) items[slot] = stack('stone',1,{custom_model_data:slot,custom_name:{text}});
  const player = inventory(items);
  const data = classifyInventory({},player,closed);
  assert.equal(data.status,'partial');
  assert.equal(data.reason,'classificationLimit');
  assert.ok(valid(data));
  assert.ok(data.unknownSlots.length > 0 && data.groups.length > 2);
  assert.deepEqual([...data.groups.flatMap(group=>group.stacks.map(s=>s.slot)),...data.unknownSlots].sort((a,b)=>a-b),
    Array.from({length:36},(_,i)=>i+9));
  assert.ok(!JSON.stringify(data).includes(text));
  const filtered = classifyInventory({item:'apple'},player,closed);
  assert.equal(filtered.status,'complete');
  assert.equal(filtered.groups[0].count,4);
});

test('玩家应用按角色绑定同编号的不同窗口，拒绝无效筛选和越界参数',async t=>{
  const game = playerApplicationFixture();
  t.after(game.close);
  const signal = new AbortController().signal;
  const roles = /** @type {any} */ (await game.application.call('get_game_context',{intent:'roles'},{requestKey:'roles',signal}));
  /** @type {object[]} */ const selections = [];
  const windows = game.bots.map((bot,index)=>{
    const view = storage({0:stack('stone',index+1),2:stack('apple',5)},'hopper',bot.inventory.snapshot().scope);
    t.after(()=>{view.port.dispose();});
    const classify = (/** @type {Parameters<typeof classifyInventory>[0]} */ selection)=>{
      selections.push(selection);
      return classifyInventory(selection,view.player,view.windows);
    };
    Object.assign(bot,{observations:{...bot.observations,classify}});
    return view;
  });
  /** @param {Record<string,unknown>} args */
  const read = async args=>/** @type {any} */ (await game.application.call('inspect_inventory',{intent:'classify',...args},
    {requestKey:'read',signal}));
  const [a,b] = windows, roleRef = roles.data.roles[1].roleRef;
  const filter = {item:'stone',...b.request};
  const first = await read({...a.request,item:'stone'});
  const second = await read({...filter,roleRef});
  assert.deepEqual(first.data.groups.map((/** @type {{count:number}} */ g)=>g.count),[1]);
  assert.deepEqual(second.data.groups.map((/** @type {{count:number}} */ g)=>g.count),[2]);
  assert.deepEqual(selections,[{item:'stone',...a.request},filter]);
  for (const args of [{roleRef,...a.request},b.request]) {
    const result = await read(args);
    assert.deepEqual(result.data,{status:'unavailable',reason:'windowChanged',windowRef:null,groups:null,emptySlots:null,unknownSlots:null});
  }
  assert.equal((await read({})).data.reason,'externalWindowActive');
  for (const fields of [{item:''},{item:null},{item:'*'},{item:'minecraft:stone '},{item:'a'.repeat(201)},
    {windowRef:''},{windowRef:'x'.repeat(201)},{windowRef:7},{slot:9},{limit:1},{likeSlot:9},{open:true}]) {
    await assert.rejects(read(fields),error=>error instanceof PlayerToolError && error.code==='invalidParameters');
  }
  assert.equal(selections.length,5);
});

test('最大分类结果通过真实玩家入口、Web 请求限额与 MCP 双份封装，不创建动作',async t=>{
  /** @type {Contents} */ const items = {};
  for (let slot=2;slot<classificationSlotLimit+2;slot++) {
    items[slot] = stack('custom:'+String(slot).padStart(193,'x'),2147483647,{max_stack_size:2147483647});
  }
  const {request,player,windows} = storage(items,30);
  const data = classifyInventory(request,player,windows);
  assert.ok(valid(data));
  assert.equal(data.status,'complete');
  assert.equal(data.groups.length,classificationSlotLimit);
  const game = playerApplicationFixture(), bot = game.bots[0], revision = bot.queue.getRevision();
  const classify = (/** @type {Parameters<typeof classifyInventory>[0]} */ selection)=>classifyInventory(selection,player,windows);
  Object.assign(bot,{observations:{...bot.observations,classify}});
  const params = {name:'inspect_inventory',arguments:{intent:'classify',...request}};
  const input = new PassThrough(), output = new PassThrough();
  const server = createMcpStdioServer({application:game.application,input,output,clock:game.clock,onClose:game.close});
  const journal = createWebRequestJournal({cancel:game.application.cancelRequest});
  t.after(async()=>{journal.dispose();await server.dispose();input.destroy();output.destroy();});
  const ticket = journal.begin('classify',webRequestFingerprint('POST','/api/player/call',params));
  const web = await game.application.call(params.name,params.arguments,{requestKey:'classify',signal:ticket.signal});
  assert.deepEqual(web,{kind:'result',outcome:'achieved',data});
  ticket.complete({status:200,body:{ok:true,result:web}});
  assert.deepEqual((await ticket.done).body.result,web);

  /** @param {object} message */
  const send = message=>input.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  const initialized = once(output,'data');
  send({method:'initialize',id:1,params:{protocolVersion:mcpProtocolVersion,capabilities:{},clientInfo:{name:'classification',version:'1'}}});
  await initialized;
  send({method:'notifications/initialized'});
  const response = once(output,'data');
  const id = '\u0000'.repeat(85);
  send({method:'tools/call',id,params});
  const [bytes] = await response;
  assert.ok(bytes.length <= 262144);
  const mcp = JSON.parse(bytes.toString('utf8'));
  assert.equal(mcp.id,id);
  assert.deepEqual(mcp.result.structuredContent,web);
  assert.deepEqual(JSON.parse(mcp.result.content[0].text),web);
  assert.equal(bot.queue.getRevision(),revision);
});
