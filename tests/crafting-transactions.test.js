import test from 'node:test';
import assert from 'node:assert/strict';
import { createCraftingControl } from '../src/bootstrap/craftingControl.js';
import { createInventoryTransactions, qualifiesCraftingClick } from '../src/inventory/inventoryTransactions.js';
import { inventoryStackState } from '../src/inventory/inventoryItem.js';
import { menuWindowLayout } from '../src/inventory/windowLayout.js';
import { workstationSource } from '../src/inventory/workstationRecovery.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryClickCommand} Command */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryClickFence} Fence */
/** @param {string} name @param {number} [count] @param {string} [label] */
function item(name,count=1,label){
  const components=/** @type {{type:string,value:unknown}[]} */([{type:'minecraft:max_stack_size',value:64}]);
  if(label)components.push({type:'minecraft:custom_name',value:label});
  return {id:'minecraft:'+name,count,components,patch:label?[{type:'minecraft:custom_name',removed:false,value:label}]:[]};
}
/** @param {string[]} names */const ing=(...names)=>({alternatives:names.map(n=>item(n)),itemIds:names.map(n=>'minecraft:'+n)});
const bread={id:'minecraft:bread',type:'minecraft:crafting_shaped',kind:'shaped',width:3,height:1,ingredients:[ing('wheat'),ing('wheat'),ing('wheat')],result:item('bread')};
const planks={id:'minecraft:oak_planks',type:'minecraft:crafting_shapeless',kind:'shapeless',ingredients:[ing('oak_log')],result:item('oak_planks',4)};
const dye={id:'test:dye',type:'minecraft:crafting_shapeless',kind:'shapeless',ingredients:[ing('red_dye','blue_dye'),ing('red_dye')],result:item('purple_dye',2)};
const bucket={id:'test:bucket',type:'minecraft:crafting_shapeless',kind:'shapeless',ingredients:[ing('milk_bucket')],result:item('sugar')};
const stick={id:'minecraft:stick',type:'minecraft:crafting_shaped',kind:'shaped',width:1,height:2,ingredients:[ing('oak_planks'),ing('oak_planks')],result:item('stick',4)};
const bambooStick={...stick,id:'minecraft:stick_from_bamboo_item',ingredients:[ing('bamboo'),ing('bamboo')],result:item('stick')};
const honey={id:'minecraft:honey_block',type:'minecraft:crafting_shaped',kind:'shaped',width:2,height:2,ingredients:Array.from({length:4},()=>ing('honey_bottle')),result:item('honey_block')};
const bottles={...bucket,id:'test:bottles',ingredients:[ing('honey_bottle')],result:item('glass_bottle')};
const mixedLogs={...planks,id:'test:mixed_logs',type:'minecraft:crafting_shaped',kind:'shaped',width:1,height:1,ingredients:[ing('oak_log','birch_log')]};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
/** @param {Record<number,Stack>} initial @param {{guarded?:boolean,deferTake?:boolean,noPreview?:boolean,wrongRemainder?:boolean,sessionRef?:string,duplicate?:boolean,extraRecipes?:readonly import('../src/contracts/recipes.js').Recipe[],offhand?:Stack,selected?:number,beforeSend?:(slot:number)=>void,
 * fullStore?:boolean,storing?:(slot:number,update:(i:number,value:Stack|null)=>void)=>void}} [options] */
