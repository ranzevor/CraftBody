import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} [pending] */
export async function testBookWriting(g,pending=false){
  const input='writable_book[writable_book_content={pages:["旧页","保留这一页"]}]';
  /** @param {number} slot @param {number} [page] */
  const read=async(slot,page=1)=>(await g.call('read_content',{intent:'document',slot,page})).data;
  /** @param {object} args @param {string} [key] */
  const send=(args,key)=>g.start('write_content',{timeoutMs:9000,...args},key);
  /** @param {object} args */
  const run=async args=>g.done(await send(args));
  /** @param {number} slot @param {string} expected */
  async function serverPage(slot,expected){
    const reply=await g.command('data get entity '+g.player+' Inventory[{Slot:'+slot+'b}]');
    assert.ok(reply.includes(expected),reply);
  }
  if(pending){
    await g.scenario('签名已发出但未看到成书回包时不重发，恢复查询保留未知效果',async()=>{
      await g.reset();await g.set(36,input,1);
      const resume=g.holdAfter('book'),writes=g.wire.book;
      try{
        const args={intent:'sign',slot:36,title:'归途'},key='held-sign',ref=await send(args,key);
        await g.wait(()=>g.wire.book===writes+1);
        await g.wait(async()=>await g.stock('written_book')===1);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const result=await g.done(ref);
        assert.equal(result.outcome,'unknown',JSON.stringify(result));assert.equal(result.data.item,null);
        assert.equal(result.data.sentToServer,true);assert.equal(result.data.confirmedCount,0);
        assert.equal((await g.recover(key)).ref,ref);assert.equal(await send(args,key),ref);
        assert.equal(g.wire.book,writes+1);
      }finally{resume();}
      await g.wait(async()=>(await read(36)).title==='归途');
      await serverPage(0,'归途');
    });
    return;
  }
  await g.scenario('主手新书写入第一页，逐字核对换行和非基本平面文字，相同内容与同键重放都不再写',async()=>{
    await g.reset();await g.set(36,'writable_book',1);
    const text='海边的木屋\n北门 🌙',before={...g.wire},key='book-first';
    const args={intent:'edit',slot:36,text};
    const ref=await send(args,key);assert.equal(await send(args,key),ref);
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.fromSlot,36);
    assert.equal(op.data.confirmedCount,1);assert.equal(op.data.item,'minecraft:writable_book');
    assert.equal(op.data.sentToServer,true);assert.equal(g.wire.book,before.book+1);
    assert.equal((await read(36)).text,text);
    await serverPage(0,'海边的木屋');
    const same=await run(args);assert.equal(same.outcome,'achieved');assert.equal(same.data.sentToServer,false);
    assert.equal((await g.recover(key)).ref,ref);assert.equal(await send(args,key),ref);
    assert.equal(g.wire.book,before.book+1);
  });
  await g.scenario('编辑背包原书的单页并追加新页，保留其他页和原手，跳页拒绝',async()=>{
    await g.reset();await g.set(9,input,1);await g.set(36,'apple',1);
    const before={...g.wire},args={intent:'edit',slot:9};
    const gap=await run({...args,page:4,text:'越界'});assert.equal(gap.outcome,'unmet');assert.deepEqual(g.wire,before);
    const first=await run({...args,page:1,text:'新页'});
    assert.equal(first.outcome,'achieved',JSON.stringify(first));assert.equal(first.data.confirmedCount,2);
    assert.equal((await read(9)).text,'新页');assert.equal((await read(9,2)).text,'保留这一页');
    const last=await run({...args,page:3,text:'旅程结束'});
    assert.equal(last.outcome,'achieved',JSON.stringify(last));assert.equal(last.data.confirmedCount,3);
    assert.equal((await read(9,3)).text,'旅程结束');
    await serverPage(9,'旅程结束');
    assert.equal(await g.slot(36,'apple'),1);assert.equal(await g.selected(),0);
    assert.equal(g.wire.book,before.book+2);assert.ok(g.wire.click>before.click);
    assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
  });
  await g.scenario('满快捷栏借位改成空白页并签名，原物品、其他页和书的自定义数据保持不变',async()=>{
    await g.reset();
    await g.set(9,'writable_book[custom_data={volume:7},writable_book_content={pages:["第一页","末页"]}]',1);
    for(let i=36;i<=44;i++)await g.set(i,'apple',i-33);
    const before={...g.wire};
    const edited=await run({intent:'edit',slot:9,page:1,text:''});
    assert.equal(edited.outcome,'achieved',JSON.stringify(edited));assert.equal(edited.data.confirmedCount,2);
    assert.equal((await read(9)).text,'');assert.equal((await read(9,2)).text,'末页');
    await serverPage(9,'volume');
    const signed=await run({intent:'sign',slot:9,title:'空白的第一页'});
    assert.equal(signed.outcome,'achieved',JSON.stringify(signed));assert.equal(signed.data.confirmedCount,2);
    const first=await read(9);assert.equal(first.text,'');assert.equal(first.title,'空白的第一页');
    assert.equal(first.author,g.player);assert.equal((await read(9,2)).text,'末页');
    await serverPage(9,'volume');
    for(let i=36;i<=44;i++)assert.equal(await g.slot(i,'apple'),i-33);
    assert.equal(await g.selected(),0);assert.equal(g.wire.book,before.book+2);
    assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
  });
  await g.scenario('关箱后使用玩家原槽的书，不把箱中的同名书当成原书或保存回执',async()=>{
    await g.reset();await g.set(36,input,1);
    const target={x:8,y:17,z:10};
    await g.command('setblock 8 17 10 chest[facing=north]');
    await g.command('item replace block 8 17 10 container.0 with writable_book[writable_book_content={pages:["箱中书"]}] 1');
    await g.visibleBlock(8,17,10,'chest');
    const opened=await g.done(await g.start('access_object',{intent:'open',...target}));
    assert.equal(opened.outcome,'achieved',JSON.stringify(opened));
    const windowRef=opened.data.windowRef;
    await g.wait(async()=>(await g.call('read_content',{intent:'document',slot:0,windowRef})).data.text==='箱中书');
    assert.equal((await g.call('access_object',{intent:'close',windowRef})).outcome,'achieved');
    await g.wait(async()=>(await read(36)).text==='旧页');
    const before=g.wire.book,op=await run({intent:'edit',slot:36,text:'随身书'});
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal((await read(36)).text,'随身书');assert.equal((await read(36,2)).text,'保留这一页');
    await serverPage(0,'随身书');assert.match(await g.command('data get block 8 17 10 Items'),/箱中书/);
    assert.equal(g.wire.book,before+1);
  });
  await g.scenario('副手签名保留标题、作者和全部正文，已签名不能改写或再签',async()=>{
    await g.reset();await g.set(45,input,1);await g.set(36,'apple',2);
    const before={...g.wire},args={intent:'sign',slot:45,title:'航海日志'},key='signed-offhand';
    const ref=await send(args,key),result=await g.done(ref);
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(result.data.item,'minecraft:written_book');assert.equal(result.data.confirmedCount,2);
    assert.equal(g.wire.book,before.book+1);assert.equal(g.wire.bookOff,before.bookOff+1);
    assert.equal(await g.slot(45,'written_book'),1);assert.equal(await g.slot(36,'apple'),2);
    const first=await read(45);
    assert.equal(first.title,args.title);assert.equal(first.author,g.player);
    assert.equal(first.text,'旧页');assert.equal((await read(45,2)).text,'保留这一页');
    await serverPage(-106,args.title);
    const saved={...g.wire};
    const denied=await run({intent:'edit',slot:45,text:'改写'});
    assert.equal(denied.outcome,'unmet');assert.equal(denied.data.sentToServer,false);
    assert.equal((await run(args)).outcome,'unmet');assert.equal(await send(args,key),ref);
    assert.deepEqual(g.wire,saved);
  });
  await g.scenario('排队后同槽换成另一本同名书，原请求不能签署新书',async()=>{
    await g.reset();await g.set(38,input,1);
    const before={...g.wire},hold=await g.start('wait_for',{intent:'duration',durationMs:12000,timeoutMs:15000});
    const ref=await send({intent:'sign',slot:38,title:'原稿'});
    await g.set(38,'writable_book[writable_book_content={pages:["另一册"]}]',1);
    await g.wait(async()=>(await read(38)).text==='另一册');
    await g.call('control_operations',{intent:'interrupt',operationRef:hold});
    const result=await g.done(ref);assert.equal(result.outcome,'unmet');assert.equal(result.data.sentToServer,false);
    assert.equal((await read(38)).text,'另一册');assert.equal(await g.stock('written_book'),0);
    assert.deepEqual(g.wire,before);
  });
}
