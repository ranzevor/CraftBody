import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testRest(g){
  const foot={x:8,y:17,z:10},head={x:8,y:17,z:11},player=g.player;
  const world=async()=>(await g.call('get_game_context',{intent:'world'})).data.world;
  /** @param {number} tick */
  async function time(tick){
    await g.command('time set '+tick);
    await g.wait(async()=>{
      const value=(await world()).time;
      return value?.dayTick===tick&&value.daylightCycle===false;
    });
  }
  /** @param {boolean} taken */
  async function occupied(taken){
    const condition='execute if block 8 17 11 minecraft:red_bed[part=head,occupied='+taken+']';
    return (await g.command(condition)).includes('Test passed');
  }
  /** @param {number} tick */
  async function bed(tick){
    await g.reset();
    await g.command('weather clear');
    await g.command('gamerule playersSleepingPercentage 101');
    await g.command('gamerule doDaylightCycle false');
    await time(tick);
    await g.command('setblock 8 17 10 minecraft:red_bed[part=foot,facing=south]');
    await g.command('setblock 8 17 11 minecraft:red_bed[part=head,facing=south]');
    assert.equal(await occupied(false),true);
    await g.visibleBlock(8,17,10,'red_bed');await g.visibleBlock(8,17,11,'red_bed');await g.afterTicks(3);
  }
  /** @param {string} label @param {()=>Promise<void>} check */
  async function scenario(label,check){
    await g.scenario(label,async()=>{
      try{await check();}
      finally{
        await g.command('gamerule playersSleepingPercentage 100');
        await g.command('gamerule doDaylightCycle false');
        // 相邻场景都可能设置 14000。先确认中间的白天，避免旧夜间读数满足下一次等待。
        await time(1000);
        await g.command('fill 8 17 10 8 17 11 air');
        await g.command('spawnpoint '+player+' 8 17 8');
        await g.command('tp '+player+' 8.5 17 8.5 0 0');
        await g.afterTicks(6);
      }
    });
  }
  await scenario('已醒时直接起床与白天入睡均未发送，主世界不使用重生锚',async()=>{
    await bed(1000);
    const before={...g.wire};
    const awake=await g.call('operate_block',{intent:'wake'});
    assert.equal(awake.outcome,'achieved');assert.equal(awake.data.reason,'alreadyAwake');
    assert.equal(awake.data.awake,true);assert.equal(awake.data.sentToServer,false);
    const day=await g.done(await g.start('operate_block',{intent:'sleep',...foot,fixedPosition:true}));
    assert.equal(day.outcome,'unmet');assert.equal(day.data.reason,'invalid_time');
    assert.ok(await occupied(false));
    await g.command('setblock 8 17 10 respawn_anchor[charges=1]');
    await g.visibleBlock(8,17,10,'respawn_anchor');
    for(const goal of ['set','charge']){
      const denied=await g.done(await g.start('operate_block',{intent:'spawn_point',goal,...foot}));
      assert.equal(denied.outcome,'unmet');assert.equal(denied.data.reason,'wrong_dimension');
      assert.equal(denied.data.sentToServer,false);
      assert.equal(denied.data.consumedCount,0);
    }
    assert.match(await g.command('execute if block 8 17 10 respawn_anchor[charges=1]'),/Test passed/);
    assert.equal(g.wire.place,before.place);assert.equal(g.wire.wake,before.wake);
  });
  await scenario('白天点击床尾设个人重生点，实际坐标在床头，未入睡，重放不重复点击',async()=>{
    await bed(1000);const before=g.wire.place;
    const args={intent:'spawn_point',...foot,goal:'set',timeoutMs:5000};
    const ref=await g.start('operate_block',args,'bed-spawn');
    const done=await g.done(ref);
    assert.equal(done.outcome,'achieved');assert.equal(done.data.spawnSet,true);
    assert.equal(done.data.slept,null);assert.equal(done.data.sentToServer,true);assert.equal(done.data.consumedCount,0);
    assert.deepEqual(done.data.position,foot);assert.ok(await occupied(false));
    assert.match(await g.command('execute if entity @a[name='+player+',nbt={SpawnX:8,SpawnY:17,SpawnZ:11}]'),/Test passed/);
    assert.equal(await g.start('operate_block',args,'bed-spawn'),ref);
    assert.equal((await g.recover('bed-spawn')).ref,ref);
    assert.equal(g.wire.place,before+1);
  });
  await scenario('夜间自动选床，实际入睡与直接起床分别确认，重复起床不再写包',async()=>{
    await bed(14000);
    const before={...g.wire};
    const ref=await g.start('operate_block',{intent:'sleep',radius:4,fixedPosition:true,timeoutMs:6000});
    const asleep=await g.done(ref);
    assert.equal(asleep.outcome,'achieved');assert.equal(asleep.state,'completed');
    assert.equal(asleep.data.slept,true);assert.equal(asleep.data.awake,false);
    assert.equal(asleep.data.daylight,null);assert.equal(asleep.data.sentToServer,true);
    assert.deepEqual(asleep.data.position,foot);
    assert.equal(g.wire.place,before.place+1);assert.ok(await occupied(true));
    assert.match(await g.command('execute if entity @a[name='+player+',nbt={SleepingX:8,SleepingY:17,SleepingZ:11}]'),/Test passed/);
    const args={intent:'wake',timeoutMs:4000};
    const awake=await g.call('operate_block',args,'wake-once');
    assert.equal(awake.outcome,'achieved');assert.equal(awake.data.sentToServer,true);
    assert.equal(awake.data.wasSleeping,true);assert.equal(awake.data.awake,true);
    assert.ok(await occupied(false));
    assert.equal((await world()).time.dayTick,14000);
    assert.deepEqual(await g.call('operate_block',args,'wake-once'),awake);
    assert.equal((await g.call('operate_block',args)).data.reason,'alreadyAwake');
    assert.equal(g.wire.wake,before.wake+1);
  });
  await scenario('仍在夜间时中断等待白天，只保留已确认的入睡，起床可直接执行',async()=>{
    await bed(14000);const before={...g.wire};
    const ref=await g.start('operate_block',{intent:'sleep',goal:'day',...head,timeoutMs:12000});
    await g.wait(()=>occupied(true));await g.afterTicks(4);
    const status=await g.call('inspect_operations',{intent:'status',operationRef:ref});
    assert.equal(status.data.operation.state,'running',JSON.stringify(status.data.operation));
    await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    const partial=await g.done(ref);
    assert.equal(partial.outcome,'partial');assert.equal(partial.data.slept,true);
    assert.notEqual(partial.data.daylight,true);assert.ok(await occupied(true));
    const awake=await g.call('operate_block',{intent:'wake'});
    assert.equal(awake.data.awake,true);assert.equal(g.wire.wake,before.wake+1);
    assert.equal(g.wire.place,before.place+1);assert.deepEqual(await g.done(ref),partial);
  });
  await scenario('自然跳夜只在新白天时刻和实际离床均到达后达成',async()=>{
    await bed(14000);
    await g.command('gamerule playersSleepingPercentage 100');
    await g.command('gamerule doDaylightCycle true');
    await g.wait(async()=>{
      const value=(await world()).time;
      return value?.daylightCycle===true&&value.dayTick>=14000&&value.dayTick<23460;
    });
    const before={...g.wire};
    g.rest.events.length=0;
    const ref=await g.start('operate_block',{intent:'sleep',goal:'day',...foot,timeoutMs:10000});
    const result=await g.done(ref,13000);
    await g.afterTicks(3);
    assert.equal(result.outcome,'achieved',JSON.stringify(g.rest.events));assert.equal(result.data.slept,true);
    assert.ok(g.rest.events.includes('bed')&&g.rest.events.includes('clear'),JSON.stringify(g.rest.events));
    assert.ok(g.rest.events.some(s=>s.startsWith('p ')),JSON.stringify(g.rest.events));
    assert.equal(result.data.daylight,true);assert.equal(result.data.awake,true);
    assert.ok(await occupied(false));
    assert.ok((await world()).time.dayTick<12000);
    assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.wake,before.wake);
  });
}

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testAnchors(g){
  const target={x:8,y:141,z:10},player=g.player;
  /** @param {string} command */
  const nether=command=>g.command('execute in minecraft:the_nether run '+command);
  /** @param {number} charges */
  async function anchor(charges){
    assert.match(await nether('execute if block 8 141 10 respawn_anchor[charges='+charges+']'),/Test passed/);
    await g.wait(async()=>{
      const sample=(await g.call('observe_world',{intent:'block',...target})).data;
      return sample.dimension==='minecraft:the_nether'&&sample.block==='minecraft:respawn_anchor[charges='+charges+']';
    });
  }
  /** @param {string} goal @param {string} key */
  const request=(goal,key)=>g.start('operate_block',{intent:'spawn_point',goal,...target,fixedPosition:true,timeoutMs:6000},key);
  await g.reset();
  try{
    await nether('forceload add 8 8');
    await g.wait(async()=>(await nether('execute if loaded 8 140 8')).includes('Test passed'),60000);
    assert.match(await nether('fill 2 140 2 14 140 14 stone'),/Successfully filled/);
    await nether('setblock 8 141 10 respawn_anchor[charges=0]');
    assert.match(await nether('tp '+player+' 8.5 141 8.5 0 0'),/Teleported/);
    await g.wait(async()=>{
      const role=(await g.call('get_game_context',{intent:'roles'})).data.roles[0];
      if(!role.ready)return false;
      const pos=(await g.call('get_game_context',{intent:'player'})).data.player?.position;
      return pos?.x===8.5&&pos.y===141&&pos.z===8.5;
    },30000);
    await anchor(0);
    await g.scenario('下界重生锚未充能不能设点，缺萤石不发交互',async()=>{
      const before=g.wire.place;
      const uncharged=await g.done(await request('set','empty-anchor'));
      assert.equal(uncharged.outcome,'unmet');assert.equal(uncharged.data.reason,'uncharged');
      const empty=await g.done(await request('charge','missing-fuel'));
      assert.equal(empty.outcome,'unmet');assert.equal(empty.data.reason,'glowstone_required');
      assert.equal(g.wire.place,before);await anchor(0);
    });
    await g.scenario('下界从背包备料充能一次，核实层数、扣料、主手恢复，重放不再消耗',async()=>{
      await g.set(36,'dirt',3);await g.set(9,'glowstone',2);
      const before=g.wire.place;
      const ref=await request('charge','anchor-charge');
      const charged=await g.done(ref);
      assert.equal(charged.outcome,'achieved');assert.equal(charged.data.sentToServer,true);
      assert.equal(charged.data.chargesBefore,0);assert.equal(charged.data.chargesAfter,1);
      assert.equal(charged.data.consumedCount,1);assert.equal(charged.data.spawnSet,null);
      assert.equal(await request('charge','anchor-charge'),ref);
      assert.equal(g.wire.place,before+1);await anchor(1);
      await g.sync(9,'glowstone',1);await g.sync(36,'dirt',3);assert.equal(await g.selected(),0);
      assert.equal(await g.stock('glowstone'),1);assert.equal(await g.slot(36,'dirt'),3);
    });
    await g.scenario('给下界重生锚设点单独确认个人出生位置，能量不变',async()=>{
      await anchor(1);const before=g.wire.place;
      const result=await g.done(await request('set','set-anchor'));
      assert.equal(result.outcome,'achieved');assert.equal(result.data.spawnSet,true);
      assert.equal(result.data.chargesBefore,1);assert.equal(result.data.chargesAfter,1);
      assert.equal(result.data.consumedCount,0);assert.equal(g.wire.place,before+1);
      await anchor(1);
      assert.match(await g.command('execute if entity @a[name='+player+',nbt={SpawnX:8,SpawnY:141,SpawnZ:10,SpawnDimension:"minecraft:the_nether"}]'),/Test passed/);
    });
    await g.scenario('下界副手充至上限不能再充能，手持萤石设点不会误充',async()=>{
      await nether('setblock 8 141 10 respawn_anchor[charges=3]');await anchor(3);
      await g.set(45,'glowstone',2);const before=g.wire.place;
      const refused=await g.done(await request('set','held-fuel'));
      assert.equal(refused.outcome,'unmet');assert.equal(refused.data.reason,'glowstone_held');
      assert.equal(g.wire.place,before);
      const result=await g.done(await request('charge','off-fuel'));
      assert.equal(result.outcome,'achieved');assert.equal(result.data.hand,'off');
      assert.equal(result.data.consumedCount,1);assert.equal(result.data.chargesAfter,4);
      await g.sync(45,'glowstone',1);await anchor(4);
      const full=await g.done(await request('charge','max-charge'));
      assert.equal(full.outcome,'unmet');assert.equal(full.data.reason,'fully_charged');
      assert.equal(full.data.sentToServer,false);assert.equal(g.wire.place,before+1);
    });
  }finally{
    await g.command('execute in minecraft:overworld run tp '+player+' 8.5 17 8.5 0 0');
    await g.command('spawnpoint '+player+' 8 17 8');
    await nether('forceload remove 8 8');await g.afterTicks(8);
  }
}