function fixture(initial,options={}){
  const clock=new FakeClock(),controller=new AbortController(),scope=Object.freeze({sessionRef:options.sessionRef??'craft-A',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1});
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */({...scope,signal:controller.signal,clock,deadlineMonoMs:2000,operationRef:'craft'}));
  const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */(/** @type {unknown} */({state:'granted'}));
  const layout=menuWindowLayout('minecraft:crafting');
  /** @param {number} slot @param {Stack|null} value @param {number} sequence @param {'setSlot'|'windowItems'} [kind] @returns {Slot} */
  function entry(slot,value,sequence,kind='setSlot'){return Object.freeze({kind:value?'resolved':'empty',value:value??Object.freeze({kind:'empty'}),reason:null,
    source:Object.freeze({kind,windowId:slot<0&&kind==='setSlot'?-1:2,slot,stateId:sequence,sequence})});}
  /** @type {Snapshot} */let state={scope,windowId:2,windowRef:'counter',generation:1,stateId:1,lastFullSequence:1,lastSequence:1,
    layout,slots:Array.from({length:46},(_,i)=>entry(i,initial[i]??null,1)),cursor:entry(-1,null,1)};
  const recipes=/** @type {any} */(Object.freeze([bread,planks,dye,bucket,stick,bambooStick,honey,...(options.extraRecipes??[]),...(options.duplicate?[{...bread,id:'test:duplicate'}]:[])]));
  let revision=1,valid=true,delayed=()=>{};
  let selected=options.selected??0,serverOffhand=options.offhand??null;
  /** @type {Command[]} */const writes=[];
  /** @type {import('../src/contracts/inventory-transaction.js').InventoryClickResult[]} */const proofs=[];
  /** @type {ReturnType<typeof createInventoryTransactions>} */let service;
  /** @param {number} slot @param {Stack|null} value */
  function update(slot,value){
    const seq=state.lastSequence+1,row=entry(slot,value,seq);
    state={...state,lastSequence:seq,stateId:seq,...(slot<0?{cursor:row}:{slots:state.slots.map((v,i)=>i===slot?row:v)})};
    service?.observe();
  }
  /** @param {number} i */const stack=i=>inventoryStackState(i<0?state.cursor:state.slots[i]).stack;
  /** @param {Stack|null} input @param {number} count */const counted=(input,count)=>input&&count>0?{...input,count}:null;
  function match(){
    const used=Array.from({length:9},(_,i)=>i+1).filter(i=>stack(i));
    const ids=used.map(i=>stack(i)?.id??'');
    const result=options.noPreview?null:used.length===3&&ids.every(id=>id==='minecraft:wheat')&&used[0]%3===1&&used[1]===used[0]+1&&used[2]===used[0]+2?bread.result:
      used.length===1&&(ids[0]==='minecraft:oak_log'||ids[0]==='minecraft:birch_log'&&options.extraRecipes?.includes(mixedLogs))?planks.result:
      used.length===2&&ids.every(id=>['minecraft:red_dye','minecraft:blue_dye'].includes(id))&&ids.includes('minecraft:red_dye')?dye.result:
      used.length===1&&ids[0]==='minecraft:milk_bucket'?bucket.result:
      used.length===1&&ids[0]==='minecraft:honey_bottle'&&options.extraRecipes?.includes(bottles)?bottles.result:
      used.length===2&&used[1]===used[0]+3&&ids.every(id=>id==='minecraft:oak_planks')?stick.result:
      used.length===2&&used[1]===used[0]+3&&ids.every(id=>id==='minecraft:bamboo')?bambooStick.result:
      used.length===4&&ids.every(id=>id==='minecraft:honey_bottle')&&used[1]===used[0]+1&&used[2]===used[0]+3&&used[3]===used[0]+4?honey.result:null;
    return {used,result};
  }
  /** @param {Command} command */
  function acknowledge(command){
    const {slot,button}=command,held=stack(-1),target=stack(slot);
    if(slot===0){
      const {used,result}=match();assert.ok(result);assert.equal(held,null);assert.equal(button,0);
      const spill=used.filter(i=>{const s=stack(i);return s?.id==='minecraft:honey_bottle'&&s.count>1;}).length;
      const mutations=used.map(i=>{const v=stack(i);assert.ok(v);
        return {slot:i,value:v.count>1?counted(v,v.count-1):v.id==='minecraft:milk_bucket'?item('bucket',1,options.wrongRemainder?'别处的桶':undefined):v.id==='minecraft:honey_bottle'?item('glass_bottle'):null};});
      update(0,used.every(i=>(stack(i)?.count??0)>1)?result:null);update(-1,result);
      const remaining=()=>{for(const m of mutations)update(m.slot,m.value);
        for(let n=0;n<spill;n++){
          const held=37+selected,fits=(/** @type {Stack|null} */ v)=>v?.id==='minecraft:glass_bottle'&&v.patch?.length===0&&v.count<64;
          if(fits(stack(held))){update(held,item('glass_bottle',(stack(held)?.count??0)+1));continue;}
          if(fits(serverOffhand)){serverOffhand=item('glass_bottle',(serverOffhand?.count??0)+1);continue;}
          const slots=Array.from({length:36},(_,i)=>i+10);
          const dest=slots.find(i=>fits(stack(i)))??slots.find(i=>!stack(i));assert.notEqual(dest,undefined);
          if(dest!==undefined)update(dest,item('glass_bottle',(stack(dest)?.count??0)+1));
        }
        update(0,match().result);};
      if(options.deferTake)delayed=remaining;else remaining();return;
    }
    if(!held){assert.ok(target);const n=button===0?target.count:Math.ceil(target.count/2);
      update(slot,counted(target,target.count-n));update(-1,counted(target,n));}
    else{assert.ok(!target||target.id===held.id);const put=Math.min(64-(target?.count??0),button===0?held.count:1);
      if(slot>=10)options.storing?.(slot,update);
      const placed=counted(held,(target?.count??0)+put),left=counted(held,held.count-put);
      if(slot>=10&&options.fullStore){
        const seq=state.lastSequence+1;
        const slots=state.slots.map((_,i)=>{
          const item=i===slot?placed:stack(i);
          return entry(i,item?{...item}:null,seq,'windowItems');
        });
        state={...state,slots,stateId:seq,lastFullSequence:seq,lastSequence:seq,cursor:entry(-1,left,seq,'windowItems')};
        service.observe();
      }else{update(slot,placed);update(-1,left);}}
    if(slot<10)update(0,match().result);
  }
  service=createInventoryTransactions({snapshot:()=>state,validate:()=>valid?{valid:true}:{valid:false,reason:'stale'},
    recovery:options.guarded?{
      prepare:()=>assert.fail(),prepareWorkstation:(token,ctx,l)=>{
        assert.notEqual(workstationSource(token,ctx,l,state),null);return token;
      },
      validate:()=>({valid:true}),send:async()=>assert.fail(),release:()=>{}
    }:undefined,
    sendClick:async(command,ctx,l,fence)=>{
      options.beforeSend?.(command.slot);
      if(!fence.beforeSend())return {status:'notSent'};
      if(command.slot<10){const window=/** @type {any} */({scope:{...scope},generation:state.generation,window:{layout,generation:1,windowId:2,windowRef:state.windowRef}});
        assert.equal(qualifiesCraftingClick(fence,command,ctx,l,window),true);
        assert.equal(qualifiesCraftingClick({},command,ctx,l,window),false);}
      writes.push(command);setImmediate(()=>acknowledge(command));return {status:'sent',effectRef:{}};
    }});
  update(0,match().result);
  const ports={recipes:()=>({received:true,complete:true,recipes,sessionEpoch:1,configurationEpoch:1,revision,unresolvedRecipeIds:[],budgetUsage:null}),
    current:()=>valid,remainder:(/** @type {string} */id)=>id==='minecraft:milk_bucket'?'minecraft:bucket':id==='minecraft:honey_bottle'?'minecraft:glass_bottle':null,
    defaultMaxStackSize:()=>64,selectedHotbar:()=>selected,
    confirm:(/** @type {import('../src/contracts/inventory-transaction.js').InventoryClickResult} */ click)=>{assert.ok(!proofs.includes(click));proofs.push(click);}};
  return {service,context,lease,clock,scope,controller,ports,writes,proofs,stack,read:()=>state,
    select:(/** @type {number} */ index)=>{selected=index;},offhand:()=>serverOffhand,
    unresolve:(/** @type {number} */ slot)=>{state={...state,slots:state.slots.map((old,i)=>i===slot?{kind:'unresolved',value:null,reason:'itemStackUnavailable',source:/** @type {Slot} */(old).source}:old)};},
    reconfigure:()=>{revision++;},replace:()=>{state={...state,generation:state.generation+1};service.observe();},release:()=>delayed(),close:()=>{valid=false;controller.abort();service.dispose();},
    craft:(/** @type {import('../src/contracts/inventory-transaction.js').CraftRequest} */req)=>service.craft(req,context,lease,ports)};
}

