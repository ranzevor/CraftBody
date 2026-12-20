import test from 'node:test';
import assert from 'node:assert/strict';
import { createCraftingControl } from '../src/bootstrap/craftingControl.js';
import { createFurnaceControl } from '../src/bootstrap/furnaceControl.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { windowCloseResult } from '../src/inventory/windowClosing.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createCraftingControl>[0] & Parameters<typeof createFurnaceControl>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../src/contracts/action-result.js').ActionResult} Action */
/** @typedef {'craft'|'smelt'|'collect'} Kind */
const kinds=/** @type {const} */(['craft','smelt','collect']);
const target={x:8,y:17,z:18};
const table='minecraft:crafting_table',furnace='minecraft:furnace';
/** @param {Action} result */
const data=result=>/** @type {any} */(result.data);
/** @param {string} id */
const stack=id=>({id:'minecraft:'+id,count:1,components:[{type:'minecraft:max_stack_size',value:64}],patch:[]});
/** @param {string|null} id */
const slot=id=>id?{kind:'resolved',value:stack(id)}:{kind:'empty',value:{kind:'empty'}};

/** @param {Kind} kind */
function fixture(kind){
  const clock=new FakeClock(),stop=new AbortController();
  const context=/** @type {Context} */(/** @type {unknown} */({clock,signal:stop.signal,deadlineMonoMs:10000,operationRef:'parent'}));
  const lease=/** @type {Lease} */(/** @type {unknown} */({ownerOperationRef:'parent',resources:['hand','window','view']}));
  const menu={windowRef:'opened',layout:{type:kind==='craft'?'minecraft:crafting':furnace,containerSlots:3},
    lastFullSequence:4,slots:Array.from({length:39},()=>slot(null)),properties:[]};
  menu.slots[3]=slot('raw_iron');
  if(kind==='collect')menu.slots[2]=slot('iron_ingot');
  const recipes=[{id:'minecraft:bread',kind:'shaped',result:stack('bread')},
    {id:'minecraft:iron_ingot',type:'minecraft:smelting',kind:'cooking',cookingTime:200,
      ingredients:[{itemIds:['minecraft:raw_iron'],alternatives:[stack('raw_iron')]}],result:stack('iron_ingot')}];
  const state={scope:{},generation:0,mode:0,revision:1,visible:true,window:false,live:true,held:false,
    remainderChanged:false,block:kind==='craft'?table:furnace,walking:()=>{},writing:()=>{},opening:()=>{},unknown:false};
  /** @type {string[]} */const calls=[];
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    inventoryPort:{window:()=>({scope:state.scope,generation:state.generation,window:state.window?menu:null})},
    playerPort:{snapshot:()=>({abilities:{gamemode:state.mode},body:{eyePosition:{x:8.5,y:18.62,z:15.5}},
      attributes:{attributes:[{key:'player.block_interaction_range',value:4.5}]}})},
    recipePort:{snapshot:()=>({complete:true,configurationEpoch:1,sessionEpoch:1,revision:state.revision,recipes})},
    worldPort:{readBlock:(/** @type {typeof target} */ p)=>({value:{rule:{properties:{},name:
      p.x===target.x&&p.y===target.y&&p.z===target.z?state.block:'minecraft:air'}}})}
  }));
  /** @param {Context} ctx @param {Lease} current */
  const check=(ctx,current)=>{assert.equal(ctx,context);assert.equal(current,lease);assert.equal(state.held,true);};
  /** @type {NonNullable<Ports['withControls']>} */
  const withControls=async(ctx,run)=>{
    assert.equal(ctx,context);assert.equal(state.held,false);
    calls.push('lease');state.held=true;
    try{return await run(lease);}finally{calls.push('release');state.held=false;}
  };
  /** @type {Ports} */
  const ports={
    getDomain:()=>domain,valid:(ctx,key)=>ctx===context&&key===lease&&state.held&&!stop.signal.aborted&&clock.nowMonoMs()<context.deadlineMonoMs,
    withControls,
    visible:position=>({position,dimension:'minecraft:overworld',block:state.visible?state.block:null,
      face:state.visible?'north':null,reason:state.visible?null:'not_visible',
      coverage:{strategy:'direct_line_of_sight',complete:state.visible}}),
    visit:async(p,ctx,options)=>{
      assert.deepEqual(p,target);assert.equal(ctx,context);assert.equal(state.held,false);
      assert.equal(options.current(),true);calls.push('visit');
      if(!state.visible)return options.reject('occluded','unmet');
      if(!options.accepts(state.block))return options.reject('workstationMismatch','unmet');
      if(options.fixedPosition)return options.reject('outOfReach','unmet');
      calls.push('walk');state.walking();
      if(!options.current())return options.reject('stale','partial');
      return withControls(ctx,key=>options.run(key,state.block,()=>state.live));
    },
    open:async(p,ctx,key,block,current)=>{
      check(ctx,key);assert.deepEqual(p,target);assert.equal(block,state.block);
      assert.ok(current?.());state.writing();
      if(!current?.())return createActionResult('unmet',{reason:'targetChanged',sentToServer:false});
      calls.push('open');
      if(state.unknown)return createActionResult('unknown',{block,reason:'unconfirmed',sentToServer:true});
      state.window=true;state.generation++;state.opening();
      return createActionResult('achieved',{block,windowRef:menu.windowRef,sentToServer:true});
    },
    retain:(owner,ref)=>{assert.equal(owner,context);assert.equal(ref,menu.windowRef);calls.push('retain');},
    close:async(ref,ctx,key)=>{
      check(ctx,key);assert.equal(ref,menu.windowRef);assert.equal(state.window,true);
      calls.push('close');state.window=false;state.generation++;
      return windowCloseResult('achieved',true,true,0,null);
    },
    transactions:{
      craft:async(req,ctx,key,access)=>{
        check(ctx,key);assert.ok(access.current());assert.equal(req.item,'minecraft:bread');calls.push('craft');
        return {status:state.remainderChanged?'partial':'completed',item:req.item,recipeId:'minecraft:bread',requestedBatches:1,completedBatches:1,
          craftedCount:1,storedCount:1,consumed:[{item:'minecraft:wheat',count:3}],remainders:[],reason:state.remainderChanged?'remainderChanged':null,clicks:[]};
      },
      furnaceLoad:async(req,ctx,key,access)=>{
        check(ctx,key);assert.ok(access.current());assert.equal(req.windowRef,menu.windowRef);
        calls.push('smelt');menu.slots[0]=slot('raw_iron');menu.slots[3]=slot(null);
        return {status:'completed',reason:null,requestedCount:1,movedCount:1,storedCount:0,clicks:[]};
      },
      furnaceCollect:async(req,ctx,key,access)=>{
        check(ctx,key);assert.ok(access.current());assert.equal(req.windowRef,menu.windowRef);
        calls.push('collect');menu.slots[2]=slot(null);
        return {status:'completed',reason:null,requestedCount:1,movedCount:1,storedCount:1,clicks:[]};
      }
    },
    confirm:()=>{}
  };
  const crafting=createCraftingControl(ports),cooking=createFurnaceControl(ports);
  /** @param {object} [extra] @param {boolean} [specified] */
  function run(extra={},specified=true){
    const position=specified?target:{};
    if(kind==='craft')return crafting.craft({item:'bread',...position,...extra},context);
    if(kind==='smelt')return cooking.smelt({item:'iron_ingot',stage:'load',...position,...extra},context);
    return cooking.collect({item:'iron_ingot',...position,...extra},context);
  }
  return {state,calls,run,clock,stop};
}

