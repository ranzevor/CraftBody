import assert from 'node:assert/strict';

/** @typedef {import('../../src/contracts/kernel.js').Position} Point */
/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testTreatment(g){
  const soil={x:8,y:16,z:10},plant={x:8,y:17,z:10},above={x:8,y:18,z:10};
  /** @param {Point} position @param {string} block */
  async function confirm(position,block){
    const {x,y,z}=position;
    await g.visibleBlock(x,y,z,block);
    const observed=(await g.call('observe_world',{intent:'block',...position})).data;
    assert.equal(observed.block,'minecraft:'+block);
    assert.match(await g.command('execute if block '+x+' '+y+' '+z+' minecraft:'+block),/Test passed/);
  }
  /** @param {Point} p @param {string} block */
  async function set(p,block){
    await g.command('setblock '+p.x+' '+p.y+' '+p.z+' minecraft:'+block);
    await confirm(p,block);
  }
  /** @param {string} ground */
  async function prepare(ground){
    await g.reset();
    await g.command('setblock 8 18 10 air');
    await set(soil,ground);
    await confirm(plant,'air');
  }

  /** @param {'operate_block'|'use_item'} tool @param {Point} position @param {object} fields
   * @param {string} id @param {string|null} [reason] */
  async function use(tool,position,fields,id,reason=null){
    const args={intent:tool==='operate_block'?'treat':'use',...position,...fields,fixedPosition:true};
    const before={...g.wire},key='treatment-'+id;
    const ref=await g.start(tool,args,key);
    assert.equal((await g.recover(key)).ref,ref);
    const op=await g.done(ref);
    assert.equal(op.outcome,reason?'unmet':'achieved',JSON.stringify(op));
    const data=op.data;
    assert.deepEqual(data.position,position);assert.equal(data.reason,reason);
    assert.equal(data.sentToServer,!reason);assert.equal(data.approach,null);
    assert.equal(g.wire.place,before.place+(reason?0:1));
    if(reason){
      assert.equal(data.changed,null);assert.equal(data.consumedCount,0);
      assert.equal(data.hitPoint,null);assert.equal(g.wire.click,before.click);
    }else{
      assert.equal(data.changed,true);assert.equal(data.face,'up');assert.ok(data.hitPoint);
    }
    const after={...g.wire};
    assert.equal(await g.start(tool,args,key),ref);
    assert.equal((await g.done(ref)).outcome,op.outcome);
    await g.afterTicks(1);
    assert.equal(g.wire.place,after.place);assert.equal(g.wire.click,after.click);
    assert.equal(g.wire.select,after.select);assert.equal(g.wire.dig,before.dig);assert.equal(g.wire.use,before.use);
    return data;
  }

  const previous=(await g.command('gamerule randomTickSpeed')).match(/(\d+)\s*$/);
  assert.ok(previous);
  try{
    await g.command('gamerule randomTickSpeed 0');
    assert.match(await g.command('gamerule randomTickSpeed'),/\b0\s*$/);
    await g.scenario('主手铁锄只开垦一次，耕地和工具损耗分别确认',async()=>{
      await prepare('dirt');await g.set(36,'iron_hoe[minecraft:damage=4]',1);
      assert.equal(await g.slot(36,'iron_hoe[minecraft:damage=4]'),1);
      const data=await use('operate_block',soil,{operation:'till',hand:'main',item:'iron_hoe',from:36,
        expectedState:'dirt',face:'up'},'till');
      assert.deepEqual([data.operation,data.hand,data.item,data.handStatus],['till','main','minecraft:iron_hoe','unchanged']);
      assert.deepEqual([data.beforeBlock,data.afterBlock,data.durabilityUsed,data.broken,data.consumedCount],
        ['minecraft:dirt','minecraft:farmland[moisture=0]',1,false,0]);
      await confirm(soil,'farmland[moisture=0]');
      assert.equal(await g.slot(36,'iron_hoe[minecraft:damage=5]'),1);
    });

    await g.scenario('指定副手石锹时按物品推断土径操作，主手物品不变',async()=>{
      await prepare('dirt');await g.set(36,'stick',2);await g.set(45,'stone_shovel[minecraft:damage=2]',1);
      const data=await use('use_item',soil,{item:'minecraft:stone_shovel',hand:'off',from:45,
        expectedState:'dirt',face:'up'},'path');
      assert.deepEqual([data.operation,data.hand,data.item,data.handStatus],['path','off','minecraft:stone_shovel','unchanged']);
      assert.deepEqual([data.beforeBlock,data.afterBlock,data.durabilityUsed,data.broken,data.consumedCount],
        ['minecraft:dirt','minecraft:dirt_path',1,false,0]);
      await confirm(soil,'dirt_path');
      assert.equal(await g.slot(45,'stone_shovel[minecraft:damage=3]'),1);
      assert.equal(await g.slot(36,'stick'),2);
    });

    await g.scenario('自动从背包借用锄，砂土变泥土后归还已损耗的工具',async()=>{
      await prepare('coarse_dirt');await g.set(36,'stick',3);await g.set(12,'iron_hoe[minecraft:damage=8]',1);
      const clicks=g.wire.click;
      const data=await use('operate_block',soil,{operation:'till',expectedState:'coarse_dirt',face:'up'},'bag');
      assert.deepEqual([data.hand,data.item,data.handStatus,data.durabilityUsed,data.broken,data.consumedCount],
        ['main','minecraft:iron_hoe','restored',1,false,0]);
      assert.deepEqual([data.beforeBlock,data.afterBlock],['minecraft:coarse_dirt','minecraft:dirt']);
      assert.ok(g.wire.click>clicks);await confirm(soil,'dirt');
      assert.equal(await g.selected(),0);assert.equal(await g.slot(36,'stick'),3);
      assert.equal(await g.slot(12,'iron_hoe[minecraft:damage=9]'),1);
      assert.equal(await g.stock('iron_hoe'),1);
    });

    await g.scenario('木锄末点耐久实际耗尽，原槽为空且地面已开垦',async()=>{
      await prepare('dirt');await g.set(36,'wooden_hoe[minecraft:damage=58]',1);
      assert.equal(await g.slot(36,'wooden_hoe[minecraft:damage=58]'),1);
      const data=await use('use_item',soil,{item:'wooden_hoe',expectedState:'dirt',face:'up'},'break');
      assert.deepEqual([data.durabilityUsed,data.broken,data.consumedCount,data.afterBlock],
        [1,true,1,'minecraft:farmland[moisture=0]']);
      await confirm(soil,'farmland[moisture=0]');await g.sync(36,null,0);
      assert.equal(await g.stock('wooden_hoe'),0);
    });

    for(const [crop,age,max] of /** @type {const} */([['wheat',0,7],['carrots',6,7],['potatoes',6,7]])){
      await g.scenario('核对骨粉实耗与实际作物年龄 '+crop,async()=>{
        await prepare('farmland[moisture=7]');
        const start=crop+'[age='+age+']';
        await set(plant,start);await g.set(36,'bone_meal',3);
        const data=await use('operate_block',plant,{operation:'fertilize',face:'up',expectedState:start},crop);
        assert.deepEqual([data.beforeBlock,data.item,data.consumedCount,data.durabilityUsed,data.broken],
          ['minecraft:'+start,'minecraft:bone_meal',1,null,null]);
        const serverBlock=(await g.call('observe_world',{intent:'block',...plant})).data.block;
        const grown=String(serverBlock).match(/\[age=(\d+)\]$/);
        assert.ok(grown);
        const actual=Number(grown[1]);
        assert.ok(actual>age&&actual<=max);assert.equal(data.afterBlock,serverBlock);
        assert.equal(data.mature,actual===max);assert.equal(data.mature,age===6);
        await confirm(plant,crop+'[age='+actual+']');
        assert.equal(await g.slot(36,'bone_meal'),2);assert.equal(await g.stock('bone_meal'),2);
      });
    }

    await g.scenario('主手只向空末地传送门框嵌眼，原槽和库存均减一，已有眼时不触发抛出',async()=>{
      await prepare('stone');await set(plant,'end_portal_frame[eye=false,facing=north]');
      await g.set(36,'ender_eye',2);
      const data=await use('use_item',plant,{hand:'main',item:'ender_eye',from:36,face:'up'},'insert');
      assert.deepEqual([data.operation,data.consumedCount,data.durabilityUsed,data.broken],['insert',1,null,null]);
      assert.equal(data.afterBlock,'minecraft:end_portal_frame[eye=true,facing=north]');
      assert.equal(await g.slot(36,'ender_eye'),1);assert.equal(await g.stock('ender_eye'),1);
      await confirm(plant,'end_portal_frame[eye=true,facing=north]');
      await use('operate_block',plant,{operation:'insert',face:'up'},'filled','wrong_target');
      assert.equal(await g.stock('ender_eye'),1);
    });

    await g.scenario('副手打火石点燃已有灵魂营火，只改变点燃状态并核实耐久，重试不在相邻格点火',async()=>{
      const start='soul_campfire[facing=east,lit=false,signal_fire=false,waterlogged=false]';
      await prepare('stone');await set(plant,start);
      await g.set(45,'flint_and_steel[minecraft:damage=3]',1);
      const data=await use('operate_block',plant,{operation:'light',hand:'off',face:'up',expectedState:start},'campfire');
      assert.deepEqual([data.hand,data.item,data.durabilityUsed,data.broken,data.consumedCount],
        ['off','minecraft:flint_and_steel',1,false,0]);
      await confirm(plant,start.replace('lit=false','lit=true'));
      await use('use_item',plant,{hand:'off',item:'flint_and_steel',face:'up'},'lit','wrong_target');
      assert.equal(await g.slot(45,'flint_and_steel[minecraft:damage=4]'),1);
      await confirm(above,'air');
    });

    await g.scenario('彩色蜡烛点燃保留根数，打火石末点耐久耗尽，普通石块不发送使用包',async()=>{
      const start='red_candle[candles=3,lit=false,waterlogged=false]';
      await prepare('stone');await set(plant,start);
      await g.set(36,'flint_and_steel[minecraft:damage=63]',1);
      const data=await use('use_item',plant,{item:'flint_and_steel',from:36,face:'up'},'candles');
      assert.deepEqual([data.durabilityUsed,data.broken,data.consumedCount],[1,true,1]);
      await confirm(plant,start.replace('lit=false','lit=true'));await g.sync(36,null,0);
      assert.equal(await g.stock('flint_and_steel'),0);
      await set(plant,'stone');await g.set(36,'flint_and_steel',1);
      await use('operate_block',plant,{operation:'light'},'not-lightable','wrong_target');
      await confirm(above,'air');assert.equal(await g.slot(36,'flint_and_steel[minecraft:damage=0]'),1);
    });

    await g.scenario('已成熟甜菜拒绝施用骨粉，不消耗也不发送点击',async()=>{
      await prepare('farmland[moisture=7]');await set(plant,'beetroots[age=3]');await g.set(36,'bone_meal',2);
      await use('use_item',plant,{item:'bone_meal',expectedState:'beetroots[age=3]'},'mature','mature');
      assert.equal(await g.slot(36,'bone_meal'),2);await confirm(plant,'beetroots[age=3]');
    });

    await g.scenario('预期方块冲突和上方受阻均拒绝操作，不清障或损耗工具',async()=>{
      await prepare('dirt');await g.set(36,'iron_hoe[minecraft:damage=7]',1);
      await use('operate_block',soil,{operation:'till',expectedState:'coarse_dirt'},'mismatch','target_mismatch');
      await confirm(soil,'dirt');
      // 抬高目标后由北面点击，让被处理的泥土和上方阻挡同时可见。
      await set(plant,'dirt');await set(above,'stone');await confirm(plant,'dirt');
      await use('operate_block',plant,{operation:'till',expectedState:'dirt',face:'north'},'blocked','blocked_above');
      await confirm(plant,'dirt');await confirm(above,'stone');
      assert.equal(await g.slot(36,'iron_hoe[minecraft:damage=7]'),1);
    });
  }finally{
    try{
      await g.command('fill 8 17 10 8 18 10 minecraft:air');
      await g.command('setblock 8 16 10 minecraft:stone');
      await g.reset();
      await confirm(soil,'stone');await confirm(plant,'air');await confirm(above,'air');
    }finally{
      await g.command('gamerule randomTickSpeed '+previous[1]);
      assert.equal((await g.command('gamerule randomTickSpeed')).match(/(\d+)\s*$/)?.[1],previous[1]);
    }
  }
}
