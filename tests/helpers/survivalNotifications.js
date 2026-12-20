import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testNotifications(g){
  const query=async()=> (await g.call('get_game_context',{intent:'notifications'})).data;
  /** @param {string} watch @param {string[]} names */
  const replace=async(watch,names)=> (await g.call('set_notification_rules',{intent:'replace',watch,names})).data;
  /** @param {string} change @param {string[]} names */
  const update=async(change,names)=> (await g.call('set_notification_rules',{intent:'update',watch:'blocks',change,names})).data;
  await g.scenario('关注规则按类别增减和替换，只记录实际可见的方块变化',async()=>{
    await g.reset();
    const before={...g.wire};
    assert.deepEqual((await query()).rules,{blocks:[],mobs:[]});
    assert.equal((await replace('blocks',['dirt'])).changed,true);
    assert.equal((await update('add',['minecraft:dirt'])).changed,false);
    assert.deepEqual((await update('add',['stone'])).rules.blocks,['minecraft:dirt','minecraft:stone']);
    assert.deepEqual((await update('remove',['stone'])).rules.blocks,['minecraft:dirt']);
    assert.deepEqual((await replace('mobs',['cow'])).rules,{blocks:['minecraft:dirt'],mobs:['minecraft:cow']});
    await assert.rejects(g.call('set_notification_rules',{intent:'replace',watch:'mobs',names:['player']}),/"code":-32602.*生物 ID/);
    assert.deepEqual((await query()).rules.mobs,['minecraft:cow']);
    try{
      await g.command('fill 8 17 9 8 19 9 stone');
      await g.visibleBlock(8,17,9,'stone');
      await g.command('setblock 8 17 10 dirt');
      await g.afterTicks(4);
      assert.deepEqual((await query()).recent,[]);
      await g.command('setblock 8 17 10 air');
      await g.command('fill 8 17 9 8 19 9 air');
      await g.visibleBlock(8,17,10,'air');
      await g.command('setblock 8 17 10 dirt');
      await g.wait(async()=>(await query()).recent.length>0);
      const notifications=await query();
      assert.deepEqual(notifications.recent,[{watch:'blocks',name:'minecraft:dirt',dimension:'minecraft:overworld',position:{x:8,y:17,z:10}}]);
      assert.equal(notifications.truncated,false);assert.deepEqual(await query(),notifications);
      assert.deepEqual((await replace('blocks',[])).rules,{blocks:[],mobs:['minecraft:cow']});
      assert.deepEqual((await query()).recent,[]);
      assert.deepEqual(g.wire,before);
    }finally{
      await g.command('setblock 8 17 10 air');
      await g.command('fill 8 17 9 8 19 9 air');
    }
  });
  await g.scenario('可见生物首次进入时通知，重复观察不重报，取消关注后停止接收',async()=>{
    await g.reset();await replace('mobs',['cow']);
    const before={...g.wire},tag='craftbody_watch';
    try{
      await g.command('summon cow 10.5 17 11.5 {NoAI:1b,NoGravity:1b,Tags:["'+tag+'"]}');
      await g.wait(async()=>(await query()).recent.length>0);
      assert.deepEqual((await query()).recent,[{watch:'mobs',name:'minecraft:cow',dimension:'minecraft:overworld',position:{x:10.5,y:17,z:11.5}}]);
      await g.afterTicks(25);
      assert.equal((await query()).recent.length,1);
      await replace('mobs',[]);
      await g.command('summon cow 5.5 17 11.5 {NoAI:1b,NoGravity:1b,Tags:["'+tag+'"]}');
      await g.afterTicks(25);
      assert.deepEqual((await query()).recent,[]);
      assert.deepEqual(g.wire,before);
    }finally{
      await g.command('kill @e[tag='+tag+']');
      await replace('mobs',[]);
    }
  });
}
