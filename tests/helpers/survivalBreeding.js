import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} blocked */
export async function testBreeding(g,blocked){
  /** @param {string} species @param {boolean} [stationary] */
  async function pair(species,stationary=false){
    await g.reset();
    for(const [tag,x] of [['cb_left',7.55],['cb_right',9.45]]){
      await g.command('summon '+species+' '+x+' 17 10.5 {Tags:["'+tag+'"],Silent:1b,PersistenceRequired:1b'+
        (stationary?',NoAI:1b':'')+'}');
      await g.command('attribute @e[tag='+tag+',limit=1] minecraft:generic.movement_speed base set 0');
    }
    await g.afterTicks(8);
    const page=(await g.call('observe_world',{intent:'entities',shape:'sphere',radius:8,category:'mob',species})).data;
    assert.equal(page.entities.length,2,JSON.stringify(page));
    return {entityRef:page.entities[0].entityRef,mateRef:page.entities[1].entityRef};
  }
  /** @param {string} species */
  async function clear(species){
    await g.command('kill @e[type='+species+',x=8,y=17,z=10,distance=..5]');
    await g.afterTicks(22);
  }
  /** @param {Record<string,unknown>} input @param {string} [key] */
  const start=(input,key)=>g.start('interact_entity',{intent:'breed',timeoutMs:14000,...input},key);
  if(blocked){
    await g.scenario('第一只亲本已收到小麦，回包暂缓时中断，不投喂第二只且不把未知消耗填为零',async()=>{
      const targets=await pair('cow',true);
      await g.set(36,'wheat',3);const before=g.wire.interact,resume=g.holdAfter('interact');
      try{
        const ref=await start(targets,'uncertain-wheat');
        await g.wait(async()=>await g.stock('wheat')===2);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const op=await g.done(ref);
        assert.equal(op.outcome,'unknown',JSON.stringify(op));assert.equal(op.data.consumedCount,null);
        assert.equal(op.data.confirmedCount,0);assert.equal(op.data.sentToServer,true);
        assert.equal(await start(targets,'uncertain-wheat'),ref);assert.equal(g.wire.interact,before+1);
      }finally{resume();await clear('cow');}
    });
    return;
  }
  await g.scenario('投喂前检查两份小麦和亲本身份，第三只同种成体出现后不再使用原配对',async()=>{
    const targets=await pair('cow');
    try{
      await g.set(36,'wheat',1);const before={...g.wire};
      const short=await g.done(await start(targets));
      assert.equal(short.data.reason,'itemNotFound',JSON.stringify(short));assert.equal(short.data.consumedCount,0);
      await g.set(36,'wheat',3);
      await g.command('summon cow 11 17 10.5 {NoAI:1b,Silent:1b}');await g.afterTicks(4);
      const ambiguous=await g.done(await start(targets));
      assert.equal(ambiguous.data.reason,'ambiguous',JSON.stringify(ambiguous));
      assert.equal(await g.stock('wheat'),3);assert.equal(g.wire.interact,before.interact);
      assert.equal(g.wire.click,before.click);
    }finally{await clear('cow');}
  });
  for(const species of ['cow','sheep']){
    await g.scenario('两次实际投喂后核对同种幼体和小麦净减少，同键查询不再投喂 '+species,async()=>{
      const targets=await pair(species);
      try{
        const automatic=species==='sheep';
        const input=automatic?{nearest:species,radius:6,from:9,hand:'main'}:{...targets,currentHand:true,hand:'main'};
        if(automatic)await g.set(36,'bread',2);
        await g.set(automatic?9:36,'wheat',3);
        const before={...g.wire},key='young-'+species,ref=await start(input,key),op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify(op));
        assert.equal(op.data.sentToServer,true);assert.equal(op.data.changed,true);
        assert.equal(op.data.handStatus,automatic?'restored':'unchanged');
        assert.equal(op.data.confirmedCount,2);assert.equal(op.data.consumedCount,2);
        assert.equal(await g.stock('wheat'),1);
        assert.equal(await g.slot(automatic?9:36,'wheat'),1);
        if(automatic)assert.equal(await g.slot(36,'bread'),2);
        const selector='@e[type='+species+',x=8,y=17,z=10,distance=..5]';
        assert.match(await g.command('execute if entity '+selector),/count: 3/);
        const age=await g.command('data get entity '+selector.slice(0,-1)+',tag=!cb_left,tag=!cb_right,limit=1] Age');
        assert.match(age,/ -[0-9]+$/,age);
        assert.equal(await start(input,key),ref);assert.equal((await g.recover(key)).ref,ref);
        assert.equal(g.wire.interact,before.interact+2);assert.equal(await g.stock('wheat'),1);
      }finally{await clear(species);}
    });
  }
  await g.scenario('两只亲本都已接受投喂但没有幼体，中断后保留投入，不以求偶状态宣告完成',async()=>{
    const targets=await pair('sheep',true);
    try{
      await g.set(36,'wheat',2);
      const before=g.wire.interact,ref=await start(targets);
      await g.wait(async()=>await g.stock('wheat')===0);await g.afterTicks(8);
      await g.call('control_operations',{intent:'interrupt',operationRef:ref});
      const op=await g.done(ref);
      assert.equal(op.outcome,'unknown',JSON.stringify(op));
      assert.equal(op.data.changed,null);assert.equal(op.data.confirmedCount,2);assert.equal(op.data.consumedCount,2);
      assert.equal(g.wire.interact,before+2);
      assert.match(await g.command('execute if entity @e[type=sheep,x=8,y=17,z=10,distance=..5]'),/count: 2/);
    }finally{await clear('sheep');}
  });
}
