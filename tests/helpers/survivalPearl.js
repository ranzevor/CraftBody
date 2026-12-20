import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} hidden */
export async function testPearl(g,hidden){
  const item='ender_pearl',target={intent:'pearl',x:8.5,y:17,z:12.5,distance:2,timeoutMs:5000};
  async function prepare(){
    await g.reset();
    await g.command('effect give '+g.player+' instant_health 1 4 true');
    await g.command('fill 3 16 4 13 16 15 stone');
    await g.command('fill 3 17 4 13 21 15 air');
    await g.afterTicks(8);
  }
  async function feet(){
    const raw=await g.command('data get entity '+g.player+' Pos');
    const list=raw.match(/\[([^\]]+)\]/);
    assert.ok(list,raw);return list[1].split(',').map(n=>Number.parseFloat(n));
  }
  /** @param {any} op */
  async function verify(op){
    const at=await feet();
    assert.equal(op.outcome,'achieved',JSON.stringify({op,at,stock:await g.stock(item)}));
    assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
    assert.match(op.data.message,/已消耗 1 颗末影珍珠/);
    const {x,y,z}=op.data.position;
    assert.ok(Math.hypot(x-target.x,y-target.y,z-target.z)<=target.distance);
    assert.ok(Math.hypot(x-at[0],z-at[2])<0.05,JSON.stringify({op,at}));
    assert.ok(at[1]<=y+0.05&&at[1]>=target.y-0.05,JSON.stringify(at));
  }
  if(hidden){
    await g.scenario('已消失的珍珠不能用后续独立位置校正认领落点',async()=>{
      await prepare();await g.set(36,item,2);
      const before={...g.wire},key='pearl-removed';
      await g.command('tick freeze');
      let ref='';
      try{
        ref=await g.start('navigate',target,key);
        await g.wait(async()=>g.wire.use>before.use&&
          (await g.command('execute if entity @e[type=ender_pearl]')).includes('Test passed'),3000);
        assert.match(await g.command('kill @e[type=ender_pearl]'),/Killed/);
      }finally{await g.command('tick unfreeze');}
      await g.afterTicks(4);
      await g.command('tp '+g.player+' 8.5 17 12.5 0 0');
      const op=await g.done(ref);
      assert.equal(op.outcome,'unknown',JSON.stringify(op));
      assert.equal(op.data.arrived,false);assert.equal(op.data.position,null);
      assert.equal(op.data.sentToServer,true);assert.equal(await g.stock(item),1);
      assert.equal(await g.start('navigate',target,key),ref);assert.equal(g.wire.use,before.use+1);
      await g.afterTicks(25);
    });
    await g.scenario('末影珍珠已到服但未收到扣料和落点，原请求不能再投一次',async()=>{
      await prepare();await g.set(36,item,2);
      const before={...g.wire},resume=g.holdAfter('use');
      try{
        const ref=await g.start('navigate',target,'pearl-held');
        await g.wait(()=>g.wire.use>before.use);
        await g.wait(async()=>await g.stock(item)===1);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const op=await g.done(ref);
        assert.equal(op.outcome,'unknown',JSON.stringify(op));assert.equal(op.data.arrived,false);
        assert.equal(op.data.sentToServer,true);assert.match(op.data.message,/消耗未确认/);
        assert.equal((await g.recover('pearl-held')).ref,ref);
        assert.equal(await g.start('navigate',target,'pearl-held'),ref);
        assert.equal(g.wire.use,before.use+1);assert.equal(g.wire.release,before.release);
      }finally{resume();}
    });
    return;
  }
  await g.scenario('珍珠来源、生命保留、距离和危险落点在使用前逐项复核',async()=>{
    await prepare();const before={...g.wire};
    const missing=await g.done(await g.start('navigate',target));
    assert.equal(missing.outcome,'unmet');assert.match(missing.data.message,/没有符合条件/);
    await g.set(36,item,2);
    for(const [fields,why] of /** @type {const} */([[{minHealth:16},/生命/],[{z:9},/2 至 50/],[{x:80},/2 至 50/],[{from:45},/没有符合条件/]])){
      const op=await g.done(await g.start('navigate',{...target,...fields}));
      assert.equal(op.outcome,'unmet');assert.match(op.data.message,why,JSON.stringify(op));
    }
    await g.command('setblock 8 16 12 air');await g.afterTicks(4);
    try{
      const op=await g.done(await g.start('navigate',target));
      assert.equal(op.outcome,'unmet');assert.equal(op.data.sentToServer,false);assert.match(op.data.message,/落点/);
    }finally{await g.command('setblock 8 16 12 stone');}
    assert.equal(g.wire.use,before.use);assert.equal(await g.stock(item),2);
  });
  await g.scenario('已有两颗珍珠，主手只消耗一个并确认实际脚位，重放保留原落点',async()=>{
    await prepare();await g.set(36,item,2);
    const before={...g.wire},args={...target,from:36,hand:'main'};
    const ref=await g.start('navigate',args,'pearl-main');
    const op=await g.done(ref);await verify(op);
    assert.equal(await g.stock(item),1);assert.equal(await g.slot(36,item),1);
    assert.equal((await g.recover('pearl-main')).ref,ref);
    assert.equal(await g.start('navigate',args,'pearl-main'),ref);
    assert.deepEqual((await g.done(ref)).data,op.data);
    assert.equal(g.wire.use,before.use+1);assert.equal(g.wire.main,before.main+1);
    assert.equal(g.wire.release,before.release);assert.equal(g.wire.place,before.place);
    const cooldown=await g.done(await g.start('navigate',{...args,x:11.5,z:8.5}));
    assert.equal(cooldown.outcome,'unmet');assert.match(cooldown.data.message,/冷却/);
    assert.equal(g.wire.use,before.use+1);assert.equal(await g.stock(item),1);
  });
  await g.scenario('使用指定副手的最后一颗珍珠，主手物品和朝向外的控制不变',async()=>{
    await prepare();await g.afterTicks(24);
    await g.set(36,'bread',2);await g.set(45,item,1);
    const before={...g.wire},ref=await g.start('navigate',{...target,from:45,hand:'off'});
    await verify(await g.done(ref));
    assert.equal(await g.stock(item),0);assert.equal(await g.slot(36,'bread'),2);
    assert.equal(g.wire.off,before.off+1);assert.equal(g.wire.main,before.main);
  });
  await g.scenario('从背包换入珍珠，消耗一颗后恢复手持并把余量放回原位',async()=>{
    await prepare();await g.afterTicks(24);
    await g.set(36,'bread',2);await g.set(9,item,3);
    const before={...g.wire};
    const ref=await g.start('navigate',{...target,hand:'main',from:9});
    const op=await g.done(ref);await verify(op);
    assert.equal(await g.slot(36,'bread'),2);assert.equal(await g.slot(9,item),2);
    assert.equal(g.wire.main,before.main+1);assert.equal(g.wire.use,before.use+1);
  });
  await g.scenario('指定很小的落点范围后仍回报实际偏差，位置超界不自动追加珍珠',async()=>{
    await prepare();await g.afterTicks(24);
    await g.set(36,item,2);const before={...g.wire};
    const args={...target,distance:0.1};
    const ref=await g.start('navigate',args,'pearl-precise'),op=await g.done(ref);
    assert.ok(op.data.position,JSON.stringify(op));
    const {x,y,z}=op.data.position;
    const arrived=Math.hypot(x-args.x,y-args.y,z-args.z)<=args.distance;
    assert.equal(op.outcome,arrived?'achieved':'partial');assert.equal(op.data.arrived,arrived);
    assert.equal((await g.recover('pearl-precise')).ref,ref);assert.equal(await g.start('navigate',args,'pearl-precise'),ref);
    assert.equal(await g.slot(36,item),1);assert.equal(g.wire.main,before.main+1);
  });
}