test('组合制作逐批复核缺口，准备和真正取成品之前均可停止，已经确认的批次仍入包',async t=>{
  for(const phase of ['before','take','second','both']){
    let allowed=phase!=='before';
    const f=fixture({10:item('wheat',6)},{beforeSend:slot=>{if(slot===0&&phase==='take')allowed=false;}});
    t.after(f.close);
    const result=await f.service.craft({item:'minecraft:bread',craftBatches:2},f.context,f.lease,{
      ...f.ports,canProduce:(_state,stored)=>allowed&&(phase!=='second'||stored<1)
    });
    const completed=phase==='both'?2:phase==='second'?1:0;
    assert.equal(result.completedBatches,completed,phase);assert.equal(result.storedCount,completed,phase);
    assert.equal(f.writes.filter(w=>w.slot===0).length,completed,phase);
    if(phase==='before')assert.equal(f.writes.length,0);
    if(phase==='second')assert.equal(f.stack(10)?.count,3);
  }
});

test('预放在中格的指定小麦可拆给两端，不会让第二批被原格余量卡住',async t=>{
  for(const amount of [2,3]){
    const marked=item('wheat',amount,'指定'),sample=item('wheat',3,'指定');
    const f=fixture({2:marked,10:sample,11:item('wheat')});t.after(f.close);
    const rule={likeSlot:9};
    const result=await f.service.craft({item:'minecraft:bread',craftBatches:2,materials:{0:rule,2:rule}},f.context,f.lease,
      {...f.ports,materialSamples:new Map([[9,sample]])});
    assert.equal(result.status,'completed',result.reason??'');
    assert.equal(result.completedBatches,2);assert.equal(result.storedCount,2);
    assert.equal(f.writes.filter(w=>w.slot===0).length,2);
  }
});

test('首批两端均有原料时，为后续批次留用的中格余量先移入背包',async t=>{
  const sample=item('wheat',1,'指定');
  const f=fixture({1:sample,2:item('wheat',2,'指定'),3:sample,10:sample,11:item('wheat')});t.after(f.close);
  const result=await f.service.craft({item:'minecraft:bread',craftBatches:2,materials:{0:{likeSlot:9},2:{likeSlot:9}}},
    f.context,f.lease,{...f.ports,materialSamples:new Map([[9,sample]])});
  assert.equal(result.status,'completed',result.reason??'');assert.equal(result.storedCount,2);
});

test('同组件有多堆时，满包可优先耗尽小堆腾出产物槽，组件不符时不借用',async t=>{
  for(const matching of [true,false]){
    const sample=item('oak_log',3,'材料');
    const full=Object.fromEntries(Array.from({length:34},(_,i)=>[12+i,item('stone',64)]));
    const f=fixture({...full,10:sample,11:item('oak_log',1,matching?'材料':'保留')});t.after(f.close);
    const result=await f.service.craft({item:'minecraft:oak_planks',craftBatches:2,materials:{0:{likeSlot:9}}},
      f.context,f.lease,{...f.ports,materialSamples:new Map([[9,sample]])});
    if(matching){
      assert.equal(result.status,'completed',result.reason??'');assert.equal(f.writes[0].slot,11);
      assert.equal(result.storedCount,8);assert.equal(f.stack(11)?.count,8);assert.equal(f.stack(10)?.count,2);
    }else{
      assert.equal(result.status,'notSent');assert.equal(result.reason,'noOutputSpace');assert.equal(f.writes.length,0);
    }
  }
});

