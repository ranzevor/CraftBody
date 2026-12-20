import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} blocked */
export async function testFishing(g,blocked){
  const point={x:8,y:16,z:13},cast={intent:'cast',...point,timeoutMs:6500},reel={intent:'reel',timeoutMs:6500};
  const fish={intent:'fish',...point,timeoutMs:50000};
  const floating=async()=>/Test passed/.test(await g.command('execute if entity @e[type=fishing_bobber]'));
  /** @param {string} ref */
  async function succeeded(ref){
    const op=await g.done(ref,55000);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));return op.data;
  }
  await g.reset();
  await g.command('fill 4 17 10 12 20 18 air');
  await g.command('fill 4 13 10 12 16 18 water');
  await g.command('weather clear');
  await g.command('time set noon');
  await g.afterTicks(10);
  if(blocked){
    await g.scenario('抛竿已写出但浮漂回包被暂缓，中断和同键重放均不再使用鱼竿',async()=>{
      await g.set(36,'fishing_rod',1);
      const before=g.wire.use,resume=g.holdAfter('use');
      try{
        const ref=await g.start('use_item',cast,'hidden-cast');
        await g.wait(floating);await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const op=await g.done(ref);
        assert.equal(op.outcome,'unknown',JSON.stringify(op));assert.equal(op.data.sentToServer,true);
        assert.equal(op.data.started,null);assert.equal(op.data.released,null);
        assert.equal(await g.start('use_item',cast,'hidden-cast'),ref);
        assert.equal((await g.recover('hidden-cast')).ref,ref);
      }finally{resume();}
      assert.equal(g.wire.use,before+1);
    });
    return;
  }
  await g.scenario('无原漂、缺少鱼竿、来源不匹配、非水或超距目标均不发使用包',async()=>{
    const before={...g.wire};
    const noRod=await g.done(await g.start('use_item',cast));
    assert.equal(noRod.data.reason,'itemNotFound');assert.equal(noRod.data.sentToServer,false);
    await g.set(36,'fishing_rod',1);
    for(const [args,reason] of /** @type {const} */([[reel,'noLine'],[{...cast,from:10},'itemNotFound'],
      [{...cast,x:3},'water'],[{...cast,z:20},'invalid']])){
      const op=await g.done(await g.start('use_item',args));
      assert.equal(op.outcome,'unmet',JSON.stringify(op));assert.equal(op.data.reason,reason);
      assert.equal(op.data.sentToServer,false);
    }
    assert.equal(g.wire.use,before.use);assert.equal(g.wire.click,before.click);
    assert.equal(await floating(),false);
  });
  await g.scenario('抛竿路径有猪时不发送使用包，原猪移动到岸边后再确认水面',async()=>{
    await g.reset();await g.set(36,'fishing_rod',1);
    await g.command('summon pig 8.5 17 10.5 {NoAI:1b,NoGravity:1b,Tags:["cb_bank"]}');
    try{
      await g.afterTicks(6);
      const before=g.wire.use,op=await g.done(await g.start('use_item',cast));
      assert.equal(op.outcome,'unmet',JSON.stringify(op));assert.equal(op.data.reason,'entity');
      assert.equal(g.wire.use,before);assert.equal(await floating(),false);
      await g.command('tp @e[tag=cb_bank] 4.5 17 6.5');await g.afterTicks(10);
      await succeeded(await g.start('use_item',cast));
      assert.equal(await floating(),true);await succeeded(await g.start('use_item',reel));
      assert.equal(await floating(),false);assert.equal(g.wire.use,before+2);
    }finally{await g.command('kill @e[tag=cb_bank]');}
  });
  await g.scenario('主手从背包借竿，在目标水面留下本人浮漂，收回同一漂后恢复手持，同键不重抛',async()=>{
    await g.reset();await g.set(36,'bread',2);await g.set(9,'fishing_rod[damage=3]',1);
    const args={...cast,from:9,hand:'main'},before={...g.wire};
    const ref=await g.start('use_item',args,'casting');
    const first=await succeeded(ref);
    assert.deepEqual([first.sentToServer,first.started,first.released,first.handStatus],[true,true,false,'changed']);
    assert.equal(await floating(),true);assert.equal(await g.slot(36,'fishing_rod[damage=3]'),1);
    assert.equal(await g.start('use_item',args,'casting'),ref);
    assert.equal((await g.recover('casting')).ref,ref);
    const extra=await g.done(await g.start('use_item',cast));
    assert.equal(extra.data.reason,'active');
    assert.equal((await g.done(await g.start('use_item',{...reel,hand:'off'}))).data.sentToServer,false);
    assert.equal(g.wire.use,before.use+1);
    const second=await g.start('use_item',reel,'reeling'),last=await succeeded(second);
    assert.deepEqual([last.sentToServer,last.started,last.released,last.handStatus],[true,true,true,'restored']);
    assert.equal(await floating(),false);assert.equal(await g.start('use_item',reel,'reeling'),second);
    assert.equal(await g.slot(36,'bread'),2);assert.equal(await g.slot(9,'fishing_rod[damage=3]'),1);
    assert.equal(g.wire.main,before.main+2);assert.equal(g.wire.use,before.use+2);
  });
  await g.scenario('自动选择水面，副手原竿可单独抛收，收竿不宣称取得鱼获',async()=>{
    await g.reset();await g.set(45,'fishing_rod',1);
    const before={...g.wire};
    const data=await succeeded(await g.start('use_item',{intent:'cast',hand:'off',currentHand:true,timeoutMs:6500}));
    assert.equal(data.hand,'off');assert.equal(data.handStatus,'unchanged');assert.equal(await floating(),true);
    const end=await succeeded(await g.start('use_item',{...reel,hand:'off'}));
    assert.equal(end.released,true);assert.equal(await floating(),false);
    assert.equal(g.wire.off,before.off+2);assert.equal(g.wire.main,before.main);
    assert.equal(await g.slot(45,'fishing_rod'),1);
  });
  await g.scenario('浮漂仍在水中时定向提前收竿，不冒充咬钩与战利品入包',async()=>{
    await g.reset();await g.set(36,'fishing_rod',1);
    const before={...g.wire},ref=await g.start('collect_resources',fish,'early-reel');
    await g.wait(floating);await g.afterTicks(14);
    for(const hand of ['off','main']){
      const release=await g.call('control_operations',{intent:'release_item',operationRef:ref,hand});
      assert.equal(release.data.changed,hand==='main',JSON.stringify(release));
    }
    const op=await g.done(ref);
    assert.equal(op.outcome,'partial',JSON.stringify(op));assert.equal(op.data.confirmedCount,0);assert.equal(op.data.storedCount,0);
    assert.match(op.data.message,/抛竿 1 次、咬钩 0 次、收竿 1 次/);
    assert.equal(g.wire.use,before.use+2);assert.equal(await floating(),false);
    assert.equal(await g.slot(36,'fishing_rod[damage=0]'),1);
  });
  await g.scenario('等待咬钩时中断只收回确认的原漂，不自动重抛',async()=>{
    await g.reset();await g.set(36,'fishing_rod',1);
    const before={...g.wire},ref=await g.start('collect_resources',fish,'interrupt-fishing');
    await g.wait(floating);await g.afterTicks(14);
    await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    const op=await g.done(ref);
    assert.equal(op.state,'interrupted',JSON.stringify(op));
    assert.equal(op.data.confirmedCount,0);assert.equal(op.data.sentToServer,true);
    await g.wait(async()=>!await floating());
    assert.equal(await g.start('collect_resources',fish,'interrupt-fishing'),ref);
    assert.equal(g.wire.use,before.use+2);assert.equal(g.wire.release,before.release);
  });
  await g.scenario('本人浮漂咬钩后收竿，战利品拾取与库存数量闭合，原竿磨损并还装，重放不重抛',async()=>{
    await g.reset();await g.set(36,'bread',2);await g.set(9,'fishing_rod[damage=2]',1);
    g.rest.events.length=0;const before={...g.wire},args={...fish,from:9,hand:'main'};
    const ref=await g.start('collect_resources',args,'complete-fishing');
    const data=await succeeded(ref);
    assert.equal(data.unit,'fish');assert.equal(data.sentToServer,true);
    assert.equal(data.requestedCount,1);
    const received=await g.stock(data.item)-(data.item==='minecraft:fishing_rod'?1:0);
    assert.ok(received>0);assert.equal(data.storedCount,received);assert.equal(data.confirmedCount,received);
    assert.equal(data.remainingCount,0);assert.equal(data.extraCount,received-1);
    assert.match(data.message,/抛竿 1 次、咬钩 1 次、收竿 1 次/);
    assert.match(data.item,/^minecraft:/);
    const events=g.rest.events,bite=events.findIndex(e=>e.startsWith('bite '));
    assert.ok(bite>=0&&events.slice(bite+1).some(e=>e.startsWith('collect ')),events.join(','));
    assert.equal(await floating(),false);
    assert.equal(await g.stock(data.item),data.item==='minecraft:fishing_rod'?data.confirmedCount+1:data.confirmedCount);
    assert.equal(await g.slot(9,'fishing_rod[damage=3]'),1);assert.equal(await g.slot(36,'bread'),2);
    assert.equal(await g.start('collect_resources',args,'complete-fishing'),ref);assert.equal((await g.recover('complete-fishing')).ref,ref);
    assert.equal(g.wire.use,before.use+2);assert.equal(g.wire.main,before.main+2);
  });
}