test('自动开台后有其他物品替换余料，保留原窗口与已确认批次，不借收尾转移外来物品',async()=>{
  const f=fixture('craft');
  f.state.remainderChanged=true;
  const result=await f.run();
  assert.equal(result.outcome,'partial');
  assert.equal(data(result).reason,'remainderChanged');assert.equal(data(result).completedBatches,1);
  assert.equal(data(result).storedCount,1);
  assert.equal(data(result).windowRef,'opened');assert.equal(data(result).windowClosed,false);
  assert.deepEqual(f.calls,['visit','walk','lease','open','craft','retain','release']);
  assert.equal(f.state.window,true);
});

for(const kind of kinds){
  test('指定工作站接近后才取得同一开窗、操作和收尾租约 '+kind,async()=>{
    const f=fixture(kind);
    const result=await f.run();
    assert.equal(result.outcome,'achieved',JSON.stringify(result.data));
    assert.deepEqual(f.calls,['visit','walk','lease','open',kind,'close','release']);
    assert.equal(data(result).windowClosed,true);assert.equal(data(result).windowRef,null);
    assert.deepEqual(data(result).workstation,target);
    assert.equal(f.state.held,false);assert.equal(f.clock.pendingCount,0);
  });

  test('已有窗口不代关，窗口引用、模式和配方前置拒绝均不启动步行 '+kind,async()=>{
    const f=fixture(kind);
    assert.equal(data(await f.run({windowRef:'stale'})).reason,'staleWindow');
    f.state.mode=3;assert.equal((await f.run()).outcome,'unmet');f.state.mode=0;
    if(kind!=='collect')assert.equal(data(await f.run({recipeId:'absent'})).reason,'recipeUnavailable');
    if(kind==='craft')assert.equal(data(await f.run({recipeRef:'gone'})).reason,'staleRecipeRef');
    assert.deepEqual(f.calls,[]);
    f.state.window=true;
    assert.equal(data(await f.run()).reason,'workstationMismatch');assert.deepEqual(f.calls,[]);
    const owned=await f.run({windowRef:'opened'},false);
    assert.equal(owned.outcome,'achieved');assert.equal(data(owned).windowRef,'opened');
    assert.equal(data(owned).windowClosed,false);assert.deepEqual(f.calls,['lease',kind,'release']);
  });

  test('固定站位、被遮挡目标及类型不符均不能移动或暴露炉型 '+kind,async()=>{
    const f=fixture(kind);
    assert.equal(data(await f.run({fixedPosition:true})).reason,'outOfReach');
    f.state.visible=false;
    const hidden=await f.run();
    assert.equal(data(hidden).reason,'occluded');assert.equal(data(hidden).workstationType??null,null);
    const nearby=await f.run({},false);
    assert.equal(data(nearby).reason,'workstationUnavailable');
    assert.equal(data(nearby).workstation,null);assert.equal(data(nearby).workstationType??null,null);
    f.state.visible=true;f.state.block='minecraft:chest';
    assert.equal(data(await f.run()).reason,'workstationMismatch');
    assert.deepEqual(f.calls,['visit','visit','lease','release','visit']);
  });

  test('移动中和实际开窗前复核代次、模式、配方和父期限 '+kind,async()=>{
    const changes=['scope','generation','mode','abort','deadline',...(kind==='collect'?[]:['recipe'])];
    for(const change of changes){
      for(const phase of /** @type {const} */(['walking','writing'])){
        const f=fixture(kind);
        f.state[phase]=()=>{
          if(change==='scope')f.state.scope={};
          if(change==='generation')f.state.generation+=2;
          if(change==='mode')f.state.mode=1;
          if(change==='recipe')f.state.revision++;
          if(change==='abort')f.stop.abort();
          if(change==='deadline')f.clock.advanceTo(10000);
        };
        const result=await f.run();
        assert.equal(result.outcome,phase==='walking'?'partial':'unmet',change);
        assert.equal(f.calls.includes('open'),false);
        assert.equal(f.state.held,false);assert.equal(f.clock.pendingCount,0);
      }
    }
    const changed=fixture(kind);
    changed.state.writing=()=>{changed.state.live=false;};
    assert.equal(data(await changed.run()).reason,'targetChanged');
    assert.deepEqual(changed.calls,['visit','walk','lease','release']);
    const unknown=fixture(kind);unknown.state.unknown=true;
    assert.equal((await unknown.run()).outcome,'unknown');
    assert.deepEqual(unknown.calls,['visit','walk','lease','open','release']);
  });
}

test('到站开窗后配方重载，禁止继续原加工并只关闭自己打开的窗口',async()=>{
  for(const kind of /** @type {const} */(['craft','smelt'])){
    const f=fixture(kind);
    f.state.opening=()=>{f.state.revision++;};
    const result=await f.run();
    assert.equal(result.outcome,'unmet');
    assert.deepEqual(f.calls,['visit','walk','lease','open','close','release']);
    assert.equal(data(result).windowClosed,true);
  }
});
