import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} [pending] */
export async function testGoldenApples(g,pending=false){
  if(pending){
    await g.scenario('满饥饿使用金苹果途中中断，释放原手，保留未知消耗且重放不再使用',async()=>{
      await g.reset();await g.full();await g.set(36,'golden_apple',2);await g.afterTicks(22);
      const fields={intent:'eat',item:'golden_apple',hand:'main',allowWhenFull:true},key='stop-full';
      const before={...g.wire},operationRef=await g.start('use_item',fields,key);
      await g.wait(()=>g.wire.use===before.use+1);
      const stop=await g.call('control_operations',{intent:'interrupt',operationRef});
      assert.equal(stop.data.changed,true);assert.equal(stop.data.targetOperation.ref,operationRef);
      const result=await g.done(operationRef);assert.equal(result.state,'interrupted');
      assert.equal(result.outcome,'unknown');assert.equal(result.data.consumedCount,null);
      assert.equal(result.data.confirmedCount,0);assert.equal(result.data.effectsConfirmed,false);
      assert.equal(await g.start('use_item',fields,key),operationRef);
      await g.afterTicks(36);
      assert.equal(g.wire.use,before.use+1);assert.equal(g.wire.release,before.release+1);
      assert.equal(await g.slot(36,'golden_apple'),2);assert.equal(await g.food(),20);
      const active=await g.command('data get entity '+g.player+' active_effects');
      assert.doesNotMatch(active,/regeneration|absorption/);
    });
    return;
  }
  async function serverTick(){
    const response=await g.command('time query gametime'),match=response.match(/(\d+)\s*$/);
    assert.ok(match,response);
    return Number(match[1]);
  }
  for(const [item,from,hand] of /** @type {const} */([['golden_apple',36,'main'],['enchanted_golden_apple',45,'off']])){
    await g.scenario('指定金苹果只用一份，核对新增效果并阻止同类叠加 '+item,async()=>{
      await g.reset();
      const before=await g.hunger();
      await g.set(from,item,2);
      assert.equal(await g.stock(item),2);
      const wire={...g.wire},key='eat-'+item;
      const fields={intent:'eat',item,from,hand,count:1};
      const started=await serverTick();
      const accepted=await g.start('use_item',fields,key);
      const done=await g.done(accepted);
      const effects=await g.command('data get entity '+g.player+' active_effects');
      assert.equal(done.outcome,'achieved',JSON.stringify(done));
      assert.equal(done.state,'completed');
      const {data}=done;
      assert.deepEqual([data.item,data.hand,data.confirmedCount,data.consumedCount,data.foodBefore,data.foodAfter],
        ['minecraft:'+item,hand,1,1,before,before+4]);
      assert.deepEqual([data.sentToServer,data.inventoryConfirmed,data.foodConfirmed,data.effectsConfirmed,data.reason],
        [true,true,true,true,null]);
      assert.equal(g.wire.use,wire.use+1);assert.equal(g.wire[hand],wire[hand]+1);assert.equal(g.wire.release,wire.release);
      const elapsed=await serverTick()-started;
      const expected=hand==='main'?{regeneration:[1,100],absorption:[0,2400]}:
        {regeneration:[1,400],absorption:[3,2400],resistance:[0,6000],fire_resistance:[0,6000]};
      for(const [name,[amplifier,duration]] of Object.entries(expected)){
        const tag=effects.match(/\{[^{}]*\}/g)?.find(entry=>entry.includes('"minecraft:'+name+'"'));
        assert.ok(tag,effects);
        assert.equal(Number(tag.match(/\bamplifier:\s*(-?\d+)/)?.[1]??0),amplifier,tag);
        const remaining=Number(tag.match(/\bduration:\s*(-?\d+)/)?.[1]);
        assert.ok(remaining>0&&remaining<=duration&&remaining>=duration-elapsed,tag);
      }
      assert.equal(await g.food(),before+4);
      assert.equal(await g.slot(from,item),1);
      assert.equal(await g.stock(item),1);
      assert.equal(await g.start('use_item',fields,key),accepted);
      assert.equal((await g.recover(key)).ref,accepted);
      const blocked=await g.done(await g.start('use_item',fields));
      assert.deepEqual([blocked.outcome,blocked.data.reason,blocked.data.sentToServer,blocked.data.consumedCount],
        ['unmet','foodEffectsActive',false,0]);
      assert.equal(g.wire.use,wire.use+1);
      assert.equal(await g.stock(item),1);
    });
  }
  for(const [item,from,hand] of /** @type {const} */([['golden_apple',36,'main'],['enchanted_golden_apple',45,'off']])){
    await g.scenario('满饥饿按明确选择吃一份且核对库存和新增效果 '+item,async()=>{
      await g.reset();await g.full();await g.set(from,item,2);await g.afterTicks(22);
      const fields={intent:'eat',item,from,hand,allowWhenFull:true};
      const key='full-'+item,wire={...g.wire};
      assert.equal(await g.food(),20);assert.equal(await g.stock(item),2);
      const ref=await g.start('use_item',fields,key),done=await g.done(ref);
      assert.equal(done.outcome,'achieved',JSON.stringify(done));
      const {data}=done;
      assert.deepEqual([data.sentToServer,data.inventoryConfirmed,data.effectsConfirmed,data.foodConfirmed],
        [true,true,true,false]);
      assert.equal(data.foodBefore,20);assert.ok(data.foodAfter===null||data.foodAfter===20);
      assert.equal(data.confirmedCount,1);assert.equal(data.consumedCount,1);
      const effects=await g.command('data get entity '+g.player+' active_effects');
      const names=['regeneration','absorption'];
      if(hand==='off')names.push('resistance','fire_resistance');
      for(const name of names)assert.ok(effects.includes('"minecraft:'+name+'"'),effects);
      assert.equal(await g.start('use_item',fields,key),ref);assert.equal((await g.recover(key)).ref,ref);
      const again=await g.done(await g.start('use_item',fields));
      assert.equal(again.data.reason,'foodEffectsActive');assert.equal(again.data.sentToServer,false);
      assert.equal(g.wire.use,wire.use+1);assert.equal(g.wire[hand],wire[hand]+1);assert.equal(g.wire.release,wire.release);
      assert.equal(await g.slot(from,item),1);assert.equal(await g.stock(item),1);
      assert.equal(await g.food(),20);
    });
  }
  await g.scenario('满饥饿、未点名或改变有效组件的金苹果均不使用',async()=>{
    await g.reset();await g.full();
    const before={...g.wire},item='golden_apple';
    await g.set(36,item,1);
    /** @param {object} fields @param {string} reason */
    async function declined(fields,reason){
      const op=await g.done(await g.start('use_item',{intent:'eat',...fields}));
      assert.deepEqual([op.outcome,op.data.reason,op.data.sentToServer,op.data.consumedCount],['unmet',reason,false,0]);
      assert.equal(op.data.effectsConfirmed,undefined);
      assert.equal(await g.slot(36,item),1);
      assert.deepEqual(g.wire,before);
    }
    await declined({item},'fullFoodUnverifiable');
    const food=await g.hunger();
    await declined({},'foodEffectsUnsupported');
    await g.set(37,item+'[minecraft:food={nutrition:4,saturation:9.6f,can_always_eat:true}]',1);
    await declined({from:37,item},'foodEffectsUnsupported');
    assert.equal(await g.slot(37,item),1);
    assert.equal(await g.food(),food);
  });
}

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testEating(g,pending=false){
  /** @param {number} slot @param {number} count */
  async function arrange(slot,count){
    await g.reset();
    const food=await g.hunger();
    assert.ok(food>=6&&food<=10);
    await g.set(slot,'bread',count);
    assert.equal(await g.slot(slot,'bread'),count);
    assert.equal(await g.stock('bread'),count);
    return food;
  }
  /** @param {object} fields @param {string} [id] */
  const eat=(fields,id)=>g.start('use_item',{intent:'eat',item:'bread',...fields},id);
  /** @param {number} slot @param {number} count @param {number} food */
  async function readBack(slot,count,food){
    assert.equal(await g.slot(slot,'bread'),count);
    assert.equal(await g.stock('bread'),count);
    assert.equal(await g.food(),Math.min(20,food));
  }
  /** @param {string} ref @param {typeof g.wire} start @param {'main'|'off'} hand @param {number} food @param {number} count */
  async function completed(ref,start,hand,food,count){
    const op=await g.done(ref);
    assert.equal(op.state,'completed');assert.equal(op.outcome,'achieved');
    const data=op.data;
    assert.equal(data.item,'minecraft:bread');assert.equal(data.hand,hand);
    assert.equal(data.sentToServer,true);assert.equal(data.reason,null);
    assert.equal(data.consumedCount,count);assert.equal(data.confirmedCount,count);
    assert.equal(data.inventoryConfirmed,true);assert.equal(data.foodConfirmed,true);
    assert.equal(data.foodBefore,food);assert.equal(data.foodAfter,Math.min(20,food+5*count));
    assert.equal(g.wire.use-start.use,count);assert.equal(g.wire[hand]-start[hand],count);
    assert.equal(g.wire.release,start.release);
  }
  /** @param {object} fields @param {string} reason */
  async function declined(fields,reason){
    const before={...g.wire},op=await g.done(await eat(fields));
    assert.equal(op.state,'failed');assert.equal(op.outcome,'unmet');
    assert.equal(op.data.reason,reason);assert.ok(op.data.message);
    assert.equal(op.data.sentToServer,false);assert.equal(op.data.confirmedCount,0);assert.equal(op.data.consumedCount,0);
    assert.equal(g.wire.use,before.use);assert.equal(g.wire.click,before.click);assert.equal(g.wire.select,before.select);
  }
  /** @param {'cancel'|'interrupt'} intent @param {string} operationRef */
  async function stop(intent,operationRef){
    const reply=await g.call('control_operations',{intent,operationRef});
    assert.equal(reply.data.changed,true);assert.equal(reply.data.targetOperation.ref,operationRef);
  }

  if(pending)return unknownEffects();
  await g.scenario('进食期间直发普通聊天，不借用手部或窗口控制，不中断进食',async()=>{
    const food=await arrange(36,2),before={...g.wire},resume=g.holdAfter('use');
    try{
      const ref=await eat({from:36,hand:'main',count:1});
      await g.wait(()=>g.wire.use===before.use+1);
      const sent=await g.call('send_chat',{intent:'send',message:'正在吃面包'});
      assert.equal(sent.outcome,'achieved');assert.equal(sent.data.sentToServer,true);
      await g.wait(()=>g.wire.chat===before.chat+1);
      const running=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
      assert.equal(running.state,'running');assert.equal(g.wire.release,before.release);
      resume();await completed(ref,before,'main',food,1);
      assert.equal(g.wire.click,before.click);await readBack(36,1,food+5);
      await g.wait(async()=>(await g.call('read_content',{intent:'chat',source:'player'})).data.messages.some(
        (/** @type {any} */ row)=>row.text==='正在吃面包'));
    }finally{resume();}
  });
  await g.scenario('主手面包 2→1、有效组件、重复受理与恢复查询',async()=>{
    const food=await arrange(36,2),before={...g.wire},id='survival-eat-main';
    const fields={from:36,hand:'main',count:1,components:{'minecraft:food':{nutrition:5,saturation:6},'minecraft:max_stack_size':64}};
    const ref=await eat(fields,id);
    assert.equal(await eat(fields,id),ref);
    assert.equal((await g.recover(id)).ref,ref);
    await completed(ref,before,'main',food,1);
    assert.equal(await eat(fields,id),ref);
    assert.equal((await g.recover(id)).ref,ref);
    await readBack(36,1,food+5);assert.equal(g.wire.use-before.use,1);
  });

  await g.scenario('满饥饿拒绝普通面包，已满足目标无需使用',async()=>{
    await g.reset();await g.full();await g.set(36,'bread',2);
    assert.equal(await g.food(),20);
    await declined({count:1},'foodFull');
    const before=g.wire.use,op=await g.done(await eat({targetFood:20}));
    assert.equal(op.outcome,'achieved');assert.equal(op.data.sentToServer,false);
    assert.equal(op.data.consumedCount,0);assert.equal(op.data.confirmedCount,0);
    assert.equal(op.data.foodBefore,20);assert.equal(op.data.foodAfter,20);
    assert.equal(g.wire.use,before);await readBack(36,2,20);
  });

  await g.scenario('缺少指定食物、组件不符、附加效果与容器转换均不误食',async()=>{
    const food=await arrange(36,2);
    await declined({item:'carrot'},'foodNotFound');
    await declined({components:{'minecraft:food':{nutrition:4,saturation:6}}},'foodComponentsMismatch');
    await g.set(9,'golden_apple',1);await g.set(10,'mushroom_stew',1);
    await declined({item:undefined,from:9},'foodEffectsUnsupported');
    const unchanged={...g.wire};
    const implicit=await g.done(await g.start('use_item',{intent:'eat',from:10}));
    assert.equal(implicit.outcome,'unmet');assert.equal(implicit.data.reason,'foodConversionUnsupported');
    assert.equal(implicit.data.consumedCount,0);assert.equal(implicit.data.sentToServer,false);
    assert.deepEqual(g.wire,unchanged);
    for(const [from,conversion,expected] of /** @type {const} */([
      [11,'{id:"minecraft:glass_bottle"}',/using_converts_to: \{id: "minecraft:glass_bottle"\}/],
      [12,'{id:"minecraft:bowl",components:{"minecraft:repair_cost":1}}',/"minecraft:repair_cost": 1/]
    ])){
      await g.set(from,'mushroom_stew[minecraft:food={nutrition:6,saturation:7.2f,using_converts_to:'+conversion+'}]',1);
      const input=await g.command('data get entity '+g.player+' Inventory[{Slot:'+from+'b}]');
      assert.match(input,expected);
      await declined({item:'mushroom_stew',from},'foodConversionUnsupported');
      assert.equal(await g.slot(from,'mushroom_stew'),1);
    }
    assert.equal(await g.slot(9,'golden_apple'),1);assert.equal(await g.slot(10,'mushroom_stew'),1);
    await readBack(36,2,food);
  });

  for(const hand of /** @type {const} */(['off','main'])){
    await g.scenario(hand==='off'?'副手直接进食':'副手是唯一来源，换入主手再归还余量和原装备',async()=>{
      const food=await arrange(45,2);await g.set(36,'stick',1);
      const before={...g.wire};
      await completed(await eat({from:45,hand}),before,hand,food,1);
      if(hand==='main')assert.ok(g.wire.click>before.click);
      else assert.equal(g.wire.click,before.click);
      assert.equal(await g.slot(36,'stick'),1);assert.equal(await g.selected(),0);
      await readBack(45,1,food+5);
    });
  }

  await g.scenario('按份数进食两次并切回原快捷栏',async()=>{
    const food=await arrange(37,3);await g.set(36,'stick',1);
    assert.equal(await g.selected(),0);
    const before={...g.wire};
    await completed(await eat({from:37,hand:'main',count:2}),before,'main',food,2);
    assert.ok(g.wire.select-before.select>=2);assert.equal(await g.selected(),0);
    assert.equal(await g.slot(36,'stick'),1);await readBack(37,1,food+10);
  });

  await g.scenario('按饥饿目标逐份确认，达标后保留第三份',async()=>{
    const food=await arrange(36,3),before={...g.wire};
    await completed(await eat({targetFood:food+6}),before,'main',food,2);
    await readBack(36,1,food+10);
  });

  await g.scenario('同名不同组件不混用，显式选择剩余变体',async()=>{
    const food=await arrange(36,1);await g.set(37,'bread[minecraft:repair_cost=1]',1);
    assert.equal(await g.stock('bread'),2);
    const before=g.wire.use,op=await g.done(await eat({count:2}));
    assert.equal(op.outcome,'partial');assert.equal(op.data.reason,'foodComponentsMismatch');
    assert.equal(op.data.sentToServer,true);assert.equal(op.data.confirmedCount,1);assert.equal(op.data.consumedCount,1);
    assert.equal(g.wire.use-before,1);assert.equal(await g.slot(36,'bread'),0);await readBack(37,1,food+5);
    const next={...g.wire};
    await completed(await eat({components:{'minecraft:repair_cost':1}}),next,'main',food+5,1);
    await readBack(37,0,food+10);
  });

  await g.scenario('排队时取消和到期，原槽换成苹果后不执行旧请求',async()=>{
    const food=await arrange(36,2),before={...g.wire};
    const hold=await g.start('wait_for',{intent:'duration',durationMs:5000});
    const cancel=await eat({from:36});await stop('cancel',cancel);
    const expired=await eat({timeoutMs:150});
    const changed=await g.start('use_item',{intent:'eat',from:36});
    await g.set(36,'apple',2);
    const queued=await g.call('inspect_operations',{intent:'status',operationRef:changed});
    assert.equal(queued.data.operation.state,'queued');
    const cancelled=await g.done(cancel);
    assert.equal(cancelled.state,'cancelled');assert.equal(cancelled.outcome,'unmet');
    assert.equal((await g.done(expired)).error.code,'BUDGET_EXCEEDED');
    await stop('interrupt',hold);
    assert.equal((await g.done(hold)).state,'interrupted');
    const op=await g.done(changed);
    assert.equal(op.outcome,'unmet');assert.equal(op.data.reason,'inventoryChanged');
    assert.equal(op.data.sentToServer,false);assert.equal(op.data.consumedCount,0);
    assert.equal(g.wire.use,before.use);assert.equal(g.wire.select,before.select);assert.equal(g.wire.click,before.click);
    assert.equal(await g.slot(36,'apple'),2);assert.equal(await g.stock('bread'),0);assert.equal(await g.food(),food);
  });

  async function unknownEffects(){
    await g.scenario('主手进食遇同维度位置校正，停止一次且不消耗面包',async()=>{
      const food=await arrange(36,2),before={...g.wire};
      const ref=await eat({hand:'main',from:36},'eat-corrected');
      await g.wait(()=>g.wire.use>before.use,3000);
      await g.afterTicks(3);
      await g.command('tp '+g.player+' 8.5 17 9.5 0 0');
      const op=await g.done(ref);
      assert.equal(op.outcome,'unknown',JSON.stringify(op));assert.equal(op.data.consumedCount,null);
      assert.equal(op.data.sentToServer,true);assert.equal(op.data.confirmedCount,0);
      await g.sleep(1750);await readBack(36,2,food);
      assert.equal(g.wire.use,before.use+1);assert.equal(g.wire.release,before.release+1);
    });
    for(const deadline of [false,true]){
      await g.scenario(deadline?'使用面包期间到期，释放且不重发':'进食中断只释放一次，未知消耗保留并查询原请求',async()=>{
        const food=await arrange(36,2),before={...g.wire},id=deadline?'survival-eat-expiry':'survival-eat-interrupt';
        const fields={from:36,hand:'main',...(deadline?{timeoutMs:700}:{})},ref=await eat(fields,id);
        await g.wait(()=>g.wire.use>before.use,3000);
        const requestedAt=performance.now();
        if(!deadline)await stop('interrupt',ref);
        const op=await g.done(ref);
        assert.equal(op.state,deadline?'failed':'interrupted');assert.equal(op.outcome,'unknown');
        assert.equal(op.error.code,'EFFECT_UNCONFIRMED');assert.equal(op.error.retry,'inspect_first');
        assert.equal(op.data.reason,deadline?'expired':'cancelled');assert.equal(op.data.sentToServer,true);
        assert.equal(op.data.confirmedCount,0);assert.equal(op.data.consumedCount,null);
        assert.equal((await g.recover(id)).ref,ref);assert.equal(await eat(fields,id),ref);
        await g.sleep(1750);
        assert.equal(g.wire.main-before.main,1);assert.equal(g.wire.use-before.use,1);assert.equal(g.wire.release-before.release,1);
        process.stdout.write('使用至释放 '+Math.round(g.timing.releasedAt-g.timing.usedAt)+' ms'+
          (deadline?'':'，请求中断至释放 '+Math.round(g.timing.releasedAt-requestedAt)+' ms')+'\n');
        await readBack(36,2,food);
      });
    }

    await g.scenario('定向释放只停止副手原操作，错手、等待项、空闲与重复请求都不发包',async()=>{
      const food=await arrange(45,2),before={...g.wire};
      const tool='control_operations',intent='release_item';
      const hold=await g.start('wait_for',{intent:'duration',durationMs:4000});
      const ref=await eat({hand:'off',from:45});
      assert.equal((await g.call(tool,{intent})).data.changed,false);
      assert.equal((await g.call(tool,{intent,operationRef:ref})).data.changed,false);
      await stop('interrupt',hold);
      assert.equal((await g.done(hold)).state,'interrupted');
      await g.wait(()=>g.wire.off>before.off);
      const wrong=await g.call(tool,{intent,operationRef:ref,hand:'main'});
      assert.equal(wrong.outcome,'not_applicable');assert.equal(g.wire.release,before.release);
      const args={intent,operationRef:ref,hand:'off'},key='survival-release-off';
      const accepted=await g.call(tool,args,key);
      assert.equal(accepted.kind,'accepted');assert.equal(accepted.data.changed,true);
      assert.equal(accepted.data.targetOperation.ref,ref);
      assert.deepEqual(await g.call(tool,args,key),accepted);
      const op=await g.done(ref);
      assert.equal(op.state,'interrupted');assert.equal(op.outcome,'unknown');
      assert.equal(op.data.consumedCount,null);assert.equal(op.data.confirmedCount,0);
      assert.equal((await g.call(tool,args)).data.changed,false);
      assert.equal((await g.call(tool,{intent})).outcome,'not_applicable');
      await g.sleep(1750);
      assert.equal(g.wire.use-before.use,1);assert.equal(g.wire.off-before.off,1);
      assert.equal(g.wire.release-before.release,1);
      await readBack(45,2,food);
    });

    await g.scenario('进食中原手物品被替换，不能将外部移除算作食用',async()=>{
      const food=await arrange(36,2),before={...g.wire};
      const ref=await eat({from:36,hand:'main'});
      await g.wait(()=>g.wire.use>before.use,3000);await g.sleep(150);
      await g.set(36,'apple',1);
      const op=await g.done(ref);
      assert.equal(op.outcome,'unknown');assert.equal(op.data.reason,'handChanged');
      assert.equal(op.data.sentToServer,true);assert.equal(op.data.consumedCount,null);assert.equal(op.data.confirmedCount,0);
      assert.equal(g.wire.use-before.use,1);assert.equal(g.wire.release,before.release);
      assert.equal(await g.slot(36,'apple'),1);assert.equal(await g.stock('bread'),0);assert.equal(await g.food(),food);
    });
  }
}
