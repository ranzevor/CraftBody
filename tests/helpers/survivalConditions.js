import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testConditions(g){
  /** @param {object} goal @param {string} [key] */
  const start=(goal,key)=>g.start('wait_for',{intent:'condition',timeoutMs:10000,...goal},key);
  /** @param {string} ref */
  const status=async ref=>(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
  /** @param {string} ref */
  async function waiting(ref){await g.wait(async()=>(await status(ref)).state==='running');}
  /** @param {string} ref @param {string|number|boolean} value */
  async function met(ref,value){
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved');assert.equal(op.data.conditionStatus,'met');
    assert.equal(op.data.observed,value);assert.ok(op.data.waitedMs>=0&&op.data.waitedMs<10000);
    return op.data;
  }
  const world=async()=>(await g.call('get_game_context',{intent:'world'})).data.world;
  const survival=async()=>(await g.call('get_game_context',{intent:'survival'})).data.survival;
  /** @param {string} title @param {()=>Promise<void>} run */
  async function scenario(title,run){
    await g.scenario(title,async()=>{
      await g.reset();
      await g.wait(()=>g.movement.x===8.5&&g.movement.y===17&&g.movement.z===8.5);
      const wire={...g.wire},moved=g.movement.changes;
      await run();
      assert.deepEqual(g.wire,wire);assert.equal(g.movement.changes,moved);
    });
  }
  await scenario('等待可见方块时继续读取游戏，穿墙不能提前满足，重放复用原终态',async()=>{
    const goal={condition:'block_state',x:8,y:17,z:12,expectedState:'dirt'},key='observed-dirt';
    try{
      await g.command('fill 7 17 10 9 20 10 stone');
      await g.command('setblock 8 17 12 dirt');
      await g.set(35,'stick',1);
      assert.match(await g.command('execute if block 8 17 12 dirt'),/Test passed/);
      const ref=await start(goal,key);await waiting(ref);
      assert.equal(await start(goal,key),ref);
      assert.equal((await g.recover(key)).ref,ref);
      assert.equal((await world()).dimension,'minecraft:overworld');
      await g.sleep(200);
      assert.equal((await status(ref)).state,'running');
      await g.command('fill 7 17 10 9 20 10 air');
      const data=await met(ref,'minecraft:dirt');
      assert.equal(data.condition,'block_state');assert.ok(data.waitedMs>=150);
      await g.command('setblock 8 17 12 air');
      assert.equal(await start(goal,key),ref);
      assert.deepEqual((await g.done(ref)).data,data);
    }finally{
      await g.command('fill 7 17 10 9 20 10 air');
      await g.command('setblock 8 17 12 air');
    }
  });
  await scenario('库存计入副手，取消排队的条件，运行中断与到期都不报达成',async()=>{
    const goal={condition:'inventory_count',item:'bread',threshold:3,comparison:'equal'};
    const ref=await start(goal);await waiting(ref);
    const queued=await start({...goal,threshold:5});
    assert.equal((await status(queued)).state,'queued');
    assert.equal((await g.call('control_operations',{intent:'cancel',operationRef:queued})).data.changed,true);
    assert.equal((await g.done(queued)).state,'cancelled');
    await g.set(9,'bread',2);assert.equal((await status(ref)).state,'running');
    await g.set(45,'bread',1);assert.equal(await g.stock('bread'),3);
    await met(ref,3);
    const pending=await start({...goal,threshold:4});await waiting(pending);
    assert.equal((await g.call('control_operations',{intent:'interrupt',operationRef:pending})).data.changed,true);
    const interrupted=await g.done(pending);
    assert.equal(interrupted.state,'interrupted');assert.equal(interrupted.data.conditionStatus,'interrupted');
    const timeout=await g.done(await start({...goal,threshold:4,timeoutMs:550}));
    assert.equal(timeout.outcome,'unmet');assert.equal(timeout.error.code,'BUDGET_EXCEEDED');
    assert.equal(timeout.data.conditionStatus,'timed_out');assert.equal(timeout.data.observed,null);
  });
  await scenario('只等原引用的实体重现，同坐标同名替换使原等待失效',async()=>{
    const summon='summon armor_stand 8.5 17 12.5 {NoGravity:1b,Tags:["cb_condition"],CustomName:\'{"text":"Spruce"}\',CustomNameVisible:1b}';
    const wall='fill 7 17 10 9 20 10 ';
    try{
      assert.match(await g.command(summon),/Summoned new/);
      const view=async()=>(await g.call('observe_world',{intent:'entities',shape:'sphere',radius:6,name:'Spruce'})).data.entities;
      await g.wait(async()=>(await view()).length===1);
      const entityRef=(await view())[0].entityRef;
      const hidden=async()=>{
        await g.command(wall+'stone');
        await g.wait(async()=>(await g.call('observe_world',{intent:'entity',entityRef})).data.status==='not_visible');
        const ref=await start({condition:'entity_visible',entityRef});await waiting(ref);return ref;
      };
      const ref=await hidden();
      await g.command(wall+'air');await met(ref,true);
      const stale=await hidden();
      await g.command('kill @e[tag=cb_condition]');
      assert.match(await g.command(summon),/Summoned new/);
      await g.command(wall+'air');
      const result=await g.done(stale);
      assert.equal(result.outcome,'unmet');assert.equal(result.data.conditionStatus,'expired');assert.equal(result.data.observed,null);
      await g.wait(async()=>(await view()).length===1);
      assert.notEqual((await view())[0].entityRef,entityRef);
    }finally{
      await g.command(wall+'air');await g.command('kill @e[tag=cb_condition]');await g.command('kill @e[type=item]');
    }
  });
  await scenario('经验、生命和饥饿值取服务端输入，效果添加与移除分别确认',async()=>{
    const player=g.player;
    try{
      await g.command('experience set '+player+' 0 levels');
      await g.command('experience set '+player+' 0 points');
      await g.wait(async()=>(await survival()).experience?.level===0);
      const goal=await start({condition:'experience_level',threshold:3});
      await waiting(goal);
      await g.command('experience set '+player+' 3 levels');
      assert.match(await g.command('experience query '+player+' levels'),/has 3 experience levels/);
      await met(goal,3);
      await g.command('experience set '+player+' 4 points');
      await g.wait(async()=>(await survival()).experience?.progress>0);
      const xp=(await survival()).experience;
      assert.equal(xp.level,3);assert.ok(xp.progress<1);
      await g.command('effect give '+player+' minecraft:speed 45 1 true');
      /** @param {any} effect */
      const speed=effect=>effect.effect==='minecraft:speed';
      await g.wait(async()=>(await survival()).activeEffects.some(speed));
      const effect=(await survival()).activeEffects.find(speed);
      assert.equal(effect.amplifier,1);assert.ok(effect.durationTicks>0&&effect.durationTicks<=900);
      await g.command('effect clear '+player+' minecraft:speed');
      await g.wait(async()=>!(await survival()).activeEffects.some(speed));
      await g.full();
      await met(await start({condition:'food',threshold:20,comparison:'equal'}),await g.food());
      const vitals=await survival();
      await met(await start({condition:'health',threshold:vitals.health,comparison:'equal'}),vitals.health);
      const actor=(await g.call('get_game_context',{intent:'player'})).data.player;
      assert.equal(actor.riding,false);assert.equal(actor.pose,0);
    }finally{
      await g.command('effect clear '+player);
      await g.command('experience set '+player+' 0 levels');
      await g.command('experience set '+player+' 0 points');
    }
  });
  await scenario('等待跨日时刻和实际降雨、停雨，不用本地计时推算天气或时刻',async()=>{
    try{
      await g.command('time set 12000');
      await g.wait(async()=>(await world()).time?.dayTick===12000);
      assert.equal((await world()).time.daylightCycle,false);
      const midnight=await start({condition:'day_time',fromTick:23990,toTick:100});
      await waiting(midnight);await g.command('time set 30');
      assert.match(await g.command('time query daytime'),/\b30\b/);
      await met(midnight,30);
      await g.command('weather clear');
      const rain=await start({condition:'rain',raining:true});await waiting(rain);
      assert.match(await g.command('weather rain 60s'),/rain/i);
      await met(rain,true);
      await g.wait(async()=>(await world()).weather.rainLevel>0);
      const clear=await start({condition:'rain',raining:false});await waiting(clear);
      assert.match(await g.command('weather clear'),/clear/i);
      await met(clear,false);
    }finally{await g.command('weather clear');await g.command('time set day');}
  });
}
