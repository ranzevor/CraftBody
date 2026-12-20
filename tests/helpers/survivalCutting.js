import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} [pending] */
export async function testStonecutting(g,pending=false){
  const point={x:8,y:17,z:10},slab={intent:'process',item:'stone_slab',workstation:'stonecutter',...point,timeoutMs:12000};
  async function prepare(){
    await g.reset();
    await g.command('setblock 8 17 10 stonecutter');await g.visibleBlock(8,17,10,'stonecutter');
    g.rest.events.length=0;
  }
  async function closed(){
    assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
    assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
  }
  async function recipe(){
    const found=await g.call('query_rules',{intent:'recipes',workstation:'stonecutter',item:'stone_slab',ingredient:'stone'});
    assert.equal(found.data.matched,1);
    const row=found.data.recipes[0];
    assert.equal(row.recipeId,'minecraft:stone_slab_from_stone_stonecutting');
    assert.equal(row.result.count,2);assert.ok(row.recipeRef);return row;
  }
  /** @param {object} args @param {string} key */
  async function produce(args,key){
    const before={...g.wire};
    const ref=await g.start('operate_workstation',args,key);
    const op=await g.done(ref,26000);
    const signals=g.rest.events.filter(s=>s.startsWith('setting ')||s.startsWith('cut '));
    assert.equal(op.outcome,'achieved',JSON.stringify({op,signals,wire:g.wire}));
    assert.ok(g.wire.cut>before.cut);assert.ok(g.wire.click>before.click);
    assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.close,before.close+1);
    assert.equal(g.wire.drop,before.drop);assert.equal(op.data.windowClosed,true);assert.equal(op.data.windowRef,null);
    assert.equal(op.data.reason,null);assert.deepEqual(op.data.remainders,[]);
    assert.equal(signals[0],'setting 0 0',JSON.stringify(signals));
    const choices=signals.filter(row=>row.startsWith('cut '));
    assert.equal(choices.length,op.data.completedBatches);
    for(const [i,row] of signals.entries())if(row.startsWith('cut ')){
      assert.equal(signals[i-1],'setting 0 -1',JSON.stringify(signals));
      assert.equal(signals[i+1],'setting 0 '+row.slice(4),JSON.stringify(signals));
    }
    const after={...g.wire};await closed();
    assert.equal(await g.start('operate_workstation',args,key),ref);
    const status=await g.call('inspect_operations',{intent:'status',operationRef:ref});
    assert.deepEqual(status.data.operation.data,op.data);
    assert.deepEqual(g.wire,after);return op.data;
  }
  if(pending){
    await g.scenario('切石选项写出后始终缺少回执，未取物且同键恢复不重发',async()=>{
      await prepare();await g.set(9,'stone',1);
      const before={...g.wire},resume=g.holdAfter('cut'),key='unconfirmed-cut';
      try{
        const ref=await g.start('operate_workstation',slab,key);
        await g.wait(async()=>g.wire.cut===before.cut+1,9000);
        assert.equal(g.wire.click,before.click+2);
        assert.equal(await g.stock('stone_slab'),0);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const op=await g.done(ref,16000);
        assert.equal(op.outcome,'unknown',JSON.stringify(op));
        assert.equal(op.data.reason,'cutChoiceUnconfirmed');
        assert.equal(op.error.code,'EFFECT_UNCONFIRMED');assert.equal(op.error.retry,'inspect_first');
        assert.equal(op.data.completedBatches,0);assert.equal(op.data.storedCount,0);
        assert.equal((await g.recover(key)).ref,ref);
        assert.equal(await g.start('operate_workstation',slab,key),ref);
        assert.equal(g.wire.cut,before.cut+1);assert.equal(g.wire.click,before.click+2);
        assert.equal(g.wire.drop,before.drop);
      }finally{resume();}
    });
    return;
  }
  await g.scenario('菜单第一项为零时先等投料复位再选择，不能把开窗初值算作实际选择',async()=>{
    await prepare();await g.set(9,'smooth_stone',1);
    const data=await produce({...slab,item:'smooth_stone_slab'},'only-cut');
    assert.equal(data.completedBatches,1);assert.equal(data.storedCount,2);
    assert.equal(await g.stock('smooth_stone'),0);assert.equal(await g.stock('smooth_stone_slab'),2);
    assert.deepEqual(g.rest.events.filter(s=>s.startsWith('cut ')),['cut 0']);
  });
  await g.scenario('按切石引用取两批半砖，独立核对两件投入、四件入包和原请求不重发',async()=>{
    await prepare();await g.set(9,'stone',3);
    const entry=await recipe(),before={...g.wire};
    const over=await g.done(await g.start('operate_workstation',{...slab,minOutputCount:3}));
    assert.equal(over.outcome,'unmet');assert.equal(over.data.reason,'overproduction');
    const mismatch=await g.done(await g.start('operate_workstation',{...slab,recipeId:'bread',recipeRef:entry.recipeRef}));
    assert.equal(mismatch.outcome,'unmet');assert.equal(mismatch.data.reason,'staleRecipeRef');
    assert.deepEqual(g.wire,before);
    const data=await produce({...slab,minOutputCount:3,maxExtraOutput:1,recipeRef:entry.recipeRef},'two-cuts');
    assert.equal(data.recipeId,entry.recipeId);assert.equal(data.recipeRef,entry.recipeRef);
    assert.equal(data.requestedBatches,2);assert.equal(data.completedBatches,2);
    assert.equal(data.craftedCount,4);assert.equal(data.storedCount,4);
    assert.deepEqual(data.consumed,[{item:'minecraft:stone',count:2}]);
    assert.equal(await g.stock('stone'),1);assert.equal(await g.stock('stone_slab'),4);
  });
  await g.scenario('切石只投与指定原料组件一致的一件，未匹配变体保持原数',async()=>{
    await prepare();
    const sample='minecraft:stone[custom_data={cut:1b}]',other='minecraft:stone[custom_data={cut:2b}]';
    await g.set(9,other,2);await g.set(10,sample,1);
    const data=await produce({intent:'process',item:'stone_bricks',materials:{0:{item:'stone',likeSlot:10}},
      craftBatches:1,timeoutMs:12000},'exact-cut');
    assert.deepEqual(data.workstation,point);assert.equal(data.craftedCount,1);assert.equal(data.storedCount,1);
    assert.equal(await g.stock(other),2);assert.equal(await g.stock(sample),0);assert.equal(await g.stock('stone_bricks'),1);
  });
  await g.scenario('切石缺料、错料与普通工作台均不选菜单、不扣材料',async()=>{
    await prepare();await g.set(9,'stone',1);
    const before={...g.wire};
    const short=await g.done(await g.start('operate_workstation',{...slab,craftBatches:2}));
    assert.notEqual(short.outcome,'achieved');assert.equal(short.data.reason,'materialsUnavailable');
    assert.equal(short.data.completedBatches,0);await closed();
    const wrong=await g.done(await g.start('operate_workstation',{...slab,materials:{0:{item:'dirt'}}}));
    assert.equal(wrong.outcome,'unmet');assert.equal(wrong.data.reason,'materialMismatch');
    await g.command('setblock 8 17 10 crafting_table');await g.visibleBlock(8,17,10,'crafting_table');
    const count=g.wire.place;
    const other=await g.done(await g.start('operate_workstation',slab));assert.equal(other.outcome,'unmet');
    assert.equal(g.wire.place,count);assert.equal(g.wire.cut,before.cut);assert.equal(g.wire.click,before.click);
    assert.equal(await g.stock('stone'),1);assert.equal(await g.stock('stone_slab'),0);
  });
  await g.scenario('切石排队更换样本后拒绝，保持原站位且没有开窗',async()=>{
    await prepare();await g.set(9,'stone',2);
    const before={...g.wire},hold=await g.start('wait_for',{intent:'duration',durationMs:10000,timeoutMs:15000});
    const ref=await g.start('operate_workstation',{...slab,materials:{0:{likeSlot:9}}});
    await g.set(9,'minecraft:stone[custom_data={renewed:1}]',3);
    await g.call('control_operations',{intent:'interrupt',operationRef:hold});
    const denied=await g.done(ref);assert.equal(denied.outcome,'unmet');assert.equal(denied.data.reason,'materialsChanged');
    assert.deepEqual(g.wire,before);assert.equal(await g.stock('stone'),3);assert.equal(await g.stock('stone_slab'),0);
  });
  await g.scenario('切石选择写出后中断，不从未确认的预览拿取产物或重复选择',async()=>{
    await prepare();await g.set(9,'stone',1);
    const before={...g.wire},resume=g.holdAfter('cut');
    let ref;
    try{
      ref=await g.start('operate_workstation',slab,'cut-pending');
      await g.wait(async()=>g.wire.cut===before.cut+1,9000);
      await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    }finally{resume();}
    const op=await g.done(ref,16000);
    assert.equal(op.outcome,'partial',JSON.stringify(op));
    assert.equal(op.data.reason,'cancelled');assert.equal(op.data.windowClosed,true);
    assert.equal(g.wire.close,before.close+1);assert.equal(g.wire.click,before.click+4);
    assert.equal(op.data.completedBatches,0);assert.equal(op.data.craftedCount,0);assert.equal(op.data.storedCount,0);
    const after={...g.wire};assert.equal(await g.start('operate_workstation',slab,'cut-pending'),ref);
    assert.deepEqual(g.wire,after);assert.equal(g.wire.cut,before.cut+1);
    assert.equal((await g.recover('cut-pending')).ref,ref);
    await closed();assert.equal(await g.stock('stone'),1);assert.equal(await g.stock('stone_slab'),0);
    assert.equal(g.wire.drop,before.drop);
  });
  for(const step of [2,3,4])await g.scenario(['切石投料迟到时只归还原料','切石取出迟到时收回光标成品','切石入包迟到时保留已确认产量'][step-2],async()=>{
    await prepare();await g.set(9,'stone',1);
    const before={...g.wire},resume=g.holdAfterClick(step),key='cut-click-'+step;
    let ref;
    try{
      ref=await g.start('operate_workstation',slab,key);
      await g.wait(()=>g.wire.click===before.click+step,9000);
      await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    }finally{resume();}
    const op=await g.done(ref,16000);
    const made=step>2?2:0;
    assert.equal(op.data.completedBatches,made/2,JSON.stringify(op));
    assert.equal(op.data.craftedCount,made);assert.equal(op.data.storedCount,made);
    assert.deepEqual(op.data.consumed,made?[{item:'minecraft:stone',count:1}]:[]);
    assert.equal(op.data.windowClosed,true);assert.equal(g.wire.close,before.close+1);
    assert.equal(g.wire.click,before.click+4);assert.equal(g.wire.cut,before.cut+Number(step>2));
    assert.equal(g.wire.drop,before.drop);await closed();
    assert.equal(await g.stock('stone'),Number(!made));assert.equal(await g.stock('stone_slab'),made);
    const after={...g.wire};
    assert.equal(await g.start('operate_workstation',slab,key),ref);
    assert.equal((await g.recover(key)).ref,ref);assert.deepEqual(g.wire,after);
  });
  await g.scenario('锁定远处切石机时先判定站位，允许接近后取回一份成品',async()=>{
    await g.reset();await g.set(9,'stone',1);
    try{
      await g.command('setblock 8 17 15 stonecutter');await g.visibleBlock(8,17,15,'stonecutter');
      const before={...g.wire},args={...slab,z:15,item:'stone_stairs',timeoutMs:22000};
      const fixed=await g.done(await g.start('operate_workstation',{...args,fixedPosition:true}));
      assert.equal(fixed.outcome,'unmet');assert.deepEqual(g.wire,before);
      g.rest.events.length=0;
      const data=await produce(args,'far-cut');assert.equal(data.approach.arrived,true);
      assert.equal(data.storedCount,1);assert.equal(await g.stock('stone'),0);assert.equal(await g.stock('stone_stairs'),1);
    }finally{await g.command('setblock 8 17 15 air');}
  });
}
