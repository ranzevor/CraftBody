import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testLauncherStartup(g){
  await g.scenario('弓已实际写出但未收到启动回包，中断须等本次停用回包，不能把旧空闲当成已收弓',async()=>{
    await g.reset();await g.set(36,'bow',1);await g.set(9,'arrow',3);
    assert.equal(await g.selected(),0);
    const {use,release,select}=g.wire,shots=g.melee?.shots.length;
    assert.ok(shots!==undefined);
    const resume=g.holdAfter('use'),key='blocked-draw-start';
    const args={intent:'charge',weapon:'bow',currentHand:true,timeoutMs:12000};
    let ref='';
    try{
      ref=await g.start('combat',args,key);
      await g.wait(()=>g.wire.use===use+1);
      await g.afterTicks(4);
      const changed=await g.call('control_operations',{intent:'interrupt',operationRef:ref});
      assert.equal(changed.data.changed,true,JSON.stringify(changed));
      await g.wait(()=>g.wire.select===select+1);
      await g.afterTicks(2);
      assert.equal(await g.selected(),1);
      const pending=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
      assert.equal(pending.outcome,undefined,JSON.stringify(pending));
    }finally{resume();}
    const op=await g.done(ref);
    assert.equal(op.outcome,'unknown',JSON.stringify(op));
    assert.equal(op.data.attackCount,0);assert.equal(op.data.started,null);
    assert.equal(op.data.sentToServer,true);
    assert.equal(await g.start('combat',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
    await g.afterTicks(4);
    assert.equal(g.wire.use,use+1);assert.equal(g.wire.select,select+1);
    assert.equal(g.wire.release,release);assert.equal(g.melee?.shots.length,shots);
    assert.equal(await g.stock('arrow'),3);assert.equal(await g.slot(36,'bow[damage=0]'),1);
  });
}

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} blocked */
export async function testLauncher(g,blocked){
  const trace=g.melee;
  assert.ok(trace&&trace.player!==null);
  const tag='cb_range',target='@e[tag='+tag+',limit=1]';
  async function clear(){
    await g.command('kill @e[tag='+tag+']');
    for(const item of ['arrow','trident','firework_rocket'])await g.command('kill @e[type=minecraft:'+item+']');
    await g.command('fill 8 17 11 8 19 11 air');
    // /kill 后的死亡动画期间，原实体仍有碰撞范围。等实际移除包到达再复用同一条弹道。
    await g.wait(()=>trace?.cows.size===0);await g.afterTicks(4);await g.reset();
  }
  /** @param {string} weapon */
  async function prepare(weapon){
    await clear();await g.set(36,weapon,1);
    if(weapon!=='trident')await g.set(9,'arrow',3);
  }
  async function summon(){
    await g.command('summon minecraft:cow 8.5 17 14.5 {Tags:["'+tag+'"],Silent:1b,NoAI:1b,PersistenceRequired:1b,'+
      'DeathLootTable:"minecraft:empty",Health:10f}');
    await g.afterTicks(5);
    const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:10,category:'mob',species:'cow'});
    assert.equal(trace?.cows.size,1);
    const cow=page.data.entities.find((/** @type {any} */ item)=>item.position.z===14.5);
    assert.ok(cow,JSON.stringify(page.data));
    return /** @type {string} */(cow.entityRef);
  }
  /** @param {string} intent @param {object} args @param {string} [key] */
  const start=(intent,args,key)=>g.start('combat',{intent,timeoutMs:12000,...args},key);
  /** @param {string} ref */
  async function done(ref){
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));return op.data;
  }
  const counts=()=>[g.wire.use,g.wire.release,g.wire.attack,trace?.shots.length??0];
  /** @param {number[]} before */
  const delta=before=>counts().map((n,i)=>n-before[i]);
  const loaded=async()=>await g.slot(36,'crossbow[charged_projectiles=[{id:"minecraft:arrow",count:1}]]');
  async function remaining(){
    const result=await g.command('data get entity '+target+' Health');
    const value=/([0-9.]+)f$/.exec(result);
    assert.ok(value,result);
    return Number(value[1]);
  }
  if(blocked){
    await g.scenario('弓实际释放后暂缓回包，服务器已扣箭和耐久，原请求查询不再出手',async()=>{
      await prepare('bow');const entityRef=await summon(),before=counts();
      const resume=g.holdAfter('release');
      const key='blocked-bow',args={entityRef,weapon:'bow',currentHand:true};
      try{
        const ref=await start('projectile',args,key);
        await g.wait(()=>g.wire.release>before[1]);
        await g.wait(async()=>await g.stock('arrow')===2);
        assert.equal(await g.slot(36,'bow[damage=1]'),1);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const op=await g.done(ref);
        assert.equal(op.outcome,'unknown',JSON.stringify(op));
        assert.deepEqual([op.data.attackCount,op.data.released,op.data.durabilityUsed,op.data.consumedCount,op.data.damage],
          [1,null,null,null,null]);
        assert.equal(await start('projectile',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        assert.equal(g.wire.release,before[1]+1);
      }finally{resume();await g.afterTicks(3);await g.command('kill @e[tag='+tag+']');}
      assert.deepEqual(delta(before),[1,1,0,1]);
    });
    return;
  }
  for(const primary of ['bow','crossbow']){
    await g.scenario('当前'+(primary==='bow'?'弓无箭':'弩为空')+'时只允许自动选用另一把已装弩',async()=>{
      await clear();await g.set(36,primary,1);
      await g.set(37,'crossbow[charged_projectiles=[{id:"minecraft:arrow",count:1}]]',1);
      const entityRef=await summon(),before=counts(),select=g.wire.select;
      for(const limits of [{from:36},{currentHand:true},{ammoSlot:9},...(primary==='bow'?[{weapon:'bow'}]:[])]){
        const op=await g.done(await start('projectile',{entityRef,...limits}));
        assert.equal(op.outcome,'unmet',JSON.stringify(op));
        assert.equal(op.data.attackCount,0);assert.equal(g.wire.select,select);
        assert.deepEqual(delta(before),[0,0,0,0]);
      }
      const data=await done(await start('projectile',{entityRef}));
      assert.deepEqual([data.weapon,data.started,data.hitCount,data.handStatus],['minecraft:crossbow',false,1,'restored']);
      assert.deepEqual(delta(before),[1,0,0,1]);assert.equal(await g.selected(),0);
      assert.equal(await g.slot(36,primary+'[damage=0]'),1);
      assert.equal(await g.slot(37,'crossbow[damage=1]'),1);assert.equal(await g.stock('arrow'),0);
    });
  }
  for(const held of [true,false]){
    await g.scenario(held?'弓箭齐备时优先使用主手预装弩':'期限不足以蓄弓时自动换用预装弩并归还原主手',async()=>{
      await clear();
      const crossbow=held?36:37,bow=held?37:36;
      await g.set(crossbow,'crossbow[charged_projectiles=[{id:"minecraft:arrow",count:1}]]',1);
      await g.set(bow,'bow',1);await g.set(9,'arrow',3);
      const before=counts(),select=g.wire.select,point={x:8.5,y:18,z:14.5};
      if(!held){
        const blocked=await g.done(await start('projectile',{...point,weapon:'bow',timeoutMs:1000}));
        assert.equal(blocked.outcome,'unmet',JSON.stringify(blocked));
        assert.equal(blocked.data.reason,'expired');assert.equal(g.wire.select,select);
        assert.deepEqual(delta(before),[0,0,0,0]);
      }
      const data=await done(await start('projectile',{...point,timeoutMs:held?12000:1000}));
      assert.deepEqual([data.weapon,data.started,data.released,data.handStatus],
        ['minecraft:crossbow',false,true,held?'unchanged':'restored']);
      assert.deepEqual(delta(before),[1,0,0,1]);assert.equal(g.wire.select-select,held?0:2);
      assert.equal(await g.selected(),0);assert.equal(await g.stock('arrow'),3);
      assert.equal(await g.slot(bow,'bow[damage=0]'),1);assert.equal(await g.slot(crossbow,'crossbow[damage=1]'),1);
    });
  }
  await g.scenario('每秒五刻时等服务端蓄满三叉戟，客户端先到十刻仍不出手',async()=>{
    await prepare('trident');const entityRef=await summon(),before=counts();
    async function time(){
      const result=await g.command('time query gametime'),match=/(\d+)\s*$/.exec(result);
      assert.ok(match,result);return Number(match[1]);
    }
    try{
      await g.command('tick rate 5');await g.afterTicks(2);
      const ref=await start('projectile',{entityRef,weapon:'trident',timeoutMs:20000});
      await g.wait(()=>g.wire.use>before[0]);const began=await time();
      await g.afterTicks(5);
      assert.equal(g.wire.release,before[1]);assert.equal(await g.slot(36,'trident'),1);
      await g.wait(()=>g.wire.release>before[1],18000);
      assert.ok(await time()-began>=10);
      const data=await done(ref);
      assert.deepEqual([data.charged,data.released,data.hitCount],[true,true,1]);
      assert.deepEqual(delta(before),[1,1,0,1]);assert.equal(await g.stock('trident'),0);
    }finally{await g.command('tick rate 20');}
  });
  await g.scenario('空弩实际装填一箭，已装弩再次请求不出手也不重复扣箭',async()=>{
    await prepare('crossbow');const before=counts();
    const args={weapon:'crossbow',currentHand:true,ammunition:'arrow',ammoSlot:9};
    const ref=await start('load',args,'load-once'),data=await done(ref);
    assert.deepEqual([data.started,data.charged,data.loaded,data.released,data.attackCount,data.consumedCount,data.durabilityUsed],
      [true,true,true,false,0,1,0]);
    assert.equal(await loaded(),1);assert.equal(await g.stock('arrow'),2);assert.equal(await g.slot(36,'crossbow[damage=0]'),1);
    assert.equal(await start('load',args,'load-once'),ref);assert.equal((await g.recover('load-once')).ref,ref);
    const already=await done(await start('load',{currentHand:true}));
    assert.deepEqual([already.loaded,already.sentToServer,already.consumedCount],[true,false,0]);
    assert.deepEqual(delta(before),[1,1,0,0]);
  });
  await g.scenario('装填与发射分开，向原实体发射预装弩箭，按弹体编号核对伤害来源',async()=>{
    await prepare('crossbow');await done(await start('load',{currentHand:true}));
    const entityRef=await summon(),before=counts(),hits=trace.impacts.length;
    const data=await done(await start('release',{entityRef,currentHand:true,goal:'hit'}));
    assert.deepEqual(delta(before),[1,0,0,1]);assert.equal(trace.shots.at(-1)?.type,4);
    assert.equal(trace.impacts.length,hits+1);assert.equal(trace.impacts.at(-1)?.direct,trace.shots.at(-1)?.id);
    assert.deepEqual([data.loaded,data.released,data.attackCount,data.hitCount,data.durabilityUsed],[false,true,1,1,1]);
    assert.equal(await loaded(),0);assert.equal(await g.slot(36,'crossbow[damage=1]'),1);assert.equal(await g.stock('arrow'),2);
    assert.ok(data.damage>0&&data.damage<=10,JSON.stringify(data));
  });
  for(const weapon of ['bow','crossbow','trident']){
    await g.scenario(weapon+' 对六格外的原目标发射，逐项核对弹体、命中、生命变化与消耗',async()=>{
      await prepare(weapon);const entityRef=await summon(),before=counts(),hits=trace.impacts.length;
      const args={entityRef,currentHand:true,weapon,fixedPosition:true};
      const key='launch-'+weapon,ref=await start('projectile',args,key),data=await done(ref);
      assert.equal(data.entityRef,entityRef);assert.equal(data.weapon,'minecraft:'+weapon);
      assert.deepEqual([data.released,data.attackCount,data.hitCount,data.consumedCount,data.hitPoint],[true,1,1,1,null]);
      assert.deepEqual(delta(before),[weapon==='crossbow'?2:1,1,0,1]);
      assert.equal(trace.shots.at(-1)?.type,weapon==='trident'?109:4);
      assert.equal(trace.impacts.length,hits+1);assert.equal(trace.impacts.at(-1)?.direct,trace.shots.at(-1)?.id);
      if(data.dead){
        assert.equal(data.defeated,true);assert.equal(data.damage,10);
        assert.equal(trace.deaths.at(-1),trace.impacts.at(-1)?.target);
      }else assert.equal(data.damage,10-await remaining());
      if(weapon==='trident'){
        assert.equal(await g.stock('trident'),0);assert.equal(data.durabilityUsed,null);
      }else{
        assert.equal(await g.stock('arrow'),2);assert.equal(await g.slot(36,weapon+'[damage=1]'),1);
        assert.equal(data.durabilityUsed,1);
      }
      assert.equal(await start('projectile',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
      assert.deepEqual(delta(before),[weapon==='crossbow'?2:1,1,0,1]);
    });
  }
  await g.scenario('从背包选弓蓄力，只有带原操作引用的出手才发箭，随后恢复主手',async()=>{
    await clear();await g.set(36,'apple',2);await g.set(10,'bow',1);await g.set(9,'arrow',3);
    const entityRef=await summon(),before=counts();
    const key='held-bow',args={weapon:'bow',from:10,ammoSlot:9,leaseMs:8000};
    const operationRef=await start('charge',args,key),held=await done(operationRef);
    assert.deepEqual([held.started,held.charged,held.released,held.attackCount,held.handStatus],[true,true,false,0,'changed']);
    assert.equal(await g.slot(36,'bow[damage=0]'),1);assert.equal(await g.stock('arrow'),3);
    assert.equal(await start('charge',args,key),operationRef);assert.deepEqual(delta(before),[1,0,0,0]);
    const ref=await start('release',{operationRef,entityRef,goal:'hit'},'held-release'),shot=await done(ref);
    assert.deepEqual([shot.released,shot.hitCount,shot.handStatus],[true,1,'restored']);
    assert.deepEqual(delta(before),[1,1,0,1]);assert.equal(await g.stock('arrow'),2);
    assert.equal(await g.slot(10,'bow[damage=1]'),1);assert.equal(await g.slot(36,'apple'),2);
    const stale=await g.done(await start('release',{operationRef,entityRef}));
    assert.equal(stale.data.reason,'staleCharge',JSON.stringify(stale));assert.deepEqual(delta(before),[1,1,0,1]);
  });
  await g.scenario('蓄力确认已读后保留出手资格，拾取泥土不取消，成功重放不再发射',async()=>{
    await prepare('bow');
    const entityRef=await summon(),before=counts(),select=g.wire.select;
    const operationRef=await start('charge',{weapon:'bow',currentHand:true,leaseMs:9000});
    assert.equal((await done(operationRef)).charged,true);
    const ack=await g.call('inspect_operations',{intent:'status',operationRef,acknowledgeTerminal:true});
    assert.equal(ack.data.acknowledged,true);
    await g.set(12,'dirt',1);
    assert.equal(g.wire.select,select);
    const key='release-after-ack',args={operationRef,entityRef,goal:'hit'};
    const ref=await start('release',args,key),data=await done(ref);
    assert.deepEqual([data.started,data.charged,data.released,data.hitCount],[false,true,true,1]);
    assert.equal(await start('release',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
    assert.deepEqual(delta(before),[1,1,0,1]);assert.equal(await g.stock('arrow'),2);
    assert.equal(await g.slot(12,'dirt'),1);assert.equal(await g.slot(36,'bow[damage=1]'),1);
  });
  await g.scenario('保留蓄力时副手换成优先特殊箭，收回原弓，旧引用不出手',async()=>{
    await prepare('bow');
    const before=counts(),select=g.wire.select;
    const operationRef=await start('charge',{weapon:'bow',currentHand:true,leaseMs:9000});
    await done(operationRef);await g.set(45,'spectral_arrow',2);
    await g.wait(()=>g.wire.select>select);await g.afterTicks(3);
    assert.equal(g.wire.select,select+1);assert.equal(await g.selected(),1);
    const op=await g.done(await start('release',{operationRef,x:8.5,y:18,z:14.5}));
    assert.equal(op.data.reason,'staleCharge',JSON.stringify(op));
    assert.equal(await g.slot(45,'spectral_arrow'),2);assert.equal(await g.stock('arrow'),3);
    assert.equal(await g.slot(36,'bow[damage=0]'),1);assert.deepEqual(delta(before),[1,0,0,0]);
  });
  for(const temporary of [false,true]){
    await g.scenario((temporary?'背包换装':'当前主手')+'蓄力后收到位置校正，只收回原弓并复核主手和原格',async()=>{
      await clear();await g.set(9,'arrow',3);
      if(temporary){await g.set(36,'apple',2);await g.set(10,'bow',1);}else await g.set(36,'bow',1);
      const before=counts(),select=g.wire.select;
      const operationRef=await start('charge',{weapon:'bow',leaseMs:9000,...(temporary?{from:10}:{currentHand:true})});
      await done(operationRef);assert.equal(await g.slot(36,'bow'),1);
      await g.command('tp '+g.player+' 9.5 17 8.5 0 0');
      await g.wait(()=>g.wire.select>=select+2);
      if(temporary)await g.sync(10,'bow',1);
      await g.afterTicks(3);
      assert.equal(await g.selected(),0);assert.equal(await g.slot(temporary?10:36,'bow[damage=0]'),1);
      if(temporary)assert.equal(await g.slot(36,'apple'),2);
      assert.equal(await g.stock('arrow'),3);assert.deepEqual(delta(before),[1,0,0,0]);
      assert.equal((await g.call('get_game_context',{intent:'player'})).data.player.position.x,9.5);
      const op=await g.done(await start('release',{operationRef,x:8.5,y:18,z:14.5}));
      assert.equal(op.data.reason,'staleCharge',JSON.stringify(op));assert.deepEqual(delta(before),[1,0,0,0]);
    });
  }
  for(const outside of [true,false]){
    await g.scenario('蓄力期间原实体'+(outside?'移出指定半径，收弓且不扣箭':'在范围内移动，重瞄后命中'),async()=>{
      await prepare('bow');const entityRef=await summon(),before=counts();
      const ref=await start('projectile',{weapon:'bow',entityRef,fixedPosition:true,radius:6});
      await g.wait(()=>g.wire.use>before[0]);await g.afterTicks(4);
      await g.command('tp '+target+' 8.5 17 '+(outside?'16.5':'12.5'));
      const op=await g.done(ref);
      if(outside){
        assert.equal(op.data.reason,'outOfReach',JSON.stringify(op));
        assert.equal(op.outcome,'partial',JSON.stringify(op));
        assert.equal(op.data.handStatus,'unchanged');assert.equal(await g.selected(),0);
        assert.equal(op.data.attackCount,0);assert.equal(await remaining(),10);
        assert.equal(await g.slot(36,'bow[damage=0]'),1);assert.equal(await g.stock('arrow'),3);
        assert.deepEqual(delta(before),[1,0,0,0]);
      }else{
        assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.hitCount,1);
        assert.equal(op.data.entityRef,entityRef);assert.equal(await g.stock('arrow'),2);
        assert.deepEqual(delta(before),[1,1,0,1]);
      }
    });
  }
  await g.scenario('全部伤害被吸收时按射手和弹体确认命中，不编造生命损失',async()=>{
    await prepare('bow');const entityRef=await summon(),before=counts();
    await g.command('effect give '+target+' minecraft:absorption 90 4 true');await g.afterTicks(3);
    const read=async()=>Number(/([0-9.]+)f$/.exec(await g.command('data get entity '+target+' AbsorptionAmount'))?.[1]);
    assert.equal(await read(),20);
    const data=await done(await start('projectile',{entityRef,weapon:'bow',goal:'hit'}));
    assert.equal(data.hitCount,1);assert.equal(data.damage,null);
    assert.ok((await read())<20);assert.equal(await remaining(),10);assert.deepEqual(delta(before),[1,1,0,1]);
  });
  await g.scenario('三叉戟仅剩一点耐久时不出手，剩两点可投出并按原实体确认',async()=>{
    await clear();const entityRef=await summon(),before=counts(),args={weapon:'trident',entityRef,currentHand:true};
    await g.set(36,'trident[damage=249]',1);
    const failed=await g.done(await start('projectile',args));
    assert.equal(failed.data.reason,'unsupportedItem',JSON.stringify(failed));assert.deepEqual(delta(before),[0,0,0,0]);
    await g.command('clear '+g.player+' trident');await g.sync(36,null,0);
    await g.set(36,'trident[damage=248]',1);
    const data=await done(await start('projectile',args));
    assert.deepEqual([data.hitCount,data.consumedCount,data.durabilityUsed],[1,1,null]);
    assert.equal(await g.stock('trident'),0);assert.deepEqual(delta(before),[1,1,0,1]);
  });
  for(const weapon of ['bow','trident']){
    await g.scenario(weapon+' 蓄满后定向取消，切槽并核对使用状态，不发射也不扣料',async()=>{
      await prepare(weapon);const before=counts(),select=g.wire.select;
      const operationRef=await start('charge',{weapon,currentHand:true,leaseMs:7000});
      const result=await done(operationRef);
      assert.equal(result.charged,true);assert.deepEqual(delta(before),[1,0,0,0]);
      const cancel={intent:'release_item',operationRef};
      const wrong=await g.call('control_operations',{...cancel,hand:'off'});assert.equal(wrong.data.changed,false);
      const right=await g.call('control_operations',{...cancel,hand:'main'});assert.equal(right.data.changed,true,JSON.stringify(right));
      await g.afterTicks(4);
      assert.deepEqual(delta(before),[1,0,0,0]);assert.equal(g.wire.select-select,2);
      assert.equal(await g.slot(36,weapon+'[damage=0]'),1);assert.equal(await g.selected(),0);
      if(weapon==='bow')assert.equal(await g.stock('arrow'),3);
      const repeated=await g.call('control_operations',cancel);assert.equal(repeated.data.changed,false);
    });
  }
  await g.scenario('蓄力租约到期自动收回，旧引用不能发射',async()=>{
    await prepare('bow');const before=counts(),select=g.wire.select;
    const operationRef=await start('charge',{weapon:'bow',currentHand:true,leaseMs:500});
    assert.equal((await done(operationRef)).charged,true);
    await g.wait(()=>g.wire.select>=select+2);await g.afterTicks(2);
    const op=await g.done(await start('release',{operationRef,x:8.5,y:18,z:14.5}));
    assert.equal(op.data.reason,'staleCharge',JSON.stringify(op));assert.equal(await g.stock('arrow'),3);
    assert.deepEqual(delta(before),[1,0,0,0]);assert.equal(await g.selected(),0);
  });
  await g.scenario('蓄力途中中断时只切槽，取消不变成射击',async()=>{
    await prepare('bow');const before=counts(),select=g.wire.select;
    const entityRef=await summon(),operationRef=await start('projectile',{weapon:'bow',entityRef});
    await g.wait(()=>g.wire.use>before[0]);await g.afterTicks(6);
    const stopped=await g.call('control_operations',{intent:'interrupt',operationRef});
    assert.equal(stopped.data.changed,true,JSON.stringify(stopped));
    const op=await g.done(operationRef);
    assert.notEqual(op.outcome,'achieved');assert.equal(op.data.attackCount,0);
    await g.afterTicks(4);assert.deepEqual(delta(before),[1,0,0,0]);assert.equal(g.wire.select,select+1);
    assert.equal(await remaining(),10);assert.equal(await g.stock('arrow'),3);
    assert.equal(await g.slot(36,'bow[damage=0]'),1);
  });
  await g.scenario('精确箭槽不能越过副手特殊弹药，缺箭和未装弩没有使用包',async()=>{
    await prepare('crossbow');const before=counts();
    const empty=await g.done(await start('release',{currentHand:true,x:8.5,y:18,z:14.5}));
    assert.equal(empty.outcome,'unmet',JSON.stringify(empty));
    await g.set(45,'spectral_arrow',2);
    const wrong=await g.done(await start('load',{currentHand:true,ammoSlot:9}));
    assert.equal(wrong.data.reason,'ammoMismatch',JSON.stringify(wrong));
    await g.command('clear '+g.player+' spectral_arrow');await g.sync(45,null,0);
    await g.command('clear '+g.player+' arrow');await g.sync(9,null,0);
    const missing=await g.done(await start('load',{currentHand:true}));
    assert.equal(missing.data.reason,'ammoMissing',JSON.stringify(missing));
    assert.deepEqual(delta(before),[0,0,0,0]);
  });
  await g.scenario('只向指定的普通方块表面发射，遮挡后的目标点不出手，发射不冒充命中',async()=>{
    await prepare('bow');const before=counts();
    try{
      await g.command('fill 8 17 11 8 19 11 stone');await g.visibleBlock(8,18,11,'stone');
      const request={weapon:'bow',x:8.5,y:18,z:14.5,fixedPosition:true};
      const blocked=await g.done(await start('projectile',request));
      assert.equal(blocked.data.reason,'unsafe',JSON.stringify(blocked));
      assert.deepEqual(delta(before),[0,0,0,0]);
      const fired=await done(await start('projectile',{...request,x:8,z:11,face:'north'}));
      assert.deepEqual([fired.released,fired.hitCount,fired.damage,fired.hitPoint],[true,0,null,null]);
      assert.deepEqual(delta(before),[1,1,0,1]);
    }finally{await clear();}
  });
}
