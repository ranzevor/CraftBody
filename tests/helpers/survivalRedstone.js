import assert from 'node:assert/strict';

/** @typedef {Omit<import('../../src/contracts/redstone.js').RedstoneRequest,'x'|'y'|'z'>} Action */
/** @typedef {import('../../src/contracts/redstone.js').RedstoneValue} Value */

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testRedstone(g){
  const target={x:8,y:17,z:10},position='8 17 10',lever='lever[face=floor,facing=north,powered=false]';
  /** @param {string} state */
  const isBlock=async state=>/Test passed/.test(await g.command('execute if block '+position+' minecraft:'+state));
  /** @param {string} state */
  async function check(state){assert.ok(await isBlock(state),'服务器未读到 '+state);}
  /** @param {string} state @param {string} [upper] */
  async function setup(state,upper){
    await g.reset();
    await g.command('setblock '+position+' minecraft:'+state);
    if(upper)await g.command('setblock 8 18 10 minecraft:'+upper);
    await check(state);
    await g.visibleBlock(8,17,10,state.split('[')[0]);
    if(upper)await g.visibleBlock(8,18,10,upper.split('[')[0]);
    await g.set(35,'stick',1);
    assert.equal(await g.selected(),0);
  }
  /** @param {Action} action @param {string} [id] */
  const start=(action,id)=>g.start('operate_block',{intent:'redstone',...target,...action,timeoutMs:12000},id);
  /** @param {Action} action @param {Value} before @param {Value} after @param {number} interactions @param {string} [id] */
  async function complete(action,before,after,interactions,id){
    const writes=g.wire.place,ref=await start(action,id),op=await g.done(ref);
    assert.equal(op.state,'completed');assert.equal(op.outcome,'achieved');
    const data=op.data;
    assert.equal(data.operation,action.operation);assert.deepEqual(data.position,target);
    assert.equal(data.before,before);assert.equal(data.after,after);
    assert.equal(data.sentToServer,interactions>0);assert.equal(data.confirmedInteractions,interactions);
    assert.ok(['restored','unchanged'].includes(data.handStatus));
    assert.equal(data.reason,null);assert.equal(g.wire.place-writes,interactions);
    if(interactions){assert.equal(data.hand,'main');assert.ok(data.face);}
    if(action.operation==='pulse'){
      assert.equal(data.completedPulses,action.count??1);
      assert.equal(data.restored,true);
    }
    return ref;
  }
  /** @param {Action} action @param {string} reason */
  async function reject(action,reason){
    const before=g.wire.place,op=await g.done(await start(action));
    assert.equal(op.outcome,'unmet');assert.equal(op.data.reason,reason);
    assert.equal(op.data.sentToServer,false);assert.equal(op.data.confirmedInteractions,0);
    assert.equal(g.wire.place,before);
    return op.data;
  }

  await g.scenario('拉杆按状态开启，已达标不触发，重复切换请求只执行一次',async()=>{
    await setup(lever);
    const set={operation:/** @type {const} */('set_state'),state:true,face:/** @type {const} */('up')};
    await complete(set,false,true,1);await check('lever[powered=true]');
    await complete(set,true,true,0);await check('lever[powered=true]');
    const action={operation:/** @type {const} */('toggle')},id='redstone-toggle-once';
    const ref=await complete(action,true,false,1,id),writes=g.wire.place;
    await check(lever);
    assert.equal((await g.recover(id)).ref,ref);assert.equal(await start(action,id),ref);
    assert.equal((await g.done(ref)).outcome,'achieved');assert.equal(g.wire.place,writes);
    await check(lever);
  });

  await g.scenario('重复器由第三档经过第四和第一档到第二档',async()=>{
    await setup('repeater[delay=3,facing=north]');
    await complete({operation:'set_delay',delay:2},3,2,3);await check('repeater[delay=2]');
    await complete({operation:'set_delay',delay:2},2,2,0);await check('repeater[delay=2]');
  });

  await g.scenario('比较器在比较与减法模式间调整，重复设置不切换',async()=>{
    await setup('comparator[mode=compare,facing=north]');
    await complete({operation:'set_mode',mode:'subtract'},'compare','subtract',1);
    await check('comparator[mode=subtract]');
    await complete({operation:'set_mode',mode:'subtract'},'subtract','subtract',0);
    await complete({operation:'set_mode',mode:'compare'},'subtract','compare',1);
    await check('comparator[mode=compare]');
  });

  await g.scenario('石按钮按原版脉冲自动复位，拒绝自定义脉宽',async()=>{
    await setup('stone_button[face=floor,facing=north,powered=false]');
    await reject({operation:'pulse',durationMs:500},'buttonDurationFixed');
    const before=g.wire.place,ref=await start({operation:'pulse'});
    await g.wait(async()=>await isBlock('stone_button[powered=true]'));
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved');assert.equal(op.data.sentToServer,true);
    assert.equal(op.data.completedPulses,1);assert.equal(op.data.confirmedInteractions,1);
    assert.equal(op.data.restored,true);assert.equal(op.data.after,false);
    assert.equal(g.wire.place-before,1);
    await check('stone_button[powered=false]');
  });

  await g.scenario('拉杆连续两次脉冲只发出四次交互且恢复原状态',async()=>{
    await setup(lever);
    await complete({operation:'pulse',count:2,durationMs:350,intervalMs:150},false,false,4);
    await check(lever);
  });

  await g.scenario('首次拉杆脉冲供能后中断，仅执行一次原机关复位',async()=>{
    await setup(lever);
    const before=g.wire.place,ref=await start({operation:'pulse',count:2,durationMs:4000,intervalMs:100});
    await g.wait(async()=>await isBlock('lever[powered=true]'));
    await g.set(34,'stick',1);
    assert.equal(g.wire.place-before,1);
    const control=await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    assert.equal(control.data.changed,true);assert.equal(control.data.targetOperation.ref,ref);
    const op=await g.done(ref);
    assert.equal(op.state,'interrupted');assert.equal(op.outcome,'partial');
    assert.equal(op.data.sentToServer,true);assert.equal(op.data.reason,'cancelled');
    assert.equal(op.data.completedPulses,0);assert.equal(op.data.confirmedInteractions,2);
    assert.equal(op.data.restored,true);assert.equal(op.data.after,false);
    assert.equal(g.wire.place-before,2);await check(lever);
  });

  for(const block of ['oak_fence_gate','oak_trapdoor','oak_door']){
    await g.scenario('指定机关开闭并核对原格 '+block,async()=>{
      const door=block==='oak_door';
      try{
        await setup(block+'[facing=north,open=false'+(door?',half=lower':'')+']',
          door?'oak_door[facing=north,open=false,half=upper]':undefined);
        await complete({operation:'set_state',state:true},false,true,1);await check(block+'[open=true]');
        await complete({operation:'set_state',state:false},true,false,1);await check(block+'[open=false]');
      }finally{if(door)await g.command('setblock 8 18 10 air');}
    });
  }

  await g.scenario('有手持物时选择空快捷栏并切回，已达标时不换手',async()=>{
    await setup(lever);
    await g.set(36,'dirt',2);
    const before={...g.wire};
    const already=await complete({operation:'set_state',state:false},false,false,0);
    assert.equal((await g.done(already)).data.handStatus,'unchanged');
    assert.equal(g.wire.select,before.select);
    const toggled=await complete({operation:'toggle'},false,true,1);
    assert.equal((await g.done(toggled)).data.handStatus,'restored');
    await check('lever[powered=true]');
    assert.equal(await g.slot(36,'dirt'),2);assert.equal(await g.selected(),0);
    assert.equal(g.wire.select,before.select+2);assert.equal(g.wire.click,before.click);
  });

  await g.scenario('快捷栏全满时暂存原手物品并原样收回',async()=>{
    await setup(lever);
    for(let slot=36;slot<=44;slot++)await g.set(slot,'dirt',2);
    const clicks=g.wire.click;
    const toggled=await complete({operation:'toggle'},false,true,1);
    assert.equal((await g.done(toggled)).data.handStatus,'restored');
    await check('lever[powered=true]');
    assert.equal(g.wire.click,clicks+4);
    assert.equal(await g.slot(36,'dirt'),2);assert.equal(await g.stock('dirt'),18);
    await g.sync(9,null,0);assert.equal(await g.selected(),0);
  });

  await g.scenario('错误目标、指定副手和被遮挡的已达标拉杆均不交互',async()=>{
    await setup('stone');
    await reject({operation:'toggle'},'unsupportedTarget');await check('stone');
    await setup(lever);
    await reject({operation:'toggle',hand:'off'},'handUnsupported');await check(lever);
    try{
      await g.command('fill 8 17 9 8 18 9 stone');
      await g.visibleBlock(8,18,9,'stone');
      await g.wait(async()=>(await g.call('observe_world',{intent:'block',...target})).data.reason==='not_visible');
      await g.set(34,'stick',1);
      const hidden=await reject({operation:'set_state',state:false},'occluded');
      assert.deepEqual([hidden.block,hidden.before,hidden.after],[null,null,null]);await check(lever);
    }finally{await g.command('fill 8 17 9 8 18 9 air');}
  });
}
