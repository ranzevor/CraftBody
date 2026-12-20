import assert from 'node:assert/strict';

/** @typedef {import('../../src/contracts/arrangement.js').ArrangeRequest['layout']} Layout */

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testArrangement(g,pending=false) {
  const tool = 'manage_inventory';
  const inventory = async () => (await g.call('inspect_inventory', { intent: 'inventory' })).data.inventory;
  /** @param {Layout} layout @param {string} [windowRef] @param {string} [id] */
  const start = (layout, windowRef, id) =>
    g.start(tool, { intent: 'arrange', layout, ...(windowRef ? { windowRef } : {}) }, id);
  /** @param {Layout} layout @param {number[]} changed @param {string} [windowRef] @param {string} [id] */
  async function arrange(layout, changed, windowRef, id) {
    const before = g.wire.click, ref = await start(layout, windowRef, id);
    const op = await g.done(ref);
    assert.equal(op.state, 'completed');
    assert.equal(op.outcome, 'achieved');
    assert.equal(op.data.reason, null);
    assert.equal(op.data.requestedSlots, layout.length);
    assert.equal(op.data.sentToServer, changed.length > 0);
    assert.equal(g.wire.click > before, changed.length > 0);
    assert.equal(op.data.matchedSlots, layout.length);
    assert.deepEqual(op.data.remainingSlots, []);
    assert.deepEqual(op.data.changedSlots, changed);
    assert.equal((await inventory()).cursor.status, 'empty');
    return ref;
  }
  /** @param {Layout} layout @param {string} reason @param {number[]} slots */
  async function reject(layout, reason, slots) {
    const before = g.wire.click, op = await g.done(await start(layout));
    assert.equal(op.state, 'failed');
    assert.equal(op.outcome, 'unmet');
    assert.equal(op.data.reason, reason);
    assert.deepEqual(op.data.remainingSlots, slots);
    assert.equal(op.data.sentToServer, false);
    assert.equal(g.wire.click, before);
  }
  /** @param {string} ref */
  async function interrupt(ref) {
    const control = await g.call('control_operations', { intent: 'interrupt', operationRef: ref });
    assert.equal(control.kind, 'accepted');
    assert.equal(control.data.changed, true);
    assert.equal(control.data.targetOperation.ref, ref);
  }

  /** @param {import('../../src/contracts/inventory-classification.js').ClassificationRequest} [selection] */
  async function classify(selection = {}) {
    const before = {...g.wire};
    const result = await g.call('inspect_inventory',{intent:'classify',...selection});
    assert.equal(result.kind,'result');
    assert.equal(result.outcome,'achieved');
    assert.deepEqual(g.wire,before);
    return /** @type {import('../../src/contracts/inventory-classification.js').ClassificationData} */(result.data);
  }

  const split = [{ slot: 9, item: 'dirt', count: 3 }, { slot: 10, item: 'stone', count: 4 },
    { slot: 11, item: 'stone', count: 4 }];
  if(pending)return unknownClick();
  await g.scenario('分类区分同名组件、合计同组和副手，按分类样本排列', async () => {
    await g.reset();
    await g.set(9,'bread',2);
    await g.set(10,'bread[minecraft:repair_cost=1]',1);
    await g.set(36,'bread',3);
    await g.set(45,'apple',2);
    const all = await classify();
    assert.equal(all.status,'complete');
    assert.equal(all.windowRef,null);
    assert.equal(all.emptySlots.length,33);
    assert.deepEqual(all.unknownSlots,[]);
    assert.deepEqual(all.groups.map(group=>[group.item,group.count,group.likeSlot]),[
      ['minecraft:bread',5,9],['minecraft:bread',1,10],['minecraft:apple',2,null]
    ]);
    const bread = await classify({item:'bread'});
    assert.equal(bread.status,'complete');
    assert.deepEqual(bread.groups,all.groups.slice(0,2));
    assert.deepEqual(bread.emptySlots,all.emptySlots);
    const [ordinary,special]=bread.groups;
    assert.equal(ordinary.food,true);
    assert.equal(ordinary.maxStackSize,64);
    assert.deepEqual(ordinary.stacks,[{slot:9,count:2},{slot:36,count:3}]);
    assert.equal(await g.stock('bread'),6);
    assert.equal(await g.slot(45,'apple'),2);
    assert.ok(ordinary.likeSlot!==null&&special.likeSlot!==null);
    await arrange([{slot:9,item:'bread',count:1,likeSlot:special.likeSlot},
      {slot:10,item:'bread',count:5,likeSlot:ordinary.likeSlot},{slot:36,count:0}],[9,10,36]);
    assert.equal(await g.slot(9,'bread'),1);
    assert.equal(await g.slot(10,'bread'),5);
    assert.match(await g.command('data get entity '+g.player+' Inventory[{Slot:9b}]'),/minecraft:repair_cost"?:\s*1\b/);
    assert.equal(await g.stock('bread'),6);
    assert.equal(await g.slot(45,'apple'),2);
  });
  await g.scenario('背包与快捷栏往返，已满足布局和重复请求不发点击', async () => {
    await g.reset();
    await g.set(9, 'bread', 2);
    const id = 'arrange-hotbar', layout = [{ slot: 9, count: 0 }, { slot: 36, item: 'bread', count: 2, likeSlot: 9 }];
    const ref = await arrange(layout, [9, 36], undefined, id);
    assert.equal(await g.slot(36, 'bread'), 2);
    assert.equal(await g.stock('bread'), 2);
    await g.sync(9, null, 0);
    await arrange([{ slot: 36, item: 'bread', count: 2 }], []);
    await arrange([{ slot: 9, item: 'bread', count: 2 }, { slot: 36, count: 0 }], [9, 36]);
    const before = g.wire.click;
    assert.equal((await g.recover(id)).ref, ref);
    assert.equal(await start(layout, undefined, id), ref);
    assert.equal((await g.done(ref)).outcome, 'achieved');
    assert.equal(g.wire.click, before);
    assert.equal(await g.slot(9, 'bread'), 2);
    await g.sync(36, null, 0);
  });

  await g.scenario('精确分栈、合并与异物交换', async () => {
    await g.reset();
    await g.set(9, 'bread', 9);
    await g.set(12, 'dirt', 2);
    await arrange([{ slot: 9, item: 'bread', count: 6 }, { slot: 10, item: 'bread', count: 3 }], [9, 10]);
    assert.equal(await g.slot(9, 'bread'), 6);
    assert.equal(await g.slot(10, 'bread'), 3);
    await arrange([{ slot: 9, item: 'bread', count: 9 }, { slot: 10, count: 0 }], [9, 10]);
    assert.equal(await g.slot(9, 'bread'), 9);
    await g.sync(10, null, 0);
    await arrange([{ slot: 9, item: 'dirt', count: 2 }, { slot: 12, item: 'bread', count: 9 }], [9, 12]);
    assert.equal(await g.slot(9, 'dirt'), 2);
    assert.equal(await g.slot(12, 'bread'), 9);
    assert.equal(await g.stock('bread'), 9);
  });

  await g.scenario('背包和快捷栏全部占满时三槽循环交换', async () => {
    await g.reset();
    await g.set(9, 'stone', 2);
    await g.set(10, 'dirt', 3);
    await g.set(11, 'bread', 4);
    await g.command(`give ${g.player} minecraft:cobblestone ${33 * 64}`);
    await g.sync(35, 'cobblestone', 64);
    assert.equal(await g.stock('cobblestone'), 33 * 64);
    const before = g.wire.dig;
    await arrange([{ slot: 9, item: 'bread', count: 4 }, { slot: 10, item: 'stone', count: 2 },
      { slot: 11, item: 'dirt', count: 3 }], [9, 10, 11]);
    assert.equal(await g.slot(9, 'bread'), 4);
    assert.equal(await g.slot(10, 'stone'), 2);
    assert.equal(await g.slot(11, 'dirt'), 3);
    assert.equal(await g.stock('cobblestone'), 33 * 64);
    assert.equal(g.wire.dig, before);
  });

  const chest={x:8,y:17,z:10,fixedPosition:true};
  const window=async()=>(await g.call('inspect_inventory',{intent:'window'})).data.window;
  /** @param {'chest'|'trapped_chest'} kind */
  async function setupChest(kind) {
    await g.reset();
    await g.command('setblock 8 17 10 minecraft:'+kind+'[facing=north]');
    assert.match(await g.command('execute if block 8 17 10 minecraft:'+kind),/Test passed/);
    await g.command('item replace block 8 17 10 container.0 with minecraft:bread 6');
    await g.visibleBlock(8,17,10,kind);
    // 用未参与布局的槽位核对容器隔离。
    await g.set(35,'stick',1);
  }
  async function openChest() {
    await setupChest('chest');
    const opened = await g.done(await g.start('operate_block', { intent: 'interact', x: 8, y: 17, z: 10 }));
    assert.equal(opened.outcome, 'achieved');
    assert.equal(opened.data.sentToServer, true);
    await g.wait(async () => {
      const window = (await g.call('inspect_inventory', { intent: 'window' })).data.window;
      assert.equal(window.windowRef, opened.data.windowRef);
      assert.equal(window.slotCount, 63);
      if (window.slots[0].status === 'unobserved') return false;
      assert.equal(window.slots[0].item.id, 'minecraft:bread');
      assert.equal(window.slots[0].item.count, 6);
      return true;
    });
    return opened.data.windowRef;
  }
  await g.scenario('容器分类排除背包映射，未指定窗口和关窗后的旧引用均不可用',async()=>{
    const windowRef=await openChest();
    const own=await classify();
    assert.equal(own.status,'unavailable');
    assert.equal(own.reason,'externalWindowActive');
    assert.equal(own.groups,null);
    const chest=await classify({windowRef});
    assert.equal(chest.status,'complete');
    assert.equal(chest.windowRef,windowRef);
    assert.deepEqual(chest.groups.map(group=>[group.item,group.likeSlot,group.count]),[['minecraft:bread',0,6]]);
    assert.deepEqual(chest.emptySlots,Array.from({length:26},(_,i)=>i+1));
    assert.match(await g.command('data get block 8 17 10 Items[{Slot:0b}]'),/count:\s*6\b/);
    assert.equal(await g.slot(35,'stick'),1);
    assert.equal((await g.call('access_object',{intent:'close',windowRef})).outcome,'achieved');
    const stale=await classify({windowRef});
    assert.equal(stale.status,'unavailable');
    assert.equal(stale.reason,'windowChanged');
    assert.equal(stale.groups,null);
  });
  const take = [{ slot: 0, count: 0 }, { slot: 27, item: 'bread', count: 6 }];
  /** 关窗要先停止原操作。只有看到原操作正在收尾，才放行被暂缓的服务端回包。
   * @param {string} operationRef @param {string} windowRef @param {()=>void} release */
  async function closeDuringClick(operationRef,windowRef,release){
    const before={...g.wire};
    const [close,stopping]=await Promise.allSettled([
      g.call('access_object',{intent:'close',windowRef}),
      g.wait(async()=>{
        const op=(await g.call('inspect_operations',{intent:'status',operationRef})).data.operation;
        assert.equal(op.ref,operationRef);
        assert.equal(op.outcome,undefined,JSON.stringify(op));
        assert.deepEqual(g.wire,before);
        return op.state==='interrupting';
      },2000).finally(release)
    ]);
    if(stopping.status==='rejected')throw stopping.reason;
    if(close.status==='rejected')throw close.reason;
    assert.equal(close.value.outcome,'achieved',JSON.stringify(close.value));
    assert.equal(close.value.data.closed,true);
    assert.equal(close.value.data.sentToServer,true);
    assert.equal(close.value.data.restoredCount,0);
  }
  for(const [mode,title] of /** @type {const} */([
    ['first','原箱首击后手动关窗，光标归箱且布局未达成'],
    ['last','原箱末击后手动关窗，迟到回包仍确认全部入包'],
    ['auto','坐标开箱首击中断，归还光标后自动关窗']
  ])){
    await g.scenario(title,async()=>{
      await setupChest('trapped_chest');
      /** @param {boolean} lit */
      const light=lit=>g.wait(async()=>/Test passed/.test(await g.command('execute if block 9 17 10 redstone_lamp[lit='+lit+']')));
      await g.command('setblock 9 17 10 redstone_lamp');
      try{
        await light(false);
        const before={...g.wire},last=mode==='last',automatic=mode==='auto';
        /** @type {string|undefined} */let windowRef;
        if(!automatic){
          const held=await g.done(await g.start('access_object',{intent:'open',...chest,leaseMs:18000}));
          assert.equal(held.outcome,'achieved',JSON.stringify(held));
          assert.equal(held.data.confirmation,'targetBlockEventAndMenu');
          windowRef=held.data.windowRef;assert.ok(windowRef);
          await g.wait(async()=>{
            const current=await window();
            return current?.windowRef===windowRef&&current.slots[0]?.item?.count===6;
          });
        }
        const args={intent:'arrange',layout:take,...(automatic?chest:{windowRef})};
        const key='arrange-close-'+mode,hit=last?2:1,release=g.holdAfterClick(hit);
        let ref;
        try{
          ref=await g.start(tool,args,key);
          await g.wait(()=>g.wire.click>=before.click+hit);
          await light(true);
          const current=await window();
          assert.ok(current?.windowRef);
          if(!automatic)assert.equal(current.windowRef,windowRef);
          assert.equal((await classify({windowRef:current.windowRef})).reason,'inventoryBusy');
          await g.wait(async()=>/\[\s*\]/.test(await g.command('data get block 8 17 10 Items')));
          if(last)await g.wait(async()=>await g.slot(9,'bread')===6);
          // clear 0 计入光标。与箱内空槽及玩家背包读数联合确认这六件物品所在的位置。
          const bag=await g.command('data get entity '+g.player+' Inventory');
          if(last)assert.match(bag,/minecraft:bread/);
          else assert.doesNotMatch(bag,/minecraft:bread/);
          assert.equal(await g.slot(9,'bread'),last?6:0);
          assert.equal(await g.stock('bread'),6);
          assert.equal(g.wire.click,before.click+hit);assert.equal(g.wire.close,before.close);
          if(automatic)await interrupt(ref);
          else await closeDuringClick(ref,current.windowRef,release);
        }finally{release();}
        const op=await g.done(ref);
        assert.equal(op.state,last?'completed':'interrupted',JSON.stringify(op));
        assert.equal(op.outcome,last?'achieved':'unmet');
        assert.equal(op.data.reason,last?null:'cancelled');
        assert.equal(op.data.access,automatic?'closed':undefined);
        assert.equal(op.data.sentToServer,true);
        assert.equal(op.data.requestedSlots,2);
        assert.equal(op.data.matchedSlots,last?2:0);
        assert.deepEqual(op.data.changedSlots,last?[0,27]:[]);
        assert.deepEqual(op.data.remainingSlots,last?[]:[0,27]);
        await light(false);
        assert.equal(await window(),null);
        assert.equal((await inventory()).cursor.status,'empty');
        assert.equal(await g.slot(35,'stick'),1);
        assert.equal(await g.slot(9,'bread'),last?6:0);
        assert.equal(await g.stock('bread'),last?6:0);
        if(last)assert.match(await g.command('data get block 8 17 10 Items'),/\[\s*\]/);
        else{
          const returned=await g.command('data get block 8 17 10 Items[{Slot:0b}]');
          assert.match(returned,/minecraft:bread/);assert.match(returned,/count:\s*6\b/);
        }
        assert.equal((await g.recover(key)).ref,ref);
        assert.equal(await g.start(tool,args,key),ref);
        assert.deepEqual(g.wire,{...before,place:before.place+1,click:before.click+2,close:before.close+1});
      }finally{await g.command('setblock 9 17 10 air');}
    });
  }
  await g.scenario('双箱槽 54 对应背包 9，另一半箱体不变',async()=>{
    await g.reset();
    try{
      await g.command('setblock 8 17 10 chest[facing=north,type=left]');
      await g.command('setblock 9 17 10 chest[facing=north,type=right]');
      assert.match(await g.command('execute if block 8 17 10 chest[facing=north,type=left]'),/Test passed/);
      assert.match(await g.command('execute if block 9 17 10 chest[facing=north,type=right]'),/Test passed/);
      await g.command('item replace block 8 17 10 container.0 with bread 6');
      await g.command('item replace block 9 17 10 container.0 with iron_ingot 3');
      await g.visibleBlock(8,17,10,'chest');
      await g.set(35,'stick',1);
      // 先按窗口槽号辨认两半箱体，关窗后再以坐标请求，不复用前一次窗口。
      const opened=await g.done(await g.start('access_object',{intent:'open',...chest,leaseMs:18000}));
      assert.equal(opened.outcome,'achieved',JSON.stringify(opened));
      const windowRef=opened.data.windowRef;
      await g.wait(async()=>{
        const current=await window();
        return current?.windowRef===windowRef&&!!current.slots[0]?.item&&!!current.slots[27]?.item;
      });
      const menu=await window();
      assert.equal(menu.type,'minecraft:generic_9x6');assert.equal(menu.slotCount,90);
      const source=menu.slots[0].item.id==='minecraft:bread'?0:27;
      const bread=menu.slots[source].item,iron=menu.slots[27-source].item;
      assert.deepEqual([bread.id,bread.count,iron.id,iron.count],['minecraft:bread',6,'minecraft:iron_ingot',3]);
      assert.equal((await g.call('access_object',{intent:'close',windowRef})).outcome,'achieved');
      const before={...g.wire};
      const layout=[{slot:source,count:0},{slot:54,item:'bread',count:6,likeSlot:source}];
      const op=await g.done(await g.start(tool,{intent:'arrange',...chest,layout}));
      assert.equal(op.state,'completed',JSON.stringify(op));assert.equal(op.outcome,'achieved');
      assert.equal(op.data.access,'closed');assert.equal(op.data.sentToServer,true);
      assert.deepEqual(op.data.changedSlots,[source,54]);
      assert.equal(op.data.matchedSlots,2);assert.deepEqual(op.data.remainingSlots,[]);
      assert.equal(await window(),null);
      assert.equal((await inventory()).cursor.status,'empty');
      assert.equal(await g.slot(9,'bread'),6);assert.equal(await g.stock('bread'),6);
      assert.equal(await g.slot(35,'stick'),1);assert.equal(await g.stock('iron_ingot'),0);
      assert.match(await g.command('data get block 8 17 10 Items'),/\[\s*\]/);
      const other=await g.command('data get block 9 17 10 Items[{Slot:0b}]');
      assert.match(other,/minecraft:iron_ingot/);assert.match(other,/count:\s*3\b/);
      assert.deepEqual(g.wire,{...before,place:before.place+1,click:before.click+2,close:before.close+1});
    }finally{await g.command('setblock 9 17 10 air');}
  });
  await g.scenario('按坐标访问单箱、精确分栈后自动关闭，重复请求不重开或重复移动',async()=>{
    await g.reset();
    await g.command('setblock 8 17 10 chest[facing=north]');
    await g.command('item replace block 8 17 10 container.0 with bread 6');
    await g.visibleBlock(8,17,10,'chest');
    const key='arrange-near-chest';
    const input={intent:'arrange',x:8,y:17,z:10,fixedPosition:true,
      layout:[{slot:0,item:'bread',count:4},{slot:27,item:'bread',count:2}]};
    const before={...g.wire},ref=await g.start(tool,input,key);
    assert.equal(await g.start(tool,input,key),ref);
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.sentToServer,true);
    assert.equal(op.data.access,'closed');
    assert.deepEqual(op.data.changedSlots,[0,27]);
    assert.deepEqual(op.data.remainingSlots,[]);
    assert.equal(op.data.approach,undefined);
    assert.equal(await g.slot(9,'bread'),2);
    assert.match(await g.command('data get block 8 17 10 Items[{Slot:0b}]'),/count:\s*4\b/);
    assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.close,before.close+1);
    assert.ok(g.wire.click>before.click);
    assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
    const after={...g.wire};
    assert.equal(await g.start(tool,input,key),ref);
    assert.equal((await g.recover(key)).ref,ref);
    assert.deepEqual(g.wire,after);
    const shortage=await g.done(await g.start(tool,{...input,layout:[{slot:0,count:0},{slot:27,item:'bread',count:8}]}));
    assert.equal(shortage.outcome,'unmet');
    assert.equal(shortage.data.reason,'quantityMismatch');assert.equal(shortage.data.access,'closed');
    assert.equal(shortage.data.sentToServer,false);
    assert.equal(g.wire.click,after.click);assert.equal(g.wire.close,after.close+1);
    assert.equal(await g.slot(9,'bread'),2);
  });
  await g.scenario('当前箱子和玩家背包按窗口槽号双向排列', async () => {
    const windowRef = await openChest();
    await arrange(take, [0, 27], windowRef);
    assert.equal(await g.slot(9, 'bread'), 6);
    assert.match(await g.command('data get block 8 17 10 Items'), /\[\s*\]/);
    await arrange([{ slot: 0, item: 'bread', count: 6 }, { slot: 27, count: 0 }], [0, 27], windowRef);
    assert.equal(await g.stock('bread'), 0);
    const item = await g.command('data get block 8 17 10 Items[{Slot:0b}]');
    assert.match(item, /minecraft:bread/);
    assert.match(item, /count:\s*6\b/);
    assert.equal((await g.call('access_object', { intent: 'close', windowRef })).outcome, 'achieved');
    assert.equal(await g.slot(35,'stick'),1);
  });

  await g.scenario('多格缺货和超过单栈上限均在点击前拒绝', async () => {
    await g.reset();
    await g.set(9, 'bread', 40);
    await g.set(10, 'bread', 25);
    await reject([{ slot: 11, item: 'stone', count: 1 }, { slot: 12, item: 'apple', count: 2 }],
      'quantityMismatch', [11, 12]);
    await reject([{ slot: 9, item: 'bread', count: 65 }, { slot: 10, count: 0 }], 'capacityExceeded', [9]);
    assert.equal(await g.slot(9, 'bread'), 40);
    assert.equal(await g.slot(10, 'bread'), 25);
  });

  await g.scenario('同名不同组件先拒绝歧义，再按原样本槽交换', async () => {
    await g.reset();
    await g.set(9, 'bread[minecraft:repair_cost=1]', 2);
    await g.set(10, 'bread', 3);
    const layout = [{ slot: 9, item: 'bread', count: 3 }, { slot: 10, item: 'bread', count: 2 }];
    await reject(layout, 'ambiguousItem', [9, 10]);
    await arrange([{ ...layout[0], likeSlot: 10 }, { ...layout[1], likeSlot: 9 }], [9, 10]);
    assert.equal(await g.slot(9, 'bread'), 3);
    assert.equal(await g.slot(10, 'bread'), 2);
    assert.equal((await inventory()).slots[10].item.repairCost, 1);
    assert.match(await g.command(`data get entity ${g.player} Inventory[{Slot:10b}]`), /minecraft:repair_cost"?:\s*1\b/);
  });

  await g.scenario('排队时从箱子切回背包，旧窗口请求不执行', async () => {
    const windowRef = await openChest(), before = g.wire.click;
    const blocker = await g.start('wait_for', { intent: 'duration', durationMs: 1500 });
    const ref = await start(take, windowRef);
    const status = await g.call('inspect_operations', { intent: 'status', operationRef: ref });
    assert.equal(status.data.operation.state, 'queued');
    assert.equal((await g.call('access_object', { intent: 'close', windowRef })).outcome, 'achieved');
    assert.equal((await g.done(blocker)).outcome, 'achieved');
    const op = await g.done(ref);
    assert.equal(op.outcome, 'unmet');
    assert.equal(op.data.reason, 'windowChanged');
    assert.equal(op.data.sentToServer, false);
    assert.equal(g.wire.click, before);
    assert.equal(await g.stock('bread'), 0);
    assert.match(await g.command('data get block 8 17 10 Items[{Slot:0b}]'), /minecraft:bread/);
  });

  // 先交换 9 和 10，再把 10 中一半移到 11。各阶段的点击计数均相对本次操作。
  async function setupSwap() {
    await g.reset();
    await g.set(9, 'stone', 8);
    await g.set(10, 'dirt', 3);
  }
  for (const conflict of [true, false]) {
    await g.scenario(conflict ? '交换过程中外部改槽，停止后续分栈' : '交换第二击中断，归还光标并保留部分完成', async () => {
      await setupSwap();
      const before = g.wire.click, release = g.holdAfterClick(2);
      let ref;
      try {
        ref = await start(split);
        await g.wait(() => g.wire.click >= before + 2);
        const pending=await classify();
        assert.equal(pending.status,'unavailable');
        assert.equal(pending.reason,'inventoryBusy');
        assert.equal(pending.groups,null);
        if (conflict) {
          await g.command(`item replace entity ${g.player} inventory.2 with minecraft:apple 1`);
          assert.equal(await g.slot(11, 'apple'), 1);
        } else await interrupt(ref);
      } finally { release(); }
      const op = await g.done(ref);
      assert.equal(op.outcome, 'partial');
      assert.equal(op.data.reason, conflict ? 'inventoryChanged' : 'cancelled');
      assert.equal(op.data.sentToServer, true);
      assert.deepEqual(op.data.changedSlots, [9, 10]);
      assert.deepEqual(op.data.remainingSlots, [10, 11]);
      assert.equal(g.wire.click, before + 3);
      assert.equal((await inventory()).cursor.status, 'empty');
      assert.equal(await g.slot(9, 'dirt'), 3);
      assert.equal(await g.slot(10, 'stone'), 8);
      assert.equal(await g.stock('stone'), 8);
      if (conflict) assert.equal(await g.slot(11, 'apple'), 1);
      else await g.sync(11, null, 0);
    });
  }

  await g.scenario('死亡撤销旧窗口，主动重生并重新开箱后只接受新引用',async()=>{
    const windowRef=await openChest();
    await g.command('kill '+g.player);
    await g.wait(async()=>(await g.call('get_game_context',{intent:'connection'})).data.state==='waitingRespawn');
    assert.equal((await g.call('get_game_context',{intent:'death'})).data.death.dead,true);
    assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
    const dead=await classify({windowRef});
    assert.equal(dead.status,'unavailable');assert.equal(dead.groups,null);
    const requested=await g.call('control_session',{intent:'respawn'});
    assert.equal(requested.kind,'accepted');
    await g.wait(async()=>(await g.call('get_game_context',{intent:'connection'})).data.ready,30000);
    assert.equal((await g.call('get_game_context',{intent:'death'})).data.death.dead,false);
    assert.equal((await g.call('control_session',{intent:'respawn'})).outcome,'not_applicable');
    const current=await openChest();
    assert.notEqual(current,windowRef);
    assert.equal((await classify({windowRef})).reason,'windowChanged');
    assert.equal((await classify({windowRef:current})).groups?.[0].count,6);
    assert.equal((await g.call('access_object',{intent:'close',windowRef:current})).outcome,'achieved');
  });

  function unknownClick(){
    return g.scenario('末次点击已生效但收尾前未收到回包，只报告前序确定槽位', async () => {
      await setupSwap();
      const id = 'arrange-unknown', before = g.wire.click, release = g.holdAfterClick(5);
      try {
        const ref = await start(split, undefined, id);
        await g.wait(() => g.wire.click >= before + 5);
        await interrupt(ref);
        assert.equal(await g.slot(9, 'dirt'), 3);
        assert.equal(await g.slot(10, 'stone'), 4);
        assert.equal(await g.slot(11, 'stone'), 4);
        const op = await g.done(ref, 25000);
        assert.equal(op.outcome, 'unknown');
        assert.equal(op.data.reason, 'unconfirmed');
        assert.equal(op.data.sentToServer, true);
        assert.deepEqual(op.data.changedSlots, [9]);
        assert.equal(op.data.matchedSlots, null);
        assert.equal(op.data.remainingSlots, null);
        assert.equal((await g.recover(id)).ref, ref);
        assert.equal(g.wire.click, before + 5);
      } finally { release(); }
    });
  }
}
