import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} [pending] */
export async function testIllumination(g,pending=false){
  const center={x:8,y:17,z:10};
  const base={intent:'illuminate',...center,radius:3,verticalRadius:0,autoCraft:false,fixedPosition:true,timeoutMs:30000};
  /** @param {object} [extra] @param {string} [key] */
  const start=(extra={},key)=>g.start('build',{...base,...extra},key);
  /** @param {object} [extra] */
  const run=async(extra={})=>g.done(await start(extra),35000);
  /** @param {string} block */
  async function check(block){
    const reply=await g.command('execute if block 8 17 10 '+block);
    assert.match(reply,/Test passed/,reply);
  }
  // 通过正式会话重新接收原版区块。这个步骤只发生在两个独立请求之间。
  async function refresh(){
    const before=g.light.updates;
    await g.call('control_session',{intent:'disconnect'});
    await g.wait(async()=>(await g.call('get_game_context',{intent:'connection'})).data.state==='idle');
    await g.call('control_session',{intent:'connect'});
    await g.wait(async()=>(await g.call('get_game_context',{intent:'connection'})).data.ready&&g.light.updates>before,45000);
    await g.visibleBlock(8,18,10,'air');await g.afterTicks(4);
  }
  /** 布景后读取独立观察到的 767 光照包。@param {boolean} [bench] @param {boolean} [lit] */
  async function surface(bench=false,lit=false,guarded=false){
    await g.command('fill 5 17 6 11 21 13 air');
    await g.reset();
    if(bench){
      await g.command('setblock 5 17 8 crafting_table');await g.visibleBlock(5,17,8,'crafting_table');
    }
    if(guarded)await g.command('setblock 9 17 10 oak_fence');
    if(lit)await g.command('setblock 8 17 6 glowstone');
    await g.afterTicks(6);await refresh();
    assert.equal(g.light.block,lit?11:0,JSON.stringify(g.light));
    await g.visibleBlock(8,17,10,'air');
  }
  /** 方块写入与光照刷新分别核对。无新光照时必须报告部分完成。
   * @param {any} op @param {number} updates */
  function placed(op,updates){
    assert.equal(op.data.placedCount,1,JSON.stringify(op));assert.equal(op.data.consumedCount,1);
    assert.equal(op.data.sentToServer,true);
    if(g.light.updates===updates){
      assert.equal(op.outcome,'partial');assert.equal(op.data.blockLight,null);
      assert.equal(op.data.checkedCount,0);assert.equal(op.data.unknownCount,29);
    }else if(op.outcome==='achieved')assert.ok(op.data.blockLight>0);
    else assert.equal(op.outcome,'partial');
  }
  /** @param {any} op */
  function reached(op){
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    const data=op.data;
    assert.equal(data.requestedCount,29);assert.equal(data.checkedCount,29);assert.equal(data.confirmedCount,29);
    assert.equal(data.darkCount,0);assert.equal(data.unknownCount,0);assert.equal(data.remainingCount,0);
    assert.equal(data.position,null);assert.ok(data.blockLight>=1&&data.blockLight<=14);
  }
  try{
    if(pending){
      await g.scenario('照明放置已到服但回包未到，中断只保留已知写出，恢复请求不补发',async()=>{
        await surface();await g.set(36,'torch',2);
        const before=g.wire.place,release=g.holdAfter('place');
        try{
          const ref=await start({},'light-pending');
          await g.wait(()=>g.wire.place===before+1);
          await g.wait(async()=>await g.stock('torch')===1);await check('torch');
          await g.call('control_operations',{intent:'interrupt',operationRef:ref});
          const op=await g.done(ref);
          assert.equal(op.outcome,'unknown');assert.equal(op.data.sentToServer,true);
          assert.equal(op.data.placedCount,0);assert.equal(op.data.consumedCount,null);
          assert.equal(op.data.blockLight,null);assert.equal(op.data.unknownCount,29);
          assert.equal((await g.recover('light-pending')).ref,ref);
          assert.equal(await start({},'light-pending'),ref);assert.equal(g.wire.place,before+1);
        }finally{release();}
        await g.sync(36,'torch',1);await check('torch');
      });
      return;
    }
    await g.scenario('当前已达标的圆形区域不扣火把、不放置，最低实测方块光来自区域边缘',async()=>{
      await surface(false,true);
      const before={...g.wire},op=await run();
      reached(op);assert.equal(op.data.blockLight,7);
      assert.equal(op.data.sentToServer,false);assert.equal(op.data.placedCount,0);
      assert.equal(op.data.consumedCount,0);assert.equal(op.data.craftedCount,0);
      assert.deepEqual(g.wire,before);await check('air');
    });
    await g.scenario('缺少火把时完整返回 29 处暗点，禁止制作不会使用煤、木棍或工作台',async()=>{
      await surface();await g.set(9,'coal',1);await g.set(10,'stick',1);
      const before={...g.wire},op=await run();
      assert.equal(op.outcome,'unmet');assert.match(op.data.message,/缺少/);
      assert.equal(op.data.darkCount,29);assert.equal(op.data.blockLight,0);assert.equal(op.data.unknownCount,0);
      assert.equal(op.data.sentToServer,false);assert.equal(op.data.craftedCount,0);
      assert.equal(await g.stock('coal'),1);assert.equal(await g.stock('stick'),1);assert.deepEqual(g.wire,before);
    });
    await g.scenario('背包取火把后归还原手，核对方块和光照包，重放与再次检查均不重复消耗',async()=>{
      await surface();await g.set(9,'torch',2);await g.set(36,'apple',1);
      const before=g.wire.place,updates=g.light.updates,ref=await start({},'illuminate-once');
      assert.equal(await start({},'illuminate-once'),ref);
      const op=await g.done(ref,35000);placed(op,updates);
      assert.equal(op.data.craftedCount,0);assert.equal(g.wire.place,before+1);
      await check('torch');
      assert.equal(await g.slot(9,'torch'),1);assert.equal(await g.slot(36,'apple'),1);assert.equal(await g.selected(),0);
      assert.equal((await g.recover('illuminate-once')).ref,ref);assert.equal(await start({},'illuminate-once'),ref);
      await refresh();assert.equal(g.light.block,14);
      const again=await run();reached(again);assert.equal(again.data.blockLight,10);
      assert.equal(again.data.placedCount,0);assert.equal(g.wire.place,before+1);
    });
    await g.scenario('保护中心格并限制布设一支，照明不足时报告剩余暗点和间距限制',async()=>{
      await surface();await g.set(36,'torch',4);
      const before=g.wire.place,fields={minLight:14,maxBlocks:1,protect:[center],minDistanceBetweenTorches:8};
      const updates=g.light.updates,op=await run(fields);
      placed(op,updates);assert.equal(op.outcome,'partial');await check('air');
      await refresh();
      const next=await run({...fields,maxBlocks:3});assert.equal(next.outcome,'partial');
      assert.ok(next.data.darkCount>0);
      assert.equal(next.data.placedCount,0);assert.match(next.data.message,/间距/);
      assert.equal(g.wire.place,before+1);assert.equal(await g.stock('torch'),3);
    });
    await g.scenario('唯一暗点邻接受保护栅栏或固定站位够不到时，不开工作台、不扣原料',async()=>{
      for(const blocked of [true,false]){
        await surface(true,false,blocked);await g.set(9,'coal',1);await g.set(10,'stick',1);
        const z=blocked?10:13,protect=[];
        for(let dx=-3;dx<=3;dx++)for(let dz=-3;dz<=3;dz++)
          if((dx||dz)&&dx*dx+dz*dz<=9)protect.push({x:8+dx,y:17,z:z+dz});
        const before={...g.wire};
        const result=await run({z,autoCraft:true,stationX:5,stationY:17,stationZ:8,protect});
        assert.equal(result.outcome,'unmet');assert.ok(result.data.darkCount>0);
        assert.equal(result.data.craftedCount,0);assert.equal(result.data.sentToServer,false);
        assert.equal(await g.stock('coal'),1);assert.equal(await g.stock('stick'),1);assert.deepEqual(g.wire,before);
        assert.match(await g.command('execute if block 8 17 '+z+' air'),/Test passed/);
        if(blocked)assert.match(await g.command('execute if block 9 17 10 oak_fence'),/Test passed/);
      }
    });
    await g.scenario('允许按配方制作时只做一批，工作台关窗后布设一支并保留三支',async()=>{
      await surface(true);await g.set(9,'coal',2);await g.set(10,'stick',2);
      const before={...g.wire},updates=g.light.updates,op=await run({autoCraft:true,stationX:5,stationY:17,stationZ:8,maxBatches:1});
      placed(op,updates);assert.equal(op.data.craftedCount,4);
      assert.equal(await g.stock('coal'),1);assert.equal(await g.stock('stick'),1);assert.equal(await g.stock('torch'),3);
      await check('torch');assert.equal(g.wire.close,before.close+1);
      await refresh();assert.equal(g.light.block,14);
      assert.ok(g.wire.click>before.click);assert.equal(g.wire.place,before.place+2);
    });
    await g.scenario('扩大垂直范围保留地下遮挡位置，实测达标不能补作全域完成',async()=>{
      await surface(false,true);
      const before={...g.wire},op=await run({verticalRadius:2});
      assert.equal(op.outcome,'partial');assert.equal(op.data.requestedCount,145);
      assert.ok(op.data.unknownCount>0);assert.equal(op.data.darkCount,0);assert.equal(op.data.confirmedCount,29);
      assert.equal(op.data.remainingCount,op.data.unknownCount);assert.deepEqual(g.wire,before);
    });
  }finally{await g.command('fill 5 17 6 11 21 13 air');}
}
