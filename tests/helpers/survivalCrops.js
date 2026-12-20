import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testCrops(g){
  const target={x:8,y:17,z:10},soil='8 16 10',at='8 17 10',farm='farmland[moisture=7]';
  /** @param {string} support */
  async function ground(support){
    await g.command('setblock '+soil+' minecraft:'+support);
    await g.visibleBlock(8,16,10,support);
    assert.match(await g.command('execute if block '+soil+' minecraft:'+support),/Test passed/);
  }
  /** @param {string} block */
  async function current(block){
    await g.visibleBlock(8,17,10,block);
    assert.match(await g.command('execute if block '+at+' minecraft:'+block),/Test passed/);
  }
  /** @param {object} fields @param {string} [key] */
  const perform=(fields,key)=>g.start('operate_block',{...target,...fields},key);
  /** @param {object} fields @param {string} reason */
  async function noChange(fields,reason){
    const before={...g.wire};
    const op=await g.done(await perform(fields));
    assert.equal(op.outcome,'unmet',JSON.stringify(op));assert.equal(op.data.reason,reason);
    assert.equal(op.data.sentToServer,false);
    assert.equal(g.wire.place,before.place);assert.equal(g.wire.dig,before.dig);
    if(Object.hasOwn(op.data,'placed'))assert.equal(op.data.consumedCount,0);
  }

  const previous=(await g.command('gamerule randomTickSpeed')).match(/(\d+)\s*$/);
  assert.ok(previous);
  // 固定播种和读回之间的生长阶段，逐项用实际年龄方块布置未熟与成熟条件。
  await g.command('gamerule randomTickSpeed 0');
  try{
    for(const [item,block,maxAge] of /** @type {const} */([
      ['wheat_seeds','wheat',7],['beetroot_seeds','beetroots',3],['potato','potatoes',7],
      ['carrot','carrots',7],['nether_wart','nether_wart',3],['pumpkin_seeds','pumpkin_stem',null],
      ['melon_seeds','melon_stem',null],['torchflower_seeds','torchflower_crop',null]
    ])){
      await g.scenario('按指定材料种植，核对扣料、幼苗与收获条件 '+block,async()=>{
        await g.reset();
        const substrate=item==='nether_wart'?'soul_sand':farm;
        await ground(substrate);await current('air');
        await g.set(item==='potato'?9:36,item,2);
        const light={...g.light};
        const sun=await g.command('execute positioned '+at+' if predicate {condition:"minecraft:location_check",predicate:{light:{light:{min:8}}}}');
        assert.match(sun,/Test passed/,sun);
        const before={...g.wire},id='seed-'+item;
        const planted=block+'[age=0]';
        const sow={intent:'plant',item,face:'up',expectedState:'air',desiredState:planted};
        const ref=await perform(sow,id),result=await g.done(ref);
        assert.equal(result.outcome,'achieved',JSON.stringify({light,after:g.light,result}));
        assert.deepEqual([result.data.item,result.data.beforeBlock,result.data.afterBlock,result.data.placed,result.data.face,
          result.data.sentToServer,result.data.consumedCount],['minecraft:'+item,'minecraft:air','minecraft:'+planted,true,'up',true,1]);
        assert.equal(await perform(sow,id),ref);assert.equal((await g.recover(id)).ref,ref);
        assert.equal(g.wire.place,before.place+1);assert.equal(await g.stock(item),1);
        await current(planted);
        await noChange({intent:'harvest',expectedState:planted},maxAge===null?'unsupportedCrop':'cropImmature');
        await noChange(sow,'targetMismatch');
        assert.equal(await g.stock(item),1);await current(planted);
        if(maxAge===null)return;
        const mature=block+'[age='+maxAge+']';
        await g.command('setblock '+at+' minecraft:'+mature);
        await current(mature);
        const reap={intent:'harvest',expectedState:mature};
        const harvest=await perform(reap,'harvest-'+item),op=await g.done(harvest);
        assert.equal(op.outcome,'achieved',JSON.stringify(op));
        assert.deepEqual([op.data.dug,op.data.sentToServer,op.data.beforeBlock,op.data.afterBlock],
          [true,true,'minecraft:'+mature,'minecraft:air']);
        assert.equal(await perform(reap,'harvest-'+item),harvest);
        assert.equal(g.wire.dig,before.dig+1);
        await current('air');await noChange(reap,'targetMismatch');
        assert.match(await g.command('execute if block '+soil+' minecraft:'+substrate),/Test passed/);
      });
    }
    await g.scenario('缺种、错误土壤、改写生长阶段和隔墙播种均不发送地形包',async()=>{
      await g.reset();await ground(farm);await current('air');
      const sow={intent:'plant',item:'wheat_seeds',expectedState:'air'};
      await noChange(sow,'equipmentItemNotFound');
      await g.set(36,'wheat_seeds',2);
      await ground('stone');await noChange(sow,'wrongSoil');
      await ground(farm);await noChange({...sow,desiredState:'wheat[age=7]'},'desiredStateMismatch');
      await g.command('fill 7 17 9 9 20 9 minecraft:stone');
      await g.visibleBlock(8,18,9,'stone');
      await noChange(sow,'cropNotVisible');
      assert.equal(await g.stock('wheat_seeds'),2);
      assert.match(await g.command('execute if block '+at+' minecraft:air'),/Test passed/);
    });
  }finally{
    await g.command('gamerule randomTickSpeed '+previous[1]);
    await g.command('fill 7 17 9 9 20 9 minecraft:air');
    await g.command('setblock '+at+' minecraft:air');
    await g.command('setblock '+soil+' minecraft:stone');
    await g.command('kill @e[type=item]');
  }
}
