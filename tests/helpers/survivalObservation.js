import assert from 'node:assert/strict';

/** @typedef {import('../../src/contracts/kernel.js').Position} Position */
/** @typedef {import('../../src/contracts/block-observation.js').BlockObservation} Result */

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testObservation(g){
  const wall={x:8,y:18,z:10},target={x:8,y:18,z:11};
  /** @param {Position} p */
  const coords=p=>[p.x,p.y,p.z].join(' ');
  /** @param {Position} p @param {string} block */
  async function verify(p,block){
    assert.match(await g.command('execute if block '+coords(p)+' '+block),/Test passed/);
  }
  /** @param {Position} p @param {string} block */
  async function place(p,block){
    await g.command('setblock '+coords(p)+' '+block);
    await verify(p,block);
  }
  /** @param {'Pos'|'Rotation'} key */
  async function vector(key){
    const response=await g.command('data get entity '+g.player+' '+key);
    const row=response.match(/:\s*\[([^\]\r\n]+)\]\s*$/m);
    assert.ok(row,response);
    const values=row[1].split(',').map(v=>Number(v.trim().replace(/[df]$/i,'')));
    assert.equal(values.length,key==='Pos'?3:2);assert.ok(values.every(Number.isFinite));
    return values;
  }
  async function pose(){
    const current=(await g.call('get_game_context',{intent:'player'})).data.player.position;
    assert.deepEqual([current.x,current.y,current.z],[8.5,17,8.5]);
    const position=await vector('Pos'),rotation=await vector('Rotation');
    assert.deepEqual(position,[8.5,17,8.5]);
    return {position,rotation,current};
  }
  /** @param {string} label @param {()=>Promise<void>} run @param {boolean} [faceSouth] */
  async function scenario(label,run,faceSouth=false){
    await g.scenario(label,async()=>{
      await g.reset();
      if(faceSouth){
        const view=await g.call('control_motion',{intent:'orient',yaw:0,pitch:0});
        assert.equal(view.outcome,'achieved');
        await g.wait(async()=> (await vector('Rotation')).every(n=>n===0));
      }
      const before=await pose(),wire={...g.wire};
      try{
        await run();
        assert.deepEqual(await pose(),before);
        assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
        assert.deepEqual(g.wire,wire);
      }finally{
        await g.command('setblock '+coords(wall)+' air');
        await g.command('setblock '+coords(target)+' air');
      }
    });
  }
  /** @param {Position} position @returns {Promise<Result>} */
  async function read(position){
    const response=await g.call('observe_world',{intent:'block',...position});
    assert.equal(response.kind,'result');assert.equal(response.outcome,'achieved');
    return response.data;
  }
  /** @param {Position} position @param {string} block */
  async function visible(position,block){
    await g.wait(async()=>(await read(position)).block===block);
    assert.deepEqual(await read(position),{position,dimension:'minecraft:overworld',block,
      face:block==='minecraft:air'?null:'north',reason:null,coverage:{strategy:'direct_line_of_sight',complete:true}});
    await verify(position,block);
  }
  /** @param {Position} position @param {Result['reason']} reason */
  async function unavailable(position,reason){
    assert.deepEqual(await read(position),{position,dimension:'minecraft:overworld',block:null,face:null,reason,
      coverage:{strategy:'direct_line_of_sight',complete:false}});
  }

  await scenario('工作台、熔炉与合成器按外观辨认，遮挡及替换后不保留旧工作站',async()=>{
    /** @param {string} block @param {string|null} station @param {object} [fields] */
    async function check(block,station,fields={}){
      await place(target,block);
      await visible(target,block);
      const result=await g.call('observe_world',{intent:'workstation',...target});
      assert.equal(result.kind,'result');assert.equal(result.outcome,'achieved');
      assert.deepEqual(result.data,{observation:await read(target),workstation:station,lit:null,
        bottleCount:null,triggered:null,crafting:null,...fields});
    }
    await check('minecraft:crafting_table','crafting_table');
    await check('minecraft:furnace[facing=north,lit=false]','furnace',{lit:false});
    await g.command('item replace block '+coords(target)+' container.0 with minecraft:raw_iron 2');
    await place(wall,'minecraft:stone');await visible(wall,'minecraft:stone');
    await unavailable(target,'not_visible');
    const hidden=await g.call('observe_world',{intent:'workstation',...target});
    assert.deepEqual(hidden.data,{observation:await read(target),workstation:null,lit:null,
      bottleCount:null,triggered:null,crafting:null});
    await place(wall,'minecraft:air');await visible(target,'minecraft:furnace[facing=north,lit=false]');
    const view=await g.call('observe_world',{intent:'workstation',...target});
    assert.equal(view.data.workstation,'furnace');assert.equal(view.data.lit,false);
    assert.equal(JSON.stringify(view).includes('raw_iron'),false);
    assert.match(await g.command('data get block '+coords(target)+' Items[{Slot:0b}].count'),/: 2\s*$/m);
    await g.command('item replace block '+coords(target)+' container.0 with minecraft:air');
    await check('minecraft:crafter[crafting=false,orientation=north_up,triggered=false]','crafter',
      {crafting:false,triggered:false});
    await check('minecraft:stone',null);
  });

  await scenario('酿造台只按可见瓶位计数，空瓶不被读作配方、进度或实际原料',async()=>{
    await place(target,'minecraft:brewing_stand');
    /** @param {number} count */
    async function verifyBottles(count){
      const block='minecraft:brewing_stand[has_bottle_0='+(count>=1)+',has_bottle_1=false,has_bottle_2='+(count===2)+']';
      await verify(target,block);
      await g.wait(async()=>(await read(target)).block===block);
      const result=await g.call('observe_world',{intent:'workstation',...target});
      assert.equal(result.outcome,'achieved');
      assert.deepEqual(result.data,{observation:await read(target),workstation:'brewing_stand',
        lit:null,bottleCount:count,crafting:null,triggered:null});
    }
    await verifyBottles(0);
    for(const [slot,item,count] of /** @type {const} */([[0,'glass_bottle',1],[2,'potion',2],[2,'air',1],[0,'air',0]])){
      await g.command('item replace block '+coords(target)+' container.'+slot+' with minecraft:'+item);
      await g.afterTicks();
      await verifyBottles(count);
    }
  });

  await scenario('单格纯观察石头、泥土与实际空气，角色位置和视角不变',async()=>{
    for(const block of ['minecraft:stone','minecraft:dirt','minecraft:air']){
      await place(wall,block);await visible(wall,block);
    }
  });

  await scenario('箱体只显示可见属性，墙后箱子与泥土均不泄漏，移墙后可读',async()=>{
    const chest='minecraft:chest[facing=east,type=single,waterlogged=false]';
    await place(wall,'minecraft:air');await place(target,chest);
    await g.command('item replace block '+coords(target)+' container.0 with minecraft:bread 2');
    await visible(target,chest);
    await place(wall,'minecraft:stone');await visible(wall,'minecraft:stone');
    await unavailable(target,'not_visible');
    await verify(target,chest);
    assert.match(await g.command('execute if items block '+coords(target)+' container.0 minecraft:bread'),/Test passed, count: 2/);
    await g.command('item replace block '+coords(target)+' container.0 with minecraft:air');
    await place(target,'minecraft:dirt');await place(wall,'minecraft:dirt');await visible(wall,'minecraft:dirt');
    await unavailable(target,'not_visible');
    await place(wall,'minecraft:air');await visible(target,'minecraft:dirt');
  });

  await scenario('维度越界、射线范围外与未加载列分别返回未知',async()=>{
    await unavailable({...target,y:-65},'out_of_bounds');
    await unavailable({...target,y:320},'out_of_bounds');
    await unavailable({...target,z:74},'out_of_range');
    await unavailable({...target,z:72},'not_loaded');
  });

  /** @param {import('../../src/contracts/block-scan.js').BlockScanRequest} scope
   * @returns {Promise<import('../../src/contracts/block-scan.js').BlockScanResult>} */
  async function scan(scope){
    const response=await g.call('observe_world',{intent:'blocks',...scope});
    assert.equal(response.outcome,'achieved');
    return response.data;
  }
  await scenario('区域扫描按原半径续查，可见格不重复，遮挡后的同类方块不计入',async()=>{
    const side={...wall,x:9};
    try{
      await place(target,'minecraft:dirt');await place(side,'minecraft:dirt');await place(wall,'minecraft:stone');
      // 等布景的方块与光照更新送出后再取第一页，续查仍严格绑定原世界版本。
      await g.afterTicks(4);
      await visible(wall,'minecraft:stone');
      await g.wait(async()=>(await read(side)).block==='minecraft:dirt');
      await unavailable(target,'not_visible');
      const query={...wall,shape:/** @type {const} */('box'),radius:1,verticalRadius:0,names:['stone','dirt'],limit:1};
      const first=await scan(query);
      assert.equal(first.status,'found');assert.equal(first.coverage.truncated,true);
      assert.deepEqual(first.blocks.map(row=>row.position),[wall]);
      const entries=[...first.blocks],seen=new Set();
      let current=first;
      while(current.nextCursor){
        const cursor=current.nextCursor;
        assert.ok(!seen.has(cursor)&&seen.size<9);seen.add(cursor);
        const args={...query,cursor};
        await g.sleep(75);
        current=await scan(args);
        assert.deepEqual(await scan(args),current);
        entries.push(...current.blocks);
      }
      assert.deepEqual(entries.map(row=>row.position),[wall,side]);
      assert.equal(current.status,'found');assert.equal(current.coverage.complete,false);
      assert.ok(current.coverage.reasons.includes('not_visible'));assert.equal(current.coverage.truncated,false);
      await verify(target,'minecraft:dirt');await verify(side,'minecraft:dirt');await verify(wall,'minecraft:stone');
      const cursor=first.nextCursor;
      assert.ok(cursor);
      await place(wall,'minecraft:air');
      await visible(target,'minecraft:dirt');
      await assert.rejects(scan({...query,cursor}),/CURSOR_EXPIRED/);
    }finally{await g.command('setblock '+coords(side)+' air');}
  });
  await scenario('区域零半径分别核对无匹配、看不到和真实空气',async()=>{
    await place(wall,'minecraft:stone');await visible(wall,'minecraft:stone');
    const empty=await scan({...wall,shape:'sphere',radius:0,keyword:'dirt'});
    assert.equal(empty.status,'not_found');assert.equal(empty.coverage.complete,true);
    const hidden=await scan({...target,shape:'cylinder',radius:0,verticalRadius:0,names:['air']});
    assert.equal(hidden.status,'inconclusive');assert.equal(hidden.coverage.complete,false);
    assert.ok(hidden.coverage.reasons.includes('not_visible'));assert.deepEqual(hidden.blocks,[]);
    await place(wall,'minecraft:air');await visible(wall,'minecraft:air');
    const air=await scan({...wall,shape:'sphere',radius:0,names:['minecraft:air']});
    assert.equal(air.status,'found');assert.equal(air.coverage.complete,true);
    assert.deepEqual(air.blocks,[{position:wall,block:'minecraft:air',face:null}]);
  });

  /** @param {import('../../src/contracts/interaction-observation.js').InteractionTarget} p
   * @returns {Promise<import('../../src/contracts/interaction-observation.js').InteractionObservation>} */
  async function interaction(p){
    const response=await g.call('observe_world',{intent:'interaction',...p});
    assert.equal(response.outcome,'achieved');
    assert.deepEqual(response.data.position,{x:p.x,y:p.y,z:p.z});
    return response.data;
  }
  await scenario('交互条件区分直视、需要转向、指定面与超距，查询不改变视角',async()=>{
    const side={x:10,y:18,z:8},far={...target,z:15};
    try{
      await place(wall,'minecraft:stone');await visible(wall,'minecraft:stone');
      const front=await interaction({...wall,face:'north'});
      assert.equal(front.reason,null);assert.equal(front.withinReach,true);
      assert.equal(front.needsTurn,false);assert.equal(front.face,'north');
      const back=await interaction({...wall,face:'south'});
      assert.equal(back.reason,'face_unreachable');assert.equal(back.face,null);
      assert.equal(back.withinReach,true);assert.equal(back.needsTurn,null);
      await place(side,'minecraft:stone');
      await g.wait(async()=>(await read(side)).block==='minecraft:stone');
      const glance=await interaction(side);
      assert.equal(glance.reason,null);assert.equal(glance.withinReach,true);assert.equal(glance.needsTurn,true);
      await place(far,'minecraft:stone');
      assert.equal((await interaction(far)).reason,'not_visible');
      await place(wall,'minecraft:air');await visible(far,'minecraft:stone');
      const distant=await interaction(far);
      assert.equal(distant.withinReach,false);assert.equal(distant.reason,'out_of_reach');assert.equal(distant.needsTurn,null);
    }finally{
      await g.command('setblock '+coords(side)+' air');
      await g.command('setblock '+coords(far)+' air');
    }
  },true);
  await scenario('实体遮挡期间单格与交互条件均不透露后方目标',async()=>{
    await place(wall,'minecraft:stone');await visible(wall,'minecraft:stone');
    const selector='@e[type=minecraft:armor_stand,tag=CraftBodySight]';
    try{
      await g.command('summon armor_stand 8.5 17 9.15 {NoGravity:1b,Tags:["CraftBodySight"]}');
      assert.match(await g.command('execute if entity '+selector),/Test passed/);
      await g.wait(async()=>(await read(wall)).reason==='not_visible');
      const hidden=await interaction(wall);
      assert.equal(hidden.reason,'not_visible');
      assert.deepEqual([hidden.withinReach,hidden.face,hidden.needsTurn],[null,null,null]);
    }finally{await g.command('kill '+selector);}
    await visible(wall,'minecraft:stone');
    assert.equal((await interaction(wall)).withinReach,true);
  },true);

  /** @param {Position} p @returns {Promise<import('../../src/contracts/redstone-observation.js').RedstoneObservation>} */
  async function state(p){
    const response=await g.call('observe_world',{intent:'redstone',...p});
    assert.equal(response.kind,'result');assert.equal(response.outcome,'achieved');
    assert.deepEqual(response.data.position,p);
    return response.data;
  }
  await scenario('红石灯亮灭与墙后未知分别读回，不推断信号强度',async()=>{
    const below={...target,y:17};
    try{
      await place(below,'minecraft:redstone_block');
      await place(target,'minecraft:redstone_lamp[lit=true]');
      await g.wait(async()=>(await state(target)).lit===true);
      const lamp=await state(target);
      assert.equal(lamp.kind,'lamp');assert.equal(lamp.powered,null);assert.equal(lamp.power,null);
      await place(wall,'minecraft:stone');await visible(wall,'minecraft:stone');
      const hidden=await state(target);
      assert.equal(hidden.reason,'not_visible');
      assert.equal(hidden.lit,null);assert.equal(hidden.block,null);assert.equal(hidden.kind,null);
      assert.equal((await state(wall)).reason,'not_redstone');
      await place(below,'minecraft:air');
      await place(wall,'minecraft:air');
      await g.wait(async()=>(await state(target)).lit===false);
      await verify(target,'minecraft:redstone_lamp[lit=false]');
    }finally{await g.command('setblock '+coords(below)+' air');}
  });
  await scenario('独立读回红石线强度 0、15、0',async()=>{
    const wire={x:8,y:17,z:10},source={x:9,y:17,z:10};
    try{
      await place(wire,'minecraft:redstone_wire[power=0]');
      for(const power of [0,15,0]){
        await place(source,power?'minecraft:redstone_block':'minecraft:air');
        await g.wait(async()=>(await state(wire)).power===power);
        const value=await state(wire);
        assert.equal(value.kind,'wire');assert.equal(value.powered,null);
        await verify(wire,'minecraft:redstone_wire[power='+power+']');
      }
    }finally{
      await g.command('setblock '+coords(source)+' air');
      await g.command('setblock '+coords(wire)+' air');
    }
  });
}
