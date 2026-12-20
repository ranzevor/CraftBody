import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testSoup(g){
  /** @param {string} item @param {'main'|'off'} hand @param {object} [options] @param {string} [key] */
  const eat=(item,hand,options={},key)=>g.start('use_item',{intent:'eat',item,hand,...options},key);
  /** @param {string} ref @param {typeof g.wire} before @param {'main'|'off'} hand
   * @param {number} food @param {number} nutrition @param {number} count */
  async function verify(ref,before,hand,food,nutrition,count){
    const op=await g.done(ref),after=Math.min(20,food+nutrition*count);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.sentToServer,true);assert.equal(op.data.hand,hand);
    assert.equal(op.data.consumedCount,count);assert.equal(op.data.confirmedCount,count);
    assert.equal(op.data.inventoryConfirmed,true);assert.equal(op.data.foodConfirmed,true);
    assert.equal(op.data.foodBefore,food);assert.equal(op.data.foodAfter,after);
    assert.equal(op.data.bowlCount,count);assert.equal(await g.food(),after);
    assert.equal(g.wire.use-before.use,count);assert.equal(g.wire[hand]-before[hand],count);
    assert.equal(g.wire.release,before.release);
    assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
  }
  await g.scenario('明确指定蘑菇煲和默认碗组件，原槽归碗，主手还原，请求重放不重复消费',async()=>{
    await g.reset();const level=await g.hunger();
    await g.set(9,'mushroom_stew',1);await g.set(36,'stick',1);
    const before={...g.wire},key='soup-with-bowl';
    const input={from:9,components:{'minecraft:food':{nutrition:6,saturation:7.2000003,using_converts_to:{id:'minecraft:bowl'}}}};
    const ref=await eat('mushroom_stew','main',input,key);
    assert.equal(await eat('mushroom_stew','main',input,key),ref);
    await verify(ref,before,'main',level,6,1);
    assert.equal(await g.stock('mushroom_stew'),0);assert.equal(await g.stock('bowl'),1);
    assert.equal(await g.slot(9,'bowl'),1);assert.equal(await g.slot(36,'stick'),1);
    assert.equal(await g.selected(),0);assert.equal((await g.recover(key)).ref,ref);
    const sent={...g.wire};assert.equal(await eat('mushroom_stew','main',input,key),ref);
    assert.deepEqual(g.wire,sent);
  });
  await g.scenario('副手单件兔肉煲原手转成一只空碗，不动主手或已有碗堆',async()=>{
    await g.reset();const level=await g.hunger();
    await g.set(45,'rabbit_stew',1);await g.set(36,'stick',1);await g.set(11,'bowl',3);
    const before={...g.wire};
    await verify(await eat('rabbit_stew','off',{from:45}),before,'off',level,10,1);
    assert.equal(g.wire.click,before.click);assert.equal(g.wire.select,before.select);
    assert.equal(await g.stock('rabbit_stew'),0);assert.equal(await g.stock('bowl'),4);
    assert.equal(await g.slot(45,'bowl'),1);assert.equal(await g.slot(11,'bowl'),3);assert.equal(await g.slot(36,'stick'),1);
  });
  await g.scenario('两份甜菜汤逐份确认，原主手碗堆不合并，指定副手有冲突时不发包',async()=>{
    await g.reset();const level=await g.hunger();
    await g.set(9,'beetroot_soup',1);await g.set(10,'beetroot_soup',1);
    await g.set(36,'bowl',3);await g.set(45,'bowl',2);
    const before={...g.wire};
    const rejected=await g.done(await eat('beetroot_soup','off',{from:9}));
    assert.equal(rejected.outcome,'unmet');assert.equal(rejected.data.reason,'foodSourceConflict');
    assert.equal(rejected.data.consumedCount,0);assert.equal(rejected.data.bowlCount,undefined);
    assert.deepEqual(g.wire,before);assert.equal(await g.stock('beetroot_soup'),2);
    await verify(await eat('beetroot_soup','main',{count:2}),before,'main',level,6,2);
    assert.equal(await g.stock('beetroot_soup'),0);assert.equal(await g.stock('bowl'),7);
    assert.equal(await g.slot(9,'bowl'),1);assert.equal(await g.slot(10,'bowl'),1);
    assert.equal(await g.slot(36,'bowl'),3);assert.equal(await g.slot(45,'bowl'),2);assert.equal(await g.selected(),0);
  });
}
