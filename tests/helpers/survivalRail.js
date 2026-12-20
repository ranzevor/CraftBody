import assert from 'node:assert/strict';

/** @typedef {'straight'|'bend'|'up'|'down'} Layout */
/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testRail(g){
  const {command,player}=g,cart='@e[type=minecraft:minecart,tag=cb_rail,limit=1]';
  const other='@e[tag=cb_rail_other,limit=1]';
  const target={mode:'rail',x:13.5,y:17,z:10.5,distance:0.45};
  const bend={...target,x:12.5,z:14.5},up={...target,y:18};
  const request={intent:'reach',...target,launch:true,timeoutMs:9000};
  const preview=async(goal=target)=>(await g.call('observe_world',{intent:'route_preview',...goal})).data;
  /** @param {string} [selector] @param {'Pos'|'Motion'} [field] */
  async function position(selector=cart,field='Pos'){
    const line=await command('data get entity '+selector+' '+field);
    const value=line.match(/\[([-+\d.Ee]+)d, ([-+\d.Ee]+)d, ([-+\d.Ee]+)d\]/);
    assert.ok(value,line);return {x:Number(value[1]),y:Number(value[2]),z:Number(value[3])};
  }
  async function stopped(){
    const {x,y,z}=await position(cart,'Motion');
    assert.ok(Math.hypot(x,y,z)<0.001,JSON.stringify({x,y,z}));
  }
  async function vehicle(){
    const rider=await command('execute as '+player+' on vehicle if entity @s[type=minecraft:minecart,tag=cb_rail]');
    assert.match(rider,/Test passed/);
    const line=await command('data get entity '+cart+' UUID');
    const uuid=line.match(/\[I;\s*(?:-?\d+,\s*){3}-?\d+\]/);
    assert.ok(uuid,line);return uuid[0];
  }
  /** @param {string} at @param {string} block */
  async function checkBlock(at,block){
    const line=await command('execute if block '+at+' '+block);
    assert.match(line,/Test passed/,at+' '+block+' '+line);
  }
  /** @param {Layout|'occupied'} [layout] */
  async function remove(layout='straight'){
    if((await g.call('get_game_context',{intent:'player'})).data.player?.riding)
      await g.call('interact_entity',{intent:'dismount'});
    await command('kill '+cart);
    if(layout==='occupied'){
      await command('kill '+other);
      await command('fill 13 17 11 14 17 11 air');
    }
    if(layout==='bend'){
      await command('fill 12 17 11 12 17 15 air');
      await command('setblock 12 16 12 stone');
    }
    await command('fill 7 17 10 14 '+(layout==='down'?19:18)+' 10 air');
    await command('fill 7 16 10 14 16 10 stone');
    await g.reset();
  }
  /** @param {Layout} [layout] */
  async function station(layout='straight'){
    await g.reset();
    const y=layout==='down'?18:17,endY=layout==='up'?18:17;
    if(layout==='down')await command('fill 7 17 10 10 17 10 stone');
    if(layout==='up')await command('fill 12 17 10 14 17 10 stone');
    await command('setblock 7 '+y+' 10 stone');
    await command('setblock 7 '+(y+1)+' 10 stone_button[face=floor,facing=east]');
    const end=layout==='straight'?13:layout==='bend'?12:10;
    await command('fill 8 '+y+' 10 '+end+' '+y+' 10 rail[shape=east_west]');
    await command('setblock 8 '+y+' 10 powered_rail[shape=east_west]');
    await command('setblock 10 '+(y-1)+' 10 redstone_block');
    await command('setblock 10 '+y+' 10 powered_rail[shape=east_west]');
    if(layout==='bend'){
      await command('setblock 12 17 15 stone');
      await command('fill 12 17 11 12 17 14 rail[shape=north_south]');
      await command('setblock 12 17 10 rail[shape=south_west]');
      await command('setblock 12 16 12 redstone_block');
      await command('setblock 12 17 12 powered_rail[shape=north_south]');
      await command('setblock 12 17 14 powered_rail[shape=north_south]');
    }else{
      await command('setblock 14 '+endY+' 10 stone');
      if(layout!=='straight'){
        await command('fill 12 '+endY+' 10 13 '+endY+' 10 rail[shape=east_west]');
        await command('setblock 11 17 10 rail[shape='+(layout==='up'?'ascending_east':'ascending_west')+']');
      }
      await command('setblock 13 '+endY+' 10 powered_rail[shape=east_west]');
    }
    await command('summon minecart 8.5 '+(y+0.0625)+' 10.5 {Tags:["cb_rail"]}');
    await g.afterTicks(6);
    await g.wait(async()=>{
      const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:5,category:'vehicle',species:'minecart'});
      return page.data.entities.some((/** @type {any} */ row)=>row.species==='minecraft:minecart');
    });
    const op=await g.done(await g.start('interact_entity',{intent:'mount',nearest:'minecart',radius:5,fixedPosition:true}));
    assert.equal(op.outcome,'achieved',JSON.stringify(op));await g.afterTicks(6);
    assert.match(await command('execute as '+player+' on vehicle if entity @s[tag=cb_rail]'),/Test passed/);
    assert.ok(g.rest.events.some(line=>line.startsWith('riders ')),JSON.stringify(g.rest.events));
    const rider=await position(player),local=(await g.call('get_game_context',{intent:'player'})).data.player.position;
    assert.ok(Math.hypot(local.x-rider.x,local.y-rider.y,local.z-rider.z)<0.003,JSON.stringify({local,rider,events:g.rest.events}));
  }
  const carts=[['minecart','另一辆普通矿车'],['chest_minecart','运输矿车'],['hopper_minecart','漏斗矿车'],
    ['furnace_minecart','动力矿车'],['tnt_minecart','TNT 矿车'],['spawner_minecart','刷怪笼矿车'],
    ['command_block_minecart','命令方块矿车']];
  /** @param {string} species @param {string} tag @param {number} x */
  async function addCart(species,tag,x){
    const delay=species==='spawner_minecart'?',Delay:32767s':'';
    assert.match(await command('summon minecraft:'+species+' '+x+' 17.0625 10.5 {Tags:["'+tag+'"]'+delay+'}'),/Summoned/);
  }
  for(const [species] of carts){
    await g.scenario(species+' 按载具查询与回读，不混入生物，专用车不发乘坐交互',async()=>{
      await g.reset();
      const type='minecraft:'+species,selector='@e[type='+type+',tag=cb_rail_survey,limit=1]';
      try{
        await command('setblock 8 17 10 powered_rail[shape=east_west,powered=false]');
        await addCart(species,'cb_rail_survey',8.5);
        await g.afterTicks(6);
        const actual=await position(selector),before=g.wire.interact;
        const query={intent:'entities',shape:'sphere',radius:5,species};
        const page=(await g.call('observe_world',{...query,category:'vehicle'})).data;
        assert.equal(page.entities.length,1,JSON.stringify(page));assert.equal(page.coverage.complete,true);
        const entity=page.entities[0],{entityRef}=entity;
        assert.equal(entity.category,'vehicle');assert.equal(entity.species,type);
        assert.deepEqual(entity.position,actual);
        const read=(await g.call('observe_world',{intent:'entity',entityRef})).data;
        assert.equal(read.status,'observed');assert.deepEqual(read.entity,entity);
        const mobs=(await g.call('observe_world',{...query,category:'mob'})).data;
        assert.equal(mobs.status,'not_found');assert.equal(mobs.coverage.complete,true);
        if(species!=='minecart'){
          const op=await g.done(await g.start('interact_entity',{intent:'mount',entityRef,fixedPosition:true}));
          assert.equal(op.outcome,'unmet',JSON.stringify(op));assert.equal(op.data.sentToServer,false);
          assert.equal(op.data.mounted,null);assert.match(op.data.message,/普通矿车/);
        }
        assert.equal(g.wire.interact,before);assert.deepEqual(await position(selector),actual);
        assert.equal((await g.call('get_game_context',{intent:'player'})).data.player.riding,false);
        assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
      }finally{
        await command('kill '+selector);await command('setblock 8 17 10 air');await g.afterTicks(4);
      }
    });
  }
  await g.scenario('未上车时不发车，乘坐后预览不按按钮，断轨不驱动',async()=>{
    try{
      await g.reset();const before=g.wire.place;
      const missing=await g.done(await g.start('navigate',request));
      assert.equal(missing.outcome,'unmet');assert.equal(missing.data.sentToServer,false);
      await station();
      const route=await preview();
      assert.equal(route.route?.length,5,JSON.stringify(route));assert.equal(route.mode,'rail');
      await command('setblock 11 17 10 air');
      await g.afterTicks(4);
      assert.equal((await preview()).route,null);
      const blocked=await g.done(await g.start('navigate',request));
      assert.equal(blocked.outcome,'unmet');assert.equal(blocked.data.sentToServer,false);
      assert.equal(g.wire.place,before);assert.equal((await position()).x,8.5);
    }finally{await remove();}
  });
  await g.scenario('矿车按乘客实高检查低顶、车宽和等候发车时的体型变化',async()=>{
    const scale='attribute '+player+' minecraft:generic.scale base set ';
    try{
      await station();const before=g.wire.place,original=await vehicle();
      await command('setblock 11 20 10 stone');await g.afterTicks(4);
      assert.equal((await preview()).route?.length,5);
      await command(scale+'1.25');await g.afterTicks(6);
      const first=await position(player);
      assert.ok(first.y+Math.fround(1.8*1.25)<20,JSON.stringify(first));
      assert.equal((await preview()).route?.length,5);
      // 移开车站两端的挡块，单独核对车宽以外的乘客空间与顶部。
      await command('fill 7 17 10 7 18 10 air');await command('setblock 14 17 10 air');
      await command(scale+'2');await g.afterTicks(6);
      const scaled=await position(player);
      assert.ok(Math.abs(first.y-scaled.y-0.45)<0.003,JSON.stringify({first,scaled}));
      assert.ok(scaled.y+Math.fround(1.8*2)<20,JSON.stringify(scaled));
      assert.equal((await preview()).route?.length,5);
      await command(scale+'2.5');await g.afterTicks(6);
      const tall=await position(player);
      assert.ok(tall.y+Math.fround(1.8*2.5)>20,JSON.stringify(tall));
      assert.ok(Math.abs((await g.call('get_game_context',{intent:'player'})).data.player.position.y-tall.y)<0.003);
      assert.equal((await preview()).route,null);
      const blocked=await g.done(await g.start('navigate',{...request,launch:false}));
      assert.equal(blocked.outcome,'unmet',JSON.stringify(blocked));assert.equal(blocked.data.sentToServer,false);
      await command('setblock 11 20 10 air');await g.afterTicks(4);
      assert.equal((await preview()).route?.length,5);
      await command('setblock 11 19 11 stone');await g.afterTicks(4);
      assert.equal((await preview()).route,null);
      await command('setblock 11 19 11 air');await g.afterTicks(4);
      const ref=await g.start('navigate',{...request,launch:false});
      await g.wait(async()=>(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation.state==='running');
      await command(scale+'1');await g.afterTicks(4);
      const changed=await g.done(ref);
      assert.equal(changed.outcome,'unmet',JSON.stringify(changed));assert.equal(changed.data.arrived,false);
      assert.match(changed.data.message,/乘坐关系|体型/);
      assert.equal((await preview()).route?.length,5);
      assert.equal(await vehicle(),original);assert.equal(g.wire.place,before);
      assert.equal((await position()).x,8.5);
    }finally{
      await command(scale+'1');await command('setblock 11 20 10 air');await command('setblock 11 19 11 air');
      await g.afterTicks(5);await remove();
    }
  });
  await g.scenario('等待外部供电时停止矿车导航，不按键也不强制下车',async()=>{
    try{
      await station();
      const before=g.wire.place,initial=await position();
      const ref=await g.start('navigate',{...request,launch:false});
      await g.wait(async()=>(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation.state==='running');
      const stop=await g.call('control_operations',{intent:'stop_motion'});
      assert.equal(stop.data.interruptedOperation.ref,ref);
      const op=await g.done(ref);assert.equal(op.state,'interrupted');assert.notEqual(op.outcome,'achieved');
      assert.equal(op.data.sentToServer,false);assert.equal(op.data.arrived,false);
      assert.equal(g.wire.place,before);assert.deepEqual(await position(),initial);
      assert.match(await command('execute as '+player+' on vehicle if entity @s[tag=cb_rail]'),/Test passed/);
    }finally{await remove();}
  });
  await g.scenario('乘坐原矿车从站后按钮发车，到断电轨停稳，重复请求不再次按键',async()=>{
    try{
      await station();
      const button=(await g.call('observe_world',{intent:'interaction',x:7,y:18,z:10})).data;
      const feet=(await g.call('get_game_context',{intent:'player'})).data.player.position;
      assert.equal(button.reason,null,JSON.stringify({button,feet}));
      const before=g.wire.place,key='rail-depart',initial=await position();
      const ref=await g.start('navigate',request,key),op=await g.done(ref);
      const actual=await position();
      assert.equal(op.outcome,'achieved',JSON.stringify({op,initial,actual,clicks:g.wire.place-before}));
      assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
      assert.ok(Math.abs(actual.x-target.x)<=target.distance&&actual.x-initial.x>4);
      assert.ok(Math.hypot(op.data.position.x-actual.x,op.data.position.y-actual.y,op.data.position.z-actual.z)<0.003);
      assert.match(await command('execute as '+player+' on vehicle if entity @s[tag=cb_rail]'),/Test passed/);
      assert.equal(await g.start('navigate',request,key),ref);assert.equal((await g.recover(key)).ref,ref);
      const atStation=await g.done(await g.start('navigate',request));
      assert.equal(atStation.outcome,'achieved');assert.equal(atStation.data.sentToServer,false);
      assert.equal(g.wire.place,before+1);assert.deepEqual(await position(),actual);
    }finally{await remove();}
  });

  /** @param {'bend'|'up'|'down'|'parallel'} layout @param {string} [variant] */
  async function travel(layout,variant=''){
    const goal=layout==='bend'?bend:layout==='up'?up:target;
    const y=layout==='down'?18:17,key='rail-'+layout+variant;
    const brake=layout==='bend'?'12 17 14':'13 '+goal.y+' 10';
    const endState='powered_rail[powered=false,shape='+(layout==='bend'?'north_south':'east_west')+']';
    await checkBlock('8 '+y+' 10','powered_rail[powered=false,shape=east_west]');
    await checkBlock('10 '+y+' 10','powered_rail[powered=true,shape=east_west]');
    await checkBlock('7 '+(y+1)+' 10','stone_button[powered=false,face=floor]');
    await checkBlock(brake,endState);
    if(layout==='bend'){
      await checkBlock('12 17 10','rail[shape=south_west]');
      await checkBlock('12 17 12','powered_rail[powered=true,shape=north_south]');
    }
    if(layout==='up'||layout==='down')
      await checkBlock('11 17 10','rail[shape='+(layout==='up'?'ascending_east':'ascending_west')+']');

    const uuid=await vehicle(),initial=await position(),before=g.wire.place,dismounts=g.wire.dismount;
    assert.deepEqual(initial,{x:8.5,y:y+0.0625,z:10.5});await stopped();
    const plan=await preview(goal);
    assert.equal(plan.mode,'rail');assert.equal(plan.reason,null,JSON.stringify(plan));
    assert.ok(plan.route?.length,JSON.stringify(plan));
    const end=plan.route.at(-1);
    assert.deepEqual([Math.floor(end.x),end.y,Math.floor(end.z)],[Math.floor(goal.x),goal.y,Math.floor(goal.z)]);
    assert.equal(g.wire.place,before);assert.deepEqual(await position(),initial);

    const args={...request,...goal},ref=await g.start('navigate',args,key);
    const op=await g.done(ref),actual=await position();
    const details=JSON.stringify({op,initial,actual,clicks:g.wire.place-before});
    assert.equal(op.outcome,'achieved',details);assert.equal(op.state,'completed');
    assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
    assert.equal(g.wire.place,before+1,details);assert.equal(g.wire.dismount,dismounts);
    assert.deepEqual([Math.floor(actual.x),Math.floor(actual.y),Math.floor(actual.z)],
      [Math.floor(goal.x),goal.y,Math.floor(goal.z)],details);
    assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance,details);
    assert.ok(Math.abs(actual.y-initial.y-(goal.y-y))<0.003,details);
    assert.ok(layout==='bend'?actual.x-initial.x>3&&actual.z-initial.z>3:actual.x-initial.x>4,details);
    assert.ok(Math.hypot(op.data.position.x-actual.x,op.data.position.y-actual.y,op.data.position.z-actual.z)<0.003,details);
    await checkBlock(brake,endState);await stopped();
    await g.afterTicks(8);
    assert.deepEqual(await position(),actual);await stopped();
    assert.equal(await vehicle(),uuid);
    assert.equal((await g.recover(key)).ref,ref);
  }

  for(const [variant,label] of carts){
    await g.scenario(label+'占据制动站时拒绝预览和发车，同车移到相邻平行轨后允许通行',async()=>{
      try{
        await station();
        // 邻轨独立断电，不连接主线的供电段。两次请求之间只移动占轨车辆。
        await command('setblock 14 17 11 powered_rail[shape=east_west]');
        await command('setblock 13 17 11 powered_rail[shape=east_west]');
        await addCart(variant,'cb_rail_other',13.5);
        await g.afterTicks(7);
        for(const z of [10,11])await checkBlock('13 17 '+z,'powered_rail[shape=east_west,powered=false]');
        assert.match(await command('execute if entity @e[type=minecraft:'+variant+',tag=cb_rail_other]'),/Test passed/);
        const initial=await position(),uuid=await vehicle(),before=g.wire.place;
        assert.deepEqual(await position(other),{x:13.5,y:17.0625,z:10.5});
        const plan=await preview();
        assert.equal(plan.route,null,JSON.stringify(plan));assert.equal(plan.reason,'obstructed');
        const op=await g.done(await g.start('navigate',request,'rail-occupied-'+variant));
        assert.equal(op.outcome,'unmet',JSON.stringify(op));
        assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,false);
        assert.equal(g.wire.place,before);await checkBlock('7 18 10','stone_button[powered=false]');
        assert.deepEqual(await position(),initial);assert.equal(await vehicle(),uuid);
        await command('tp '+other+' 13.5 17.0625 11.5');await g.afterTicks(7);
        const adjacent=await position(other);
        assert.deepEqual(adjacent,{x:13.5,y:17.0625,z:11.5});
        await travel('parallel',variant);
        assert.deepEqual(await position(other),adjacent);assert.equal(await vehicle(),uuid);
      }finally{await remove('occupied');}
    });
  }
  for(const [layout,label] of /** @type {const} */([
    ['bend','经 L 形弯轨向南'],['up','沿东向坡轨上升一格'],['down','沿东向坡轨下降一格']
  ])){
    await g.scenario('普通矿车'+label+'，原车在断电动力轨停稳',async()=>{
      try{await station(layout);await travel(layout);}
      finally{await remove(layout);}
    });
  }
}