test('按原料位置锁定完整组件，玩家槽 9 和 44 分别映射工作台 10 和 45',async t=>{
  for(const slot of [9,44]){
    const original=item('wheat',3,'指定'),other=item('wheat',4,'保留');
    const f=fixture({[slot+1]:original,20:other});t.after(f.close);
    const sample={item:'wheat',likeSlot:slot};
    const req={item:'minecraft:bread',materials:{0:sample,1:sample,2:sample}};
    const samplePorts={...f.ports,materialSamples:new Map([[slot,item('wheat',1,'指定')]])};
    const result=await f.service.craft(req,f.context,f.lease,samplePorts);
    assert.equal(result.status,'completed',result.reason??'');assert.equal(result.storedCount,1);
    assert.deepEqual(result.consumed,[{item:'minecraft:wheat',count:3}]);
    assert.equal(f.stack(20)?.count,4);assert.equal(f.stack(20)?.components[1].value,'保留');
    assert.ok(!f.writes.some(click=>click.slot===20));
  }
});

test('首批自由位置不消耗下批唯一匹配的组件，整批缺货和样本变化均不发首击',async t=>{
  const special=item('wheat',2,'指定'),plain=item('wheat',4);
  const request={item:'minecraft:bread',craftBatches:2,materials:{0:{likeSlot:9}}};
  for(const mode of ['two','short','changed','missing']){
    const f=fixture({10:mode==='short'?item('wheat',1,'指定'):special,11:plain,12:item('wheat',1,'其他')});t.after(f.close);
    const samples=mode==='missing'?undefined:new Map([[9,mode==='changed'?plain:special]]);
    const result=await f.service.craft(request,f.context,f.lease,{...f.ports,materialSamples:samples});
    if(mode==='two'){
      assert.equal(result.status,'completed',result.reason??'');
      assert.equal(result.completedBatches,2);assert.equal(result.storedCount,2);
      assert.deepEqual(result.consumed,[{item:'minecraft:wheat',count:6}]);
      assert.equal(f.stack(12)?.components[1].value,'其他');
    }else{
      assert.equal(result.status,'notSent');assert.equal(f.writes.length,0);
      assert.equal(result.reason,mode==='short'?'materialsUnavailable':mode==='changed'?'materialsChanged':'materialSampleUnavailable');
    }
  }
});

test('指定可替代材料仍遵守服务端配方，无形重排保留原下标，原网格与样本冲突时不点击',async t=>{
  const a=fixture({3:item('red_dye'),10:item('red_dye'),11:item('blue_dye')});t.after(a.close);
  const mixed=await a.craft({item:'minecraft:purple_dye',recipeId:'test:dye',materials:{0:{item:'blue_dye'}}});
  assert.equal(mixed.status,'completed',mixed.reason??'');assert.equal(a.stack(10)?.count,1);
  assert.deepEqual(mixed.consumed.map(r=>r.item).sort(),['minecraft:blue_dye','minecraft:red_dye']);
  const b=fixture({1:item('wheat',1,'其他'),10:item('wheat',3,'指定')});t.after(b.close);
  const rule={item:'minecraft:wheat',likeSlot:9};
  const blocked=await b.service.craft({item:'minecraft:bread',materials:{0:rule,1:rule,2:rule}},b.context,b.lease,
    {...b.ports,materialSamples:new Map([[9,item('wheat',1,'指定')]])});
  assert.equal(blocked.status,'notSent');assert.equal(b.writes.length,0);
  const c=fixture({10:item('oak_log'),12:item('birch_log')},{extraRecipes:[mixedLogs]});t.after(c.close);
  /** @type {import('../src/contracts/craft-materials.js').CraftMaterials[]} */
  const incompatible=[{0:{item:'wheat'}},{1:{item:'oak_log'}}];
  for(const materials of incompatible){
    const wrong=await c.craft({item:'minecraft:oak_planks',materials});
    assert.equal(wrong.reason,'materialMismatch');assert.equal(wrong.status,'notSent');assert.equal(c.writes.length,0);
  }
  const chosen=await c.craft({item:'minecraft:oak_planks',materials:{0:{item:'birch_log'}}});
  assert.equal(chosen.status,'completed',chosen.reason??'');assert.equal(chosen.recipeId,'test:mixed_logs');
  assert.deepEqual(chosen.consumed,[{item:'minecraft:birch_log',count:1}]);assert.equal(c.stack(10)?.count,1);
});

test('真实窗口资格按服务器配方横排三份小麦，确认输入、产物与玩家入包',async t=>{
  const f=fixture({12:item('wheat',5,'农场留种')});t.after(f.close);
  const result=await f.craft({item:'minecraft:bread',craftBatches:1});
  assert.equal(result.status,'completed',result.reason??'');assert.equal(result.recipeId,bread.id);
  assert.equal(result.craftedCount,1);assert.equal(result.storedCount,1);assert.equal(result.completedBatches,1);
  assert.deepEqual(result.consumed,[{item:'minecraft:wheat',count:3}]);assert.deepEqual(result.remainders,[]);
  assert.equal(f.stack(12)?.count,2);assert.equal(f.stack(12)?.components[1].value,'农场留种');assert.equal(f.stack(-1),null);
  assert.equal(f.writes.filter(c=>c.slot===0).length,1);assert.equal(f.proofs.length,f.writes.length);
});

