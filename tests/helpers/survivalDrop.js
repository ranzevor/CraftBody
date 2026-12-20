import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testDrop(g,pending=false){
  const {player}=g,tool='manage_inventory';
  /** @param {object} fields @param {string} [id] */
  const start=(fields,id)=>g.start(tool,{intent:'drop',from:9,item:'bread',...fields},id);
  /** @param {number} count */
  async function scores(count){
    for(const name of ['cb_bread','cb_drop']){
      const result=await g.command('execute if score '+player+' '+name+' matches '+count);
      assert.match(result,/Test passed/,name+' '+result);
    }
  }
  /** @param {string} label @param {()=>Promise<void>} run */
  async function scenario(label,run){
    await g.scenario(label,async()=>{
      await g.reset();
      await g.command('scoreboard objectives add cb_bread minecraft.dropped:minecraft.bread');
      await g.command('scoreboard objectives add cb_drop minecraft.custom:minecraft.drop');
      try{await run();}
      finally{
        await g.command('scoreboard objectives remove cb_bread');
        await g.command('scoreboard objectives remove cb_drop');
        await g.command('kill @e[type=item]');
      }
    });
  }
  if(pending){
    await scenario('第二件丢弃写出后中断，保留首件确认，不重复执行余量',async()=>{
      await g.set(9,'bread',4);
      const before={...g.wire},resume=g.holdAfterClick(2),id='drop-unconfirmed',fields={count:3};
      try{
        const ref=await start(fields,id);
        await g.wait(()=>g.wire.drop===before.drop+2);
        const stopped=await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        assert.ok(stopped.data.changed);
        const op=await g.done(ref);
        assert.equal(op.outcome,'unknown');assert.equal(op.error.code,'EFFECT_UNCONFIRMED');
        assert.equal(op.data.confirmedCount,1);assert.equal(op.data.droppedCount,null);
        assert.equal(op.data.sentToServer,true);assert.equal(op.data.statsConfirmed,false);
        resume();await g.afterTicks();
        assert.equal((await g.recover(id)).ref,ref);assert.equal(await start(fields,id),ref);
        assert.equal(g.wire.drop,before.drop+2);assert.equal(g.wire.click,before.click+2);
        await scores(2);assert.equal(await g.slot(9,'bread'),2);
      }finally{resume();}
    });
    return;
  }

  for(const [from,fields,amount] of /** @type {const} */([[9,{count:2},2],[36,{amountMode:'all'},3]])){
    await scenario('按原槽逐件丢弃并核对本人统计、物品实体和真实余量 '+from,async()=>{
      await g.set(from,'bread',3);await g.set(10,'bread[minecraft:repair_cost=1]',2);await g.set(45,'bread',1);
      assert.equal(await g.stock('bread'),6);
      const before={...g.wire},args={...fields,from},id='discard-'+from;
      const ref=await start(args,id),op=await g.done(ref);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.deepEqual(op.data,{item:'minecraft:bread',fromSlot:from,requestedCount:amount,confirmedCount:amount,
        droppedCount:amount,inventoryConfirmed:true,statsConfirmed:true,sentToServer:true,reason:null});
      assert.equal(await start(args,id),ref);assert.equal((await g.recover(id)).ref,ref);
      assert.equal(g.wire.click-before.click,amount);assert.equal(g.wire.drop-before.drop,amount);
      assert.equal(g.wire.stats-before.stats,amount+1);
      await scores(amount);
      assert.match(await g.command('execute if entity @e[type=item,nbt={Item:{id:"minecraft:bread"}}]'),/Test passed/);
      assert.equal(await g.slot(from,'bread'),3-amount);assert.equal(await g.slot(45,'bread'),1);
      assert.equal(await g.slot(10,'bread'),2);assert.equal(await g.stock('bread'),6-amount);
      assert.match(await g.command('data get entity '+player+' Inventory[{Slot:10b}]'),/repair_cost/);
      assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
    });
  }

  await scenario('缺货不跨槽补足，来源被换回、取消等待或过期不丢弃',async()=>{
    await g.set(9,'bread',1);await g.set(10,'bread',2);
    const before={...g.wire};
    for(const [fields,reason] of /** @type {const} */([[{count:2},'insufficientItems'],[{from:11,amountMode:'all'},'itemNotFound'],
      [{item:'apple',count:1},'itemNotFound']])){
      const op=await g.done(await start(fields));
      assert.equal(op.outcome,'unmet');assert.equal(op.data.reason,reason);
      assert.equal(op.data.droppedCount,0);assert.equal(op.data.sentToServer,false);
    }
    const hold=await g.start('wait_for',{intent:'duration',durationMs:8000});
    const changed=await start({amountMode:'all'}),cancel=await start({count:1}),late=await start({count:1,timeoutMs:100});
    await g.set(9,'apple',1);await g.set(9,'bread',1);
    await g.call('control_operations',{intent:'cancel',operationRef:cancel});
    assert.equal((await g.done(cancel)).state,'cancelled');assert.equal((await g.done(late)).error.code,'BUDGET_EXCEEDED');
    await g.call('control_operations',{intent:'interrupt',operationRef:hold});
    const op=await g.done(changed);
    assert.equal(op.outcome,'unmet');assert.equal(op.data.reason,'inventoryChanged');
    assert.equal(op.data.sentToServer,false);assert.equal(op.data.droppedCount,0);
    assert.deepEqual(g.wire,before);assert.equal(await g.stock('bread'),3);
  });
}
