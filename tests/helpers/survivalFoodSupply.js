import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} [pending] */
export async function testFoodSupply(g,pending=false){
  const tool='collect_resources',position={x:8,y:17,z:10};
  /** @param {object} input @param {string} [key] */
  const start=(input,key)=>g.start(tool,{intent:'food',item:'bread',timeoutMs:30000,...input},key);
  /** @param {object} input */
  const run=async input=>g.done(await start(input),35000);
  /** @param {number} count */
  async function bread(count){
    const response=await g.command('summon item 8.5 17.05 12.5 {PickupDelay:0s,Item:{id:"minecraft:bread",count:'+count+'}}');
    assert.match(response,/Summoned/);
    await g.wait(async()=>{
      const {data}=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:8,category:'item'});
      return data.entities.some((/** @type {any} */ e)=>e.item==='minecraft:bread');
    });
  }
  if(pending){
    await g.scenario('食物获取在进食阶段定向释放，只释放原手一次，保留已入包和未决消耗',async()=>{
      await g.reset();
      const level=await g.hunger();await bread(1);
      const key='stop-meal',args={sources:['drops'],targetFood:level+5,hand:'main'};
      const before={...g.wire},ref=await start(args,key);
      await g.wait(()=>g.wire.use>before.use,15000);
      const stop={intent:'release_item',operationRef:ref};
      const wrong=await g.call('control_operations',{...stop,hand:'off'});
      assert.equal(wrong.outcome,'not_applicable');
      assert.equal(g.wire.release,before.release);
      const release=await g.call('control_operations',{...stop,hand:'main'});
      assert.equal(release.kind,'accepted',JSON.stringify({wrong,release,elapsed:performance.now()-g.timing.usedAt}));
      assert.equal(release.data.changed,true);assert.equal(release.data.targetOperation.ref,ref);
      const op=await g.done(ref);
      assert.equal(op.state,'interrupted',JSON.stringify(op));assert.equal(op.outcome,'unknown');
      assert.equal(op.data.storedCount,1);assert.equal(op.data.confirmedCount,0);
      assert.equal(op.data.consumedCount,null);assert.equal(op.data.finalCount,null);
      await g.sleep(1750);
      assert.equal(await g.stock('bread'),1);assert.equal(await g.food(),level);
      assert.equal((await g.recover(key)).ref,ref);assert.equal(await start(args,key),ref);
      assert.equal(g.wire.release,before.release+1);assert.equal(g.wire.use,before.use+1);
    });
    return;
  }
  await g.scenario('储备只取得缺口，拾入整堆时分列原有、所得、最终存量与超量，不主动进食',async()=>{
    await g.reset();await g.set(9,'bread',1);await bread(5);
    const key='reserve',args={targetCount:4,likeSlot:9},before={...g.wire};
    const ref=await start(args,key);
    assert.equal(await start(args,key),ref);
    const op=await g.done(ref,35000),data=op.data;
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(data.unit,'reserve');
    assert.equal(data.storedCount,5);assert.equal(data.finalCount,6);assert.equal(data.extraCount,2);
    assert.equal(data.remainingCount,0);assert.equal(data.consumedCount,0);assert.equal(data.foodAfter,null);
    assert.equal(await g.stock('bread'),6);assert.equal(g.wire.use,before.use);assert.equal(g.wire.place,before.place);
    const after={...g.wire},moves=g.movement.changes;
    assert.equal((await g.recover(key)).ref,ref);assert.equal(await start(args,key),ref);
    const met=await run({targetCount:4,sources:['inventory']});
    assert.equal(met.outcome,'achieved');assert.equal(met.data.storedCount,0);assert.equal(met.data.extraCount,0);
    assert.deepEqual(g.wire,after);assert.equal(g.movement.changes,moves);
  });
  await g.scenario('未准许的来源不取材，精确数量、样本不符和传送食物在行动前停止',async()=>{
    await g.reset();await g.set(9,'apple',1);await g.set(10,'wheat',6);await bread(2);
    const before={...g.wire},position=g.movement.changes;
    for(const input of [{sources:['inventory'],targetCount:2},{strictQuantity:true},{likeSlot:9},{item:'chorus_fruit'}]){
      const result=await run(input);
      assert.equal(result.outcome,'unmet',JSON.stringify(result));assert.equal(result.data.sentToServer,false);
    }
    assert.equal(await g.stock('wheat'),6);assert.equal(await g.stock('bread'),0);
    assert.deepEqual(g.wire,before);assert.equal(g.movement.changes,position);
  });
  await g.scenario('只用现有库存进食，达到饥饿目标后保留另一份，副手恢复',async()=>{
    await g.reset();
    const food=await g.hunger();await g.set(45,'bread',2);
    const before={...g.wire};
    const op=await run({targetFood:food+3,sources:['inventory'],hand:'off'});
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.storedCount,0);
    assert.equal(op.data.consumedCount,1);assert.equal(op.data.confirmedCount,1);
    assert.equal(op.data.foodBefore,food);assert.equal(op.data.foodAfter,food+5);
    assert.equal(op.data.extraCount,2);assert.equal(await g.food(),food+5);
    assert.equal(await g.slot(45,'bread'),1);assert.equal(g.wire.off,before.off+1);
    const after={...g.wire};
    const done=await run({targetFood:food+5});assert.equal(done.outcome,'achieved');assert.deepEqual(g.wire,after);
  });
  await g.scenario('补齐食物后实际吃两份，角色饥饿、入包、消耗和余量分别核对',async()=>{
    await g.reset();const food=await g.hunger();
    await g.set(9,'bread',1);await bread(3);
    const before={...g.wire};
    const result=await run({targetFood:food+10});
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(result.data.storedCount,3);assert.equal(result.data.confirmedCount,2);
    assert.equal(result.data.consumedCount,2);assert.equal(result.data.finalCount,2);
    assert.equal(await g.stock('bread'),2);assert.equal(await g.food(),food+10);assert.equal(g.wire.use,before.use+2);
  });
  await g.scenario('仅许可新掉落进食时不动原有份额，缺一份时保留真实饥饿缺口',async()=>{
    await g.reset();const food=await g.hunger();
    await g.set(9,'bread',2);await bread(1);
    const before={...g.wire},op=await run({targetFood:food+10,sources:['drops']});
    assert.equal(op.outcome,'partial',JSON.stringify(op));assert.equal(op.data.storedCount,1);
    assert.equal(op.data.confirmedCount,1);assert.equal(op.data.consumedCount,1);
    assert.equal(op.data.remainingCount,5);assert.equal(op.data.finalCount,2);
    assert.equal(await g.food(),food+5);assert.equal(await g.stock('bread'),2);assert.equal(g.wire.use,before.use+1);
  });
  /** @param {number} wheat */
  async function station(wheat){
    await g.reset();await g.set(9,'wheat',wheat);
    await g.command('setblock 8 17 10 crafting_table');await g.visibleBlock(8,17,10,'crafting_table');
  }
  const craft={sources:['craft'],...position};
  try{
    await g.scenario('只准制作一批时从六份小麦中用三份，关窗并保留净增缺口',async()=>{
      await station(6);const before={...g.wire};
      const op=await run({...craft,count:2,maxBatches:1});
      assert.equal(op.outcome,'partial',JSON.stringify(op));
      assert.equal(op.data.unit,'food');assert.equal(op.data.craftedCount,1);assert.equal(op.data.storedCount,1);
      assert.equal(op.data.remainingCount,1);assert.equal(op.data.consumedCount,0);
      assert.equal(await g.stock('bread'),1);assert.equal(await g.stock('wheat'),3);
      assert.equal(g.wire.use,before.use);assert.equal(g.wire.place,before.place+1);
      assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
    });
    await g.scenario('明确允许按需制作和进食，一次父操作取得面包、关台、食用再恢复',async()=>{
      await station(6);const food=await g.hunger(),before={...g.wire},key='make-and-eat';
      const args={...craft,targetFood:food+5};
      const ref=await start(args,key),op=await g.done(ref,35000);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.equal(op.data.craftedCount,1);assert.equal(op.data.storedCount,1);assert.equal(op.data.consumedCount,1);
      assert.equal(op.data.finalCount,0);assert.equal(await g.stock('wheat'),3);assert.equal(await g.stock('bread'),0);
      assert.equal(await g.food(),food+5);assert.equal(g.wire.use,before.use+1);
      assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.close,before.close+1);
      const after={...g.wire};assert.equal(await start(args,key),ref);assert.deepEqual(g.wire,after);
    });
    await g.scenario('允许先拾取再制作，按还缺的一件用三份小麦，不按原目标重复备料',async()=>{
      await g.reset();await g.set(9,'wheat',6);await bread(1);
      await g.command('setblock 10 17 10 crafting_table');await g.visibleBlock(10,17,10,'crafting_table');
      const before={...g.wire};
      const result=await run({sources:['drops','craft'],count:2,x:10,y:17,z:10});
      assert.equal(result.outcome,'achieved',JSON.stringify(result));
      assert.equal(result.data.storedCount,2);assert.equal(result.data.craftedCount,1);
      assert.equal(result.data.finalCount,2);assert.equal(result.data.remainingCount,0);
      assert.equal(await g.stock('bread'),2);assert.equal(await g.stock('wheat'),3);
      assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.use,before.use);
    });
  }finally{
    await g.command('setblock 8 17 10 air');await g.command('setblock 10 17 10 air');
  }
}

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testFoodShortage(g){
  const point={x:8,y:17,z:19};
  try{
    await g.scenario('走向工作台时捡到目标面包，停止开台，不花原先预留的小麦',async()=>{
      await g.reset();await g.set(9,'wheat',3);
      await g.command('fill 6 16 15 10 16 21 stone');
      await g.command('setblock 8 17 19 crafting_table');await g.visibleBlock(8,17,19,'crafting_table');
      await g.command('summon item 8.5 17.05 11.5 {PickupDelay:0s,Item:{id:"minecraft:bread",count:1}}');
      await g.afterTicks(3);
      const before={...g.wire},key='unexpected-bread';
      const input={intent:'food',item:'bread',targetCount:1,sources:['craft'],strictQuantity:true,...point,timeoutMs:30000};
      const ref=await g.start('collect_resources',input,key),op=await g.done(ref,35000);
      assert.equal(op.outcome,'unknown',JSON.stringify(op));assert.equal(op.data.sentToServer,true);
      assert.equal(op.data.craftedCount,0);assert.equal(op.data.storedCount,0);
      assert.equal(op.data.finalCount,null);assert.equal(op.data.remainingCount,null);
      assert.equal(await g.stock('bread'),1);assert.equal(await g.stock('wheat'),3);
      assert.equal((await g.recover(key)).ref,ref);
      assert.equal(await g.start('collect_resources',input,key),ref);assert.deepEqual(g.wire,before);
    });
  }finally{
    await g.command('setblock 8 17 19 air');await g.command('fill 6 16 15 10 16 21 air');
  }
}
