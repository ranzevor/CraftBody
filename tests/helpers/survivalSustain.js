import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} blocked */
export async function testSustain(g,blocked){
  const basic={intent:'sustain',item:'spyglass',timeoutMs:6000};
  /** @param {string} ref @param {'main'|'off'} hand */
  const release=(ref,hand)=>g.call('control_operations',{intent:'release_item',operationRef:ref,hand});
  /** @param {number} flags */
  function used(flags){return g.rest.events.find(event=>event.startsWith('use ')&&event.endsWith(' '+flags));}
  /** @param {number} flags */
  function pair(flags){
    const event=used(flags);
    assert.ok(event,g.rest.events.join(','));
    assert.ok(g.rest.events.slice(g.rest.events.indexOf(event)+1).some(value=>
      value===event.slice(0,-1)+'0'||flags===3&&value===event.slice(0,-1)+'2'),g.rest.events.join(','));
  }
  if(blocked){
    await g.scenario('使用包写出后暂缓回包，中断只释放一次，开始与结束均保持未知',async()=>{
      await g.reset();await g.set(36,'spyglass',1);
      const before={...g.wire},resume=g.holdAfter('use');
      try{
        const ref=await g.start('use_item',basic,'hidden');
        await g.wait(async()=>g.wire.use>before.use);
        await g.afterTicks(3);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const result=await g.done(ref);
        assert.equal(result.outcome,'unknown',JSON.stringify(result));
        assert.equal(result.data.sentToServer,true);assert.equal(result.data.started,null);assert.equal(result.data.released,null);
        await g.wait(async()=>g.wire.release>before.release);
        assert.equal(await g.start('use_item',basic,'hidden'),ref);assert.equal((await g.recover('hidden')).ref,ref);
        assert.equal(await g.slot(36,'spyglass'),1);
      }finally{resume();}
      assert.equal(g.wire.use,before.use+1);assert.equal(g.wire.release,before.release+1);
    });
    return;
  }
  await g.scenario('指定手举盾确认开始与结束，未选择盾牌时不使用望远镜代替',async()=>{
    await g.reset();await g.set(36,'spyglass',1);
    const args={intent:'defend',hand:'off',timeoutMs:5000},before={...g.wire};
    const missing=await g.done(await g.start('use_item',args));
    assert.equal(missing.outcome,'unmet');assert.equal(missing.data.reason,'itemNotFound');
    assert.equal(g.wire.use,before.use);
    await g.set(45,'shield',1);g.rest.events.length=0;
    const ref=await g.start('use_item',args,'with-shield');
    const op=await g.done(ref);assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.item,'minecraft:shield');assert.equal(op.data.hand,'off');
    assert.deepEqual([op.data.sentToServer,op.data.started,op.data.released],[true,true,true]);
    assert.ok(op.data.waitedMs>=1000);pair(3);
    assert.equal(await g.start('use_item',args,'with-shield'),ref);assert.equal((await g.recover('with-shield')).ref,ref);
    assert.equal(g.wire.use,before.use+1);assert.equal(g.wire.off,before.off+1);assert.equal(g.wire.release,before.release+1);
    assert.equal(await g.slot(36,'spyglass'),1);assert.equal(await g.slot(45,'shield'),1);
  });
  await g.scenario('主手从背包借用盾牌，明确停止后放回并保留原装备',async()=>{
    await g.reset();await g.set(36,'bread',2);await g.set(9,'shield[damage=3]',1);
    const before={...g.wire};g.rest.events.length=0;
    const ref=await g.start('use_item',{...basic,item:'shield',from:9,hand:'main'});
    await g.wait(async()=>!!used(1));
    assert.equal((await release(ref,'off')).data.changed,false);
    assert.equal((await release(ref,'main')).data.changed,true);
    const op=await g.done(ref);assert.equal(op.outcome,'achieved',JSON.stringify(op));pair(1);
    assert.equal(op.data.handStatus,'restored');assert.equal(op.data.item,'minecraft:shield');
    assert.equal(await g.slot(36,'bread'),2);assert.equal(await g.slot(9,'shield[damage=3]'),1);
    assert.equal(g.wire.main,before.main+1);assert.equal(g.wire.release,before.release+1);
  });
  await g.scenario('举盾期间服务端更新原槽耐久，仍能停手并将磨损后的盾牌归还背包',async()=>{
    await g.reset();await g.set(36,'bread',2);await g.set(9,'shield',1);
    const before={...g.wire};g.rest.events.length=0;
    const ref=await g.start('use_item',{...basic,item:'shield',from:9,hand:'main'});
    await g.wait(async()=>!!used(1));
    await g.set(36,'shield[damage=4]',1);await g.afterTicks(3);
    assert.equal((await release(ref,'main')).data.changed,true);
    const op=await g.done(ref);assert.equal(op.outcome,'achieved',JSON.stringify(op));pair(1);
    assert.equal(op.data.handStatus,'restored');assert.equal(op.data.item,'minecraft:shield');
    assert.equal(await g.slot(36,'bread'),2);assert.equal(await g.slot(9,'shield[damage=4]'),1);
    assert.equal(g.wire.main,before.main+1);assert.equal(g.wire.release,before.release+1);
  });
  await g.scenario('提前停止有时长目标的举盾只返回部分完成，不重发停止',async()=>{
    await g.reset();await g.set(36,'shield',1);
    g.rest.events.length=0;const before={...g.wire};
    const ref=await g.start('use_item',{intent:'defend',durationMs:4000,timeoutMs:6500,currentHand:true});
    await g.wait(async()=>!!used(1));await g.afterTicks(4);
    assert.equal((await release(ref,'main')).data.changed,true);
    const op=await g.done(ref);assert.equal(op.outcome,'partial',JSON.stringify(op));
    assert.equal(op.data.reason,'releasedEarly');assert.ok(op.data.waitedMs<4000);
    assert.equal((await release(ref,'main')).data.changed,false);pair(1);
    assert.equal(g.wire.release,before.release+1);assert.equal(g.wire.main,before.main+1);
  });
  await g.scenario('无望远镜、原手不匹配和附带进食行为均不换装或使用',async()=>{
    await g.reset();
    const before={...g.wire};
    const missing=await g.done(await g.start('use_item',basic));
    assert.equal(missing.outcome,'unmet',JSON.stringify(missing));assert.equal(missing.data.reason,'itemNotFound');
    await g.set(9,'spyglass',1);
    const busy=await g.done(await g.start('use_item',{...basic,currentHand:true}));
    assert.equal(busy.data.sentToServer,false);assert.equal(busy.data.reason,'itemNotFound');
    await g.set(10,'spyglass[food={nutrition:1,saturation:0.0f}]',1);
    const extra=await g.done(await g.start('use_item',{...basic,from:10}));
    assert.equal(extra.data.reason,'unsupportedItem',JSON.stringify(extra));assert.equal(extra.data.started,false);
    assert.equal(g.wire.use,before.use);assert.equal(g.wire.click,before.click);assert.equal(g.wire.release,before.release);
  });
  await g.scenario('从背包取望远镜持续使用，收到服务端举起和结束后复原两槽，重放不再次使用',async()=>{
    await g.reset();await g.set(36,'bread',2);await g.set(9,'spyglass',1);
    const args={...basic,from:9,hand:'main',durationMs:350},before={...g.wire};
    g.rest.events.length=0;
    const ref=await g.start('use_item',args,'scope-bag');
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.handStatus,'restored');
    assert.deepEqual([op.data.sentToServer,op.data.started,op.data.released],[true,true,true]);
    assert.ok(op.data.waitedMs>=350);assert.ok(g.timing.releasedAt-g.timing.usedAt>=330);
    pair(1);
    assert.equal(await g.slot(9,'spyglass'),1);assert.equal(await g.stock('spyglass'),1);
    assert.equal(await g.slot(36,'bread'),2);assert.equal(await g.selected(),0);
    assert.equal((await g.recover('scope-bag')).ref,ref);
    // stdio 按原请求校验复用，同一应用中的等价短名不能改变在途 RPC 的参数。
    await assert.rejects(g.start('use_item',{...args,item:'minecraft:spyglass'},'scope-bag'),/Request id conflict/);
    assert.equal(await g.start('use_item',args,'scope-bag'),ref);
    assert.equal(g.wire.main,before.main+1);assert.equal(g.wire.release,before.release+1);
  });
  await g.scenario('副手持续使用只接受原角色正确手的定向释放，重复停止无额外包',async()=>{
    await g.reset();await g.set(45,'spyglass',1);
    const before={...g.wire};g.rest.events.length=0;
    const ref=await g.start('use_item',{...basic,currentHand:true,hand:'off'});
    await g.wait(async()=>!!used(3));
    assert.equal((await release(ref,'main')).data.changed,false);assert.equal(g.wire.release,before.release);
    assert.equal((await release(ref,'off')).data.changed,true);
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.handStatus,'unchanged');
    assert.equal(op.data.hand,'off');pair(3);
    assert.equal((await release(ref,'off')).data.changed,false);
    assert.equal(g.wire.off,before.off+1);assert.equal(g.wire.use,before.use+1);
    assert.equal(g.wire.release,before.release+1);assert.equal(await g.slot(45,'spyglass'),1);
  });
  await g.scenario('提前停止望远镜使用只记录实际时长并归还原快捷栏',async()=>{
    await g.reset();await g.set(39,'spyglass',1);g.rest.events.length=0;
    const before={...g.wire},ref=await g.start('use_item',{...basic,from:39,durationMs:4000});
    await g.wait(async()=>!!used(1));
    assert.equal((await release(ref,'main')).data.changed,true);
    const op=await g.done(ref);
    assert.equal(op.outcome,'partial',JSON.stringify(op));assert.equal(op.data.reason,'releasedEarly');
    assert.ok(op.data.waitedMs<4000);assert.equal(op.data.handStatus,'restored');
    pair(1);assert.equal(await g.selected(),0);assert.equal(await g.slot(39,'spyglass'),1);
    assert.equal(g.wire.use,before.use+1);assert.equal(g.wire.release,before.release+1);
  });
  await g.scenario('指定来源排队期间被改为同名异组件望远镜，执行前拒绝交换',async()=>{
    await g.reset();await g.set(9,'spyglass',1);
    const before={...g.wire};
    const hold=await g.start('wait_for',{intent:'duration',durationMs:2000});
    const ref=await g.start('use_item',{...basic,from:9,durationMs:100});
    await g.set(9,'spyglass[custom_model_data=18]',1);await g.afterTicks(5);
    await g.call('control_operations',{intent:'interrupt',operationRef:hold});
    const op=await g.done(ref);
    assert.equal(op.outcome,'unmet',JSON.stringify(op));
    assert.equal(op.data.reason,'equipmentChanged');assert.equal(op.data.sentToServer,false);
    assert.equal(g.wire.use,before.use);assert.equal(g.wire.click,before.click);
  });
  await g.scenario('已举起望远镜到达父期限，归还使用控制一次并保留已确认的开始',async()=>{
    await g.reset();await g.set(36,'spyglass',1);g.rest.events.length=0;
    const before={...g.wire},ref=await g.start('use_item',{...basic,currentHand:true,timeoutMs:850});
    const op=await g.done(ref);
    assert.notEqual(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.started,true);assert.equal(op.data.reason,'expired');assert.equal(op.data.sentToServer,true);
    await g.wait(async()=>!!used(0));pair(1);
    assert.equal(g.wire.use,before.use+1);assert.equal(g.wire.release,before.release+1);
    assert.equal(await g.slot(36,'spyglass'),1);
  });
  await g.scenario('同维度位置校正打断举镜，原角色放下望远镜后能再次使用',async()=>{
    await g.reset();await g.set(36,'spyglass',1);g.rest.events.length=0;
    const before={...g.wire},ref=await g.start('use_item',{...basic,currentHand:true});
    await g.wait(async()=>!!used(1));
    await g.command('tp '+g.player+' 8.5 17 9.5 0 0');
    const op=await g.done(ref);
    assert.notEqual(op.outcome,'achieved');assert.equal(op.data.started,true);
    await g.afterTicks(8);
    pair(1);
    assert.ok(g.wire.release<=before.release+1);
    const again=await g.done(await g.start('use_item',{...basic,currentHand:true,durationMs:200}));
    assert.equal(again.outcome,'achieved',JSON.stringify(again));
    assert.equal(g.wire.use,before.use+2);assert.equal(await g.slot(36,'spyglass'),1);
  });
}