test('已有两份同格原木可连续制作；中间预览和光标先到不能确认消耗',async t=>{
  const f=fixture({5:item('oak_log',2,'命名原木')},{deferTake:true});t.after(f.close);
  const work=f.craft({item:'minecraft:oak_planks',craftBatches:2});for(let i=0;i<4;i++)await turn();
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].slot,0);assert.equal(f.stack(0)?.count,4);assert.equal(f.proofs.length,0);
  f.release();for(let i=0;i<8;i++)await turn();
  assert.equal(f.writes.filter(c=>c.slot===0).length,2);assert.equal(f.proofs.length,2);f.release();
  const result=await work;assert.equal(result.status,'completed',result.reason??'');assert.equal(result.craftedCount,8);assert.equal(result.storedCount,8);
  assert.equal(f.stack(10)?.count,8);assert.deepEqual(result.consumed,[{item:'minecraft:oak_log',count:2}]);
});

test('无序原料的替代匹配同时满足窄原料，单批副产物真实归还',async t=>{
  const a=fixture({2:item('red_dye'),20:item('blue_dye')}),b=fixture({8:item('milk_bucket')});t.after(a.close);t.after(b.close);
  const mixed=await a.craft({item:'minecraft:purple_dye',recipeId:'test:dye'}),remaining=await b.craft({item:'minecraft:sugar'});
  assert.equal(mixed.status,'completed',mixed.reason??'');assert.equal(mixed.storedCount,2);
  assert.deepEqual(mixed.consumed.map(r=>r.item).sort(),['minecraft:blue_dye','minecraft:red_dye']);
  assert.equal(remaining.status,'completed',remaining.reason??'');assert.deepEqual(remaining.remainders,[{item:'minecraft:bucket',count:1}]);
  assert.equal(b.stack(8),null);assert.equal(b.stack(-1),null);assert.equal(b.stack(11)?.id,'minecraft:bucket');
});

test('多产上限、总材料、非制作配方与满包在移动原料前拒绝',async t=>{
  const f=fixture({12:item('oak_log')});t.after(f.close);
  for(const req of [{item:'minecraft:oak_planks',minOutputCount:1},{item:'minecraft:oak_planks',craftBatches:2},
    {item:'minecraft:oak_planks',recipeId:'test:smelting'}]){
    const result=await f.craft(req);assert.equal(result.status,'notSent');assert.equal(f.writes.length,0);
  }
  assert.equal((await f.craft({item:'minecraft:oak_planks',minOutputCount:1,maxExtraOutput:3})).storedCount,4);
  const bag=Object.fromEntries(Array.from({length:36},(_,i)=>[i+10,item('stone',64)]));
  bag[10]=item('wheat',5);const full=fixture(bag);t.after(full.close);
  assert.equal((await full.craft({item:'minecraft:bread'})).reason,'noOutputSpace');assert.equal(full.writes.length,0);
});

test('无服务端产物、队头改配方或窗口、普通点击与制作专属反向槽均不能取产物',async t=>{
  const limited=fixture({12:item('wheat',3)},{noPreview:true});t.after(limited.close);
  const no=await limited.craft({item:'minecraft:bread'});assert.equal(no.status,'partial');assert.equal(no.storedCount,0);assert.ok(!limited.writes.some(c=>c.slot===0));
  for(const mutate of ['recipe','window']){
    const f=fixture({1:item('oak_log')},{beforeSend:()=>{if(mutate==='recipe')f.reconfigure();else f.replace();}});t.after(f.close);
    assert.equal((await f.craft({item:'minecraft:oak_planks'})).status,'notSent');assert.equal(f.writes.length,0);
  }
  const f=fixture({1:item('wheat',2)});t.after(f.close);
  await assert.rejects(f.service.click({slot:1,button:0},f.context,f.lease),/专用/);
  const before=f.read();assert.equal((await f.service.takeCraftingInput(0,f.context,f.lease,before,()=>true)).status,'notSent');
  assert.equal((await f.service.takeCraftingInput(1,f.context,f.lease,before,()=>false)).status,'notSent');
  assert.equal((await f.service.takeCraftingInput(1,f.context,f.lease,before,()=>true)).status,'confirmed');assert.equal(f.stack(-1)?.count,2);
});

