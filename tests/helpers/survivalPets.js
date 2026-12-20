import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} blocked */
export async function testPets(g,blocked){
  const tag='cb_pet',selector='@e[tag='+tag+',limit=1]';
  const owned=(await g.command('data get entity '+g.player+' UUID')).match(/\[I;[^\]]+\]/)?.[0];
  assert.ok(owned);
  const other='[I;1,2,3,4]';
  /** @param {string} species @param {string} [owner] @param {boolean} [sitting] */
  async function place(species,owner,sitting=false){
    const extra=owner?',Owner:'+owner+',Sitting:'+(sitting?1:0)+'b':',NoAI:1b,NoGravity:1b';
    // 宠物执行坐下目标后才会广播姿态位，保留原版行为，仅限制布景动物走动。
    await g.command('summon '+species+' 8.5 17 10.5 {Silent:1b,PersistenceRequired:1b,Tags:["'+tag+'"]'+extra+'}');
    await g.command('attribute '+selector+' minecraft:generic.movement_speed base set 0');
    if(owner&&species==='parrot')await g.command('attribute '+selector+' minecraft:generic.flying_speed base set 0');
    await g.afterTicks(6);
    const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:8,category:'mob',species});
    const row=page.data.entities.find((/** @type {any} */ entry)=>entry.species==='minecraft:'+species);
    assert.ok(row,JSON.stringify(page.data));return row.entityRef;
  }
  async function release(){
    g.rest.expectedHand=0;
    await g.command('kill '+selector);
    await g.afterTicks(22);
  }
  /** @param {string} field */
  const property=field=>g.command('data get entity '+selector+' '+field);
  /** @param {string} ref */
  async function success(ref){
    const op=await g.done(ref);assert.equal(op.outcome,'achieved',JSON.stringify(op));return op.data;
  }
  const action='interact_entity';
  if(blocked){
    await g.scenario('宠物已坐下但角色回包暂缓，中断后保持姿态未知，同键不触发第二次切换',async()=>{
      await g.reset();const entityRef=await place('wolf',owned);
      const args={intent:'interact',operation:'sit',entityRef,currentHand:true,timeoutMs:6000};
      const before=g.wire.interact,resume=g.holdAfter('interact');
      try{
        const ref=await g.start(action,args,'hidden-pose');
        await g.wait(async()=>g.wire.interact>before);
        await g.wait(async()=>/1b$/.test(await property('Sitting')));
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const op=await g.done(ref);
        assert.equal(op.outcome,'unknown',JSON.stringify(op));assert.equal(op.data.changed,null);
        assert.equal(op.data.sentToServer,true);assert.equal(await g.start(action,args,'hidden-pose'),ref);
        assert.equal(g.wire.interact,before+1);
      }finally{resume();await release();}
    });
    return;
  }
  await g.scenario('指定本人已驯服的狼，临时切到空手，坐下并切回；目标已满足和同键重放不改变姿态',async()=>{
    await g.reset();await g.set(36,'bread',2);await g.set(45,'stone',1);
    const entityRef=await place('wolf',owned);
    try{
      const before={...g.wire},args={intent:'interact',operation:'sit',entityRef,hand:'main',timeoutMs:6000};
      const held=await g.done(await g.start(action,{...args,currentHand:true}));
      assert.equal(held.data.reason,'emptyHandRequired',JSON.stringify(held));
      assert.equal(g.wire.interact,before.interact);
      const ref=await g.start(action,args,'sit-wolf'),data=await success(ref);
      assert.deepEqual([data.sentToServer,data.changed,data.handStatus,data.consumedCount],[true,true,'restored',0]);
      assert.equal(await g.selected(),0);assert.equal(await g.slot(36,'bread'),2);assert.match(await property('Sitting'),/1b$/);
      assert.equal(await g.start(action,args,'sit-wolf'),ref);assert.equal((await g.recover('sit-wolf')).ref,ref);
      const same=await success(await g.start(action,args));
      assert.deepEqual([same.sentToServer,same.changed,same.confirmedCount],[false,false,0]);
      assert.equal(g.wire.interact,before.interact+1);
      await success(await g.start(action,{...args,operation:'stand'}));
      assert.match(await property('Sitting'),/0b$/);assert.equal(g.wire.interact,before.interact+2);
    }finally{await release();}
  });
  await g.scenario('不操作其他角色的猫，也不向已有主人的狼重复投喂骨头',async()=>{
    await g.reset();await g.set(36,'bone',2);
    const before={...g.wire};
    const cat=await place('cat',other);
    try{
      const result=await g.done(await g.start(action,{intent:'interact',entityRef:cat,operation:'sit',timeoutMs:5000}));
      assert.equal(result.data.reason,'notOwner',JSON.stringify(result));
    }finally{await release();}
    const wolf=await place('wolf',owned);
    try{
      const tamed=await g.done(await g.start(action,{intent:'tame',entityRef:wolf,timeoutMs:5000}));
      assert.equal(tamed.data.reason,'tamed',JSON.stringify(tamed));assert.equal(await g.slot(36,'bone'),2);
      assert.equal(g.wire.interact,before.interact);assert.equal(g.wire.click,before.click);
    }finally{await release();}
  });
  for(const [species,item,hand] of [['wolf','bone','main'],['parrot','wheat_seeds','off']]){
    await g.scenario('单次尝试驯服 '+species+'，实际归属与原槽消耗分别核对，未成功不继续消耗',async()=>{
      await g.reset();const slot=hand==='main'?36:45;
      await g.set(slot,item,2);g.rest.expectedHand=hand==='main'?0:1;
      const entityRef=await place(species);
      try{
        const before={...g.wire},args={intent:'tame',entityRef,hand,currentHand:true,timeoutMs:6500},key='tame-'+species;
        const ref=await g.start(action,args,key),op=await g.done(ref);
        const hasOwner=(await property('Owner')).includes(owned);
        assert.equal(op.outcome,hasOwner?'achieved':'partial',JSON.stringify(op));
        assert.equal(op.data.reason,hasOwner?null:'untamed');assert.equal(op.data.item,'minecraft:'+item);
        assert.deepEqual([op.data.changed,op.data.sentToServer,op.data.consumedCount,op.data.confirmedCount],
          [hasOwner,true,1,Number(hasOwner)]);
        assert.equal(await g.slot(slot,item),1);assert.equal(await g.stock(item),1);
        assert.equal(await g.start(action,args,key),ref);assert.equal(g.wire.interact,before.interact+1);
        assert.equal(await g.slot(slot,item),1);
      }finally{await release();}
    });
  }
}
