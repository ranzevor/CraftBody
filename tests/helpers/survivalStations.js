import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testBeacon(g){
  const point={x:8,y:17,z:10};
  /** @param {string} ref */
  async function reading(ref){
    const response=await g.call('query_rules',{intent:'workstation',operationRef:ref});
    assert.equal(response.kind,'result');assert.equal(response.outcome,'achieved');return response.data;
  }
  /** @param {{x:number,y:number,z:number}} target @param {string} key @param {number[]} expected */
  async function examine(target,key,expected){
    const before={...g.wire},args={intent:'workstation',...target,timeoutMs:20000};
    g.rest.events.length=0;
    const ref=await g.start('access_object',args,key),op=await g.done(ref,25000);
    const settings=g.rest.events.filter(row=>row.startsWith('setting '));
    assert.equal(op.outcome,'achieved',JSON.stringify({op,settings}));
    assert.equal(op.data.block,'minecraft:beacon');assert.equal(op.data.access,'closed');
    assert.equal(op.data.sentToServer,true);assert.equal(op.data.confirmation,'ownMenuAtValidTarget');
    assert.equal(op.data.windowRef,null);assert.deepEqual(op.data.position,target);
    assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.close,before.close+1);
    assert.equal(g.wire.click,before.click);assert.equal(g.wire.beacon,before.beacon);
    assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
    const after={...g.wire};assert.equal(await g.start('access_object',args,key),ref);
    const report=await reading(ref);
    assert.equal(report.scope,'window_options');assert.equal(report.workstation,'beacon');assert.equal(report.operationRef,ref);
    assert.deepEqual(settings.slice(0,3),expected.map((value,i)=>'setting '+i+' '+value),JSON.stringify({settings,report}));
    assert.deepEqual(g.wire,after);
    return {report,ref};
  }
  await g.scenario('取得未激活信标的空设置，重读原操作不重新开窗，确认释放后失效',async()=>{
    await g.reset();await g.set(9,'iron_ingot',1);
    await g.command('setblock 8 17 10 beacon');await g.visibleBlock(8,17,10,'beacon');
    const {ref,report}=await examine(point,'idle-beacon',[0,0,0]);
    assert.equal(report.levels,0);assert.equal(report.primary,null);assert.equal(report.secondary,null);
    assert.equal(await g.slot(9,'iron_ingot'),1);
    await g.command('setblock 8 17 10 air');
    const before={...g.wire};
    assert.deepEqual(await reading(ref),report);
    assert.equal((await g.call('inspect_operations',{intent:'status',operationRef:ref,acknowledgeTerminal:true})).data.acknowledged,true);
    await assert.rejects(reading(ref),/OBSERVATION_UNAVAILABLE/);assert.deepEqual(g.wire,before);
  });
  await g.scenario('一层信标读回速度设置，不支付、不调整效果、不移动背包物品',async()=>{
    await g.reset();await g.set(9,'emerald',2);
    try{
      await g.command('fill 7 16 9 9 16 11 iron_block');
      const setup=await g.command('setblock 8 17 10 beacon{primary_effect:"minecraft:speed"}');
      assert.ok(!/Unknown|Invalid|Incorrect/.test(setup),setup);
      await g.visibleBlock(8,17,10,'beacon');await g.afterTicks(90);
      assert.match(await g.command('data get block 8 17 10'),/minecraft:speed/);
      const {report}=await examine(point,'speed-beacon',[1,1,0]);
      assert.equal(report.levels,1);assert.equal(report.primary,'minecraft:speed');assert.equal(report.secondary,null);
      assert.equal(await g.slot(9,'emerald'),2);assert.match(await g.command('data get block 8 17 10'),/minecraft:speed/);
    }finally{
      await g.command('setblock 8 17 10 air');
      await g.command('fill 7 16 9 9 16 11 stone');
    }
  });
  await g.scenario('四层信标按原窗口的两个效果编号分别读出急迫和生命恢复',async()=>{
    await g.reset();
    try{
      for(let i=1;i<=4;i++)await g.command(`fill ${8-i} ${17-i} ${10-i} ${8+i} ${17-i} ${10+i} iron_block`);
      await g.command('setblock 8 17 10 beacon{primary_effect:"minecraft:haste",secondary_effect:"minecraft:regeneration"}');
      await g.visibleBlock(8,17,10,'beacon');await g.afterTicks(90);
      const {report}=await examine(point,'haste-beacon',[4,3,10]);
      assert.equal(report.levels,4);assert.equal(report.primary,'minecraft:haste');
      assert.equal(report.secondary,'minecraft:regeneration');
      const actual=await g.command('data get block 8 17 10');
      assert.match(actual,/minecraft:haste/);assert.match(actual,/minecraft:regeneration/);
    }finally{
      await g.command('setblock 8 17 10 air');
      await g.command('fill 7 16 9 9 16 11 stone');
      await g.command('fill 4 13 6 12 15 14 dirt replace iron_block');
    }
  });
  await g.scenario('其他菜单与固定站位不打开信标，允许靠近时实际走到目标并归还窗口',async()=>{
    await g.reset();
    const before={...g.wire};
    await g.command('setblock 8 17 10 crafting_table');await g.visibleBlock(8,17,10,'crafting_table');
    const wrong=await g.done(await g.start('access_object',{intent:'workstation',...point}));
    assert.equal(wrong.outcome,'unmet',JSON.stringify(wrong));assert.equal(wrong.data.sentToServer,false);
    await g.reset();
    const far={x:8,y:17,z:15};
    try{
      await g.command('setblock 8 17 15 beacon');await g.visibleBlock(8,17,15,'beacon');
      const fixed=await g.done(await g.start('access_object',{intent:'workstation',...far,fixedPosition:true}));
      assert.equal(fixed.outcome,'unmet',JSON.stringify(fixed));assert.equal(fixed.data.sentToServer,false);
      assert.deepEqual(g.wire,before);
      const {report}=await examine(far,'far-beacon',[0,0,0]);
      assert.equal(report.levels,0);assert.ok(g.movement.z>9);
    }finally{await g.command('setblock 8 17 15 air');}
  });
}

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testStations(g){
  const target={x:8,y:17,z:19},coords='8 17 19';
  /** @param {string} [block] */
  async function prepare(block){
    await g.reset();
    if(block){
      await g.command('fill 6 16 15 10 16 20 stone');
      await g.command('setblock '+coords+' air');
      // 连续场景可能使用同一种工作台，先确认旧台已消失，再让角色识别新台。
      await g.visibleBlock(8,17,19,'air');
      await g.command('setblock '+coords+' '+block);
    }
    await g.wait(()=>g.movement.x===8.5&&g.movement.y===17&&g.movement.z===8.5);
    await g.visibleBlock(8,17,19,block??'furnace');
    const view=(await g.call('observe_world',{intent:'interaction',...target})).data;
    assert.equal(view.withinReach,false,JSON.stringify(view));
  }
  const current=async()=>(await g.call('inspect_inventory',{intent:'window'})).data.window;
  /** @param {object} input @param {string} [key] */
  const start=(input,key)=>g.start('operate_workstation',{...target,timeoutMs:35000,...input},key);
  /** @param {string} ref @param {number} placed */
  async function completed(ref,placed){
    const op=await g.done(ref,40000);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.state,'completed');
    const data=op.data;
    assert.equal(data.approach?.arrived,true);
    assert.equal(data.approach.sentToServer,true);
    assert.deepEqual(data.workstation,target);
    assert.equal(data.windowClosed,true);assert.equal(data.windowRef,null);
    assert.equal(await current(),null);assert.equal(g.wire.place,placed+1);
    const response=await g.command('data get entity '+g.player+' Pos');
    const match=response.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
    assert.ok(match,response);
    const position={x:Number(match[1]),y:Number(match[2]),z:Number(match[3])};
    assert.deepEqual(position,data.approach.position);assert.ok(position.z>14&&position.z<19);
    return data;
  }
  const craft={intent:'craft',item:'bread',recipeId:'bread',craftBatches:2};
  const furnace={item:'iron_ingot',workstation:'furnace',itemCount:1};
  try{
    await g.scenario('远工作台按材料清单制作两批面包，固定站位和错误配方不移动，重复请求不再次加工',async()=>{
      await prepare('crafting_table');
      const needs=(await g.call('query_rules',{intent:'materials',recipeId:'bread',craftBatches:2})).data;
      assert.equal(needs.status,'calculated');assert.equal(needs.output.item,'minecraft:bread');
      assert.deepEqual(needs.materials,[{ingredient:{items:['minecraft:wheat'],total:1},count:6}]);
      await g.set(9,'wheat',6);
      const movement=g.movement.changes,wire={...g.wire};
      const fixed=await g.done(await start({...craft,fixedPosition:true}));
      assert.equal(fixed.outcome,'unmet');assert.equal(fixed.data.reason,'outOfReach');
      assert.equal(fixed.data.approach,undefined);
      const wrong=await g.done(await start({...craft,recipeId:'oak_planks'}));
      assert.equal(wrong.outcome,'unmet');assert.equal(wrong.data.reason,'recipeUnavailable');
      assert.equal(g.movement.changes,movement);assert.deepEqual(g.wire,wire);
      const key='distant-bread',ref=await start(craft,key);
      assert.equal(await start(craft,key),ref);
      const data=await completed(ref,wire.place);
      assert.equal(data.completedBatches,2);assert.equal(data.craftedCount,needs.output.count);
      assert.equal(data.storedCount,2);assert.deepEqual(data.consumed,[{item:'minecraft:wheat',count:6}]);
      assert.equal(await g.stock('bread'),2);assert.equal(await g.stock('wheat'),0);
      const after={...g.wire};
      assert.equal((await g.recover(key)).ref,ref);assert.equal(await start(craft,key),ref);
      assert.deepEqual(g.wire,after);
    });
    await g.scenario('精确原料先绑定背包样本，远工作台逐批留足组件匹配的小麦并保留另一变体',async()=>{
      await prepare('crafting_table');
      const marked='minecraft:wheat[custom_data={harvest:1b}]',spare='minecraft:wheat[custom_data={seed:1b}]';
      await g.command('item replace entity '+g.player+' inventory.0 with '+marked+' 2');
      await g.sync(9,'wheat',2);await g.set(10,'wheat',4);
      await g.command('item replace entity '+g.player+' inventory.2 with '+spare);
      await g.sync(11,'wheat',1);
      const before={...g.wire},changes=g.movement.changes;
      for(const [materials,why] of [[{3:{item:'wheat'}},'materialMismatch'],[{0:{likeSlot:12}},'materialSampleUnavailable']]){
        const refused=await g.done(await start({...craft,materials}));
        assert.equal(refused.data.reason,why,JSON.stringify(refused));assert.equal(refused.outcome,'unmet');
      }
      assert.equal(g.movement.changes,changes);assert.deepEqual(g.wire,before);
      const args={...craft,materials:{0:{likeSlot:9,item:'wheat'}}},key='exact-inputs';
      const ref=await start(args,key),data=await completed(ref,before.place);
      assert.equal(data.completedBatches,2);assert.equal(data.storedCount,2);
      assert.deepEqual(data.consumed,[{item:'minecraft:wheat',count:6}]);
      assert.equal(await g.stock('bread'),2);assert.equal(await g.stock(marked),0);
      assert.equal(await g.stock(spare),1);assert.equal(await g.stock('wheat'),1);
      const after={...g.wire};
      assert.equal(await start(args,key),ref);assert.deepEqual(g.wire,after);
    });
    await g.scenario('排队中同名样本被替换，不用新组件重新选料，也不提前接近工作台',async()=>{
      await prepare('crafting_table');await g.set(9,'wheat',3);
      const moves=g.movement.changes,before={...g.wire};
      const hold=await g.start('wait_for',{intent:'duration',durationMs:10000,timeoutMs:15000});
      const ref=await start({...craft,craftBatches:1,materials:{0:{likeSlot:9}}});
      await g.command('item replace entity '+g.player+' inventory.0 with minecraft:wheat[custom_data={new_sample:1b}] 4');
      await g.sync(9,'wheat',4);
      await g.call('control_operations',{intent:'interrupt',operationRef:hold});
      const denied=await g.done(ref);
      assert.equal(denied.outcome,'unmet');assert.equal(denied.data.reason,'materialsChanged');
      assert.equal(await g.stock('wheat'),4);assert.equal(await g.stock('bread'),0);
      assert.equal(g.movement.changes,moves);assert.deepEqual(g.wire,before);
    });
    await g.scenario('远炉从接近到实际产出共用一次请求，重新接近按件取回并关闭窗口',async()=>{
      await prepare('furnace');
      await g.set(9,'raw_iron',1);await g.set(10,'coal',1);
      const smelt={...furnace,intent:'smelt',input:'raw_iron',fuel:'coal',fuelCount:1,stage:'until_output'};
      const changes=g.movement.changes,before={...g.wire};
      const locked=await g.done(await start({...smelt,fixedPosition:true}));
      assert.equal(locked.outcome,'unmet');assert.equal(locked.data.reason,'outOfReach');
      assert.equal(g.movement.changes,changes);assert.deepEqual(g.wire,before);
      const data=await completed(await start(smelt),before.place);
      assert.equal(data.loadedInput,1);assert.equal(data.loadedFuel,1);
      assert.equal(data.stage,'output_ready');assert.equal(data.outputCount,1);
      assert.equal(await g.stock('raw_iron'),0);assert.equal(await g.stock('coal'),0);
      assert.equal(await g.stock('iron_ingot'),0);
      const output=await g.command('data get block '+coords+' Items[{Slot:2b}]');
      assert.match(output,/minecraft:iron_ingot/);assert.match(output,/count: 1\b/);
      await prepare();
      const writes=g.wire.place;
      const retrieved=await completed(await start({...furnace,intent:'collect'}),writes);
      assert.equal(retrieved.stage,'output_collected');
      assert.equal(retrieved.takenCount,1);assert.equal(retrieved.storedCount,1);
      assert.equal(await g.stock('iron_ingot'),1);
      assert.doesNotMatch(await g.command('data get block '+coords+' Items'),/minecraft:iron_ingot/);
    });
    await g.scenario('自动接近途中换台又恢复，停止开窗并保留移动和未消耗库存',async()=>{
      await prepare('crafting_table');await g.set(9,'wheat',6);
      const before={...g.wire},ref=await start(craft);
      await g.wait(()=>g.movement.z>8.8);
      await g.command('setblock '+coords+' stone');
      await g.visibleBlock(8,17,19,'stone');
      await g.command('setblock '+coords+' crafting_table');
      const op=await g.done(ref);
      assert.equal(op.outcome,'partial',JSON.stringify(op));
      assert.equal(op.data.approach.sentToServer,true);assert.equal(op.data.approach.arrived,false);
      assert.equal(op.data.reason,'targetChanged');assert.equal(op.data.craftedCount,0);
      assert.equal(await current(),null);assert.equal(await g.stock('wheat'),6);
      assert.equal(await g.stock('bread'),0);assert.deepEqual(g.wire,before);
    });
    await g.scenario('未指定坐标时跳过被遮挡的炉子，显式访问也不披露炉型',async()=>{
      await g.reset();
      await g.command('setblock '+coords+' air');
      await g.command('setblock 8 17 12 furnace');
      await g.command('fill 7 17 10 9 20 10 stone');
      await g.visibleBlock(8,18,10,'stone');
      const before={...g.wire},changes=g.movement.changes;
      const task={intent:'collect',...furnace,timeoutMs:6000};
      for(const point of [{},{x:8,y:17,z:12}]){
        const op=await g.done(await g.start('operate_workstation',{...task,...point}));
        assert.equal(op.outcome,'unmet');
        assert.equal(op.data.workstationType,null);
        assert.equal(op.data.reason,'x' in point?'occluded':'workstationUnavailable');
        assert.equal(op.data.approach,undefined);
      }
      assert.equal(await current(),null);assert.equal(g.movement.changes,changes);
      assert.deepEqual(g.wire,before);
    });
  }finally{
    await g.command('setblock '+coords+' air');
    await g.command('setblock 8 17 12 air');
    await g.command('fill 7 17 10 9 20 10 air');
    await g.command('fill 6 16 15 10 16 20 air');
  }
}
