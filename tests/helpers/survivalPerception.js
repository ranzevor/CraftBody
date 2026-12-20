import assert from 'node:assert/strict';

/** @typedef {import('./survivalGame.js').SurvivalGame} Game */
/** @param {Game} g */
export async function testPerception(g){
  const group='@e[tag=cb_perception]';
  /** @param {string} species @param {number} x @param {number} z */
  async function spawn(species,x,z){
    const name=species==='cow'?',CustomName:\'{"text":"Moss"}\',CustomNameVisible:1b':'';
    assert.match(await g.command('summon minecraft:'+species+' '+x+' 17 '+z+
      ' {NoAI:1b,NoGravity:1b,Silent:1b,Tags:["cb_perception"]'+name+'}'),/Summoned new/);
  }
  /** @param {object} args */
  const identify=async args=>(await g.call('observe_world',{intent:'resolve',...args})).data;
  const danger=async()=>(await g.call('observe_world',{intent:'danger'})).data;
  /** @param {string} title @param {()=>Promise<void>} run */
  async function check(title,run){
    await g.scenario(title,async()=>{
      await g.reset();await g.command('kill '+group);await g.afterTicks(4);
      // 中继从握手完成后才计数，先等第一份实际坐标包，再判断只读观察期间是否移动。
      await g.wait(async()=>g.movement.x===8.5&&g.movement.y===17&&g.movement.z===8.5);
      const counts={...g.wire},before=g.movement.changes;
      try{
        await run();
        assert.deepEqual(g.wire,counts);assert.equal(g.movement.changes,before);
        assert.match(await g.command('data get entity '+g.player+' Pos'),/\[8\.5d, 17\.0d, 8\.5d\]/);
      }finally{
        await g.command('kill '+group);
        await g.command('fill 7 17 10 9 20 11 air');
      }
    });
  }
  /** @param {object} fields */
  const region=async fields=>{
    const result=await g.call('observe_world',{intent:'region',...fields});
    assert.equal(result.outcome,'achieved');
    return /** @type {import('../../src/contracts/region.js').RegionPage} */(result.data);
  };
  /** @param {number} spacing @param {string} [cursor] */
  const lighting=async(spacing,cursor)=>{
    const input={intent:'lighting_preview',radius:3,minDistanceBetweenTorches:spacing,...(cursor?{cursor}:{})};
    const result=await g.call('observe_world',input);
    assert.equal(result.outcome,'achieved');
    return /** @type {import('../../src/contracts/lighting-preview.js').LightingPage} */(result.data);
  };
  async function targetLight(){
    const first=await lighting(1);assert.ok(first.nextCursor);
    const second=await lighting(1,first.nextCursor);
    const column=second.columns.find(row=>row.x===8&&row.z===10);
    const surface=column?.surfaces.find(row=>row.y===17);
    assert.ok(surface,JSON.stringify(column));
    return surface;
  }
  await check('相邻区块光源只改变本区块方块光，区域游标失效，普通方块续查仍有效',async()=>{
    const target={x:8,y:17,z:10},scope={...target,radius:4};
    await g.wait(async()=>g.light.updates>0&&g.light.block===0);
    const dark=await region(scope);
    assert.ok(dark.nextCursor);
    assert.equal(dark.columns[0].blockLight,g.light.block);
    assert.deepEqual(await targetLight(),{y:17,blockLight:0,canPlace:true,selected:true});
    const plain={intent:'blocks',x:8,y:16,z:10,radius:1,shape:'box',verticalRadius:0,limit:1,names:['stone']};
    const before=await g.call('observe_world',plain);
    assert.ok(before.data.nextCursor);
    // 通过正式会话重新取得整列光照。角色不借控制台移动，也不在产品里自动重连。
    async function refresh(){
      const updates=g.light.updates;
      await g.call('control_session',{intent:'disconnect'});
      await g.wait(async()=>(await g.call('get_game_context',{intent:'connection'})).data.state==='idle');
      await g.call('control_session',{intent:'connect'});
      await g.wait(async()=>(await g.call('get_game_context',{intent:'connection'})).data.ready&&g.light.updates>updates,45000);
      // ready 先于周边列全部收齐。本次半径与视线边缘可能跨到 Z=16，先核对两列可见格。
      await g.visibleBlock(8,16,10,'stone');
      await g.visibleBlock(8,18,16,'air');
      await g.visibleBlock(16,18,10,'air');
      await g.afterTicks(4);
    }
    const changes=g.light.updates;
    try{
      await g.command('setblock 16 17 10 glowstone');
      assert.match(await g.command('execute if block 16 17 10 minecraft:glowstone'),/Test passed/);
      await g.afterTicks(6);
      await assert.rejects(region({...scope,cursor:dark.nextCursor}),/CURSOR_EXPIRED/);
      const stale=await region(scope);
      if(g.light.updates===changes){
        assert.equal(stale.columns[0].blockLight,null);
        assert.deepEqual(await targetLight(),{y:17,blockLight:null,canPlace:true,selected:false});
      }
      const next=await g.call('observe_world',{...plain,cursor:before.data.nextCursor});
      assert.equal(next.outcome,'achieved');
      assert.equal(next.data.blocks[0]?.block,'minecraft:stone');
      await refresh();
      const fresh=await region(scope);
      assert.equal(fresh.columns.length,8,JSON.stringify(fresh));
      assert.equal(fresh.columns[0].blockLight,g.light.block);
      assert.equal(fresh.columns[0].blockLight,7);
      assert.deepEqual(await targetLight(),{y:17,blockLight:7,canPlace:true,selected:false});
    }finally{
      await g.command('setblock 16 17 10 air');
      await g.afterTicks(6);
    }
    await refresh();
    const restored=await region(scope);
    assert.equal(g.light.block,0);
    assert.equal(restored.columns.length,8,JSON.stringify(restored));
    assert.equal(restored.columns[0].blockLight,0);
  });
  await check('照明预览按圆形检查 29 列，排除当前占位，跨页保持最小间距并累计用量',async()=>{
    const occupied={x:8,z:8};
    for(const distance of [1,3]){
      let page=await lighting(distance);
      assert.deepEqual(page.center,{...occupied,y:17});
      assert.equal(page.radius,3);
      assert.ok(page.nextCursor);
      await assert.rejects(lighting(2,page.nextCursor),/INVALID_CURSOR/);
      const columns=new Set();
      /** @type {{x:number,z:number}[]} */const selected=[];
      for(;;){
        for(const {x,z,surfaces} of page.columns){
          const key=x+','+z;
          assert.ok(!columns.has(key));columns.add(key);
          assert.ok((x-8)**2+(z-8)**2<=9);
          assert.equal(surfaces.length,1,JSON.stringify({x,z,surfaces}));
          const surface=surfaces[0];
          assert.equal(surface.y,17);assert.equal(surface.blockLight,0);
          assert.equal(surface.canPlace,x!==8||z!==8);
          const enough=selected.every(p=>(p.x-x)**2+(p.z-z)**2>=distance**2);
          assert.equal(surface.selected,surface.canPlace&&enough);
          if(surface.selected)selected.push({x,z});
        }
        assert.equal(page.estimatedTorches,selected.length);
        assert.equal(page.complete,false);assert.equal(page.reason,'not_visible');
        if(!page.nextCursor)break;
        /** @type {string} */const cursor=page.nextCursor;
        page=await lighting(distance,cursor);
        assert.deepEqual(await lighting(distance,cursor),page);
      }
      assert.equal(columns.size,29);
      if(distance===1)assert.equal(selected.length,28);
      else assert.ok(selected.length>1&&selected.length<28);
    }
    assert.match(await g.command('execute if block 8 17 10 air'),/Test passed/);
    assert.equal(await g.stock('torch'),0);
  });
  await check('区域分析核实平台、遮挡与稳定续查，81 列只走一遍',async()=>{
    const query={radius:4,mode:'topography'};
    let page=await region(query);
    assert.deepEqual(page.center,{x:8,y:17,z:8});
    assert.equal(page.dimension,'minecraft:overworld');
    const seen=new Set(),sites=new Set();
    for(;;){
      assert.equal(page.mode,'topography');
      assert.equal(page.radius,4);
      for(const column of page.columns){
        const key=column.x+','+column.z;
        assert.ok(!seen.has(key));seen.add(key);
        assert.equal(column.groundY,16,JSON.stringify(column));
        assert.equal(column.waterY,null);
        assert.equal(column.complete,false);
        assert.equal(column.foundation,undefined);
      }
      for(const p of page.candidates){
        assert.equal(p.y,17);sites.add(p.x+','+p.z);
      }
      assert.equal(page.complete,false);
      assert.equal(page.reason,'not_visible');
      if(!page.nextCursor)break;
      const next={...query,cursor:page.nextCursor};
      page=await region(next);
      assert.deepEqual(await region(next),page);
    }
    assert.equal(seen.size,81);
    assert.equal(sites.size,25);
    assert.ok(sites.has('8,8'));
    assert.match(await g.command('execute if block 8 16 8 minecraft:stone'),/Test passed/);
  });
  await check('庇护分析只报告已见顶板，遮挡后的地基保持未知，换条件和撤顶使续查失效',async()=>{
    const target={x:8,y:17,z:10},query={...target,radius:4,mode:'shelter_analysis'};
    await g.command('setblock 8 20 10 stone');
    await g.visibleBlock(8,20,10,'stone');
    await g.afterTicks(4);
    const page=await region(query);
    assert.ok(page.nextCursor);
    const first=page.columns[0];
    assert.equal(first.groundY,16);
    assert.equal(first.roofY,20);
    assert.deepEqual(first.foundation,Array(6).fill(null));
    assert.equal(first.waterY,undefined);
    assert.deepEqual(page.candidates,[]);
    await assert.rejects(region({...query,mode:'full',cursor:page.nextCursor}),/INVALID_CURSOR/);
    await g.command('setblock 8 20 10 air');await g.visibleBlock(8,20,10,'air');
    await assert.rejects(region({...query,cursor:page.nextCursor}),/CURSOR_EXPIRED/);
    const fresh=await region({...target,radius:4});
    assert.equal(fresh.mode,'full');
    assert.equal(fresh.columns[0].roofY,null);
    assert.equal(fresh.columns[0].waterY,null);
  });
  /** @param {object} input */
  async function placements(input){
    const answer=await g.call('observe_world',{intent:'build_preview',...input});
    assert.equal(answer.outcome,'achieved');
    return /** @type {import('../../src/contracts/build-preview.js').PlacementPage} */(answer.data);
  }
  /** @param {object} input */
  async function firstCandidate(input){
    let page=await placements(input),count=0;
    while(!page.candidates.length&&page.nextCursor){
      assert.ok(++count<24);
      page=await placements({...input,cursor:page.nextCursor});
    }
    return page;
  }
  await check('放置预览在石台排除自身占位，按面与距离筛选，核对参考面和结果上限',async()=>{
    const scope={radius:1,maxVerticalDiff:0,faceFilter:'up'};
    const candidates=[];
    let page=await placements(scope),pages=0;
    for(;;){
      assert.deepEqual(page.center,{x:8,y:17,z:8});
      assert.equal(page.dimension,'minecraft:overworld');
      candidates.push(...page.candidates);
      if(!page.nextCursor)break;
      assert.ok(++pages<24);
      const next={...scope,cursor:page.nextCursor};
      page=await placements(next);
      assert.deepEqual(await placements(next),page);
    }
    assert.ok(page.complete,JSON.stringify(page));
    assert.deepEqual(candidates.map(c=>[c.position.x,c.position.z]),[[8,7],[7,8],[9,8],[8,9]]);
    for(const {position,reference,distance,score} of candidates){
      assert.equal(position.y,17);
      assert.deepEqual(reference,{position:{...position,y:16},block:'minecraft:stone',face:'up'});
      assert.ok(Math.abs(distance-Math.sqrt(1+1.12**2))<0.00001);
      assert.equal(score,1/(1+distance));
      assert.match(await g.command('execute if block '+position.x+' 17 '+position.z+' air'),/Test passed/);
      assert.match(await g.command('execute if block '+position.x+' 16 '+position.z+' stone'),/Test passed/);
    }
    const short=await firstCandidate({...scope,reachDistance:0.5});
    assert.equal(short.candidates.length,0);assert.equal(short.complete,true);
    const limited=await firstCandidate({...scope,maxResults:1});
    assert.equal(limited.nextCursor,null);assert.equal(limited.complete,false);
    assert.deepEqual(limited.candidates,candidates.slice(0,1));
    const self=await firstCandidate({...scope,radius:0,avoidEntities:false});
    assert.deepEqual(self.candidates[0]?.position,{x:8,y:17,z:8});
  });
  await check('放置预览按真实墙面返回水平参考，换条件拒绝，替换参考方块后旧页过期',async()=>{
    await g.command('setblock 8 17 10 stone');
    await g.visibleBlock(8,17,10,'stone');await g.afterTicks(4);
    const scope={radius:2,maxVerticalDiff:0,faceFilter:'horizontal',maxResults:10};
    const page=await placements(scope);
    assert.ok(page.nextCursor);
    await assert.rejects(placements({...scope,faceFilter:'up',cursor:page.nextCursor}),/INVALID_CURSOR/);
    const found=[...page.candidates];
    let cursor=page.nextCursor,count=0;
    while(cursor){
      assert.ok(++count<=40);
      const next=await placements({...scope,cursor});
      found.push(...next.candidates);
      cursor=next.nextCursor??'';
    }
    const wall=found.find(row=>row.position.x===8&&row.position.z===9);
    assert.ok(wall,JSON.stringify(found));
    assert.deepEqual(wall.reference,{position:{x:8,y:17,z:10},block:'minecraft:stone',face:'north'});
    await g.command('setblock 8 17 10 air');await g.visibleBlock(8,17,10,'air');
    await assert.rejects(placements({...scope,cursor:page.nextCursor}),/CURSOR_EXPIRED/);
  });
  await check('识别精确格不借邻格，遮挡时不泄露后方方块',async()=>{
    const target={x:8,y:17,z:11};
    await g.command('setblock 8 17 11 minecraft:gold_block');
    assert.match(await g.command('execute if block 8 17 11 minecraft:gold_block'),/Test passed/);
    await g.visibleBlock(8,17,11,'gold_block');
    const match=await identify({...target,block:'gold_block'});
    assert.equal(match.resolution,'resolved');assert.equal(match.candidates.length,1);
    assert.deepEqual(match.candidates[0].position,target);assert.equal(match.candidates[0].block,'minecraft:gold_block');
    const empty=await identify({...target,z:10,block:'gold_block'});
    assert.equal(empty.resolution,'not_found');assert.deepEqual(empty.candidates,[]);
    await g.command('fill 7 17 10 9 20 10 stone');await g.visibleBlock(8,18,10,'stone');
    const hidden=await identify({...target,block:'gold_block'});
    assert.equal(hidden.resolution,'inconclusive');assert.equal(hidden.reason,'not_visible');
    assert.deepEqual(hidden.candidates,[]);
  });
  await check('同名可见目标返回歧义，只有明确要求才取最近，原引用可独立复查',async()=>{
    await spawn('cow',6.5,9.5);await spawn('cow',11.5,10.5);
    const query={species:'cow',name:'Moss',radius:6};
    await g.wait(async()=>(await identify(query)).resolution==='ambiguous');
    const multiple=await identify(query);
    assert.equal(multiple.candidates.length,2);
    const [a,b]=multiple.candidates;
    assert.notEqual(a.entityRef,b.entityRef);assert.equal(a.position.x,6.5);assert.equal(b.position.x,11.5);
    const nearest=await identify({...query,nearest:true});
    assert.equal(nearest.resolution,'resolved');assert.deepEqual(nearest.candidates,[a]);
    const found=await g.call('observe_world',{intent:'entity',entityRef:a.entityRef});
    assert.deepEqual(found.data.entity,a);
    assert.match(await g.command('data get entity @e[tag=cb_perception,sort=nearest,limit=1,x=8.5,y=17,z=8.5] Pos'),/\[6\.5d, 17\.0d, 9\.5d\]/);
  });
  await check('危险观察核对服务端生命和食物、真实脚位支撑、边界内可见生物及墙体遮挡',async()=>{
    await g.full();
    await g.wait(async()=>{const v=await danger();return v.complete&&v.onGround&&v.health===20&&v.food===20;});
    const start=await danger();
    assert.equal(start.feetBlock,'minecraft:air',JSON.stringify(start));
    assert.equal(start.supportBlock,'minecraft:stone');assert.equal(start.level,'low');
    assert.match(await g.command('execute if block 8 16 8 minecraft:stone'),/Test passed/);
    assert.equal(start.food,await g.food());assert.match(await g.command('data get entity '+g.player+' Health'),/20\.0f/);
    await spawn('creeper',8.5,12.5);
    await g.wait(async()=>(await danger()).threats.length===1);
    const near=await danger();assert.equal(near.level,'medium',JSON.stringify(near));
    assert.equal(near.threats[0].species,'minecraft:creeper');
    assert.equal(near.threats[0].position.z,12.5);
    await g.command('fill 7 17 10 9 20 10 stone');await g.visibleBlock(8,18,10,'stone');
    const hidden=await danger();
    assert.deepEqual(hidden.threats,[]);assert.ok(!JSON.stringify(hidden).includes(near.threats[0].entityRef));
    await g.command('fill 7 17 10 9 20 10 air');
    await g.command('tp '+group+' 8.5 17 13.5');await g.afterTicks(6);
    await g.wait(async()=>(await danger()).threats.length===0);
  });
  await check('危险分级按服务器实际生命跨过十点和五点边界',async()=>{
    await g.command('effect give '+g.player+' minecraft:instant_health 1 4 true');
    await g.wait(async()=>(await danger()).health===20);
    try{
      for(const [amount,expected,level] of /** @type {const} */([[10,10,'high'],[5,5,'critical']])){
        await g.afterTicks(12);
        await g.command('damage '+g.player+' '+amount+' minecraft:generic');
        await g.wait(async()=>(await danger()).health===expected);
        const view=await danger();assert.equal(view.level,level,JSON.stringify(view));
        assert.ok((await g.command('data get entity '+g.player+' Health')).endsWith(expected+'.0f'));
      }
    }finally{await g.command('effect give '+g.player+' minecraft:instant_health 1 4 true');}
  });
}
