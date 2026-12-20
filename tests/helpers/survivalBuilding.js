import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} [pending] */
export async function testBuilding(g,pending=false){
  const base={x:8,y:17,z:10};
  /** @param {number} dx @param {number} [dy] @param {number} [dz] @param {string} [block] */
  const cell=(dx,dy=0,dz=0,block='dirt')=>({dx,dy,dz,block});
  /** @param {object} fields @param {string} [key] */
  const start=(fields,key)=>g.start('build',{intent:'blueprint',...base,timeoutMs:30000,...fields},key);
  /** @param {object} fields */
  const run=async fields=>g.done(await start(fields),35000);
  /** @param {number} x @param {number} y @param {number} z @param {string} block */
  async function check(x,y,z,block){
    const reply=await g.command('execute if block '+x+' '+y+' '+z+' '+block);
    assert.match(reply,/Test passed/,[x,y,z,block,reply].join(' '));
  }
  async function reset(){
    await g.command('fill 6 17 9 10 22 14 air');
    await g.reset();await g.afterTicks(2);await g.visibleBlock(8,17,10,'air');
  }
  /** @param {any} op @param {number} total @param {number} placed */
  function built(op,total,placed){
    assert.equal(op.outcome,'achieved',JSON.stringify({op,feet:[g.movement.x,g.movement.y,g.movement.z]}));
    assert.equal(op.data.requestedCount,total);assert.equal(op.data.confirmedCount,total);
    assert.equal(op.data.remainingCount,0);assert.equal(op.data.placedCount,placed);
    assert.equal(op.data.consumedCount,placed);assert.equal(op.data.sentToServer,placed>0);
    assert.equal(op.data.position,null);assert.equal(op.data.item,null);
  }
  try{
    if(pending){
      await g.scenario('首格已经写入但回包未到，施工中断不补发或把未知扣料写成零',async()=>{
        await reset();await g.set(36,'dirt',2);
        const before=g.wire.place,release=g.holdAfter('place');
        try{
          const args={blocks:[cell(0),cell(1)]},ref=await start(args,'build-pending');
          await g.wait(()=>g.wire.place===before+1);
          await g.wait(async()=>await g.stock('dirt')===1);
          await g.call('control_operations',{intent:'interrupt',operationRef:ref});
          const op=await g.done(ref);
          assert.equal(op.outcome,'unknown',JSON.stringify(op));assert.equal(op.data.sentToServer,true);
          assert.equal(op.data.placedCount,0);assert.equal(op.data.consumedCount,null);
          assert.equal((await g.recover('build-pending')).ref,ref);assert.equal(await start(args,'build-pending'),ref);
          assert.equal(g.wire.place,before+1);
        }finally{release();}
        await g.sync(36,'dirt',1);await check(9,17,10,'dirt');await check(8,17,10,'air');
      });
      return;
    }
    await g.scenario('从乱序蓝图搭建上下两层，归还原手，同键重放和已完成蓝图都不重放',async()=>{
      await reset();await g.set(9,'dirt',4);await g.set(36,'apple',2);
      const args={blocks:[cell(0,1),cell(-1),cell(0)],fixedPosition:true},before={...g.wire};
      const ref=await start(args,'build-once');assert.equal(await start(args,'build-once'),ref);
      built(await g.done(ref,35000),3,3);assert.equal((await g.recover('build-once')).ref,ref);
      assert.equal(await start(args,'build-once'),ref);
      await check(8,18,10,'dirt');await check(7,17,10,'dirt');await check(8,17,10,'dirt');
      assert.equal(await g.slot(9,'dirt'),1);assert.equal(await g.slot(36,'apple'),2);assert.equal(await g.selected(),0);
      assert.equal((await g.call('inspect_inventory',{intent:'inventory'})).data.inventory.cursor.status,'empty');
      const after={...g.wire};built(await run(args),3,0);assert.deepEqual(g.wire,after);
      assert.equal(g.wire.place,before.place+3);assert.equal(g.wire.dig,before.dig);assert.ok(g.wire.click>before.click);
    });
    await g.scenario('按放置上限完成一格，再用混合材料补齐蓝图并核对干燥下半砖',async()=>{
      await reset();await g.set(36,'oak_planks',1);await g.set(37,'stone_slab',1);
      const args={blocks:[cell(0,0,0,'stone_slab[type=bottom,waterlogged=false]'),cell(1,0,0,'oak_planks')]};
      const before=g.wire.place,partial=await run({...args,maxBlocks:1});
      assert.equal(partial.outcome,'partial',JSON.stringify(partial));assert.equal(partial.data.confirmedCount,1);
      assert.equal(partial.data.placedCount,1);assert.equal(partial.data.remainingCount,1);assert.equal(partial.data.consumedCount,1);
      assert.equal(g.wire.place,before+1);built(await run(args),2,1);assert.equal(g.wire.place,before+2);
      await check(9,17,10,'oak_planks');await check(8,17,10,'stone_slab[type=bottom,waterlogged=false]');
      assert.equal(await g.stock('stone_slab'),0);assert.equal(await g.stock('oak_planks'),0);assert.equal(await g.selected(),0);
    });
    await g.scenario('缺料、保护格、占位冲突和悬空蓝图不发送放置包，不破坏原方块',async()=>{
      await reset();const args={blocks:[cell(0)]},before={...g.wire};
      const missing=await run(args);
      assert.equal(missing.outcome,'unmet');assert.equal(missing.data.item,'minecraft:dirt');assert.match(missing.data.message,/材料/);
      await g.set(36,'dirt',3);
      for(const fields of [{...args,protect:[base]},{blocks:[cell(0,2)]}]){
        const refused=await run(fields);assert.equal(refused.outcome,'unmet');assert.equal(refused.data.sentToServer,false);
      }
      await g.command('setblock 8 17 10 glass');await g.visibleBlock(8,17,10,'glass');
      const occupied=await run({blocks:[cell(0),cell(1)]});assert.equal(occupied.outcome,'unmet');
      await check(8,17,10,'glass');await check(9,17,10,'air');assert.equal(await g.stock('dirt'),3);
      assert.deepEqual(g.wire,before);
    });
    await g.scenario('远处施工遵守固定站位，放开限制后走近实际目标放置',async()=>{
      await reset();await g.set(36,'dirt',1);
      const args={z:14,blocks:[cell(0)]},before=g.wire.place,changes=g.movement.changes;
      const fixed=await run({...args,fixedPosition:true});
      assert.equal(fixed.outcome,'unmet');assert.equal(g.wire.place,before);assert.equal(await g.stock('dirt'),1);
      const mixed=await run({blocks:[cell(0,0,0,'stone'),cell(0,0,4)],fixedPosition:true});
      assert.equal(mixed.outcome,'unmet');assert.equal(mixed.data.item,'minecraft:dirt');
      assert.deepEqual(mixed.data.position,{...base,z:14});assert.match(mixed.data.message,/站位/);
      assert.equal(g.movement.changes,changes);assert.equal(g.wire.place,before);
      built(await run(args),1,1);await check(8,17,14,'dirt');
      assert.ok(g.movement.z>9);assert.equal(g.wire.place,before+1);assert.equal(await g.stock('dirt'),0);
    });
    const rect={x:7,width:3,length:3};
    await g.scenario('木栅栏按矩形建立闭环，逐段核对相邻连接和中间空格',async()=>{
      await reset();await g.set(36,'oak_fence',8);
      const before=g.wire.place,args={...rect,intent:'fence',item:'oak_fence'};
      built(await run(args),8,8);assert.equal(g.wire.place,before+8);assert.equal(await g.stock('oak_fence'),0);
      for(let x=7;x<=9;x++)for(let z=10;z<=12;z++){
        if(x===8&&z===11){await check(x,17,z,'air');continue;}
        const sides=['waterlogged=false'];
        if(z!==11){if(x>7)sides.push('west=true');if(x<9)sides.push('east=true');}
        if(x!==8){if(z>10)sides.push('north=true');if(z<12)sides.push('south=true');}
        await check(x,17,z,'oak_fence['+sides.join(',')+']');
      }
      built(await run(args),8,0);assert.equal(g.wire.place,before+8);
    });
    await g.scenario('从平地搭建三格高庇护所，逐格核实墙、屋顶、入口及室内净空',async()=>{
      await reset();await g.set(36,'oak_planks',24);
      const before=g.wire.place,args={...rect,intent:'shelter',item:'oak_planks'};
      let peak=g.movement.y;
      g.movement.observe=point=>{peak=Math.max(peak,point.y);};
      try{built(await run(args),23,23);}finally{g.movement.observe=null;}
      assert.ok(peak>=18);assert.equal(g.movement.y,17);
      assert.equal(g.wire.place,before+23);assert.equal(await g.stock('oak_planks'),1);
      for(let y=17;y<=19;y++)for(let x=7;x<=9;x++)for(let z=10;z<=12;z++)
        await check(x,y,z,x===8&&z<=11&&y!==19?'air':'oak_planks');
      built(await run(args),23,0);assert.equal(g.wire.place,before+23);
    });
  }finally{await g.command('fill 6 17 9 10 22 14 air');}
}
