import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testGather(g){
  const walls=['7 17 8 7 19 13','9 17 8 9 19 13','8 17 13 8 19 13'];
  const point={x:8,y:17,z:10};
  const dirt={intent:'gather',item:'dirt',blocks:['dirt'],...point,radius:1,timeoutMs:25000};
  /** @param {object} input @param {string} [key] */
  const start=(input,key)=>g.start('collect_resources',{...dirt,...input},key);
  /** @param {number} z @param {string} name */
  const block=async(z,name)=>assert.match(await g.command('execute if block 8 17 '+z+' '+name),/Test passed/);
  /** @param {string} [name] @param {boolean} [pair] */
  async function prepare(name='dirt',pair=false){
    await g.reset();
    await g.command('fill 8 17 10 8 17 12 air');
    await g.visibleBlock(8,17,10,'air');
    if(pair)await g.command('setblock 8 17 11 '+name);
    await g.command('setblock 8 17 10 '+name);
    await g.visibleBlock(8,17,10,name);
  }
  /** @param {any} op */
  async function gathered(op){
    if(op.outcome!=='achieved'){
      const seen=await g.call('observe_world',{intent:'entities',category:'item',shape:'sphere',radius:8});
      assert.fail(JSON.stringify({outcome:op.outcome,feet:[g.movement.x,g.movement.y,g.movement.z],
        entities:seen.data?.entities?.map((/** @type {any} */ e)=>[e.item,e.position]),stock:await g.stock('dirt'),clicks:g.wire.click}));
    }
    assert.equal(op.state,'completed');
  }
  try{
    for(const wall of walls)await g.command('fill '+wall+' stone');
    await g.scenario('按净增量连续采集两个泥土，逐格确认移除、拾取和库存，重放不重复挖掘',async()=>{
      await prepare('dirt',true);await g.set(9,'dirt',1);
      const key='net-gather',input={count:2,likeSlot:9,maxBlocks:2};
      const before=g.wire.dig,ref=await start(input,key);
      assert.equal(await start(input,key),ref);
      const op=await g.done(ref,30000),data=op.data;
      assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(data.unit,'gain');
      assert.equal(data.requestedCount,2);assert.equal(data.confirmedCount,2);assert.equal(data.storedCount,2);
      assert.equal(data.remainingCount,0);assert.equal(data.finalCount,3);assert.equal(data.extraCount,0);
      assert.equal(data.sentToServer,true);assert.ok(g.wire.dig>before);
      await block(10,'air');await block(11,'air');assert.equal(await g.stock('dirt'),3);
      const after={...g.wire};
      assert.equal((await g.recover(key)).ref,ref);assert.equal(await start(input,key),ref);
      assert.deepEqual(g.wire,after);
    });
    await g.scenario('最终库存已达标不动，差两件只准挖一格时保留缺口和另一格',async()=>{
      await prepare('dirt',true);await g.set(9,'dirt',3);
      const before={...g.wire},moves=g.movement.changes;
      const met=await g.done(await start({targetCount:2}));
      assert.equal(met.outcome,'achieved');assert.equal(met.data.unit,'stock');
      assert.equal(met.data.finalCount,3);assert.equal(met.data.confirmedCount,0);assert.equal(met.data.extraCount,0);
      assert.equal(met.data.sentToServer,false);assert.equal(g.movement.changes,moves);assert.deepEqual(g.wire,before);
      const op=await g.done(await start({targetCount:5,maxBlocks:1}),30000);
      assert.equal(op.outcome,'partial',JSON.stringify(op));assert.equal(op.data.confirmedCount,1);
      const detail=op.data.storedCount===1?undefined:JSON.stringify({feet:[g.movement.x,g.movement.y,g.movement.z],
        drop:await g.command('data get entity @e[type=item,sort=nearest,limit=1] Pos'),stock:await g.stock('dirt'),
        visible:(await g.call('observe_world',{intent:'entities',category:'item',shape:'sphere',radius:8})).data.entities
          .map((/** @type {any} */ entity)=>[entity.item,entity.position])});
      assert.equal(op.data.storedCount,1,detail);assert.equal(op.data.remainingCount,1);assert.equal(op.data.finalCount,4);
      await block(10,'air');await block(11,'dirt');assert.equal(await g.stock('dirt'),4);
    });
    await g.scenario('采石先核实工具，借用背包石镐后归还并核对实际损耗，只有圆石入包才达成',async()=>{
      await prepare('stone');await g.set(36,'apple',1);
      const input={item:'cobblestone',blocks:['stone'],radius:0,tool:'stone_pickaxe',toolSlot:9};
      const before={...g.wire};
      const denied=await g.done(await start(input));
      assert.equal(denied.outcome,'unmet');assert.equal(denied.data.sentToServer,false);
      await block(10,'stone');assert.deepEqual(g.wire,before);
      await g.set(9,'stone_pickaxe',1);
      const op=await g.done(await start(input),30000);
      assert.equal(await g.slot(9,'stone_pickaxe[damage=1]'),1);assert.equal(await g.slot(36,'apple'),1);
      await gathered(op);
      assert.equal(op.data.confirmedCount,1);assert.equal(op.data.storedCount,1);assert.ok(g.wire.dig>before.dig);
      await block(10,'air');assert.equal(await g.stock('cobblestone'),1);
      assert.equal(await g.selected(),0);
    });
    await g.scenario('空主手借用背包铲，两次点击归还时光标短暂有物，最终只入包一件泥土',async()=>{
      await prepare();
      await g.set(9,'iron_shovel',1);
      const before={...g.wire};
      const op=await g.done(await start({radius:0}),30000);
      assert.equal(await g.slot(9,'iron_shovel[damage=1]'),1);
      await gathered(op);
      assert.equal(op.data.storedCount,1);assert.equal(op.data.confirmedCount,1);assert.ok(g.wire.dig>before.dig);
      assert.ok(g.wire.click>=before.click+4);
      assert.equal(await g.stock('dirt'),1);
      assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
      await block(10,'air');
    });
    await g.scenario('主手工具最后一点耐久挖坏，空出的同一格可以接住新掉落',async()=>{
      await prepare();await g.set(36,'minecraft:iron_shovel[damage=249]',1);
      const before=g.wire.dig;
      const op=await g.done(await start({radius:0,toolSlot:36}),30000);
      await gathered(op);assert.equal(op.data.confirmedCount,1);assert.equal(op.data.storedCount,1);
      assert.ok(g.wire.dig>before);await block(10,'air');
      assert.equal(await g.stock('iron_shovel'),0);assert.equal(await g.slot(36,'dirt'),1);
    });
    await g.scenario('指定原地采集不可达的掉落，挖除后不移动且保留缺口',async()=>{
      await prepare();await g.command('setblock 8 17 10 air');await g.visibleBlock(8,17,10,'air');
      await g.command('setblock 8 17 12 dirt');await g.visibleBlock(8,17,12,'dirt');
      const before=g.wire.dig,moves=g.movement.changes;
      const op=await g.done(await start({z:12,radius:0,fixedPosition:true}),30000);
      assert.equal(op.outcome,'partial',JSON.stringify(op));
      assert.equal(op.data.confirmedCount,1);assert.equal(op.data.storedCount,0);assert.equal(op.data.remainingCount,1);
      await block(12,'air');assert.equal(await g.stock('dirt'),0);assert.ok(g.wire.dig>before);assert.equal(g.movement.changes,moves);
    });
    await g.scenario('来源、组件样本和严格数量不匹配时不挖掘，排队换样本也不改选',async()=>{
      await prepare();await g.set(9,'minecraft:dirt[custom_data={source:1b}]',2);
      const before={...g.wire},moves=g.movement.changes;
      for(const fields of [{blocks:['stone']},{likeSlot:9},{strictQuantity:true}]){
        const op=await g.done(await start(fields));
        assert.equal(op.outcome,'unmet');assert.equal(op.data.confirmedCount,0);assert.equal(op.data.sentToServer,false);
      }
      const hold=await g.start('wait_for',{intent:'duration',durationMs:10000,timeoutMs:15000});
      const ref=await start({likeSlot:9});
      await g.set(9,'dirt',3);
      await g.call('control_operations',{intent:'interrupt',operationRef:hold});
      const result=await g.done(ref);assert.equal(result.outcome,'unmet');
      assert.deepEqual(g.wire,before);assert.equal(g.movement.changes,moves);await block(10,'dirt');
    });
    await g.scenario('服务端关闭掉落时只确认挖除，不把原库存或方块消失当成本次所得',async()=>{
      await prepare('dirt',true);await g.set(9,'dirt',1);
      await g.command('gamerule doTileDrops false');
      try{
        const before=g.wire.dig;
        const op=await g.done(await start({count:1,maxBlocks:2}),30000);
        assert.equal(op.outcome,'partial',JSON.stringify(op));assert.equal(op.data.sentToServer,true);assert.ok(g.wire.dig>before);
        assert.equal(op.data.confirmedCount,1);assert.equal(op.data.storedCount,0);assert.equal(op.data.remainingCount,1);
        await block(10,'air');await block(11,'dirt');assert.equal(await g.stock('dirt'),1);
      }finally{await g.command('gamerule doTileDrops true');}
    });
  }finally{
    await g.reset();
    await g.command('fill 8 17 10 8 17 12 air');
    for(const wall of walls)await g.command('fill '+wall+' air');
  }
}

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} [uncertain] */
export async function testGatherApproach(g,uncertain=false){
  const target={x:8,y:17,z:19};
  const args={intent:'gather',item:'dirt',blocks:['dirt'],...target,targetCount:2,timeoutMs:30000};
  async function prepare(){
    await g.reset();await g.set(9,'dirt',1);
    await g.command('setblock 8 17 19 air');await g.visibleBlock(8,17,19,'air');
    await g.command('setblock 8 17 19 dirt');await g.visibleBlock(8,17,19,'dirt');
  }
  try{
    await g.command('fill 6 16 15 10 16 21 stone');
    if(uncertain){
      await g.scenario('采集途中拾取同名旧掉落，原地形不动且不把旧库存或途经所得计为本次采集',async()=>{
        await prepare();
        await g.command('summon minecraft:item 8.5 17.05 11.5 {PickupDelay:0s,Item:{id:"minecraft:dirt",count:1}}');
        await g.afterTicks(3);
        const before=g.wire.dig,key='unrelated-item';
        const ref=await g.start('collect_resources',args,key);
        const op=await g.done(ref,35000);assert.equal(op.outcome,'unknown',JSON.stringify(op));
        assert.equal(op.data.confirmedCount,0);assert.equal(op.data.storedCount,null);
        assert.equal(op.data.finalCount,null);assert.equal(op.data.remainingCount,null);
        assert.equal(await g.stock('dirt'),2);assert.equal(g.wire.dig,before);
        assert.match(await g.command('execute if block 8 17 19 dirt'),/Test passed/);
        assert.equal((await g.recover(key)).ref,ref);assert.equal(await g.start('collect_resources',args,key),ref);
      });
      return;
    }
    await g.scenario('远处固定站位不挖掘，开始接近后更换并恢复原方块仍停止',async()=>{
      await prepare();
      const before={...g.wire},moves=g.movement.changes;
      const refusal=await g.done(await g.start('collect_resources',{...args,fixedPosition:true}));
      assert.equal(refusal.outcome,'unmet');assert.equal(refusal.data.sentToServer,false);
      assert.equal(g.movement.changes,moves);assert.deepEqual(g.wire,before);
      const ref=await g.start('collect_resources',args);
      await g.wait(()=>g.movement.z>8.8);
      await g.command('setblock 8 17 19 stone');await g.visibleBlock(8,17,19,'stone');
      await g.command('setblock 8 17 19 dirt');
      const result=await g.done(ref);
      assert.equal(result.outcome,'partial',JSON.stringify(result));assert.equal(result.data.sentToServer,true);
      assert.equal(result.data.confirmedCount,0);assert.equal(await g.stock('dirt'),1);
      assert.deepEqual(g.wire,before);
    });
    await g.scenario('远处采集在接近时中断，不开启新的挖掘或重复移动',async()=>{
      await prepare();
      const before={...g.wire},key='stop-gather';
      const ref=await g.start('collect_resources',args,key);
      await g.wait(()=>g.movement.z>8.8);
      await g.call('control_operations',{intent:'interrupt',operationRef:ref});
      const op=await g.done(ref);
      assert.equal(op.state,'interrupted',JSON.stringify(op));assert.equal(op.data.confirmedCount,0);
      assert.equal(op.data.sentToServer,true);assert.equal(op.data.remainingCount,1);
      assert.match(await g.command('execute if block 8 17 19 dirt'),/Test passed/);
      assert.deepEqual(g.wire,before);
      assert.equal(await g.start('collect_resources',args,key),ref);
    });
    await g.scenario('远处采集走近后挖掘并跟进拾取，库存从一件补到两件',async()=>{
      await prepare();
      const before=g.wire.dig;
      const op=await g.done(await g.start('collect_resources',args),35000);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.ok(g.movement.z>16);
      assert.equal(op.data.confirmedCount,1);assert.equal(op.data.storedCount,1);
      assert.equal(op.data.finalCount,2);assert.ok(g.wire.dig>before);
      assert.match(await g.command('execute if block 8 17 19 air'),/Test passed/);
      assert.equal(await g.stock('dirt'),2);
    });
  }finally{
    await g.command('setblock 8 17 19 air');await g.command('fill 6 16 15 10 16 21 air');
  }
}
