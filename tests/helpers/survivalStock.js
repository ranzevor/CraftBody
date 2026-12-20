import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testStock(g){
  const chest={x:8,y:17,z:10};
  const tool='manage_inventory';
  /** @param {number} slot @param {string} item @param {number} count */
  async function put(slot,item,count){
    await g.command('item replace block 8 17 10 container.'+slot+' with '+item+' '+count);
  }
  async function clear(){
    await g.reset();
    await g.command('setblock 8 17 10 chest[facing=north]');
    await g.visibleBlock(8,17,10,'chest');
  }
  /** @param {number} slot */
  const cell=slot=>g.command('data get block 8 17 10 Items[{Slot:'+slot+'b}]');
  const window=async()=> (await g.call('inspect_inventory',{intent:'window'})).data.window;
  /** @param {object} args @param {string} [key] */
  const run=async(args,key)=>g.done(await g.start(tool,args,key));

  for(const double of [false,true])await g.scenario(double?'双箱读取两半并关闭，背包不混入箱内':'按原槽读取单箱，区分同名组件并关闭',async()=>{
    await clear();
    try{
      if(double){
        await g.command('setblock 8 17 10 chest[facing=north,type=left]');
        await g.command('setblock 9 17 10 chest[facing=north,type=right]');
        await g.command('item replace block 9 17 10 container.3 with iron_ingot 4');
        assert.match(await g.command('execute if block 8 17 10 chest[type=left]'),/Test passed/);
      }
      await put(0,'bread',3);await put(1,'bread[minecraft:repair_cost=1]',2);await put(26,'bread',1);
      await g.set(9,'stick',4);
      const args={intent:'container',...chest,fixedPosition:true},key='read-chest-'+double;
      const before={...g.wire};
      const ref=await g.start('access_object',args,key),op=await g.done(ref);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.equal(op.data.access,'closed');assert.equal(op.data.sentToServer,true);
      assert.deepEqual(op.data.position,chest);assert.equal(await window(),null);
      const rows=op.data.contents;
      assert.equal(rows.length,double?54:27);
      const first=rows[0]===null?27:0;
      const expected=Array(rows.length).fill(null);
      expected[first]={item:'minecraft:bread',count:3,likeSlot:first};
      expected[first+1]={item:'minecraft:bread',count:2,likeSlot:first+1};
      expected[first+26]={item:'minecraft:bread',count:1,likeSlot:first};
      if(double)expected[30-first]={item:'minecraft:iron_ingot',count:4,likeSlot:30-first};
      assert.deepEqual(rows,expected);
      assert.equal(await g.start('access_object',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
      assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.close,before.close+1);assert.equal(g.wire.click,before.click);
      assert.match(await cell(0),/count:\s*3\b/);assert.match(await cell(1),/repair_cost/);
      assert.match(await cell(26),/count:\s*1\b/);
      if(double)assert.match(await g.command('data get block 9 17 10 Items[{Slot:3b}]'),/count:\s*4\b/);
      assert.equal(await g.slot(9,'stick'),4);
    }finally{if(double)await g.command('setblock 9 17 10 air');}
  });

  await g.scenario('自动访问不替换或关闭已持有的箱子，错误目标不发送交互',async()=>{
    await clear();await put(0,'bread',2);
    const opened=await g.done(await g.start('access_object',{intent:'open',...chest,leaseMs:18000}));
    assert.equal(opened.outcome,'achieved');
    const windowRef=opened.data.windowRef,held={...g.wire};
    const refused=await g.done(await g.start('access_object',{intent:'container',...chest}));
    assert.equal(refused.outcome,'unmet');assert.equal(refused.data.access,'not_sent');
    assert.equal(refused.data.reason,'windowChanged');assert.equal(refused.data.contents,undefined);
    assert.equal((await window()).windowRef,windowRef);
    assert.equal(g.wire.close,held.close);assert.equal(g.wire.place,held.place);assert.equal(g.wire.click,held.click);
    assert.equal((await g.call('access_object',{intent:'close',windowRef})).outcome,'achieved');
    await g.command('setblock 8 17 10 crafting_table');
    await g.visibleBlock(8,17,10,'crafting_table');
    const before={...g.wire},wrong=await g.done(await g.start('access_object',{intent:'container',...chest}));
    assert.equal(wrong.outcome,'unmet');assert.equal(wrong.data.sentToServer,false);
    assert.equal(wrong.data.contents,undefined);assert.equal(wrong.data.reason,'invalidSlots');
    assert.equal(g.wire.close,before.close);assert.equal(g.wire.place,before.place);assert.equal(g.wire.click,before.click);
  });

  await g.scenario('按清单存入超额，再从原箱补货，窗口映射与重放不改变其他格',async()=>{
    await clear();await put(0,'bread',1);await put(1,'dirt',4);
    await g.set(9,'bread',6);await g.set(10,'bread',2);await g.set(36,'stick',1);
    const args={intent:'organize',...chest,stock:[{item:'bread',count:2}],playerSlots:[27],containerSlots:[0]};
    const before={...g.wire},key='organize-replay';
    const ref=await g.start(tool,args,key);
    assert.equal(await g.start(tool,args,key),ref);
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.state,'completed');
    assert.deepEqual(op.data.items,[{index:0,item:'minecraft:bread',requestedCount:2,plannedCount:4,
      movedCount:4,missingCount:0,remainingCount:0}]);
    assert.equal(op.data.access,'closed');assert.equal(op.data.sentToServer,true);
    assert.equal(g.wire.place,before.place+1);assert.equal(g.wire.close,before.close+1);assert.ok(g.wire.click>before.click);
    assert.equal(await g.slot(9,'bread'),2);assert.equal(await g.slot(10,'bread'),2);
    assert.equal(await g.stock('bread'),4);
    assert.match(await cell(0),/count:\s*5\b/);assert.match(await cell(1),/count:\s*4\b/);
    const settled={...g.wire};
    assert.equal(await g.start(tool,args,key),ref);
    assert.equal((await g.done(ref)).outcome,'achieved');
    assert.deepEqual(g.wire,settled);
    const restock=await run({...args,intent:'restock',stock:[{item:'bread',count:7}]});
    assert.equal(restock.outcome,'achieved',JSON.stringify(restock));assert.equal(restock.data.items[0].movedCount,5);
    assert.equal(restock.data.access,'closed');assert.equal(await window(),null);
    assert.equal(await g.slot(9,'bread'),7);assert.equal(await g.slot(10,'bread'),2);assert.equal(await g.slot(36,'stick'),1);
    assert.equal(await g.stock('bread'),9);assert.doesNotMatch(await g.command('data get block 8 17 10 Items'),/bread/);
  });

  await g.scenario('同一已开窗口逐项计算缺货和剩余差额，容量不足与已达标都不额外点击',async()=>{
    await clear();await put(0,'bread',3);await put(1,'stone',4);
    await g.set(9,'bread',1);await g.set(10,'dirt',64);
    const open=await g.done(await g.start('access_object',{intent:'open',...chest}));
    assert.equal(open.outcome,'achieved');const windowRef=open.data.windowRef;
    await g.wait(async()=>(await window())?.slots[0]?.item?.count===3);
    const base={intent:'restock',windowRef,playerSlots:[27,28],containerSlots:[0,1]};
    const stock=[{item:'bread',count:6},{item:'stone',count:2}];
    const before={...g.wire},op=await run({...base,stock});
    assert.equal(op.outcome,'partial',JSON.stringify(op));
    assert.equal(op.data.reason,'quantityMismatch');assert.equal(op.data.access,undefined);
    assert.deepEqual(op.data.items,[
      {index:0,item:'minecraft:bread',requestedCount:6,plannedCount:3,movedCount:3,missingCount:2,remainingCount:2},
      {index:1,item:'minecraft:stone',requestedCount:2,plannedCount:0,movedCount:0,missingCount:0,remainingCount:2}
    ]);
    assert.ok(g.wire.click>before.click);assert.equal(g.wire.close,before.close);
    assert.equal(await g.slot(9,'bread'),4);assert.equal(await g.slot(10,'dirt'),64);
    assert.match(await cell(1),/count:\s*4\b/);
    const count=g.wire.click;
    const capacity=await run({...base,stock:[stock[1]]});
    assert.equal(capacity.outcome,'unmet');assert.equal(capacity.data.reason,'capacityExceeded');
    const ready=await run({...base,stock:[{item:'bread',count:3}]});
    assert.equal(ready.outcome,'achieved');assert.equal(ready.data.items[0].movedCount,0);
    assert.equal(ready.data.sentToServer,false);assert.equal(g.wire.click,count);
    assert.equal((await window()).windowRef,windowRef);
    assert.equal((await g.call('access_object',{intent:'close',windowRef})).outcome,'achieved');
    assert.equal((await run({...base,stock})).data.reason,'windowChanged');
    assert.equal(g.wire.click,count);
  });

  await g.scenario('同名物品组件不同时按样本补货，未指定样本不动箱内两种面包',async()=>{
    await clear();await put(0,'bread',1);await put(1,'bread[repair_cost=3]',2);
    const args={intent:'restock',...chest},rule={item:'bread',count:2};
    const before=g.wire.click;
    const ambiguous=await run({...args,stock:[rule]});
    assert.equal(ambiguous.outcome,'unmet');assert.equal(ambiguous.data.reason,'ambiguousItem');
    assert.equal(g.wire.click,before);assert.equal(await g.stock('bread'),0);
    const done=await run({...args,stock:[{...rule,likeSlot:1}]});
    assert.equal(done.outcome,'achieved',JSON.stringify(done));
    assert.equal(done.data.items[0].movedCount,2);
    assert.equal(await g.stock('bread'),2);
    assert.match(await g.command('data get entity '+g.player+' Inventory'),/repair_cost/);
    assert.match(await cell(0),/bread/);assert.doesNotMatch(await cell(0),/repair_cost/);
  });

  await g.scenario('补货首击后中断，归还原箱、收回光标并保留未达标件数',async()=>{
    await clear();await put(0,'bread',5);
    const before={...g.wire},release=g.holdAfterClick(1);
    let ref;
    try{
      ref=await g.start(tool,{intent:'restock',...chest,stock:[{item:'bread',count:5}]});
      await g.wait(()=>g.wire.click>before.click);
      await g.wait(async()=>/\[\s*\]/.test(await g.command('data get block 8 17 10 Items')));
      assert.equal(await g.stock('bread'),5);assert.equal(await g.slot(9,'bread'),0);
      const control=await g.call('control_operations',{intent:'interrupt',operationRef:ref});
      assert.equal(control.kind,'accepted');assert.equal(control.data.changed,true);
    }finally{release();}
    const op=await g.done(ref);
    assert.equal(op.state,'interrupted',JSON.stringify(op));assert.equal(op.outcome,'unmet');
    assert.equal(op.data.reason,'cancelled');assert.equal(op.data.access,'closed');
    assert.equal(op.data.items[0].movedCount,0);assert.equal(op.data.items[0].remainingCount,5);
    assert.equal(await g.stock('bread'),0);assert.match(await cell(0),/count:\s*5\b/);
    assert.equal(await window(),null);assert.equal(g.wire.click,before.click+2);
    assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
  });
}
