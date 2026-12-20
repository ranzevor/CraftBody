import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testPortals(g){
  const {player}=g,overworld='minecraft:overworld',nether='minecraft:the_nether';
  /** @param {string} dimension @param {string} command */
  const inWorld=(dimension,command)=>g.command('execute in '+dimension+' run '+command);
  /** @param {string} dimension @param {number} floor */
  async function makeFrame(dimension,floor){
    const at=(/** @type {number} */ x,/** @type {number} */ y)=>x+' '+(floor+y)+' 11';
    const set=(/** @type {string} */ cmd)=>inWorld(dimension,cmd);
    await set('fill '+at(7,-1)+' '+at(10,3)+' obsidian');
    await set('fill '+at(8,0)+' '+at(9,2)+' air');
    await set('setblock '+at(8,0)+' fire');
    await g.afterTicks();
    assert.match(await set('execute if block '+at(8,0)+' nether_portal[axis=x]'),/Test passed/);
  }
  /** @param {string} destination @param {string} key @param {object} coordinates */
  async function cross(destination,key,coordinates){
    const before={...g.wire},baseline=g.movement.changes;
    const args={intent:'portal',...coordinates,dimension:destination,timeoutMs:30000};
    const ref=await g.start('navigate',args,key);
    const old=await g.start('navigate',{intent:'reach',x:8.5,y:17,z:8.5,timeoutMs:30000},key+'-old');
    const op=await g.done(ref,40000);
    assert.equal(op.outcome,'achieved',JSON.stringify({op,where:await g.command('data get entity '+player+' Dimension'),
      feet:await g.command('data get entity '+player+' Pos')}));
    assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
    assert.ok(op.data.message.includes(destination));assert.ok(g.movement.changes>baseline);
    assert.equal(g.wire.dig,before.dig);assert.equal(g.wire.place,before.place);assert.equal(g.wire.use,before.use);
    const facts=await g.command('data get entity '+player+' Dimension');
    assert.ok(facts.includes('"'+destination+'"'),facts);
    const raw=await g.command('data get entity '+player+' Pos');
    const match=raw.match(/\[([^\]]+)\]/);assert.ok(match,raw);
    const coords=match[1].split(',').map(v=>Number.parseFloat(v));assert.equal(coords.length,3);
    const local=(await g.call('get_game_context',{intent:'player'})).data.player.position;
    for(const [i,axis] of ['x','y','z'].entries()){
      assert.ok(Math.abs(op.data.position[axis]-coords[i])<0.02,raw+' '+JSON.stringify(op.data.position));
      assert.ok(Math.abs(local[axis]-coords[i])<0.02,JSON.stringify(local));
    }
    assert.ok(Math.abs(coords[1]-(destination===nether?64:17))<0.02,raw);
    const cancelled=await g.done(old);
    assert.equal(cancelled.state,'cancelled',JSON.stringify(cancelled));
    assert.equal((await g.recover(key)).ref,ref);
    assert.equal(await g.start('navigate',args,key),ref);
    return ref;
  }
  await g.reset();
  try{
    await inWorld(nether,'forceload add 8 8');
    await g.wait(async()=>(await inWorld(nether,'execute if loaded 8 63 8')).includes('Test passed'),60000);
    // 同一区段在下界重载后可能保留旧的流体计数。回填底层熔岩后再通过正式连接接收整列。
    const filled=await inWorld(nether,'fill 0 0 0 15 31 15 stone replace lava');
    assert.match(filled,/Successfully filled|No blocks were filled/);
    await inWorld(nether,'fill 3 63 4 13 69 14 stone');
    await inWorld(nether,'fill 4 64 5 12 68 13 air');
    await makeFrame(nether,64);await makeFrame(overworld,17);
    await g.afterTicks(5);
    const point={x:8,y:17,z:11};
    await g.scenario('普通步行不跨门，锁定原地、错误维度或非门格均不发送移动',async()=>{
      const baseline=g.movement.changes;
      for(const args of [{intent:'reach',x:8.5,y:17,z:11.5},
          {intent:'portal',...point,fixedPosition:true},{intent:'portal',...point,dimension:overworld},
          {intent:'portal',...point,z:10}]){
        const op=await g.done(await g.start('navigate',args));
        assert.equal(op.outcome,'unmet',JSON.stringify(op));
        assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,false);
      }
      assert.equal(g.movement.changes,baseline);
      assert.match(await g.command('data get entity '+player+' Dimension'),/minecraft:overworld/);
    });
    await g.scenario('站在门内且禁止移动时到期，未收到跨维度同步不能确认抵达',async()=>{
      await inWorld(overworld,'tp '+player+' 8.5 17 11.5 0 0');
      try{
        await g.wait(async()=>(await g.call('get_game_context',{intent:'player'})).data.player?.position?.z===11.5);
        await g.afterTicks(3);
        const args={intent:'portal',fixedPosition:true,...point,dimension:nether,timeoutMs:650};
        const ref=await g.start('navigate',args,'portal-wait');
        const op=await g.done(ref);
        assert.equal(op.outcome,'unknown',JSON.stringify(op));
        assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,false);
        assert.equal(await g.start('navigate',args,'portal-wait'),ref);
        assert.match(await g.command('data get entity '+player+' Dimension'),/minecraft:overworld/);
      }finally{
        await inWorld(overworld,'tp '+player+' 8.5 17 8.5 0 0');await g.afterTicks(5);
      }
    });
    await g.scenario('接近后在门内中断，已走入的事实保留，不替角色再次移动',async()=>{
      const args={intent:'portal',...point,dimension:nether,timeoutMs:20000};
      const ref=await g.start('navigate',args,'gate-interrupt');
      try{
        await g.wait(async()=>{
          const feet=(await g.call('get_game_context',{intent:'player'})).data.player?.position;
          return feet&&Math.abs(feet.z-11.5)<0.16;
        },10000);
        await g.afterTicks(5);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const op=await g.done(ref);
        assert.equal(op.outcome,'unknown',JSON.stringify(op));assert.equal(op.data.arrived,false);
        assert.equal(op.data.sentToServer,true);assert.equal(await g.start('navigate',args,'gate-interrupt'),ref);
        assert.match(await g.command('data get entity '+player+' Dimension'),/minecraft:overworld/);
      }finally{
        await inWorld(overworld,'tp '+player+' 8.5 17 8.5 0 0');await g.afterTicks(6);
      }
    });
    let first='';
    await g.scenario('从主世界自行走入附近下界传送门，确认服务器实际维度和出口脚位',async()=>{
      first=await cross(nether,'to-nether',{});
    });
    await g.scenario('冷却后锁定下界入口步行回主世界，旧操作仍保留原出口',async()=>{
      assert.ok(first,'尚未完成主世界到下界的通行。');
      await inWorld(nether,'tp '+player+' 8.5 64 8.5 0 0');
      await g.wait(async()=>(await g.command('data get entity '+player+' PortalCooldown')).endsWith(' 0'),30000);
      await g.afterTicks(4);
      await cross(overworld,'return-overworld',{x:8,y:64,z:11});
      const prior=await g.done(first);
      assert.ok(prior.data.message.includes(nether));assert.equal(prior.data.position.y,64);
    });
  }finally{
    await inWorld(overworld,'tp '+player+' 8.5 17 8.5 0 0');
    await inWorld(overworld,'fill 7 17 11 10 20 11 air');
    await inWorld(overworld,'fill 7 16 11 10 16 11 stone');
    await inWorld(nether,'fill 7 64 11 10 67 11 air');
    await inWorld(nether,'forceload remove 8 8');await g.afterTicks(8);
  }
}
