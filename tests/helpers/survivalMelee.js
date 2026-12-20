import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} blocked */
export async function testMelee(g,blocked){
  const trace=g.melee;
  assert.ok(trace&&trace.player!==null);
  const tag='cb_melee',target='@e[tag='+tag+',limit=1]',side='cb_near_melee';
  /** @param {string} [who] */
  async function health(who=target){
    const response=await g.command('data get entity '+who+' Health');
    const value=/([0-9.]+)f$/.exec(response);
    assert.ok(value,response);
    return Number(value[1]);
  }
  async function clear(){
    await g.command('kill @e[tag='+tag+']');
    await g.command('kill @e[tag='+side+']');
    await g.command('setblock 8 18 9 air');
    await g.command('setblock 8 17 9 air');
    await g.afterTicks(22);
    await g.reset();
  }
  /** @param {number} [z] @param {string} [species] @param {string} [options] */
  async function spawn(z=10.5,species='cow',options=''){
    await g.command('summon minecraft:'+species+' 8.5 17 '+z+' {NoAI:1b,Silent:1b,PersistenceRequired:1b,'+
      'Tags:["'+tag+'"],DeathLootTable:"minecraft:empty"'+options+'}');
    await g.command('attribute '+target+' minecraft:generic.knockback_resistance base set 1');
    await g.afterTicks(5);
    const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:10,category:'mob',species});
    const rows=page.data.entities.filter((/** @type {any} */ e)=>e.species==='minecraft:'+species);
    assert.equal(rows.length,1,JSON.stringify(page.data));
    return /** @type {string} */(rows[0].entityRef);
  }
  /** @param {Record<string,unknown>} args @param {string} [key] */
  const start=(args,key)=>g.start('combat',{intent:'attack',timeoutMs:10000,...args},key);
  /** @param {string} ref @param {number} before @param {number} expected */
  async function confirmed(ref,before,expected){
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.deepEqual([op.data.sentToServer,op.data.attackCount,op.data.hitCount],[true,expected,expected]);
    assert.equal(g.wire.attack,before+expected);
    assert.ok(trace);
    const ids=trace.targets.slice(before);
    assert.equal(new Set(ids).size,1);assert.deepEqual(trace.hits.slice(-expected),ids);
    return op.data;
  }
  // 净生命损失没有新读数时保留未知终态，连同其他未知效果核对服务退出。
  {
    const exact=blocked;
    await g.scenario('完全吸收近战伤害时'+(exact?'不虚报生命损失或自动补击':'按本人命中确认一次'),async()=>{
      await clear();const entityRef=await spawn(),before=g.wire.attack;
      await g.command('effect give '+target+' minecraft:absorption 90 4 true');await g.afterTicks(3);
      const read=async()=>Number(/([0-9.]+)f$/.exec(await g.command('data get entity '+target+' AbsorptionAmount'))?.[1]);
      assert.equal(await read(),20);
      const args={entityRef,weapon:'empty_hand',...(exact?{intent:'fight',targetDamage:1}:{})};
      const key='absorbed-once',ref=await start(args,key);
      const op=await g.done(ref);
      assert.equal(op.outcome,exact?'unknown':'achieved',JSON.stringify(op));
      assert.deepEqual([op.data.attackCount,op.data.hitCount,op.data.damage],[1,1,null]);
      assert.equal(await health(),10);assert.equal(await read(),19);
      assert.equal(await start(args,key),ref);assert.equal((await g.recover(key)).ref,ref);
      assert.equal(g.wire.attack,before+1);
    });
  }
  if(blocked){
    await g.scenario('近战写出后暂缓回包，原目标实际受伤，查询原操作不重发且不填零损耗',async()=>{
      await clear();const entityRef=await spawn();
      await g.set(36,'iron_sword',1);
      const before=g.wire.attack,args={intent:'fight',entityRef,currentHand:true},key='blocked-attack';
      const resume=g.holdAfter('attack');
      try{
        const ref=await start(args,key);
        await g.wait(()=>g.wire.attack>before);
        await g.wait(async()=>await health()===4);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const result=await g.done(ref);
        assert.equal(result.outcome,'unknown',JSON.stringify(result));
        const data=result.data;
        assert.deepEqual([data.sentToServer,data.attackCount,data.hitCount,data.damage,data.dead,data.defeated,data.durabilityUsed],
          [true,1,0,null,null,null,null]);
        assert.equal(await start(args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        assert.equal(await g.slot(36,'iron_sword[damage=1]'),1);assert.equal(g.wire.attack,before+1);
      }finally{
        resume();await g.command('kill '+target);
        await g.wait(async()=>(await g.call('observe_world',{intent:'entity',entityRef})).data.status==='expired');
      }
    });
    return;
  }
  await g.scenario('空手只攻击一次，原目标生命 10→9，重复请求和恢复查询不再出手',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn(),key='punch-once';
    const args={entityRef,weapon:'empty_hand',fixedPosition:true};
    assert.equal(await health(),10);
    const ref=await start(args,key),data=await confirmed(ref,before,1);
    assert.deepEqual([data.entityRef,data.weapon,data.damage,data.dead,data.defeated,data.durabilityUsed,data.approach],
      [entityRef,'empty_hand',1,false,false,0,null]);
    assert.equal(await health(),9);assert.equal(await start(args,key),ref);
    assert.equal((await g.recover(key)).ref,ref);assert.equal(g.wire.attack,before+1);
  });
  await g.scenario('指定背包内旧铁剑，命中后原槽磨损一格并恢复主手',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    await g.set(36,'bread',2);await g.set(9,'iron_sword[damage=5]',1);
    const data=await confirmed(await start({nearest:'cow',radius:4,weapon:'iron_sword',from:9}),before,1);
    assert.deepEqual([data.entityRef,data.weapon,data.damage,data.handStatus,data.durabilityUsed],
      [entityRef,'minecraft:iron_sword',6,'restored',1]);
    assert.equal(await health(),4);assert.equal(await g.slot(9,'iron_sword[damage=6]'),1);
    assert.equal(await g.slot(36,'bread'),2);assert.equal(await g.selected(),0);
  });
  await g.scenario('成年尸壳按实际护甲后生命变化确认一击，远处展示实体不挡剑击',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn(10.5,'husk');
    await g.command('summon minecraft:text_display 14.5 19 15.5 {Tags:["'+side+'"]}');
    await g.set(36,'iron_sword',1);await g.afterTicks(4);
    const old=await health();
    const data=await confirmed(await start({entityRef,weapon:'iron_sword',currentHand:true}),before,1);
    const loss=old-await health();
    assert.ok(loss>0&&loss<6,'护甲后的生命减少量 '+loss);
    assert.ok(Math.abs(data.damage-loss)<0.0001);assert.equal(data.dead,false);
    assert.equal(await g.slot(36,'iron_sword[damage=1]'),1);
  });
  await g.scenario('铁斧一击损耗两格，精确主手不换武器',async()=>{
    await clear();await g.set(36,'iron_axe',1);
    const before=g.wire.attack,entityRef=await spawn();
    const data=await confirmed(await start({entityRef,hand:'main',currentHand:true}),before,1);
    assert.deepEqual([data.weapon,data.durabilityUsed,data.handStatus,data.damage],['minecraft:iron_axe',2,'unchanged',9]);
    assert.equal(await g.slot(36,'iron_axe[damage=2]'),1);assert.equal(await health(),1);
  });
  await g.scenario('原目标在射程外时固定脚位不攻击，允许自动接近则走近再出手',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn(14.5);
    const fixed=await g.done(await start({entityRef,fixedPosition:true}));
    assert.equal(fixed.data.reason,'outOfReach',JSON.stringify(fixed));
    assert.equal(g.wire.attack,before);assert.equal(await health(),10);
    const data=await confirmed(await start({entityRef}),before,1);
    assert.equal(data.approach?.arrived,true);assert.equal(data.entityRef,entityRef);assert.equal(await health(),9);
  });
  await g.scenario('限定两击只对原生物出手，逐击确认冷却、净生命损失和武器归还',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    await g.set(36,'apple',1);await g.set(10,'wooden_sword',1);
    const data=await confirmed(await start({intent:'fight',entityRef,count:2,weapon:'wooden_sword'}),before,2);
    assert.deepEqual([data.damage,data.dead,data.durabilityUsed,data.handStatus],[8,false,2,'restored']);
    assert.equal(await health(),2);assert.equal(await g.slot(10,'wooden_sword[damage=2]'),1);
    assert.equal(await g.slot(36,'apple'),1);
  });
  await g.scenario('按目标生命损失停止，原目标仍存活且没有第三击',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    const data=await confirmed(await start({intent:'fight',entityRef,targetDamage:2}),before,2);
    assert.deepEqual([data.damage,data.dead,data.defeated],[2,false,false]);
    assert.equal(await health(),8);await g.afterTicks(14);assert.equal(g.wire.attack,before+2);
  });
  await g.scenario('持续战斗以原目标死亡结束，按实际剩余生命计算末击，未换到其他生物',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    await g.set(36,'iron_sword',1);
    const data=await confirmed(await start({intent:'fight',nearest:'cow',radius:4}),before,2);
    assert.deepEqual([data.entityRef,data.damage,data.dead,data.defeated,data.durabilityUsed],[entityRef,10,true,true,2]);
    assert.equal(trace.deaths.at(-1),trace.targets.at(-1));assert.equal(await g.slot(36,'iron_sword[damage=2]'),1);
    await g.wait(async()=>(await g.call('observe_world',{intent:'entity',entityRef})).data.status==='expired');
  });
  await g.scenario('仅剩一点耐久的铁斧损坏后保留首击，不取用第二把武器',async()=>{
    await clear();await g.set(36,'iron_axe[damage=249]',1);await g.set(9,'iron_axe',1);
    const before=g.wire.attack,entityRef=await spawn();
    const op=await g.done(await start({intent:'fight',entityRef,from:36,count:2}));
    assert.equal(op.outcome,'partial',JSON.stringify(op));
    assert.deepEqual([op.data.reason,op.data.hitCount,op.data.durabilityUsed,op.data.damage],['broken',1,1,9]);
    assert.equal(g.wire.attack,before+1);assert.equal(await health(),1);
    assert.equal(await g.stock('iron_axe'),1);assert.equal(await g.slot(9,'iron_axe[damage=0]'),1);
  });
  await g.scenario('剑可能横扫其他生物时不出手，斧只命中指定实体',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    await g.set(36,'iron_sword',1);await g.set(37,'iron_axe',1);
    await g.command('summon pig 9.55 17 10.5 {NoAI:1b,Silent:1b,Tags:["'+side+'"]}');
    await g.afterTicks(5);
    const op=await g.done(await start({entityRef,currentHand:true}));
    assert.equal(op.data.reason,'sweep',JSON.stringify(op));
    assert.equal(g.wire.attack,before);assert.equal(await health(),10);
    const data=await confirmed(await start({entityRef,weapon:'iron_axe'}),before,1);
    assert.equal(data.damage,9);assert.equal(await health('@e[tag='+side+',limit=1]'),10);
    assert.equal(await g.selected(),0);
  });
  await g.scenario('已失效的目标引用不能命中原地替代者，遮挡和过短期限均不发攻击',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    await clear();const replacement=await spawn();
    assert.notEqual(replacement,entityRef);
    const old=await g.done(await start({entityRef}));
    assert.equal(old.data.reason,'changed',JSON.stringify(old));
    const short=await g.done(await start({entityRef:replacement,timeoutMs:420}));
    assert.equal(short.data.reason,'cooldown',JSON.stringify(short));
    try{
      await g.command('fill 8 17 9 8 18 9 minecraft:stone');
      await g.visibleBlock(8,18,9,'stone');
      const covered=await g.done(await start({entityRef:replacement,fixedPosition:true}));
      assert.equal(covered.outcome,'unmet',JSON.stringify(covered));
      assert.equal(covered.data.sentToServer,false);
      assert.equal(await health(),10);assert.equal(g.wire.attack,before);
    }finally{await clear();}
  });
  await g.scenario('明确来源的武器缺失时不改用其他槽的同类，附魔武器不按普通剑出手',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    await g.set(9,'iron_sword',1);
    const missing=await g.done(await start({weapon:'iron_sword',from:10,entityRef}));
    assert.equal(missing.data.reason,'itemNotFound',JSON.stringify(missing));
    await g.set(36,'iron_sword[enchantments={levels:{"minecraft:sharpness":1}}]',1);
    const unsupported=await g.done(await start({weapon:'iron_sword',currentHand:true,entityRef}));
    assert.equal(unsupported.data.reason,'unsupportedItem',JSON.stringify(unsupported));
    assert.equal(g.wire.attack,before);assert.equal(await health(),10);
  });
  await g.scenario('两击之间由其他来源致死，保留本人首击与原目标死亡，不认领击败',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    const ref=await start({intent:'fight',entityRef,count:2});
    await g.wait(async()=>g.wire.attack>before&&await health()===9);
    await g.afterTicks(3);await g.command('kill '+target);
    const op=await g.done(ref);
    assert.equal(op.outcome,'partial',JSON.stringify(op));
    assert.deepEqual([op.data.attackCount,op.data.hitCount,op.data.damage,op.data.dead,op.data.defeated],
      [1,1,1,true,false],JSON.stringify(op));
    assert.equal(g.wire.attack,before+1);
  });
  await g.scenario('首击后原目标离开追击半径，不攻击留在原地的同种生物',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    const ref=await start({intent:'fight',nearest:'cow',radius:4});
    await g.wait(async()=>g.wire.attack>before&&await health()===9);
    await g.afterTicks(2);
    await g.command('tp '+target+' 8.5 17 14.5');
    await g.command('summon cow 8.5 17 10.5 {NoAI:1b,Silent:1b,Tags:["'+side+'"]}');
    const op=await g.done(ref);
    assert.equal(op.outcome,'partial',JSON.stringify(op));
    assert.deepEqual([op.data.entityRef,op.data.reason,op.data.attackCount,op.data.hitCount],[entityRef,'outside',1,1]);
    assert.equal(await health('@e[tag='+side+',limit=1]'),10);assert.equal(g.wire.attack,before+1);
  });
  await g.scenario('停止持续战斗后保留已确认命中，角色不再追击',async()=>{
    await clear();const before=g.wire.attack,entityRef=await spawn();
    const ref=await start({intent:'fight',entityRef});
    await g.wait(async()=>g.wire.attack>before&&await health()===9);
    await g.afterTicks(3);
    const stopped=await g.call('control_operations',{intent:'stop_behavior',operationRef:ref});
    assert.equal(stopped.kind,'accepted',JSON.stringify(stopped));
    const op=await g.done(ref);
    assert.equal(op.state,'interrupted',JSON.stringify(op));
    assert.deepEqual([op.outcome,op.data.attackCount,op.data.hitCount,op.data.damage],['partial',1,1,1]);
    await g.afterTicks(16);assert.equal(g.wire.attack,before+1);assert.equal(await health(),9);
    await clear();
  });
}
