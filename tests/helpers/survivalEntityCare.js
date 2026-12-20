import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} blocked */
export async function testEntityCare(g,blocked){
  const tag='cb_subject',selector='@e[tag='+tag+',limit=1]';
  async function clear(){
    g.rest.expectedHand=0;
    await g.command('kill @e[tag='+tag+']');
    await g.command('setblock 8 18 11 air');await g.command('setblock 8 18 10 air');
    await g.afterTicks(4);await g.reset();
  }
  /** @param {string} species @param {number} z @param {string} [additional] */
  async function place(species,z,additional=''){
    const frame=species.endsWith('item_frame');
    if(frame)await g.command('setblock 8 18 '+(z+1)+' stone');
    const coords=frame?'8 18 '+z:'8.5 17 '+z;
    await g.command('summon minecraft:'+species+' '+coords+' {Tags:["'+tag+'"],'+
      (frame?'Facing:2b':'NoAI:1b,Silent:1b,PersistenceRequired:1b')+additional+'}');
    await g.afterTicks(6);
    const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:12,
      category:frame?'decoration':'mob',species});
    const row=page.data.entities.find((/** @type {any} */ entry)=>entry.species==='minecraft:'+species);
    assert.ok(row,JSON.stringify(page.data));return row.entityRef;
  }
  /** @param {string} field */
  const property=field=>g.command('data get entity '+selector+' '+field);
  /** @param {string} intent @param {Record<string,unknown>} options @param {string} [key] */
  const use=(intent,options,key)=>g.start('interact_entity',{intent,timeoutMs:6500,...options},key);
  /** @param {string} ref */
  async function done(ref){
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.sentToServer,true);assert.equal(op.data.changed,true);assert.equal(op.data.confirmedCount,1);
    return op.data;
  }
  if(blocked){
    await g.scenario('实体交互写出后暂缓回包，猪已装鞍仍报告未确认，不再重复使用',async()=>{
      await clear();await g.set(36,'saddle',1);
      const entityRef=await place('pig',10.5),args={entityRef,currentHand:true},before=g.wire.interact;
      const resume=g.holdAfter('interact');
      try{
        const ref=await use('equipment',args,'hidden-saddle');
        await g.wait(async()=>g.wire.interact>before);
        await g.wait(async()=>/1b$/.test(await property('Saddle')));
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const result=await g.done(ref);
        assert.equal(result.outcome,'unknown',JSON.stringify(result));
        assert.deepEqual([result.data.sentToServer,result.data.changed,result.data.consumedCount],[true,null,null]);
        assert.equal(await use('equipment',args,'hidden-saddle'),ref);
        assert.equal((await g.recover('hidden-saddle')).ref,ref);
        assert.equal(await g.stock('saddle'),0);assert.equal(g.wire.interact,before+1);
      }finally{
        resume();await g.command('kill '+selector);
        await g.wait(async()=>(await g.call('observe_world',{intent:'entity',entityRef})).data.status==='expired');
      }
    });
    return;
  }
  await g.scenario('剪羊毛确认原羊状态、剪刀磨损与临时装备归还，原请求和已剪目标不重复执行',async()=>{
    await clear();await g.set(36,'bread',2);await g.set(9,'shears[damage=5]',1);
    const entityRef=await place('sheep',10.5,',Color:14b');
    const before={...g.wire},args={entityRef,from:9,hand:'main',fixedPosition:true};
    assert.match(await property('Sheared'),/0b$/);
    const ref=await use('care',args,'shear'),data=await done(ref);
    assert.equal(data.entityRef,entityRef);assert.equal(data.handStatus,'restored');
    assert.deepEqual([data.item,data.consumedCount,data.durabilityUsed],['minecraft:shears',0,1]);
    assert.match(await property('Sheared'),/1b$/);assert.match(await property('Color'),/14b$/);
    assert.equal(await g.slot(36,'bread'),2);assert.equal(await g.slot(9,'shears[damage=6]'),1);
    assert.equal(await use('care',args,'shear'),ref);assert.equal((await g.recover('shear')).ref,ref);
    const extra=await g.done(await use('care',args));
    assert.equal(extra.data.reason,'sheared');assert.equal(extra.data.sentToServer,false);
    assert.equal(g.wire.interact,before.interact+1);
  });
  await g.scenario('副手为附近成年猪装鞍，核对原鞍净减与实体状态，再次请求不扣料',async()=>{
    await clear();await g.set(45,'saddle',1);
    const entityRef=await place('pig',10.5);
    const before={...g.wire},args={nearest:'pig',radius:5,hand:'off',currentHand:true};
    g.rest.expectedHand=1;
    assert.match(await property('Saddle'),/0b$/);
    const data=await done(await use('equipment',args));
    assert.equal(data.entityRef,entityRef);assert.equal(data.hand,'off');
    assert.deepEqual([data.consumedCount,data.durabilityUsed,data.handStatus],[1,0,'unchanged']);
    assert.match(await property('Saddle'),/1b$/);assert.equal(await g.stock('saddle'),0);
    const again=await g.done(await use('equipment',args));
    assert.equal(again.data.reason,'saddled');assert.equal(g.wire.interact,before.interact+1);
  });
  for(const species of ['item_frame','glow_item_frame'])await g.scenario('空展示框接收一件物品，原槽只减一且不旋转已有展示物 '+species,async()=>{
    await clear();await g.set(36,'apple',2);
    const entityRef=await place(species,10),args={entityRef,item:'apple',hand:'main',currentHand:true};
    const before={...g.wire},data=await done(await use('display',args));
    assert.equal(data.entityRef,entityRef);assert.equal(data.consumedCount,1);assert.equal(data.item,'minecraft:apple');
    assert.match(await property('Item.id'),/minecraft:apple/);assert.match(await property('Item.count'),/1$/);
    assert.equal(await g.stock('apple'),1);assert.equal(await g.slot(36,'apple'),1);
    const extra=await g.done(await use('display',args));
    assert.equal(extra.data.reason,'filled');assert.equal(extra.data.sentToServer,false);
    assert.equal(g.wire.interact,before.interact+1);assert.match(await property('ItemRotation'),/0b$/);
  });
  await g.scenario('幼羊、错误物种和已失效的实体引用均不得换装或交互',async()=>{
    await clear();await g.set(9,'shears',1);
    const entityRef=await place('sheep',10.5,',Age:-24000'),before={...g.wire};
    for(const intent of ['care','equipment']){
      const op=await g.done(await use(intent,{entityRef}));
      assert.equal(op.outcome,'unmet',JSON.stringify(op));assert.equal(op.data.reason,'unsupported');
    }
    await g.command('kill '+selector);
    await g.wait(async()=>(await g.call('observe_world',{intent:'entity',entityRef})).data.status==='expired');
    assert.notEqual(await place('sheep',10.5),entityRef);
    const changed=await g.done(await use('care',{entityRef}));
    assert.equal(changed.data.sentToServer,false);assert.match(await property('Sheared'),/0b$/);
    assert.equal(g.wire.click,before.click);assert.equal(g.wire.interact,before.interact);
  });
  await g.scenario('远处羊先受固定站位约束，允许靠近后接近同一实体并用尽剪刀最后一点耐久',async()=>{
    await clear();await g.set(36,'shears[damage=237]',1);
    const entityRef=await place('sheep',14.5),before={...g.wire};
    const fixed=await g.done(await use('care',{entityRef,fixedPosition:true}));
    assert.equal(fixed.data.reason,'outOfReach');assert.equal(g.wire.interact,before.interact);
    const data=await done(await use('care',{entityRef,currentHand:true,timeoutMs:12000}));
    assert.equal(data.approach?.arrived,true);assert.equal(data.consumedCount,1);assert.equal(data.durabilityUsed,1);
    assert.match(await property('Sheared'),/1b$/);assert.equal(await g.stock('shears'),0);
    assert.equal(g.wire.interact,before.interact+1);
  });
  await clear();
}