test('堆叠蜂蜜瓶的余瓶先合入当前选中槽，副手在工作台不可见时只从单份格取产物',async t=>{
  const pre={1:item('honey_bottle',2),2:item('honey_bottle',2),4:item('honey_bottle',2),5:item('honey_bottle',2)};
  const bag=Object.fromEntries(Array.from({length:36},(_,i)=>[i+10,item('stone',64)]));
  bag[16]=item('glass_bottle',16);bag[17]=item('honey_block',16);
  const preferred=fixture({...bag,...pre,40:item('glass_bottle',60)},{selected:3,offhand:item('glass_bottle',8),guarded:true});
  t.after(preferred.close);
  const result=await preferred.craft({item:'minecraft:honey_block'});
  assert.equal(result.status,'completed',result.reason??'');
  assert.deepEqual(result.remainders,[{item:'minecraft:glass_bottle',count:4}]);
  assert.equal(preferred.stack(40)?.count,64);assert.equal(preferred.stack(16)?.count,16);
  assert.equal(preferred.stack(17)?.count,17);assert.equal(preferred.offhand()?.count,8);
  for(const selected of [item('stone',64),item('glass_bottle',61),item('glass_bottle',16,'命名瓶')]){
    const noRoom=fixture({...bag,...pre,37:selected},{offhand:item('glass_bottle',8)});t.after(noRoom.close);
    const refused=await noRoom.craft({item:'minecraft:honey_block'});
    assert.equal(refused.reason,'remainderDestinationUnavailable');assert.equal(noRoom.writes.length,0);
    assert.equal(refused.completedBatches,0);assert.equal(noRoom.stack(1)?.count,2);assert.equal(noRoom.offhand()?.count,8);
  }
  const off=fixture({...pre,16:item('glass_bottle',16)},{offhand:item('glass_bottle',8)});t.after(off.close);
  const safe=await off.craft({item:'minecraft:honey_block'});assert.equal(safe.status,'completed',safe.reason??'');
  assert.equal(off.stack(16)?.count,20);assert.equal(safe.storedCount,1);assert.ok([1,2,4,5].every(i=>off.stack(i)===null));
  assert.equal(off.offhand()?.count,8);
  const fromBag=fixture({...bag,11:item('honey_bottle',4)},{offhand:item('glass_bottle',8)});t.after(fromBag.close);
  const each=await fromBag.craft({item:'minecraft:honey_block'});
  assert.equal(each.status,'completed',each.reason??'');assert.equal(each.storedCount,1);assert.equal(fromBag.stack(11),null);
  assert.equal(fromBag.stack(16)?.count,20);assert.equal(fromBag.stack(17)?.count,17);assert.equal(fromBag.offhand()?.count,8);
});

test('成品与余件都是空瓶时各计一份，归还格不发生冲突',async t=>{
  const f=fixture({1:item('honey_bottle',2),37:item('glass_bottle')},{guarded:true,extraRecipes:[bottles]});
  t.after(f.close);
  const result=await f.craft({item:'minecraft:glass_bottle',recipeId:bottles.id});
  assert.equal(result.status,'completed',result.reason??'');
  assert.deepEqual([result.completedBatches,result.craftedCount,result.storedCount],[1,1,1]);
  assert.deepEqual(result.consumed,[{item:'minecraft:honey_bottle',count:1}]);
  assert.deepEqual(result.remainders,[{item:'minecraft:glass_bottle',count:1}]);
  assert.equal(f.stack(1),null);assert.deepEqual(f.stack(10),item('honey_bottle'));
  assert.equal(f.stack(37)?.count,3);assert.equal(f.stack(-1),null);
  assert.equal(f.writes.filter(c=>c.slot===0).length,1);assert.equal(f.service.hasWorkstationRecovery(f.context,f.lease),false);
});

test('余件与成品都为空瓶时，已有归还格可用则保留原料堆，发生冲突且无拆分空间则不点击',async t=>{
  const bag=Object.fromEntries(Array.from({length:36},(_,i)=>[i+10,item('stone',64)]));
  for(const separate of [false,true]){
    const f=fixture({...bag,1:item('honey_bottle',2),10:item('glass_bottle',separate?63:64),37:item('glass_bottle')},
      {guarded:true,extraRecipes:[bottles]});
    t.after(f.close);
    const result=await f.craft({item:'minecraft:glass_bottle'});
    assert.equal(result.status,separate?'completed':'notSent',result.reason??'');
    assert.deepEqual(f.writes.map(c=>c.slot),separate?[0,10]:[]);
    assert.equal(f.stack(1)?.count,separate?1:2);assert.equal(f.stack(10)?.count,64);
    assert.equal(f.stack(37)?.count,separate?2:1);assert.equal(f.stack(-1),null);
  }
});

const repair={type:'minecraft:repair_cost',value:3};
for(const [name,replacements] of Object.entries({
  换成命名瓶:[item('glass_bottle',1,'外来瓶')],换成石头:[item('stone')],清空:[null],数量改变:[item('glass_bottle',2)],
  修复费用改变:[{...item('glass_bottle'),components:[...item('glass_bottle').components,repair],patch:[{...repair,removed:false}]}],
  换回原值:[item('glass_bottle',1,'外来瓶'),item('glass_bottle')],同值重签:[item('glass_bottle')]
})){
  test('成品入包回执前余瓶'+name+'，只归还已确认的原余件',async t=>{
    let first=true;
    const f=fixture({1:item('honey_bottle'),11:item('honey_bottle'),37:item('glass_bottle')},{
      guarded:true,extraRecipes:[bottles],storing:(slot,update)=>{
        if(!first)return;
        first=false;assert.equal(slot,37);
        for(const next of replacements)update(1,next);
      }
    });t.after(f.close);
    const result=await f.craft({item:'minecraft:glass_bottle',craftBatches:2});
    const intact=name==='同值重签',batches=intact?2:1;
    assert.equal(result.status,intact?'completed':'partial',result.reason??'');
    assert.equal(result.reason,intact?null:'remainderChanged');
    assert.deepEqual([result.completedBatches,result.craftedCount,result.storedCount],[batches,batches,batches]);
    assert.deepEqual(result.consumed,[{item:'minecraft:honey_bottle',count:batches}]);
    assert.deepEqual(result.remainders,[{item:'minecraft:glass_bottle',count:batches}]);
    assert.equal(f.stack(-1),null);assert.equal(f.stack(37)?.count,intact?5:2);
    if(!intact){
      assert.deepEqual(f.writes.map(c=>c.slot),[0,37]);
      assert.deepEqual(f.stack(1),replacements.at(-1));assert.equal(f.stack(11)?.count,1);
    }
  });
}

