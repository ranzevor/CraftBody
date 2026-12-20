import assert from 'node:assert/strict';

/** @typedef {import('../../src/contracts/walking.js').WalkingTarget} Target */
/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testWalking(g){
  const origin={x:8.5,y:17,z:8.5};
  const east={...origin,x:12.5};
  /** @param {Target} target */
  const preview=async target=>(await g.call('observe_world',{intent:'route_preview',...target})).data;
  /** @param {Target} target @param {string} [id] */
  const start=(target,id)=>g.start('navigate',{intent:'reach',...target,timeoutMs:10000},id);
  async function position(){
    const response=await g.command('data get entity '+g.player+' Pos');
    const match=response.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
    assert.ok(match,response);
    return {x:Number(match[1]),y:Number(match[2]),z:Number(match[3])};
  }
  /** @param {Target} point @param {Target} target */
  function checkPosition(point,target){
    assert.ok(Math.abs(point.y-target.y)<=0.0001&&Math.hypot(point.x-target.x,point.z-target.z)<=(target.distance??0.2),
      JSON.stringify({point,target}));
  }
  async function prepare(){
    await g.reset();
    await g.wait(async()=>g.movement.x===origin.x&&g.movement.y===origin.y&&g.movement.z===origin.z);
    assert.deepEqual(await position(),origin);
  }
  /** @param {Target} target @param {string} [id] */
  async function reach(target,id){
    const before=g.movement.changes,ref=await start(target,id);
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved');
    assert.equal(op.data.arrived,true);
    assert.equal(op.data.sentToServer,true);
    assert.ok(g.movement.changes>before);
    checkPosition(op.data.position,target);
    // 运动帧和控制台读回分属两条连接。两端均须观察到本次报告的终点，再独立复核距离和稳定性。
    const end=op.data.position;
    /** @param {Target} point */
    const atEnd=point=>point.x===end.x&&point.y===end.y&&point.z===end.z;
    await g.wait(()=>atEnd(g.movement));
    checkPosition(g.movement,target);
    await g.wait(async()=>atEnd(await position()));
    const server=await position();
    assert.deepEqual(server,end);
    checkPosition(server,target);
    await g.sleep(250);
    assert.deepEqual(await position(),server);
    process.stdout.write('步行读回 '+JSON.stringify({server,changes:g.movement.changes-before})+'\n');
    return ref;
  }
  await g.scenario('预览不移动或交互，原地到达不补发移动',async()=>{
    await prepare();
    const before=g.movement.changes,wire={...g.wire},plan=await preview(east);
    assert.equal(plan.reason,null,JSON.stringify(plan));
    assert.ok(plan.route.length>0);checkPosition(plan.route.at(-1),east);
    assert.deepEqual((await preview(origin)).route,[]);
    assert.deepEqual(g.wire,wire);
    assert.deepEqual(await position(),origin);
    const op=await g.done(await start(origin));
    assert.equal(op.outcome,'achieved');
    assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,false);
    assert.equal(g.movement.changes,before);
    assert.deepEqual(await position(),origin);
  });
  await g.scenario('直线步行到达、恢复查询和重复请求',async()=>{
    await prepare();
    const id='walk-fixed',ref=await reach(east,id);
    const after=g.movement.changes,server=await position();
    assert.equal((await g.recover(id)).ref,ref);
    assert.equal(await start(east,id),ref);
    assert.equal((await g.done(ref)).outcome,'achieved');
    assert.deepEqual(await position(),server);
    assert.equal(g.movement.changes,after);
  });
  await g.scenario('绕过整格障碍且障碍保持原状',async()=>{
    await prepare();
    try{
      await g.command('setblock 8 17 10 stone');
      await g.visibleBlock(8,17,10,'stone');
      const target={...origin,z:12.5},plan=await preview(target);
      assert.ok(plan.route?.some((/** @type {Target} */ p)=>Math.abs(p.x-8.5)>0.75),JSON.stringify(plan));
      await reach(target);
      assert.match(await g.command('execute if block 8 17 10 stone'),/Test passed/);
    }finally{await g.command('setblock 8 17 10 air');}
  });
  await g.scenario('半砖上方船体只挡住抬升后的净空，预览和到达均拒绝移动',async()=>{
    await prepare();
    const target={x:9.5,y:17.5,z:8.5},boat='@e[type=minecraft:boat,tag=cb_headroom,limit=1]';
    try{
      await g.command('setblock 9 17 8 stone_slab[type=bottom]');
      await g.visibleBlock(9,17,8,'stone_slab');
      assert.deepEqual((await preview(target)).route?.at(-1),target);
      await g.command('summon minecraft:boat 9.5 19 8.5 {NoGravity:1b,Tags:["cb_headroom"]}');
      await g.afterTicks(6);
      assert.match(await g.command('data get entity '+boat+' Pos'),/\[9\.5d, 19\.0d, 8\.5d\]/);
      const moves=g.movement.changes;
      assert.equal((await preview(target)).route,null);
      const result=await g.done(await start(target));
      assert.equal(result.outcome,'unmet');assert.equal(result.data.sentToServer,false);
      assert.equal(g.movement.changes,moves);assert.deepEqual(await position(),origin);
      assert.match(await g.command('data get entity '+boat+' Pos'),/\[9\.5d, 19\.0d, 8\.5d\]/);
    }finally{
      await g.command('kill '+boat);
      await g.command('setblock 9 17 8 air');
    }
  });
  await g.scenario('迈上半砖并在半格高度站稳',async()=>{
    await prepare();
    try{
      await g.command('setblock 9 17 8 stone_slab[type=bottom]');
      await g.visibleBlock(9,17,8,'stone_slab');
      const target={x:9.5,y:17.5,z:8.5},plan=await preview(target);
      assert.deepEqual(plan.route?.at(-1),target,JSON.stringify(plan));
      await reach(target);
    }finally{await g.command('setblock 9 17 8 air');}
  });
  await g.scenario('半砖边缘下行前核对速度和松键惯性，正常速度可以落地',async()=>{
    await prepare();
    const attribute='attribute '+g.player+' minecraft:generic.movement_speed base ';
    /** @param {number} speed @param {number} marker */
    async function setSpeed(speed,marker){
      await g.command(attribute+'set '+speed);
      const observed=await g.command(attribute+'get');
      assert.equal(Number(observed.match(/([\d.]+)\s*$/)?.[1]),speed,observed);
      // 属性由实体跟踪器按服务器刻同步。同刻的物品命令可能先回包，等过完整一刻再校对背包。
      await g.afterTicks();
      await g.set(35,'stick',marker);
    }
    try{
      await g.command('setblock 7 17 8 stone_slab[type=bottom]');
      await g.command('setblock 9 16 8 magma_block');
      await g.command('tp '+g.player+' 8.25 17.5 8.5 0 0');
      await g.wait(()=>g.movement.x===8.25&&g.movement.y===17.5&&g.movement.z===8.5);
      const edge={x:8.25,y:17.5,z:8.5},target={...origin,distance:0.1};
      assert.deepEqual(await position(),edge);
      for(const [i,speed] of [1,0.25].entries()){
        await setSpeed(speed,i+1);
        const plan=await preview(target);
        assert.ok(plan.route?.length,JSON.stringify(plan));
        const before=g.movement.changes,op=await g.done(await start(target));
        assert.equal(op.outcome,'unmet');
        assert.equal(op.data.sentToServer,false);
        assert.equal(op.data.arrived,false);
        assert.match(op.data.message,/不可通行/);
        await g.sleep(200);
        assert.equal(g.movement.changes,before);
        assert.deepEqual(await position(),edge);
      }
      await setSpeed(0.1,3);
      g.movement.maxX=edge.x;
      await reach(target);
      assert.ok(g.movement.maxX+0.3<=9,String(g.movement.maxX));
      await g.command('tp '+g.player+' 8.25 17.5 8.5 0 0');
      await g.wait(()=>g.movement.x===edge.x&&g.movement.y===edge.y&&g.movement.z===edge.z);
      await g.set(35,'stick',4);
      g.movement.maxX=edge.x;
      await reach({...target,x:8.65});
      assert.ok(g.movement.maxX+0.3<=9,String(g.movement.maxX));
      assert.match(await g.command('execute if block 9 16 8 magma_block'),/Test passed/);
    }finally{
      await g.command(attribute+'set 0.1');
      await g.command('setblock 9 16 8 stone');
      await g.command('setblock 7 17 8 air');
    }
  });
  await g.scenario('贴墙目标在允许半径内落脚，半径过小时不穿墙',async()=>{
    await prepare();
    try{
      await g.command('fill 10 17 7 10 18 9 stone');
      await g.visibleBlock(10,17,8,'stone');
      await g.visibleBlock(10,18,8,'stone');
      const target={...origin,x:9.9,distance:0.35},plan=await preview(target);
      assert.ok(plan.route?.length,JSON.stringify(plan));
      const last=plan.route.at(-1);
      assert.ok(last.x<9.7,JSON.stringify(plan));checkPosition(last,target);
      await reach(target);
      const before=await position();
      assert.ok(before.x<=9.7);
      const close={...target,distance:0.1};
      assert.equal((await preview(close)).route,null);
      const rejected=await g.done(await start(close));
      assert.equal(rejected.outcome,'unmet');assert.equal(rejected.data.sentToServer,false);
      assert.deepEqual(await position(),before);
    }finally{await g.command('fill 10 17 7 10 18 9 air');}
  });
  const gate='oak_fence_gate[facing=east,open=true]';
  async function pool(){
    await prepare();
    await g.command('fill 9 17 7 16 17 9 stone');
    await g.command('setblock 9 17 8 '+gate);
    await g.command('fill 10 17 8 15 17 8 water');
    await g.afterTicks(8);
    assert.match(await g.command('execute if block 9 17 8 oak_fence_gate[open=true]'),/Test passed/);
    assert.match(await g.command('execute if block 10 17 8 water[level=0]'),/Test passed/);
    assert.match(await g.command('execute if block 8 17 8 air'),/Test passed/);
  }
  async function drain(){
    await g.command('fill 10 17 8 15 17 8 air');
    await g.command('fill 9 17 7 16 17 9 air');
  }
  async function breathing(){
    const air=await g.command('data get entity '+g.player+' Air');
    assert.match(air,/\b300s\b/);
    assert.match(await g.command('execute at '+g.player+' if block ~ ~ ~ water[level=0] if block ~ ~1 ~ air'),/Test passed/);
  }
  const into={...east,x:11.5,mode:/** @type {const} */('water')};
  const channel={...east,x:14.5,mode:/** @type {const} */('water_only')};
  await g.scenario('干地拒绝全程水路，静水终点允许经干地入水，水中行走后从原出口回到岸上',async()=>{
    try{
      await pool();
      const before=g.movement.changes,wire={...g.wire};
      assert.equal((await preview(east)).route,null);
      assert.equal((await preview(channel)).route,null);
      const plan=await preview(into);
      assert.equal(plan.mode,'water');assert.ok(plan.route?.length,JSON.stringify(plan));
      assert.deepEqual(g.wire,wire);
      const refused=await g.done(await start(channel));
      assert.equal(refused.outcome,'unmet');assert.equal(refused.data.sentToServer,false);
      assert.equal(g.movement.changes,before);assert.deepEqual(await position(),origin);
      const id='water-entry',entry=await reach(into,id);
      await breathing();
      const after=g.movement.changes;
      assert.equal((await g.recover(id)).ref,entry);assert.equal(await start(into,id),entry);
      assert.equal(g.movement.changes,after);
      const stay=await preview(channel);
      assert.equal(stay.mode,'water_only');assert.ok(stay.route?.length,JSON.stringify(stay));
      for(const point of stay.route)assert.ok(point.x>=10.3&&point.x<=15.7&&point.z>=8.3&&point.z<=8.7);
      await reach(channel);await breathing();
      assert.equal((await preview({...origin,mode:'water_only'})).route,null);
      await reach({...origin,mode:'wade'});
      assert.match(await g.command('execute at '+g.player+' if block ~ ~ ~ air'),/Test passed/);
    }finally{await drain();}
  });
  await g.scenario('进入岸边目标半径后仍有部分脚底沾水，向干地微调后再次请求不补发移动',async()=>{
    try{
      await pool();
      await g.command('tp '+g.player+' 9.72 17 8.5 0 0');
      await g.wait(()=>g.movement.x===9.72);
      await g.afterTicks(5);
      const shore={...origin,x:9.66,mode:/** @type {const} */('wade'),distance:0.1};
      const initial=await position();checkPosition(initial,shore);
      assert.ok(initial.x>9.7);
      const path=await preview(shore);
      assert.ok(path.route?.length,JSON.stringify(path));
      await reach(shore);
      const end=await position(),changes=g.movement.changes;
      assert.ok(end.x<=9.7,JSON.stringify(end));
      assert.deepEqual((await preview(shore)).route,[]);
      const again=await g.done(await start(shore));
      assert.equal(again.outcome,'achieved');assert.equal(again.data.sentToServer,false);
      assert.equal(g.movement.changes,changes);assert.deepEqual(await position(),end);
    }finally{await drain();}
  });
  await g.scenario('全程浅水途中换成可步行的干地，停止在水中，不改走陆路',async()=>{
    try{
      await pool();await reach(into);
      const ref=await start(channel);
      await g.wait(()=>g.movement.x>11.8);
      await g.command('setblock 13 17 8 '+gate);
      const state=await g.done(ref);
      assert.equal(state.outcome,'partial',JSON.stringify(state));assert.equal(state.data.sentToServer,true);
      assert.equal(state.data.arrived,false);
      await g.afterTicks(20);
      const end=await position();
      assert.ok(end.x>11.8&&end.x<13,JSON.stringify(end));
      await breathing();
      await g.afterTicks(5);
      assert.deepEqual(await position(),end);
      assert.match(await g.command('execute if block 13 17 8 oak_fence_gate[open=true]'),/Test passed/);
      assert.equal((await preview(channel)).route,null);
      assert.ok((await preview({...channel,mode:'water'})).route?.length);
    }finally{await drain();}
  });
  await g.scenario('超出本次可规划范围时不移动',async()=>{
    await prepare();
    const far={...origin,x:100.5},before=g.movement.changes,plan=await preview(far);
    const outside=await preview({...origin,x:150.5});
    assert.equal(outside.route,null);assert.equal(outside.reason,'out_of_bounds');
    assert.equal(plan.route,null);assert.equal(plan.reason,'budget_exhausted');
    const op=await g.done(await start(far));
    assert.equal(op.outcome,'unmet');assert.equal(op.data.arrived,false);
    assert.equal(op.data.sentToServer,false);assert.equal(g.movement.changes,before);
    assert.deepEqual(await position(),origin);
  });
  await g.scenario('停止移动同时中断步行并撤销排队目标',async()=>{
    await prepare();
    const first=await start({x:3.5,y:17,z:3.5}),next=await start(east);
    await g.wait(async()=>g.movement.x<8.3);
    const stopped=await g.call('control_operations',{intent:'stop_motion'});
    assert.equal(stopped.data.cancelledQueuedCount,1);
    assert.equal(stopped.data.interruptedOperation.ref,first);
    const op=await g.done(first);
    assert.equal(op.outcome,'partial');assert.equal(op.data.arrived,false);
    assert.equal(op.data.sentToServer,true);
    assert.equal((await g.done(next)).state,'cancelled');
    await g.sleep(650);
    const server=await position();
    assert.ok(server.x<8.5&&server.x>4,JSON.stringify(server));
    await g.sleep(300);
    assert.deepEqual(await position(),server);
  });
}
