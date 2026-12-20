import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testWindows(g){
  const position={x:8,y:17,z:10},point='8 17 10',lamp='9 17 10';
  const request={intent:'open',...position,fixedPosition:true,timeoutMs:10000};
  const layout=[{slot:0,count:0},{slot:27,item:'bread',count:3}];
  const window=async()=>(await g.call('inspect_inventory',{intent:'window'})).data.window;
  /** @param {boolean} lit */
  async function light(lit){
    await g.wait(async()=>/Test passed/.test(await g.command('execute if block '+lamp+' redstone_lamp[lit='+lit+']')));
  }
  async function setup(){
    await g.reset();
    await g.command('setblock '+lamp+' redstone_lamp');
    await g.command('setblock '+point+' trapped_chest[facing=north]');
    await g.command('item replace block '+point+' container.0 with bread 3');
    await g.visibleBlock(8,17,10,'trapped_chest');
    await light(false);
  }
  /** @param {number} leaseMs @param {string} key */
  async function open(leaseMs,key){
    const before=g.wire.place,args={...request,leaseMs};
    const ref=await g.start('access_object',args,key);
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.sentToServer,true);
    assert.equal(op.data.confirmation,'targetBlockEventAndMenu');
    assert.ok(op.data.windowRef);
    assert.equal(g.wire.place,before+1);
    await light(true);
    await g.wait(async()=>{
      const live=await window();
      return live?.windowRef===op.data.windowRef&&live.slots[0]?.item?.count===3;
    });
    assert.equal((await g.recover(key)).ref,ref);
    assert.equal(await g.start('access_object',args,key),ref);
    assert.equal(g.wire.place,before+1);
    return {windowRef:op.data.windowRef,ref,args};
  }
  /** @param {string} windowRef */
  async function close(windowRef){
    const before=g.wire.close;
    const result=await g.call('access_object',{intent:'close',windowRef});
    assert.equal(result.outcome,'achieved');
    assert.equal(result.data.closed,true);
    assert.equal(result.data.sentToServer,true);
    await light(false);
    assert.equal(g.wire.close,before+1);
    assert.equal(await window(),null);
  }
  try{
    await g.scenario('持有陷阱箱后排列入包，拒绝覆盖并提前关闭，红石灯与库存独立读回',async()=>{
      await setup();
      const {windowRef}=await open(15000,'window-manual');
      const before={...g.wire};
      const busy=await g.done(await g.start('access_object',request));
      assert.equal(busy.outcome,'unmet');assert.equal(busy.data.reason,'windowInUse');
      assert.equal(busy.data.sentToServer,false);
      assert.deepEqual(g.wire,before);
      const arranged=await g.done(await g.start('manage_inventory',{intent:'arrange',layout,windowRef}));
      assert.equal(arranged.outcome,'achieved',JSON.stringify(arranged));
      assert.equal(arranged.data.sentToServer,true);
      assert.ok(g.wire.click>before.click);
      assert.equal(await g.slot(9,'bread'),3);
      assert.match(await g.command('data get block '+point+' Items'),/\[\s*\]/);
      assert.equal((await window()).windowRef,windowRef);
      await close(windowRef);
    });
    await g.scenario('到期主动关窗只发一次，已排队的旧引用不再点击，重复请求不重开',async()=>{
      await setup();
      const before={...g.wire};
      const {windowRef,ref,args}=await open(2200,'window-expire');
      const wait=await g.start('wait_for',{intent:'duration',durationMs:2900});
      const move=await g.start('manage_inventory',{intent:'arrange',layout,windowRef});
      assert.equal((await g.call('inspect_operations',{intent:'status',operationRef:move})).data.operation.state,'queued');
      await light(false);
      assert.equal((await g.done(wait)).outcome,'achieved');
      const expired=await g.done(move);
      assert.equal(expired.outcome,'unmet');
      assert.equal(expired.data.reason,'windowChanged');assert.equal(expired.data.sentToServer,false);
      assert.equal(await window(),null);
      assert.equal(await g.start('access_object',args,'window-expire'),ref);
      assert.equal((await g.call('access_object',{intent:'close',windowRef})).outcome,'unmet');
      assert.equal(g.wire.place,before.place+1);
      assert.equal(g.wire.close,before.close+1);
      assert.equal(g.wire.click,before.click);
      assert.equal(await g.stock('bread'),0);
      assert.match(await g.command('data get block '+point+' Items[{Slot:0b}]'),/count:\s*3\b/);
    });
    await g.scenario('提前关窗后旧租约到期，不关闭同一地点后开的窗口',async()=>{
      await setup();
      const first=await open(2100,'window-first');
      await close(first.windowRef);
      const second=await open(12000,'window-next');
      assert.notEqual(first.windowRef,second.windowRef);
      const before={...g.wire};
      await g.sleep(2200);
      assert.equal((await g.call('access_object',{intent:'close',windowRef:first.windowRef})).outcome,'unmet');
      assert.equal((await window()).windowRef,second.windowRef);
      assert.deepEqual(g.wire,before);await light(true);
      await close(second.windowRef);
    });
    for(const mode of ['held','automatic','expiry'])await g.scenario('炉内取物中断后归还光标并核对入包和窗口归属 '+mode,async()=>{
      await g.reset();
      await g.command('setblock '+point+' furnace[facing=north]');
      await g.command('item replace block '+point+' container.2 with iron_ingot 1');
      await g.visibleBlock(8,17,10,'furnace');
      const automatic=mode==='automatic',expires=mode==='expiry',closedBefore=g.wire.close;
      let windowRef;
      if(!automatic){
        const opened=await g.done(await g.start('access_object',{...request,leaseMs:expires?2000:18000}));
        assert.equal(opened.outcome,'achieved',JSON.stringify(opened));
        windowRef=opened.data.windowRef;
        await g.wait(async()=>(await window())?.slots[2]?.item?.count===1);
      }
      const task={intent:'collect',item:'iron_ingot',itemCount:1,...automatic?position:{windowRef}};
      const initial=g.wire.click,key='furnace-recovery-'+mode,release=g.holdAfterClick(1);
      let ref;
      try{
        ref=await g.start('operate_workstation',task,key);
        await g.wait(()=>g.wire.click===initial+1);
        await g.wait(async()=>!(await g.command('data get block '+point+' Items')).includes('minecraft:iron_ingot'));
        const bag=await g.command('data get entity '+g.player+' Inventory');
        assert.match(bag,/\[\s*\]/,bag);
        // clear 0 的匹配范围包含当前光标。与背包 NBT、炉槽同时核对已离开炉内但尚未入包的那一件。
        assert.equal(await g.stock('iron_ingot'),1,'首击后仍应持有一个铁锭');
        const control=await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        assert.equal(control.kind,'accepted',JSON.stringify(control));
        assert.equal(control.data.changed,true);assert.equal(control.data.targetOperation.ref,ref);
        if(expires){
          await g.sleep(2200);
          assert.equal(g.wire.close,closedBefore);
          assert.equal(g.wire.click,initial+1);
          assert.equal((await g.call('get_game_context',{intent:'connection'})).data.ready,true);
        }
      }finally{release();}
      const final=await g.done(ref);
      assert.equal(final.data.takenCount,1,JSON.stringify(final));
      assert.equal(final.data.storedCount,1);
      assert.equal(final.state,'completed',JSON.stringify(final));
      assert.equal(final.outcome,'achieved');
      assert.equal(final.data.stage,'output_collected');
      assert.equal(final.data.reason,null);
      assert.equal(await g.stock('iron_ingot'),1);
      assert.match(await g.command('data get entity '+g.player+' Inventory'),/minecraft:iron_ingot/);
      if(automatic){
        assert.equal(final.data.windowRef,null);
        assert.equal(final.data.windowClosed,true);
      }
      if(automatic||expires){
        await g.wait(async()=>await window()===null);
        assert.equal(g.wire.close,closedBefore+1);
        assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
      }else{
        const state=await window();
        assert.equal(state?.windowRef,windowRef);
        assert.equal(state.slots[2].status,'empty');assert.equal(state.cursor.status,'empty');
        assert.equal(final.data.windowClosed,false);
        assert.equal((await g.call('access_object',{intent:'close',windowRef})).outcome,'achieved');
      }
      assert.equal((await g.recover(key)).ref,ref);
      assert.equal(await g.start('operate_workstation',task,key),ref);
      assert.equal(g.wire.click,initial+2);
      assert.equal(g.wire.close,closedBefore+1);
      assert.equal(await window(),null);
    });
    await g.scenario('开窗后插入遮挡墙，拒绝不可见的箱内转移，仍能主动关闭',async()=>{
      await setup();
      const {windowRef}=await open(15000,'window-obstructed');
      const before={...g.wire};
      await g.command('fill 7 17 9 9 19 9 stone');
      await g.visibleBlock(8,18,9,'stone');
      const move=await g.done(await g.start('manage_inventory',{intent:'arrange',layout,windowRef}));
      assert.equal(move.outcome,'unmet',JSON.stringify(move));assert.equal(move.data.sentToServer,false);
      assert.deepEqual(g.wire,before);
      assert.equal(await g.stock('bread'),0);
      assert.match(await g.command('data get block '+point+' Items[{Slot:0b}]'),/count:\s*3\b/);
      await close(windowRef);
    });
  }finally{
    await g.command('fill 7 17 9 9 19 9 air');
    await g.command('setblock '+lamp+' air');
    await g.reset();
  }
}