test('多格余件逐一入包，整窗同值重签可以继续，其他余格被替换立即停止',async t=>{
  for(const changed of [false,true]){
    const honey=item('honey_bottle');
    const f=fixture({1:honey,2:honey,4:honey,5:honey,37:item('glass_bottle')},{
      guarded:true,fullStore:true,storing:(slot,update)=>{
        if(changed&&slot===37)update(5,item('glass_bottle',1,'外来瓶'));
      }
    });t.after(f.close);
    const result=await f.craft({item:'minecraft:honey_block'});
    assert.equal(result.status,changed?'partial':'completed',result.reason??'');
    assert.equal(result.reason,changed?'remainderChanged':null);
    assert.deepEqual([result.craftedCount,result.storedCount],[1,1]);
    assert.deepEqual(result.remainders,[{item:'minecraft:glass_bottle',count:4}]);
    assert.equal(f.stack(37)?.count,changed?2:5);assert.equal(f.stack(-1),null);
    if(changed){
      assert.deepEqual(f.writes.map(c=>c.slot),[0,10,1,37]);
      assert.deepEqual(f.stack(5),item('glass_bottle',1,'外来瓶'));
    }
  }
});

test('队头更换同样能收下余瓶的已选热栏，旧落点不再有取产物资格',async t=>{
  const pre={1:item('honey_bottle',2),2:item('honey_bottle',2),4:item('honey_bottle',2),5:item('honey_bottle',2)};
  let change=()=>{};
  const f=fixture({...pre,37:item('glass_bottle',16),38:item('glass_bottle',16)},
    {beforeSend:slot=>{if(slot===0)change();}});
  change=()=>f.select(1);t.after(f.close);
  const result=await f.craft({item:'minecraft:honey_block'});
  assert.equal(result.status,'notSent');assert.equal(f.writes.length,0);assert.deepEqual(result.consumed,[]);
});

test('一格两木板可合法拆作木棍，已满背包选实际容得下的竹制配方',async t=>{
  const table=fixture({1:item('oak_planks',2)});t.after(table.close);
  assert.equal((await table.craft({item:'minecraft:stick'})).storedCount,4);
  const bag=Object.fromEntries(Array.from({length:36},(_,i)=>[i+10,item('stone',64)]));
  bag[12]=item('oak_planks',64);bag[13]=item('bamboo',64);bag[14]=item('stick',63);
  const f=fixture(bag);t.after(f.close);const result=await f.craft({item:'minecraft:stick'});
  assert.equal(result.status,'completed',result.reason??'');assert.equal(result.recipeId,bambooStick.id);assert.equal(result.storedCount,1);
  assert.equal(f.stack(12)?.count,64);assert.equal(f.stack(13)?.count,62);
});

test('成品能并入背包但工作台整叠木板不能收回时，保留原格且不发首击',async t=>{
  for(const spare of [false,true]){
    const full=Object.fromEntries(Array.from({length:36},(_,i)=>[i+10,item('stone',64)]));
    full[10]=item('stick',60);
    if(spare)delete full[11];
    const f=fixture({...full,1:item('oak_planks',2)});t.after(f.close);
    const result=await f.craft({item:'minecraft:stick'});
    if(spare){
      assert.equal(result.status,'completed',result.reason??'');assert.equal(result.storedCount,4);
      assert.equal(f.stack(10)?.count,64);assert.equal(f.stack(1),null);
    }else{
      assert.equal(result.status,'notSent');assert.equal(result.reason,'workstationRecoveryUnavailable');
      assert.equal(f.writes.length,0);assert.equal(f.stack(1)?.count,2);assert.equal(f.stack(10)?.count,60);
      assert.deepEqual(result.consumed,[]);
    }
    assert.equal(f.stack(-1),null);
  }
});

test('无关不明背包槽不提供容量，显式同盘同产物配方在消费之前拒绝',async t=>{
  const f=fixture({10:item('wheat',3)});t.after(f.close);f.unresolve(44);
  assert.equal((await f.craft({item:'minecraft:bread'})).storedCount,1);
  const dup=fixture({10:item('wheat',3)},{duplicate:true});t.after(dup.close);
  const result=await dup.craft({item:'minecraft:bread',recipeId:bread.id});
  assert.equal(result.reason,'ambiguousRecipe');assert.equal(dup.writes.length,0);
});

