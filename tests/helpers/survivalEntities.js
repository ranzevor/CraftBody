import assert from 'node:assert/strict';

/** @typedef {import('../../src/contracts/entity-observation.js').EntitiesRequest} Scope */
/** @typedef {import('../../src/contracts/entity-observation.js').EntitiesResult} Page */
/** @typedef {import('../../src/contracts/entity-observation.js').EntityResult} Reading */

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testMount(g){
  const tag='cb_mount',selector='@e[tag='+tag+',limit=1]';
  const riding=async()=> (await g.call('get_game_context',{intent:'player'})).data.player?.riding;
  /** @param {string} ref */
  async function boarded(ref){
    const result=await g.done(ref);
    const vehicle=await g.command('execute as '+g.player+' on vehicle if entity @s[tag='+tag+']');
    const observed=await riding();
    const info=JSON.stringify({events:g.rest.events,vehicle,observed});
    assert.equal(result.outcome,'achieved',info);
    assert.equal(observed,true,info);assert.match(vehicle,/Test passed/,info);
    assert.ok(g.rest.events.some(line=>line.startsWith('riders ')),info);
    return result;
  }
  /** @param {'boat'|'minecart'} type @param {number} z */
  async function spawn(type,z){
    await g.command('summon minecraft:'+type+' 8.5 17 '+z+' {Tags:["'+tag+'"]}');
    await g.afterTicks(5);
    const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:8,category:'vehicle',species:type});
    const vehicle=page.data.entities.find((/** @type {any} */ item)=>item.species==='minecraft:'+type);
    assert.ok(vehicle,JSON.stringify(page.data));return vehicle.entityRef;
  }
  async function clear(){
    if(await riding())await g.call('interact_entity',{intent:'dismount'});
    await g.command('kill @e[tag='+tag+']');await g.afterTicks(3);
  }
  for(const type of /** @type {const} */(['boat','minecart'])){
    await g.scenario('乘坐普通 '+type+'，确认本人、原载具与重复请求',async()=>{
      await g.reset();const before=g.wire.interact;
      try{
        const entityRef=await spawn(type,10.5);
        const args={intent:'mount',...type==='boat'?{entityRef}:{nearest:type,radius:5},fixedPosition:true,timeoutMs:6000};
        const key='mount-'+type,ref=await g.start('interact_entity',args,key);
        const done=await boarded(ref);
        assert.equal(done.data.sentToServer,true);
        assert.equal(done.data.mounted,true);assert.equal(done.data.entityRef,entityRef);assert.equal(done.data.approach,null);
        assert.equal(await g.start('interact_entity',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        assert.equal(g.wire.interact,before+1);
        assert.equal((await g.call('interact_entity',{intent:'dismount'})).data.dismounted,true);
        assert.equal(await riding(),false);
      }finally{await clear();}
    });
  }
  await g.scenario('远处载具原地拒绝，允许走近则到达后乘坐同一矿车',async()=>{
    await g.reset();const before=g.wire.interact;
    try{
      const entityRef=await spawn('minecart',14.5);
      const args={intent:'mount',entityRef,timeoutMs:14000};
      const fixed=await g.done(await g.start('interact_entity',{...args,fixedPosition:true}));
      assert.equal(fixed.outcome,'unmet');assert.equal(fixed.data.sentToServer,false);assert.equal(fixed.data.approach,null);
      assert.equal(g.wire.interact,before);
      const done=await boarded(await g.start('interact_entity',args));
      assert.equal(done.data.entityRef,entityRef);assert.equal(done.data.mounted,true);
      assert.equal(done.data.approach.arrived,true);assert.equal(done.data.approach.sentToServer,true);
      assert.equal(g.wire.interact,before+1);
    }finally{await clear();}
  });
  await g.scenario('已移除的车辆引用不指向原地新车，缺少目标不发包',async()=>{
    await g.reset();const before=g.wire.interact;
    const missing=await g.done(await g.start('interact_entity',{intent:'mount',nearest:'minecart',radius:4}));
    assert.equal(missing.outcome,'unmet');assert.equal(missing.data.sentToServer,false);
    try{
      const entityRef=await spawn('minecart',10.5);
      await g.command('kill '+selector);await g.afterTicks(4);
      assert.notEqual(await spawn('minecart',10.5),entityRef);
      const replaced=await g.done(await g.start('interact_entity',{intent:'mount',entityRef}));
      assert.equal(replaced.outcome,'unmet');assert.equal(replaced.data.sentToServer,false);
      assert.equal(g.wire.interact,before);assert.equal(await riding(),false);
    }finally{await clear();}
  });
}

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testDismount(g){
  const args={intent:'dismount',timeoutMs:5000},selector='@e[tag=cb_ride,limit=1]';
  const riding=async()=> (await g.call('get_game_context',{intent:'player'})).data.player?.riding;
  const seated=()=>g.command('execute as '+g.player+' on vehicle if entity @s[tag=cb_ride]');
  await g.scenario('未乘坐时下车直接返回，不发送载具输入',async()=>{
    await g.reset();const before=g.wire.dismount;
    assert.equal(await riding(),false);
    const answer=await g.call('interact_entity',args);
    assert.equal(answer.kind,'result');assert.equal(answer.outcome,'achieved');
    assert.equal(answer.data.wasRiding,false);assert.equal(answer.data.reason,'alreadyDismounted');
    assert.equal(answer.data.sentToServer,false);assert.equal(g.wire.dismount,before);
  });
  for(const type of ['minecart','boat']){
    await g.scenario('直接离开 '+type+'，核实服务端乘坐关系和重复请求',async()=>{
      await g.reset();const before=g.wire.dismount;
      try{
        await g.command('summon minecraft:'+type+' 8.5 17 9.5 {Tags:["cb_ride"]}');
        await g.afterTicks(3);
        await g.command('ride '+g.player+' mount '+selector);
        await g.wait(async()=>await riding()===true);
        assert.match(await seated(),/Test passed/);
        const key='dismount-'+type;
        const answer=await g.call('interact_entity',args,key);
        assert.equal(answer.kind,'result');assert.equal(answer.outcome,'achieved');
        assert.equal(answer.data.wasRiding,true);assert.equal(answer.data.sentToServer,true);assert.equal(answer.data.dismounted,true);
        await g.wait(async()=>await riding()===false);
        assert.match(await g.command('execute if entity '+selector),/Test passed/);
        assert.doesNotMatch(await seated(),/Test passed/);
        assert.deepEqual(await g.call('interact_entity',args,key),answer);
        assert.equal((await g.call('interact_entity',args)).data.reason,'alreadyDismounted');
        assert.equal(g.wire.dismount,before+1);
      }finally{
        await g.command('kill @e[tag=cb_ride]');
        await g.afterTicks(3);
      }
    });
  }
}

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testEntities(g){
  const dimension='minecraft:overworld',tag='cb_visible';
  /** @type {Scope} */
  const near={shape:'sphere',radius:7};
  /** @param {Scope} input @returns {Promise<Page>} */
  async function scan(input){
    const result=await g.call('observe_world',{intent:'entities',...input});
    assert.equal(result.kind,'result');assert.equal(result.outcome,'achieved');
    return result.data;
  }
  /** @param {string} entityRef @returns {Promise<Reading>} */
  async function read(entityRef){
    const result=await g.call('observe_world',{intent:'entity',entityRef});
    assert.equal(result.kind,'result');assert.equal(result.outcome,'achieved');
    return result.data;
  }
  /** @param {Scope} filter */
  async function first(filter){
    let page=await scan(filter);
    await g.wait(async()=>{
      if(page.entities.length)return true;
      page=await scan(filter);
      return page.entities.length>0;
    }).catch(error=>{throw Error(error.message+' '+JSON.stringify(page));});
    assert.equal(page.dimension,dimension);assert.equal(page.status,'found');
    assert.equal(page.center?.x,8.5);assert.equal(page.center?.z,8.5);
    assert.ok(page.center&&Math.abs(page.center.y-18.62)<1e-5);
    return page.entities[0];
  }
  /** @param {string} type @param {string} point @param {string} name @param {string} [extra] */
  async function spawn(type,point,name,extra=''){
    const nbt='{NoGravity:1b,NoAI:1b,Tags:["'+tag+'"],CustomName:\'{"text":"'+name+'"}\',CustomNameVisible:1b'+extra+'}';
    const result=await g.command('summon minecraft:'+type+' '+point+' '+nbt);
    assert.match(result,/Summoned new/);
    assert.match(await g.command('execute if entity @e[tag='+tag+',name='+name+']'),/Test passed/);
  }
  async function clear(){
    await g.command('kill @e[tag='+tag+']');
    await g.command('kill @e[type=item]');
    await g.command('fill 7 17 10 9 20 11 air');
  }
  /** @param {string} title @param {()=>Promise<void>} test */
  async function scenario(title,test){
    await g.scenario(title,async()=>{
      await g.reset();
      await g.wait(()=>g.movement.x===8.5&&g.movement.y===17&&g.movement.z===8.5);
      const wire={...g.wire},changes=g.movement.changes;
      const position=await g.command('data get entity '+g.player+' Pos');
      const rotation=await g.command('data get entity '+g.player+' Rotation');
      try{
        await test();
        assert.deepEqual(g.wire,wire);assert.equal(g.movement.changes,changes);
        for(const [field,before] of [['Pos',position],['Rotation',rotation]]){
          const after=await g.command('data get entity '+g.player+' '+field);
          const expected=before.match(/:\s*(\[[^\]\r\n]+\])\s*$/m),actual=after.match(/:\s*(\[[^\]\r\n]+\])\s*$/m);
          assert.ok(expected&&actual);
          assert.equal(actual[1],expected[1]);
        }
      }finally{await clear();}
    });
  }
  await scenario('可见实体按分类、名称和种类查询，实体引用只返回同一实例',async()=>{
    await spawn('cow','10.5 17 11.5','Moss');
    const row=await first({...near,species:'cow',category:'mob',name:'Moss'});
    assert.deepEqual(row,{entityRef:row.entityRef,category:'mob',species:'minecraft:cow',name:'Moss',item:null,
      position:{x:10.5,y:17,z:11.5}});
    assert.deepEqual(await read(row.entityRef),{dimension,status:'observed',entity:row});
    const other=await scan({...near,name:'moss'});
    assert.equal(other.status,'not_found');assert.equal(other.coverage.complete,true);
    assert.deepEqual((await scan({...near,radius:2})).entities,[]);
    await g.command('kill @e[tag='+tag+']');
    await g.wait(async()=>(await read(row.entityRef)).status==='expired');
    await spawn('cow','10.5 17 11.5','Moss');
    const replacement=await first({...near,name:'Moss'});
    assert.notEqual(replacement.entityRef,row.entityRef);
    assert.deepEqual(await read(row.entityRef),{status:'expired',dimension:null,entity:null});
  });
  const samples={cat:'',rabbit:'',wolf:'',goat:'',slime:',Size:0',magma_cube:',Size:0',
    phantom:',Size:2,Invulnerable:1b',polar_bear:'',warden:''};
  for(const [species,extra] of Object.entries(samples)){
    await scenario('普通生物按名称读取，隔墙后不可见，移除遮挡可复查 '+species,async()=>{
      await spawn(species,'8.5 17 11.5','Fern',extra);
      if(extra)assert.match(await g.command('data get entity @e[tag='+tag+',limit=1] Size'),
        species==='phantom'?/: 2\s*$/m:/: 0\s*$/m);
      const row=await first({...near,category:'mob',species,name:'Fern'});
      assert.equal(row.species,'minecraft:'+species);assert.equal(row.category,'mob');
      assert.deepEqual(row.position,{x:8.5,y:17,z:11.5});
      assert.equal((await read(row.entityRef)).status,'observed');
      await g.command('fill 7 17 10 9 20 10 stone');
      await g.wait(async()=>(await read(row.entityRef)).status==='not_visible');
      assert.deepEqual((await scan({...near,species})).entities,[]);
      await g.command('fill 7 17 10 9 20 10 air');
      await g.wait(async()=>(await read(row.entityRef)).status==='observed');
      assert.deepEqual((await read(row.entityRef)).entity,row);
    });
  }

  await scenario('村民离开视线后可观察石头和交互面，进入视线时保留未知，无关实体仍可见',async()=>{
    const target={x:8,y:18,z:10};
    const selector='type=minecraft:villager,tag='+tag;
    await g.command('setblock 8 18 10 stone');
    assert.match(await g.command('execute if block 8 18 10 stone'),/Test passed/);
    await spawn('villager','13.5 17 9.5','Cedar');
    const villager=await first({...near,category:'mob',species:'villager',name:'Cedar'});
    await spawn('cow','5.5 17 11.5','Fern');
    const cow=await first({...near,species:'cow',name:'Fern'});
    const interaction=async()=>(await g.call('observe_world',{intent:'interaction',...target,face:'north'})).data;
    async function clearView(){
      await g.visibleBlock(target.x,target.y,target.z,'stone');
      const view=await interaction();
      assert.deepEqual([view.reason,view.withinReach,view.face],[null,true,'north']);
      assert.deepEqual((await read(cow.entityRef)).entity,cow);
    }
    /** @param {number} x @param {number} z */
    async function moveVillager(x,z){
      await g.command('tp @e['+selector+'] '+x+' 17 '+z);
      assert.match(await g.command('execute positioned '+x+' 17 '+z+' if entity @e['+selector+',distance=..0.01]'),/Test passed/);
      await g.wait(async()=>{
        const p=(await read(villager.entityRef)).entity?.position;
        return p?.x===x&&p.z===z;
      });
    }
    await clearView();
    await moveVillager(8.5,9.25);
    const blocked=(await g.call('observe_world',{intent:'block',...target})).data;
    assert.deepEqual([blocked.reason,blocked.block,blocked.coverage.complete],['not_synced',null,false]);
    const view=await interaction();
    assert.deepEqual([view.reason,view.withinReach,view.face],['not_synced',null,null]);
    assert.deepEqual((await read(cow.entityRef)).entity,cow);
    await moveVillager(13.5,9.5);
    await clearView();
  });
  await scenario('实体被墙遮挡或处于隐形状态时不返回位置和名称，拆墙后复查原引用',async()=>{
    await spawn('armor_stand','8.5 17 12.5','Oak');
    await spawn('armor_stand','5.5 17 9.5','Hidden',',Invisible:1b');
    const row=await first({...near,name:'Oak'});
    assert.equal(row.category,'decoration');
    assert.deepEqual((await scan({...near,name:'Hidden'})).entities,[]);
    await g.command('fill 7 17 10 9 20 10 stone');
    await g.wait(async()=>(await read(row.entityRef)).status==='not_visible');
    assert.deepEqual(await read(row.entityRef),{dimension,status:'not_visible',entity:null});
    assert.deepEqual((await scan(near)).entities,[]);
    await g.command('fill 7 17 10 9 20 10 air');
    await g.wait(async()=>(await read(row.entityRef)).status==='observed');
    assert.deepEqual((await read(row.entityRef)).entity,row);
  });
  await scenario('下半砖上方只露出盔甲架头部可复查，补全遮挡后不再返回实例',async()=>{
    await spawn('armor_stand','8.5 17 12.5','Maple');
    const row=await first({...near,name:'Maple'});
    await g.command('setblock 8 17 11 stone');
    await g.command('setblock 8 18 11 stone_slab[type=bottom]');
    await g.set(35,'stick',1);
    assert.match(await g.command('execute if block 8 18 11 stone_slab[type=bottom]'),/Test passed/);
    assert.deepEqual((await read(row.entityRef)).entity,row);
    assert.deepEqual((await scan({...near,name:'Maple'})).entities,[row]);
    await g.command('setblock 8 18 11 stone_slab[type=double]');
    await g.wait(async()=>(await read(row.entityRef)).status==='not_visible');
    assert.deepEqual((await scan({...near,name:'Maple'})).entities,[]);
  });
  await scenario('圆柱与长方体区分边角，游标绑定筛选条件和实体实例',async()=>{
    await spawn('armor_stand','6.5 17 9.5','Elm');
    await spawn('armor_stand','11.5 17 11.5','Pine');
    /** @type {Scope} */
    const box={shape:'box',radius:3,verticalRadius:2,category:'decoration',limit:1};
    await first({...box,name:'Pine'});
    const page=await scan(box);
    assert.equal(page.entities[0].name,'Elm');assert.equal(page.coverage.truncated,true);
    assert.ok(page.nextCursor);
    const cursor=page.nextCursor;
    await assert.rejects(scan({...box,radius:4,cursor}),/INVALID_CURSOR/);
    const second=await scan({...box,cursor});
    assert.equal(second.entities[0].name,'Pine');assert.equal(second.nextCursor,null);
    assert.deepEqual(await scan({...box,cursor}),second);
    const round=await scan({...box,shape:'cylinder',limit:8});
    assert.deepEqual(round.entities.map(row=>row.name),['Elm']);
    await g.command('kill @e[tag='+tag+',name=Pine]');
    await g.wait(async()=>(await read(second.entities[0].entityRef)).status==='expired');
    await assert.rejects(scan({...box,cursor}),/CURSOR_EXPIRED/);
  });
  await scenario('可见面包掉落物由实际物品组件确认，复查不拾取或消费',async()=>{
    await spawn('item','12.5 18 8.5','Loaf',',PickupDelay:32767s,Motion:[0d,0d,0d],Item:{id:"minecraft:bread",count:1}');
    const row=await first({...near,category:'item',species:'minecraft:item'});
    assert.equal(row.item,'minecraft:bread');
    assert.deepEqual((await read(row.entityRef)).entity,row);
    assert.equal(await g.stock('minecraft:bread'),0);
    assert.match(await g.command('execute if entity @e[tag='+tag+',nbt={Item:{id:"minecraft:bread",count:1}}]'),/Test passed/);
  });
}
