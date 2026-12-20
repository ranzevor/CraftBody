import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testPickup(g){
  const selector='@e[tag=cb_pick,limit=1]',player=g.player;
  const stats=async()=> (await g.call('get_game_context',{intent:'survival'})).data.survival.experience;
  async function reset(){
    await g.command('kill @e[type=minecraft:experience_orb]');
    await g.reset();
    g.rest.events.length=0;
  }
  /** @param {string} item @param {number} count @param {number} z @param {boolean} [delayed] */
  async function drop(item,count,z,delayed=false){
    const result=await g.command('summon minecraft:item 8.5 17.05 '+z.toFixed(2)+
      ' {Tags:["cb_pick"],PickupDelay:'+(delayed?32767:0)+'s,Item:{id:"minecraft:'+item+'",count:'+count+'}}');
    assert.match(result,/Summoned/);
    await g.afterTicks(3);
    let ref='';
    await g.wait(async()=>{
      const page=await g.call('observe_world',{intent:'entities',category:'item',shape:'sphere',radius:8});
      const target=page.data.entities.find((/** @type {any} */ e)=>e.item==='minecraft:'+item&&Math.abs(e.position.z-z)<0.3);
      ref=target?.entityRef??'';
      return !!ref;
    });
    assert.ok(ref);return ref;
  }
  /** @param {string} ref */
  async function running(ref){
    await g.wait(async()=>{
      const op=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
      assert.equal(op.outcome,undefined,JSON.stringify(op));return op.state==='running';
    });
    await g.afterTicks(2);
  }
  const notices=()=>g.rest.events.filter(line=>line.startsWith('collect '));
  await g.scenario('走近一堆四件泥土，按件取得至少三件，服务端库存与额外所得、重放分别核实',async()=>{
    await reset();
    const entityRef=await drop('dirt',4,12.5),moves=g.movement.changes;
    const args={intent:'items',entityRef,item:'dirt',count:3,timeoutMs:11000};
    const fixed=await g.done(await g.start('collect_resources',{...args,fixedPosition:true}));
    assert.equal(fixed.outcome,'unmet');assert.equal(fixed.data.sentToServer,false);
    assert.equal(await g.stock('dirt'),0);assert.equal(g.movement.changes,moves);
    const key='pickup-items',ref=await g.start('collect_resources',args,key);
    const op=await g.done(ref),after=await g.stock('dirt');
    assert.equal(op.outcome,'achieved',JSON.stringify({after,events:g.rest.events}));
    assert.equal(after,4);assert.equal(op.data.sentToServer,true);assert.ok(g.movement.changes>moves);
    assert.equal(op.data.confirmedCount,1);assert.equal(op.data.storedCount,4);assert.equal(op.data.extraCount,1);
    assert.equal(notices().length,1);assert.match(notices()[0],/ 4$/);
    assert.equal(await g.start('collect_resources',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
    assert.equal(notices().length,1);assert.equal(await g.stock('dirt'),4);
  });
  await g.scenario('精确拾取提前停止，原地等候后按堆只算一堆，拾取件数单独入账',async()=>{
    await reset();await g.set(9,'dirt',1);
    await drop('dirt',3,9,true);
    const args={intent:'items',unit:'stacks',likeSlot:9,radius:3,count:1,fixedPosition:true,timeoutMs:6000};
    const strict=await g.done(await g.start('collect_resources',{...args,strictQuantity:true}));
    assert.equal(strict.outcome,'unmet');assert.equal(strict.data.sentToServer,false);
    assert.equal(notices().length,0);assert.equal(await g.stock('dirt'),1);
    const ref=await g.start('collect_resources',args);
    await running(ref);await g.command('data merge entity '+selector+' {PickupDelay:0s}');
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(g.rest.events));
    assert.equal(op.data.sentToServer,false);assert.equal(op.data.confirmedCount,1);
    assert.equal(op.data.storedCount,3);assert.equal(op.data.extraCount,0);
    assert.equal(await g.stock('dirt'),4);assert.equal(notices().length,1);
  });
  await g.scenario('物品筛选缺货、等待时中断及目标被移除都不计入取得数量',async()=>{
    await reset();
    const entityRef=await drop('dirt',2,9,true);
    const missing=await g.done(await g.start('collect_resources',{intent:'items',item:'bread',radius:6}));
    assert.equal(missing.outcome,'unmet');assert.equal(missing.data.confirmedCount,0);
    const args={intent:'items',entityRef,fixedPosition:true,timeoutMs:5000};
    const ref=await g.start('collect_resources',args);await running(ref);
    const stop=await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    assert.equal(stop.data.changed,true);
    const stopped=await g.done(ref);assert.equal(stopped.state,'interrupted');assert.equal(stopped.data.confirmedCount,0);
    const next=await g.start('collect_resources',args);await running(next);
    await g.command('kill '+selector);
    const lost=await g.done(next);
    assert.equal(lost.outcome,'unmet');assert.equal(lost.data.confirmedCount,0);
    assert.equal(await g.stock('dirt'),0);assert.equal(notices().length,0);
  });

  await g.scenario('同种两堆分别收到本人拾取通知，沿途入包累计五件，不能复用同一槽位增量',async()=>{
    await reset();const first=await drop('dirt',2,11),second=await drop('dirt',3,13.5);
    assert.notEqual(first,second);
    const ref=await g.start('collect_resources',{intent:'items',item:'dirt',unit:'stacks',count:2,timeoutMs:12500});
    const op=await g.done(ref),after=await g.stock('dirt');
    assert.equal(op.outcome,'achieved',JSON.stringify({after,events:g.rest.events}));
    assert.equal(op.data.sentToServer,true);assert.equal(notices().length,2);
    assert.equal(op.data.confirmedCount,2);assert.equal(after,5);assert.equal(op.data.storedCount,5);
    assert.equal(op.data.extraCount,0);
  });
  await g.scenario('指定组件样本不接近另一变体，原地等待到期不触发拾取',async()=>{
    await reset();await g.set(9,'dirt',1);
    const spawn=await g.command('summon minecraft:item 8.5 17.05 11.5 {Tags:["cb_pick"],PickupDelay:32767s,'+
      'Item:{id:"minecraft:dirt",count:2,components:{"minecraft:custom_data":{marked:1b}}}}');
    assert.match(spawn,/Summoned/);
    let entityRef='';
    await g.wait(async()=>{
      const page=await g.call('observe_world',{intent:'entities',category:'item',shape:'sphere',radius:8});
      entityRef=page.data.entities.find((/** @type {any} */ e)=>e.item==='minecraft:dirt')?.entityRef;
      return !!entityRef;
    });
    const moves=g.movement.changes;
    const mismatch=await g.done(await g.start('collect_resources',{intent:'items',entityRef,item:'dirt',likeSlot:9}));
    assert.equal(mismatch.outcome,'unmet');assert.equal(mismatch.data.sentToServer,false);
    assert.equal(g.movement.changes,moves);
    assert.match(await g.command('tp '+selector+' 8.5 17.05 9.0'),/Teleported/);
    await g.wait(async()=>{
      const target=(await g.call('observe_world',{intent:'entity',entityRef})).data.entity;
      return target&&Math.abs(target.position.z-9)<0.25;
    });
    const expired=await g.done(await g.start('collect_resources',{intent:'items',entityRef,fixedPosition:true,timeoutMs:600}));
    assert.equal(expired.state,'failed');assert.equal(expired.error.code,'BUDGET_EXCEEDED');
    assert.equal(expired.data.sentToServer,false);assert.equal(expired.data.confirmedCount,0);
    assert.equal(await g.stock('dirt'),1);assert.equal(notices().length,0);
  });

  /** @param {number} value */
  async function orb(value){
    await g.command('experience set '+player+' 0 levels');
    await g.command('experience set '+player+' 0 points');
    await g.wait(async()=>{const xp=await stats();return xp?.level===0&&xp.progress===0;});
    const result=await g.command('summon minecraft:experience_orb 8.5 17.2 12.5 {Tags:["cb_pick"],Value:'+value+'s}');
    assert.match(result,/Summoned/);
    await g.afterTicks(2);
  }
  for(const unit of ['points','levels','orbs']){
    await g.scenario('真实经验球按 '+unit+' 核实吸收、等级、进度与净增，不重放',async()=>{
      await reset();await orb(8);
      const args={intent:'experience',unit,count:unit==='points'?5:1,radius:8,fixedPosition:true,timeoutMs:7000};
      const key='pickup-'+unit,ref=await g.start('collect_resources',args,key),op=await g.done(ref);
      const xp=await stats();
      const level=await g.command('experience query '+player+' levels');
      const points=await g.command('experience query '+player+' points');
      const detail=JSON.stringify({level,points,xp,events:g.rest.events});
      assert.equal(op.outcome,'achieved',detail);assert.equal(op.data.sentToServer,false);
      assert.equal(op.data.confirmedCount,1);assert.equal(notices().length,1,detail);
      assert.equal(op.data.storedCount,8,detail);assert.equal(op.data.extraCount,unit==='points'?3:0);
      assert.deepEqual([op.data.levelBefore,op.data.levelAfter,op.data.xpBefore,op.data.xpAfter],[0,1,0,1]);
      assert.match(level,/has 1 experience level/);assert.match(points,/has 1 experience point/);
      assert.equal(xp.level,1);assert.equal(await g.start('collect_resources',args,key),ref);
      assert.equal((await g.recover(key)).ref,ref);assert.equal(notices().length,1);
    });
  }
  await g.scenario('原版经验修补扣除三点并修复六点耐久，只将其余五点计入经验净增',async()=>{
    await reset();
    const item='minecraft:iron_pickaxe[damage=6,enchantments={levels:{"minecraft:mending":1}}]';
    const result=await g.command('item replace entity '+player+' weapon.mainhand with '+item);
    assert.ok(!/Incorrect|Unknown|Invalid|Malformed/.test(result),result);
    await g.sync(36,'iron_pickaxe',1);await orb(8);
    const ref=await g.start('collect_resources',{intent:'experience',unit:'points',count:5,fixedPosition:true,timeoutMs:7000});
    const op=await g.done(ref);
    const xp=await g.command('experience query '+player+' points');
    const after=await g.command('execute if items entity '+player+' weapon.mainhand minecraft:iron_pickaxe[damage=0]');
    assert.equal(op.outcome,'achieved',JSON.stringify({after,xp,events:g.rest.events}));
    assert.equal(op.data.confirmedCount,1);assert.equal(op.data.storedCount,5);assert.equal(op.data.repairedCount,6);
    assert.equal(op.data.extraCount,0);assert.match(xp,/has 5 experience points/);assert.match(after,/Test passed/);
  });
  await reset();
}
