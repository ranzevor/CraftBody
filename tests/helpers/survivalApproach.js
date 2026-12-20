import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testApproach(g){
  const point={x:8,y:17,z:19},origin={x:8.5,y:17,z:8.5};
  const block='8 17 19';
  /** @param {string} [key] @param {boolean} [fixedPosition] */
  const start=(key,fixedPosition)=>g.start('operate_block',{intent:'interact',...point,timeoutMs:12000,
    ...(fixedPosition===undefined?{}:{fixedPosition})},key);
  const window=async()=>(await g.call('inspect_inventory',{intent:'window'})).data.window;
  /** @param {string} [name] */
  async function place(name='chest[facing=north]'){
    await g.command('setblock '+block+' '+name);
    if(name.startsWith('chest'))await g.command('item replace block '+block+' container.0 with minecraft:bread 3');
  }
  /** @param {string} [name] */
  async function prepare(name){
    await g.reset();
    await g.command('fill 6 16 15 10 16 20 stone');
    await g.command('setblock '+block+' air');
    await place(name);
    await g.visibleBlock(point.x,point.y,point.z,name??'chest');
    await g.wait(()=>g.movement.x===origin.x&&g.movement.y===origin.y&&g.movement.z===origin.z);
  }
  /** @param {number} amount */
  async function confirmStock(amount){
    const stock=await g.command('data get block '+block+' Items[{Slot:0b}]');
    assert.match(stock,/minecraft:bread/);
    assert.match(stock,new RegExp('count:\\s*'+amount+'\\b'));
  }
  async function position(){
    const response=await g.command('data get entity '+g.player+' Pos');
    const match=response.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
    assert.ok(match,response);
    return {x:Number(match[1]),y:Number(match[2]),z:Number(match[3])};
  }
  try{
    await g.scenario('远箱固定站位不发包，默认在一个操作内步行、选面和开窗，重放不重复',async()=>{
      await prepare();
      const check=await g.call('observe_world',{intent:'interaction',...point});
      assert.equal(check.data.withinReach,false,JSON.stringify(check));
      const before=g.movement.changes,writes=g.wire.place;
      const stationary=await g.done(await start(undefined,true));
      assert.equal(stationary.outcome,'unmet');
      assert.equal(stationary.data.reason,'outOfReach');
      assert.equal(stationary.data.sentToServer,false);
      assert.equal(g.wire.place,writes);
      assert.equal(g.movement.changes,before);
      assert.deepEqual(await position(),origin);
      const key='approach-once',ref=await start(key);
      assert.equal(await start(key),ref);
      const op=await g.done(ref);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.equal(op.data.sentToServer,true);
      assert.equal(op.data.approach.arrived,true);
      assert.equal(op.data.approach.sentToServer,true);
      assert.equal(op.data.confirmation,'targetBlockEventAndMenu');
      assert.deepEqual(op.data.position,point);
      assert.equal(g.wire.place,writes+1);
      const current=await position();
      assert.deepEqual(op.data.approach.position,current);
      assert.ok(current.z>14&&current.z<19);
      await g.wait(async()=>{
        const chest=await window();
        return chest?.windowRef===op.data.windowRef&&chest.slots[0]?.item?.count===3;
      });
      await confirmStock(3);
      assert.equal((await g.recover(key)).ref,ref);
      assert.equal(await start(key),ref);
      assert.equal(g.wire.place,writes+1);
      assert.equal((await g.call('access_object',{intent:'close',windowRef:op.data.windowRef})).outcome,'achieved');
      assert.equal(await window(),null);
    });
    await g.scenario('排列自动接近可见的远箱，固定站位拒绝，实际移动按窗口映射到背包',async()=>{
      await prepare();
      const layout=[{slot:0,count:0},{slot:27,item:'bread',count:3,likeSlot:0}];
      const input={intent:'arrange',...point,layout,timeoutMs:20000};
      const wire={...g.wire},moved=g.movement.changes;
      const fixed=await g.done(await g.start('manage_inventory',{...input,fixedPosition:true}));
      assert.equal(fixed.outcome,'unmet');
      assert.equal(fixed.data.access,'out_of_reach');assert.equal(fixed.data.sentToServer,false);
      assert.equal(g.movement.changes,moved);assert.deepEqual(g.wire,wire);
      const op=await g.done(await g.start('manage_inventory',input));
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.equal(op.data.access,'closed');assert.equal(op.data.approach.arrived,true);
      assert.equal(op.data.approach.sentToServer,true);assert.deepEqual(op.data.approach.position,await position());
      assert.equal(op.data.sentToServer,true);assert.equal(op.data.matchedSlots,2);
      assert.ok(g.wire.click>wire.click);
      assert.equal(g.wire.place,wire.place+1);assert.equal(g.wire.close,wire.close+1);
      assert.equal(await window(),null);
      assert.equal(await g.slot(9,'bread'),3);
      assert.match(await g.command('data get block '+block+' Items'),/\[\s*\]/);
    });
    await g.scenario('接近远程工作台后复核同一目标和菜单',async()=>{
      await prepare('crafting_table');
      const writes=g.wire.place,op=await g.done(await start());
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.equal(op.data.approach.arrived,true);
      assert.deepEqual(op.data.approach.position,await position());
      assert.equal(op.data.confirmation,'ownMenuAtValidTarget');
      assert.equal(op.data.block,'minecraft:crafting_table');
      assert.equal(g.wire.place,writes+1);
      assert.equal((await window()).windowRef,op.data.windowRef);
      assert.equal((await g.call('access_object',{intent:'close',windowRef:op.data.windowRef})).outcome,'achieved');
    });
    for(const change of [true,false]){
      await g.scenario(change?'路上远箱被替换又恢复，保留移动并停止交互':'停止移动同时中断接近，未向远箱发出交互',async()=>{
        await prepare();
        const writes=g.wire.place,ref=await start();
        await g.wait(()=>g.movement.z>8.7);
        if(change){
          await place('stone');
          // 同一个服务器刻内两条命令可能只广播最终方块。确认角色已实际收到中间状态。
          await g.visibleBlock(point.x,point.y,point.z,'stone');
          await place();
        }else{
          const stop=await g.call('control_operations',{intent:'stop_motion'});
          assert.equal(stop.data.interruptedOperation.ref,ref);
        }
        const op=await g.done(ref);
        assert.equal(op.outcome,'partial',JSON.stringify(op));
        if(change)assert.equal(op.data.reason,'targetChanged');
        assert.equal(op.data.approach.sentToServer,true);
        assert.equal(op.data.approach.arrived,false);
        assert.equal(op.data.sentToServer,false);
        assert.equal(g.wire.place,writes);
        assert.equal(await window(),null);
        await g.sleep(550);
        const current=await position();
        assert.ok(current.z>origin.z&&current.z<14,JSON.stringify(current));
        await g.sleep(300);
        assert.deepEqual(await position(),current);
        await confirmStock(3);
      });
    }
    await g.scenario('近距默认与固定站位交互均无法据拒绝原因区分墙后的箱子和石头',async()=>{
      await g.reset();
      await g.command('fill 7 17 10 9 20 10 stone');
      await g.visibleBlock(8,18,10,'stone');
      await g.wait(()=>g.movement.x===origin.x&&g.movement.y===origin.y&&g.movement.z===origin.z);
      const before=g.movement.changes,writes=g.wire.place;
      try{
        for(const [index,target] of ['stone','chest'].entries()){
          await g.command('setblock 8 17 12 '+target);
          await g.set(35,'stick',index+1);
          assert.match(await g.command('execute if block 8 17 12 '+target),/Test passed/);
          for(const fixedPosition of [false,true]){
            const result=await g.done(await g.start('operate_block',{intent:'interact',x:8,y:17,z:12,fixedPosition}));
            assert.equal(result.outcome,'unmet');assert.equal(result.data.reason,'occluded');
            assert.equal(result.data.block,null);assert.equal(result.data.sentToServer,false);
          }
        }
        assert.equal(g.movement.changes,before);assert.equal(g.wire.place,writes);
        assert.deepEqual(await position(),origin);assert.equal(await window(),null);
      }finally{
        await g.command('fill 7 17 10 9 20 10 air');
        await g.command('setblock 8 17 12 air');
      }
    });
    await g.scenario('远箱被完整墙面遮挡时不披露目标，不移动或开窗',async()=>{
      await prepare();
      await g.command('fill 7 17 11 9 20 11 stone');
      await g.visibleBlock(8,18,11,'stone');
      const writes=g.wire.place,before=g.movement.changes;
      const op=await g.done(await start());
      assert.equal(op.outcome,'unmet');
      assert.equal(op.data.reason,'occluded');
      assert.equal(op.data.block,null);
      assert.equal(g.wire.place,writes);
      assert.equal(g.movement.changes,before);
      assert.deepEqual(await position(),origin);
      assert.equal(await window(),null);
    });
  }finally{
    await g.command('fill 7 17 11 9 20 11 air');
    await g.command('setblock '+block+' air');
    await g.command('fill 6 16 15 10 16 20 air');
  }
}
