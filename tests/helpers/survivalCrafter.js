import assert from 'node:assert/strict';

function logGrid(){
  return Array.from({length:9},(_,i)=>i===0?{item:'oak_log',count:1}:i===4?{item:'oak_log',count:2}:null);
}

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testBlockedGrid(g){
  await g.scenario('合成器已收到第一格原料但回包缺失，未知时不重发或继续布料',async()=>{
    await g.reset();await g.command('setblock 8 17 10 crafter');await g.visibleBlock(8,17,10,'crafter');
    await g.set(9,'oak_log',3);
    const args={intent:'configure',x:8,y:17,z:10,grid:logGrid(),timeoutMs:13000};
    const before={...g.wire},resume=g.holdAfterClick(2),key='blocked-grid';
    try{
      const ref=await g.start('operate_workstation',args,key);
      await g.wait(()=>g.wire.click===before.click+2,10000);await g.afterTicks(2);
      assert.match(await g.command('data get block 8 17 10 Items[{Slot:0b}]'),/minecraft:oak_log/);
      await g.call('control_operations',{intent:'interrupt',operationRef:ref});
      const op=await g.done(ref);assert.equal(op.outcome,'unknown',JSON.stringify(op));
      assert.equal(op.error.code,'EFFECT_UNCONFIRMED');assert.equal(op.data.matchedSlots,null);
      assert.deepEqual(op.data.changedSlots,[]);assert.equal((await g.recover(key)).ref,ref);
      assert.equal(await g.start('operate_workstation',args,key),ref);
      assert.equal(g.wire.click,before.click+2);assert.equal(g.wire.configure,before.configure);
      assert.equal(g.wire.drop,before.drop);assert.equal(g.wire.close,before.close);
    }finally{resume();}
  });
}

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} [pending] */
export async function testCrafter(g,pending=false){
  const point={x:8,y:17,z:10},key='crafter-target';
  const target={intent:'configure',workstation:'crafter',...point,timeoutMs:13000};
  /** @param {number} [z] */
  async function prepare(z=10){
    await g.reset();
    await g.command('setblock 8 17 '+z+' crafter');
    await g.visibleBlock(8,17,z,'crafter');g.rest.events.length=0;g.rest.menu.length=0;g.rest.watchLayout=false;
  }
  /** @param {number[]} expected @param {number} [z] */
  async function disabled(expected,z=10){
    const state=await g.command('data get block 8 17 '+z+' disabled_slots');
    const list=state.match(/\[I;\s*([0-9, ]*)\]/);
    assert.ok(list,state);
    assert.deepEqual(list[1].trim()?list[1].split(',').map(Number).sort((a,b)=>a-b):[],expected);
  }
  const events=()=>g.rest.events.filter(s=>/^(setting|configure|slots|layout) /.test(s));
  /** @param {object} input @param {string} [id] */
  async function configure(input,id){
    const ref=await g.start('operate_workstation',input,id);
    const op=await g.done(ref,24500);
    return {ref,op};
  }
  /** @param {typeof g.wire} before @param {number} count */
  async function closed(before,count){
    assert.equal(g.wire.place,before.place+1);
    assert.equal(g.wire.configure,before.configure+count);
    assert.equal(g.wire.click,before.click);assert.equal(g.wire.drop,before.drop);
    assert.equal(g.wire.close,before.close+1);
    assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
  }
  if(pending){
    await g.scenario('合成器开关已到服但回执缺失，不标记成功或重发下一格',async()=>{
      await prepare();
      const args={...target,slots:{1:false,4:false}},before={...g.wire};
      const resume=g.holdAfter('configure');
      try{
        const ref=await g.start('operate_workstation',args,key);
        await g.wait(()=>g.wire.configure===before.configure+1,10000);await g.afterTicks(2);
        await disabled([1]);await g.call('control_operations',{intent:'interrupt',operationRef:ref});
        const op=await g.done(ref);
        assert.equal(op.outcome,'unknown',JSON.stringify(op));assert.equal(op.error.code,'EFFECT_UNCONFIRMED');
        assert.equal(op.data.matchedSlots,null);assert.deepEqual(op.data.changedSlots,[]);
        assert.equal((await g.recover(key)).ref,ref);assert.equal(await g.start('operate_workstation',args,key),ref);
        assert.equal(g.wire.configure,before.configure+1);assert.equal(g.wire.click,before.click);await disabled([1]);
      }finally{resume();}
    });
    return;
  }
  await g.scenario('合成器停用和重新启用指定空格，重复请求与已达布局均不重复调节',async()=>{
    await prepare();g.rest.watchLayout=true;
    await g.set(9,'apple',1);await g.set(44,'bread',2);
    const args={...target,slots:{0:false,4:false,8:true}},before={...g.wire};
    const {op,ref}=await configure(args,key);
    assert.equal(op.outcome,'achieved',JSON.stringify({op,events:events(),wire:g.wire}));
    g.rest.watchLayout=false;
    assert.ok(events().includes('slots 46')&&events().includes('layout 9=1,44=2'),JSON.stringify(events()));
    assert.equal(await g.slot(9,'apple'),1);assert.equal(await g.slot(44,'bread'),2);
    await g.sync(9,'apple',1);await g.sync(44,'bread',2);
    assert.deepEqual(op.data.changedSlots,[0,4]);assert.deepEqual(op.data.remainingSlots,[]);
    assert.equal(op.data.matchedSlots,3);assert.equal(op.data.access,'closed');assert.equal(op.data.sentToServer,true);
    await disabled([0,4]);await closed(before,2);
    assert.deepEqual(events().filter(s=>s.startsWith('configure ')),['configure 0 0','configure 4 0']);
    const after={...g.wire};
    assert.equal((await g.recover(key)).ref,ref);
    assert.equal(await g.start('operate_workstation',{...args,slots:{8:true,4:false,0:false}},key),ref);
    assert.deepEqual(g.wire,after);
    const unchanged=await configure(args);
    assert.equal(unchanged.op.outcome,'achieved');assert.equal(unchanged.op.data.sentToServer,false);
    assert.deepEqual(unchanged.op.data.changedSlots,[]);await closed(after,0);
    const prior={...g.wire},resume=await configure({...target,slots:{4:true}});
    assert.equal(resume.op.outcome,'achieved');assert.deepEqual(resume.op.data.changedSlots,[4]);
    await closed(prior,1);await disabled([0]);
  });
  await g.scenario('合成器停用前先核对全部槽位，有物品时原料和其他开关都不动',async()=>{
    await prepare();
    await g.command('item replace block 8 17 10 container.4 with minecraft:stone 2');
    await g.afterTicks(2);
    const before={...g.wire};
    const {op}=await configure({...target,slots:{1:false,4:false}});
    assert.equal(op.outcome,'unmet',JSON.stringify({op,events:events()}));assert.equal(op.data.reason,'invalidSlots');
    await closed(before,0);await disabled([]);
    assert.match(await g.command('data get block 8 17 10 Items[{Slot:4b}]'),/minecraft:stone/);
    assert.equal(await g.stock('stone'),0);
  });
  await g.scenario('合成器内已有可合成的原木时只调整空槽，末尾预览不能算作入包',async()=>{
    await prepare();
    await g.command('item replace block 8 17 10 container.4 with minecraft:oak_log 2');
    await g.afterTicks(2);g.rest.watchLayout=true;
    const before={...g.wire};
    const {op}=await configure({...target,slots:{1:false}});
    g.rest.watchLayout=false;
    assert.equal(op.outcome,'achieved',JSON.stringify({op,events:events()}));
    assert.ok(events().includes('layout 4=2,45=4'),JSON.stringify(events()));
    assert.deepEqual(op.data.changedSlots,[1]);await closed(before,1);await disabled([1]);
    const item=await g.command('data get block 8 17 10 Items[{Slot:4b}]');
    assert.match(item,/minecraft:oak_log/);assert.match(item,/count: 2/);
    assert.equal(await g.stock('oak_log'),0);assert.equal(await g.stock('oak_planks'),0);
    await g.sync(44,null,0);
  });
  await g.scenario('按原操作只读合成器，保留原料、独立预览和停用格，后续改料不改写读数',async()=>{
    await prepare();await g.command('item replace block 8 17 10 container.4 with minecraft:oak_log 2');
    const change=await configure({...target,slots:{0:false,8:false}});
    assert.equal(change.op.outcome,'achieved');await disabled([0,8]);
    const args={intent:'workstation',...point},before={...g.wire};
    const ref=await g.start('access_object',args,'read-crafter'),op=await g.done(ref,22000);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.access,'closed');
    assert.equal(op.data.block,'minecraft:crafter');assert.equal(op.data.sentToServer,true);
    await closed(before,0);
    const query={intent:'workstation',operationRef:ref};
    const value=(await g.call('query_rules',query)).data;
    assert.equal(value.scope,'window_options');assert.equal(value.workstation,'crafter');assert.equal(value.operationRef,ref);
    assert.equal(value.powered,false);assert.deepEqual(value.disabledSlots,[0,8]);
    assert.deepEqual(value.grid,Array.from({length:9},(_,i)=>i===4?{item:'minecraft:oak_log',count:2,hasComponentChanges:false}:null));
    assert.deepEqual(value.preview,{item:'minecraft:oak_planks',count:4,hasComponentChanges:false});
    await disabled([0,8]);assert.match(await g.command('data get block 8 17 10 Items[{Slot:4b}]'),/minecraft:oak_log/);
    const after={...g.wire};
    await g.command('item replace block 8 17 10 container.4 with minecraft:stone 1');
    assert.deepEqual((await g.call('query_rules',query)).data,value);
    assert.equal(await g.start('access_object',args,'read-crafter'),ref);assert.deepEqual(g.wire,after);
    const locked=await g.start('access_object',{...args,workstation:'beacon'});
    assert.equal((await g.done(locked,18000)).outcome,'unmet');assert.deepEqual(g.wire,after);
    const next=await g.start('access_object',{...args,workstation:'crafter'});
    assert.equal((await g.done(next,18000)).outcome,'achieved');await closed(after,0);
    const update=(await g.call('query_rules',{...query,operationRef:next})).data;
    assert.equal(update.grid[4].item,'minecraft:stone');
    assert.deepEqual(update.preview,{item:'minecraft:stone_button',count:1,hasComponentChanges:false});
    assert.equal(await g.stock('stone_button'),0);
    await g.command('item replace block 8 17 10 container.4 with minecraft:air');
    const prior={...g.wire},empty=await g.start('access_object',args);
    assert.equal((await g.done(empty,18000)).outcome,'achieved');await closed(prior,0);
    const last=(await g.call('query_rules',{...query,operationRef:empty})).data;
    assert.deepEqual(last.grid,Array(9).fill(null));assert.deepEqual(last.disabledSlots,[0,8]);assert.equal(last.preview,null);
  });
  await g.scenario('合成器供电期间不调节槽位，也不接触物品或触发其他机关',async()=>{
    await prepare();
    try{
      await g.command('setblock 9 17 10 redstone_block');await g.afterTicks(12);
      const before={...g.wire};
      const {op}=await configure({...target,slots:{3:false}});
      assert.equal(op.outcome,'unmet',JSON.stringify(op));assert.equal(op.data.reason,'invalidLayout');
      assert.deepEqual(g.wire,before);await disabled([]);
    }finally{await g.command('setblock 9 17 10 air');}
  });
  await g.scenario('合成器第一格写出后中断，只接收该格的迟到确认并归还窗口',async()=>{
    await prepare();
    const before={...g.wire},resume=g.holdAfter('configure'),args={...target,slots:{2:false,7:false}};
    let ref;
    try{
      ref=await g.start('operate_workstation',args,'crafter-stop');
      await g.wait(()=>g.wire.configure===before.configure+1,10000);
      await g.call('control_operations',{intent:'interrupt',operationRef:ref});
    }finally{resume();}
    const op=await g.done(ref);
    assert.equal(op.outcome,'partial',JSON.stringify({op,events:events()}));
    assert.deepEqual(op.data.changedSlots,[2]);assert.equal(op.data.matchedSlots,1);assert.deepEqual(op.data.remainingSlots,[7]);
    await disabled([2]);await closed(before,1);
    assert.equal(await g.start('operate_workstation',args,'crafter-stop'),ref);
    assert.equal(g.wire.configure,before.configure+1);
  });
  /** @param {number} index @param {string} item @param {number} count */
  async function material(index,item,count){
    const content=await g.command('data get block 8 17 10 Items[{Slot:'+index+'b}]');
    assert.ok(content.includes('minecraft:'+item),content);
    assert.equal(Number(content.match(/count: (\d+)/)?.[1]),count,content);
  }
  /** @param {typeof g.wire} before @param {number} toggles @param {number} clicks */
  async function transferred(before,toggles,clicks){
    assert.equal(g.wire.click,before.click+clicks);
    await closed({...before,click:g.wire.click},toggles);
  }
  await g.scenario('整盘布料先启用输入再分栈，撤回进背包后才停用，操作重读不重复写入',async()=>{
    await prepare();await g.set(9,'oak_log',3);
    const prior=await configure({...target,disabledSlots:[4]});
    assert.equal(prior.op.outcome,'achieved',JSON.stringify(prior.op));await disabled([4]);
    const before={...g.wire};
    const args={...target,grid:logGrid(),disabledSlots:[8]};
    g.rest.watchLayout=true;g.rest.menu.length=0;
    const {op,ref}=await configure(args,'place-grid');
    g.rest.watchLayout=false;
    assert.equal(op.outcome,'achieved',JSON.stringify({op,changes:g.rest.menu}));
    assert.equal(g.rest.menu.filter(value=>value.startsWith('full ')).length,1,JSON.stringify(g.rest.menu));
    assert.ok(g.rest.menu.includes('set 3 -1/-1=3'),JSON.stringify(g.rest.menu));
    assert.match(g.rest.menu.filter(value=>value.startsWith('click '))[1],/^click 3 \d+\/0 button 1$/);
    assert.equal(op.data.matchedSlots,9);assert.deepEqual(op.data.remainingSlots,[]);
    assert.deepEqual(op.data.changedSlots,[0,4,8]);assert.equal(op.data.sentToServer,true);
    await transferred(before,2,3);await disabled([8]);await material(0,'oak_log',1);await material(4,'oak_log',2);
    assert.equal(await g.stock('oak_log'),0);assert.equal(await g.stock('oak_planks'),0);
    const after={...g.wire};
    assert.equal((await g.recover('place-grid')).ref,ref);
    assert.equal(await g.start('operate_workstation',args,'place-grid'),ref);assert.deepEqual(g.wire,after);
    const same=await configure(args);assert.equal(same.op.outcome,'achieved');
    assert.equal(same.op.data.sentToServer,false);assert.deepEqual(same.op.data.changedSlots,[]);await closed(after,0);
    const filled={...g.wire},clear=await configure({...target,grid:Array(9).fill(null),disabledSlots:[0,4,8]});
    assert.equal(clear.op.outcome,'achieved',JSON.stringify({op:clear.op,events:events(),wire:g.wire}));
    await transferred(filled,2,4);await disabled([0,4,8]);
    assert.match(await g.command('data get block 8 17 10 Items'),/\[\]/);
    assert.equal(await g.stock('oak_log'),3);assert.equal(await g.stock('oak_planks'),0);
    const open=await configure({...target,disabledSlots:[]});assert.equal(open.op.outcome,'achieved');await disabled([]);
  });
  await g.scenario('原料不足、超堆叠或同名组件歧义不动开关，样本锁定后只装入目标变体',async()=>{
    await prepare();await g.set(9,'stone',1);await g.set(44,'stone[repair_cost=3]',2);
    assert.equal((await configure({...target,slots:{4:false}})).op.outcome,'achieved');
    /** @param {object} value */
    const args=value=>({...target,grid:Array.from({length:9},(_,i)=>i===4?value:null)});
    for(const [input,reason] of /** @type {const} */([
      [{item:'stone',count:1},'ambiguousItem'],[{item:'stone',count:3,likeSlot:44},'quantityMismatch'],
      [{item:'stone',count:65,likeSlot:9},'capacityExceeded'],[{item:'stone',count:1,likeSlot:10},'itemMismatch']
    ])){
      const before={...g.wire};
      const {op}=await configure(args(input));
      assert.equal(op.outcome,'unmet',JSON.stringify(op));assert.equal(op.data.reason,reason,JSON.stringify(op));
      assert.equal(op.data.sentToServer,false);await closed(before,0);await disabled([4]);
    }
    const before={...g.wire};
    g.rest.watchLayout=true;g.rest.menu.length=0;
    const put=await configure(args({item:'minecraft:stone',count:2,likeSlot:44}));
    g.rest.watchLayout=false;
    assert.equal(put.op.outcome,'achieved',JSON.stringify({op:put.op,changes:g.rest.menu}));await transferred(before,1,2);
    assert.equal(await g.slot(9,'stone'),1);assert.equal(await g.slot(44,'stone'),0);
    await material(4,'stone',2);await disabled([]);
    assert.match(await g.command('data get block 8 17 10 Items[{Slot:4b}]'),/minecraft:repair_cost.{1,5}3/);
  });
  for(const after of [1,2]){
    await g.scenario('布料第 '+after+' 击写出后中断，按迟到回包只归还剩余光标，不再装下一格',async()=>{
      await prepare();await g.set(9,'oak_log',3);
      const before={...g.wire},resume=g.holdAfterClick(after),id='crafter-transfer-'+after;
      const args={...target,grid:logGrid()};
      let ref;
      try{
        ref=await g.start('operate_workstation',args,id);
        await g.wait(()=>g.wire.click===before.click+after,10000);
        await g.call('control_operations',{intent:'interrupt',operationRef:ref});
      }finally{resume();}
      const op=await g.done(ref);
      const stored=after===2?1:0;
      assert.equal(await g.stock('oak_log'),3-stored,JSON.stringify(op));
      if(stored)await material(0,'oak_log',stored);
      else assert.match(await g.command('data get block 8 17 10 Items'),/\[\]/);
      await transferred(before,0,after+1);
      assert.equal(op.outcome,'partial',JSON.stringify(op));
      assert.equal(op.data.reason,'cancelled');assert.equal(op.data.sentToServer,true);
      assert.deepEqual(op.data.changedSlots,stored?[0]:[]);
      assert.equal(await g.start('operate_workstation',args,id),ref);assert.equal(g.wire.click,before.click+after+1);
    });
  }
  await g.scenario('远处合成器尊重固定站位，允许走近时只停用目标格',async()=>{
    await prepare(15);
    try{
      const before={...g.wire},args={...target,z:15,slots:{8:false},timeoutMs:20000};
      const denied=await configure({...args,fixedPosition:true});
      assert.equal(denied.op.outcome,'unmet');assert.deepEqual(g.wire,before);
      const {op}=await configure(args);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.approach.arrived,true);
      await disabled([8],15);await closed(before,1);
    }finally{await g.command('setblock 8 17 15 air');}
  });
}
