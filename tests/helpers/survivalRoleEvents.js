import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testRoleEvents(g){
  await g.scenario('双角色独立排列，订阅收到本角色的开始和终态，按另一角色快照游标补发',async()=>{
    const roles=async()=>(await g.call('get_game_context',{intent:'roles'})).data.roles;
    /** @type {any[]} */let bots=[];
    await g.wait(async()=>{
      bots=await roles();
      return bots.length===2&&bots.every(row=>row.ready);
    },45000);
    assert.equal(g.connections(),2);
    const a=bots.find(row=>row.name==='Tester'),b=bots.find(row=>row.name==='Reader');
    assert.equal(a.username,g.player);assert.equal(b.username,'CraftBody_Event');assert.notEqual(a.roleRef,b.roleRef);
    await g.command('tp '+b.username+' 4.5 17 8.5 0 0');
    await g.command('clear '+b.username);
    await g.reset();await g.set(36,'bread',2);
    await g.command('item replace entity '+b.username+' hotbar.0 with stone 3');
    await g.wait(async()=>{
      const state=await g.call('inspect_inventory',{intent:'inventory',roleRef:b.roleRef});
      const item=state.data.inventory?.slots[36]?.item;
      return item?.id==='minecraft:stone'&&item.count===3;
    });
    const first='craftbody://events/'+encodeURIComponent(a.roleRef);
    const second='craftbody://events/'+encodeURIComponent(b.roleRef);
    /** @param {string} uri */
    async function snapshot(uri){
      const response=await g.eventResource('read',uri);
      assert.equal(response.contents.length,1);assert.equal(response.contents[0].uri,uri);
      return JSON.parse(response.contents[0].text);
    }
    const alice=await snapshot(first),reader=await snapshot(second);
    assert.deepEqual(alice.roles,[a]);assert.deepEqual(reader.roles,[b]);
    assert.deepEqual(await g.eventResource('subscribe',first,alice.cursor),{});
    /** @param {string} roleRef @param {string} item @param {number} count */
    const arrange=(roleRef,item,count)=>g.start('manage_inventory',{intent:'arrange',roleRef,
      layout:[{slot:9,item,count},{slot:36,count:0}]});
    const clicks=g.wire.click;
    const [mine,other]=await Promise.all([arrange(a.roleRef,'bread',2),arrange(b.roleRef,'stone',3)]);
    assert.notEqual(mine,other);
    /** @param {string} uri @param {string} roleRef @param {string} ref */
    async function observed(uri,roleRef,ref){
      const events=()=>g.updates.filter(row=>row.uri===uri).map(row=>row._meta.craftbodyEvent);
      await g.wait(()=>events().length>=2,15000);
      const [start,end]=events();
      assert.deepEqual(events().map(row=>row.type),['ACTION_STARTED','ACTION_SETTLED']);
      for(const event of events()){
        assert.equal(event.data.role.roleRef,roleRef);assert.equal(event.data.operation.ref,ref);
        assert.equal(typeof event.cursor,'string');assert.doesNotMatch(JSON.stringify(event),/sourceSequence|sessionRef|workerRef|requestRef/);
      }
      assert.notEqual(start.cursor,end.cursor);
      assert.equal(start.data.operation.state,'running');
      assert.equal(end.data.operation.outcome,'achieved',JSON.stringify(end));assert.equal(end.data.operation.data.sentToServer,true);
      const known=await g.call('inspect_operations',{intent:'status',operationRef:ref,roleRef});
      assert.deepEqual(known.data.operation,end.data.operation);
    }
    await observed(first,a.roleRef,mine);
    assert.equal(g.updates.length,2);assert.ok(!JSON.stringify(g.updates).includes(other));
    await g.eventResource('unsubscribe',first);
    assert.equal(await g.slot(9,'bread'),2);assert.equal(await g.slot(36,'bread'),0);
    await g.wait(async()=>{
      const state=await g.call('inspect_inventory',{intent:'inventory',roleRef:b.roleRef});
      return state.data.inventory?.slots[9]?.item?.count===3&&state.data.inventory?.slots[36]?.status==='empty';
    });
    assert.match(await g.command('execute if items entity '+b.username+' inventory.0 stone'),/Test passed, count: 3/);
    assert.equal(g.wire.click,clicks+4);
    await g.eventResource('subscribe',second,reader.cursor);
    await observed(second,b.roleRef,other);
    await g.eventResource('unsubscribe',second);
    assert.equal(g.updates.length,4);
    const wait=await g.start('wait_for',{intent:'duration',durationMs:150,roleRef:a.roleRef});
    assert.equal((await g.done(wait)).outcome,'achieved');
    await g.afterTicks();
    assert.equal(g.updates.length,4);assert.equal(g.wire.click,clicks+4);
  });
  await g.scenario('双角色连续轮询和并发查询期间独立移动物品，终态确认与原请求分别重放',async()=>{
    const {roles}=(await g.call('get_game_context',{intent:'roles'})).data;
    const a=roles.find((/** @type {any} */ r)=>r.name==='Tester');
    const b=roles.find((/** @type {any} */ r)=>r.name==='Reader');
    assert.ok(a.ready&&b.ready&&a.roleRef!==b.roleRef&&g.connections()===2);
    await g.reset();await g.set(36,'bread',2);
    await g.command('clear '+b.username);
    await g.command('item replace entity '+b.username+' inventory.0 with stone 3');
    await g.wait(async()=>{
      const {inventory}=(await g.call('inspect_inventory',{intent:'inventory',roleRef:b.roleRef})).data;
      return inventory?.slots[9]?.item?.count===3&&inventory.slots[36]?.status==='empty';
    });
    const clicks=g.wire.click;
    const poll=(/** @type {number} */ i)=>g.call('get_game_context',{intent:'connection',...(i%2?{roleRef:a.roleRef}:{})});
    for(let i=0;i<36;i++)assert.equal((await poll(i)).data.ready,true);
    const operationRef=await g.start('wait_for',{intent:'duration',roleRef:a.roleRef,durationMs:10000},'roles-wait');
    const ack=(/** @type {string} */ key)=>g.call('inspect_operations',
      {intent:'status',roleRef:a.roleRef,operationRef,acknowledgeTerminal:true},key);
    const early=await ack('ack-before');
    assert.equal(early.data.acknowledged,false);assert.equal(early.data.operation.outcome,undefined);
    const move={intent:'arrange',roleRef:b.roleRef,layout:[{slot:9,count:0},{slot:36,item:'stone',count:3}]};
    const [reads,other]=await Promise.all([Promise.all(Array.from({length:31},(_,i)=>poll(i))),
      g.start('manage_inventory',move,'roles-move')]);
    assert.ok(reads.length===31&&reads.every(r=>r.data.ready));assert.notEqual(operationRef,other);
    await g.wait(async()=>{
      const status=(await g.call('inspect_operations',{intent:'status',roleRef:b.roleRef,operationRef:other})).data.operation;
      if(!status.outcome)return false;
      assert.equal(status.outcome,'achieved',JSON.stringify(status));assert.equal(status.data.sentToServer,true);
      return true;
    });
    assert.match(await g.command('execute if items entity '+b.username+' hotbar.0 stone'),/Test passed, count: 3/);
    assert.equal(g.wire.click,clicks+2);assert.equal(await g.slot(36,'bread'),2);
    const stop=await g.call('control_operations',{intent:'interrupt',roleRef:a.roleRef,operationRef});
    assert.ok(stop.data.changed);assert.equal((await g.done(operationRef)).state,'interrupted');
    assert.deepEqual(await ack('ack-before'),early);
    const ended=await ack('ack-after');
    assert.equal(ended.data.acknowledged,true);assert.equal(ended.data.operation.state,'interrupted');
    assert.deepEqual(await ack('ack-after'),ended);
    assert.equal((await g.recover('roles-wait')).ref,operationRef);
    assert.equal(await g.start('manage_inventory',move,'roles-move'),other);
    assert.equal((await g.recover('roles-move')).ref,other);
    await g.afterTicks(4);assert.equal(g.wire.click,clicks+2);assert.equal(g.connections(),2);
    assert.match(await g.command('execute if items entity '+b.username+' hotbar.0 stone'),/Test passed, count: 3/);
  });
}