test('同盘同产物按数量完成且不签配方引用，只有唯一配方签发可重用引用',async t=>{
  const neighbors=[
    {...bread,id:'test:two_bread',result:item('bread',2)},
    {...bread,id:'test:named_bread',result:item('bread',1,'刻名面包')},
  ];
  for(const duplicate of [false,true]){
    const f=fixture({11:item('wheat',6)},{duplicate,extraRecipes:neighbors});t.after(f.close);
    const domain=/** @type {NonNullable<ReturnType<Parameters<typeof createCraftingControl>[0]['getDomain']>>} */(/** @type {unknown} */({
      inventoryPort:{window:()=>({window:{windowRef:'counter',layout:f.read().layout,lastFullSequence:f.read().lastFullSequence}}),
        selection:{read:()=>({source:'server',selected:0})}},
      playerPort:{snapshot:()=>({abilities:{gamemode:0}})},recipePort:{snapshot:f.ports.recipes}
    }));
    const idle=async()=>{throw new Error('制作使用玩家已打开的工作台');};
    const control=createCraftingControl({getDomain:()=>domain,transactions:f.service,valid:()=>true,open:idle,close:idle,confirm:f.ports.confirm});
    const request={item:'bread',windowRef:'counter',craftBatches:1};
    const first=await control.craft(request,f.context,f.lease),data=/** @type {any} */(first.data);
    assert.equal(first.outcome,'achieved');assert.deepEqual([data.completedBatches,data.craftedCount,data.storedCount],[1,1,1]);
    assert.deepEqual(data.consumed,[{item:'minecraft:wheat',count:3}]);assert.equal(f.writes.filter(c=>c.slot===0).length,1);
    if(duplicate){assert.equal(data.recipeId,null);assert.equal(data.recipeRef,null);}
    else{
      assert.equal(data.recipeId,'minecraft:bread');assert.equal(typeof data.recipeRef,'string');
      const again=await control.craft({...request,recipeRef:data.recipeRef},f.context,f.lease);
      assert.equal(again.outcome,'achieved');assert.equal(/** @type {any} */(again.data).recipeRef,data.recipeRef);
    }
  }
});

test('两批实际投料中仅一批的配方无法区分，先后顺序均保留数量并返回空配方编号',async t=>{
  for(const logs of [['oak_log','birch_log'],['birch_log','oak_log']]){
    const f=fixture({11:item(logs[0]),12:item(logs[1])},{extraRecipes:[mixedLogs]});t.after(f.close);
    const result=await f.craft({item:'minecraft:oak_planks',craftBatches:2});
    assert.equal(result.status,'completed',result.reason??'');
    assert.equal(result.recipeId,null);assert.deepEqual([result.completedBatches,result.craftedCount,result.storedCount],[2,8,8]);
    assert.deepEqual(result.consumed.map(c=>[c.item,c.count]).sort(),[['minecraft:birch_log',1],['minecraft:oak_log',1]]);
  }
});

test('网格收纳袋仅以空光标左键取回合法整堆，超量在写前拒绝',async t=>{
  const pack=(/** @type {number} */n)=>({...item('bundle',n),components:[{type:'minecraft:max_stack_size',value:1}]});
  const a=fixture({5:pack(1)});t.after(a.close);
  assert.equal((await a.service.takeCraftingInput(5,a.context,a.lease,a.read(),()=>true)).status,'confirmed');assert.equal(a.stack(-1)?.id,'minecraft:bundle');
  const b=fixture({5:pack(2)});t.after(b.close);
  assert.equal((await b.service.takeCraftingInput(5,b.context,b.lease,b.read(),()=>true)).status,'notSent');assert.equal(b.writes.length,0);
});

test('先确认的一批保留数量，后一批只到达中间预览和光标时不提前增加',async t=>{
  const f=fixture({5:item('oak_log',2)},{deferTake:true});t.after(f.close);
  const work=f.craft({item:'minecraft:oak_planks',craftBatches:2});
  for(let i=0;i<4;i++)await turn();f.release();
  for(let i=0;i<8;i++)await turn();assert.equal(f.writes.filter(c=>c.slot===0).length,2);
  f.controller.abort();const result=await work;
  assert.equal(result.status,'unknown');assert.equal(result.completedBatches,1);assert.equal(result.craftedCount,4);assert.equal(result.storedCount,4);
  assert.deepEqual(result.consumed,[{item:'minecraft:oak_log',count:1}]);
});

test('同 ID 命名桶不能作默认配方余料证据，已经写出的结果不再点取',async t=>{
  const f=fixture({1:item('milk_bucket')},{wrongRemainder:true});t.after(f.close);
  const pending=f.craft({item:'minecraft:sugar'});for(let i=0;i<4;i++)await turn();assert.equal(f.writes.length,1);
  f.controller.abort();const result=await pending;assert.equal(result.status,'unknown');assert.equal(result.craftedCount,0);
  assert.deepEqual(result.remainders,[]);assert.equal(f.writes.length,1);
});

test('已写取出但网格证据未到时取消只返回未知，同一窗口不补点，另一角色仍可制作',async t=>{
  const a=fixture({1:item('oak_log')},{deferTake:true}),b=fixture({1:item('oak_log')},{sessionRef:'craft-B'});t.after(a.close);t.after(b.close);
  const work=a.craft({item:'minecraft:oak_planks'});for(let i=0;i<4;i++)await turn();
  a.controller.abort();const journal=await work;
  assert.equal(journal.status,'unknown');assert.equal(journal.craftedCount,0);assert.equal(journal.storedCount,0);assert.equal(a.writes.length,1);
  assert.equal((await b.craft({item:'minecraft:oak_planks'})).storedCount,4);assert.equal(a.writes.length,1);
});
