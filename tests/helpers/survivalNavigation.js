import assert from 'node:assert/strict';

/** @typedef {import('./survivalGame.js').SurvivalGame} Game */
/** @typedef {import('../../src/contracts/walking.js').Point} Point */
const origin={x:8.5,y:17,z:8.5};
/** @param {Point} a @param {Point} b */
const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

/** @param {Game} g */
async function serverFeet(g){
  const response=await g.command('data get entity '+g.player+' Pos');
  const match=response.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
  assert.ok(match,response);
  return {x:Number(match[1]),y:Number(match[2]),z:Number(match[3])};
}

/** @param {Game} g @param {string} operationRef */
const status=async(g,operationRef)=>(await g.call('inspect_operations',{intent:'status',operationRef})).data.operation;

/** @param {Game} g @param {string} operationRef */
async function stop(g,operationRef){
  const result=await g.call('control_operations',{intent:'stop_behavior',operationRef});
  assert.equal(result.data.changed,true,JSON.stringify(result));
  assert.equal(result.data.targetOperation.ref,operationRef);
  const end=await g.done(operationRef);
  assert.equal(end.state,'interrupted',JSON.stringify(end));
  assert.equal(end.outcome,'partial',JSON.stringify(end));
  assert.equal(end.data.arrived,false);assert.equal(end.data.sentToServer,true);
  await g.afterTicks(12);
  const point=await serverFeet(g),count=g.movement.changes;
  assert.ok(gap(point,origin)>0.2);
  await g.afterTicks(6);
  assert.deepEqual(await serverFeet(g),point);assert.equal(g.movement.changes,count);
}

/** @param {Game} g */
export async function testPatrol(g){
  for(const route of ['clockwise','counterclockwise']){
    const clockwise=route==='clockwise';
    await g.scenario((clockwise?'顺':'逆')+'时针巡逻从西北角完整绕回，进入首角不计圈且每个脚位均在界内',async()=>{
      await g.reset();await g.afterTicks();
      const nw={x:6.5,y:17,z:6.5},ne={...nw,x:10.5},se={...ne,z:10.5},sw={...nw,z:10.5};
      const points=clockwise?[nw,ne,se,sw,nw]:[nw,sw,se,ne,nw];
      let index=0,max=0;
      const args={intent:'patrol',route,radius:4,laps:1,timeoutMs:24000,...(clockwise?{}:{centerX:8.5,centerY:17,centerZ:8.5})};
      const key='patrol-'+route;
      g.movement.observe=p=>{
        max=Math.max(max,gap(p,origin));
        if(index<points.length&&gap(p,points[index])<=0.2)index++;
      };
      try{
        const ref=await g.start('navigate',args,key);
        assert.equal(await g.start('navigate',args,key),ref);
        const op=await g.done(ref,27000);
        assert.equal(op.outcome,'achieved',JSON.stringify({op,index,max}));
        assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);assert.match(op.data.message,/1 圈/);
        assert.equal(index,5);assert.ok(max<=4);
        const feet=await serverFeet(g);
        assert.ok(gap(feet,nw)<=0.2&&gap(feet,op.data.position)<0.0001,JSON.stringify(feet));
        const count=g.movement.changes;
        assert.equal((await g.recover(key)).ref,ref);assert.equal(await g.start('navigate',args,key),ref);
        await g.afterTicks(5);
        assert.equal(g.movement.changes,count);assert.deepEqual(await serverFeet(g),feet);
      }finally{g.movement.observe=null;}
    });
  }
  await g.scenario('巡逻起点在范围外不移动，持续巡逻定向停止后保持原终态',async()=>{
    await g.reset();await g.afterTicks();
    const before=g.movement.changes;
    const outside=await g.done(await g.start('navigate',{intent:'patrol',centerX:14.5,centerY:17,centerZ:8.5,radius:3,laps:1}));
    assert.equal(outside.outcome,'unmet');assert.equal(outside.data.sentToServer,false);
    assert.equal(g.movement.changes,before);assert.deepEqual(await serverFeet(g),origin);
    const ref=await g.start('navigate',{intent:'patrol',radius:5,timeoutMs:20000});
    await g.wait(()=>g.movement.changes>before+3&&g.movement.x<=7.5);
    assert.equal((await status(g,ref)).state,'running');
    await stop(g,ref);
    assert.equal((await status(g,ref)).state,'interrupted');
  });
}

/** @param {Game} g */
export async function testFlee(g){
  const group='@e[type=cow,tag=cb_flee]';
  /** @param {number} x @param {number} [z] */
  async function spawn(x,z=8.5){
    assert.match(await g.command('summon minecraft:cow '+x+' 17 '+z+' {NoAI:1b,NoGravity:1b,Silent:1b,Tags:["cb_flee"]}'),/Summoned new/);
  }
  /** @param {number} n @returns {Promise<string[]>} */
  async function refs(n){
    /** @type {string[]} */let selected=[];
    await g.wait(async()=>{
      const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:12,species:'cow',limit:16});
      selected=page.data.entities.map((/** @type {{entityRef:string}} */ row)=>row.entityRef);
      return selected.length===n;
    });
    return selected;
  }
  /** @param {string} label @param {()=>Promise<void>} run */
  async function scenario(label,run){
    await g.scenario(label,async()=>{
      await g.reset();await g.command('kill '+group);await g.afterTicks();
      try{await run();}finally{await g.command('kill '+group);}
    });
  }
  await scenario('两侧都有逃离目标，横向拉开与每一个目标的距离，重放不再移动',async()=>{
    await spawn(6.5);await spawn(10.5);
    const args={intent:'flee',entityRefs:await refs(2),distance:5,range:10,timeoutMs:18000},key='flee-pair';
    const ref=await g.start('navigate',args,key);
    assert.equal(await g.start('navigate',args,key),ref);
    const op=await g.done(ref,21000);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,true);
    const point=await serverFeet(g);
    for(const x of [6.5,10.5])assert.ok(gap(point,{...origin,x})>=5,JSON.stringify(point));
    assert.ok(Math.abs(point.z-8.5)>=4.5&&gap(point,op.data.position)<0.0001);
    const count=g.movement.changes;
    assert.equal((await g.recover(key)).ref,ref);assert.equal(await g.start('navigate',args,key),ref);
    await g.afterTicks(5);
    assert.equal(g.movement.changes,count);assert.deepEqual(await serverFeet(g),point);
  });
  await scenario('脚位距离恰好等于范围时，按种类和按引用选择同一实体，无需移动',async()=>{
    await spawn(10.5);
    const entityRefs=await refs(1),before=g.movement.changes;
    for(const selector of [{species:'cow'},{entityRefs}]){
      const op=await g.done(await g.start('navigate',{intent:'flee',...selector,distance:2,range:2}));
      assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.sentToServer,false);
    }
    assert.equal(g.movement.changes,before);assert.deepEqual(await serverFeet(g),origin);
  });
  await scenario('按种类逃离同时复核新出现的同类，距离足够时原地完成',async()=>{
    await spawn(10.5);await refs(1);
    const args={intent:'flee',species:'cow',distance:6,range:12,timeoutMs:20000};
    const before=g.movement.changes,ref=await g.start('navigate',args);
    await g.wait(()=>g.movement.changes>before+2&&g.movement.x<8.2);
    await spawn(5.5,11.5);
    await refs(2);
    const op=await g.done(ref,23000);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.sentToServer,true);
    const point=await serverFeet(g);
    for(const other of [{...origin,x:10.5},{x:5.5,y:17,z:11.5}])assert.ok(gap(point,other)>=6,JSON.stringify(point));
    const count=g.movement.changes;
    const ready=await g.done(await g.start('navigate',{...args,distance:3}));
    assert.equal(ready.outcome,'achieved',JSON.stringify(ready));assert.equal(ready.data.sentToServer,false);
    assert.equal(g.movement.changes,count);assert.deepEqual(await serverFeet(g),point);
  });
  await scenario('途中丢失原目标不算逃离成功，旧引用不驱动移动',async()=>{
    await spawn(10.5);
    const args={intent:'flee',entityRefs:await refs(1),distance:10,range:12,timeoutMs:18000};
    const before=g.movement.changes,ref=await g.start('navigate',args);
    await g.wait(()=>g.movement.changes>before+2);
    await g.command('kill '+group);
    const op=await g.done(ref);
    assert.equal(op.outcome,'partial',JSON.stringify(op));assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,true);
    await g.afterTicks(14);
    const count=g.movement.changes,point=await serverFeet(g);
    assert.ok(gap(point,origin)>0.2&&gap(point,{...origin,x:10.5})<10);
    const stale=await g.done(await g.start('navigate',args));
    assert.equal(stale.outcome,'unmet');assert.equal(stale.data.sentToServer,false);
    assert.equal(g.movement.changes,count);assert.deepEqual(await serverFeet(g),point);
  });
  await scenario('定向停止逃离保留实际移动，松键后不再前进',async()=>{
    await spawn(10.5);
    const entityRefs=await refs(1),before=g.movement.changes;
    const ref=await g.start('navigate',{intent:'flee',entityRefs,distance:10,range:12,timeoutMs:18000});
    await g.wait(()=>g.movement.changes>before+3);
    await stop(g,ref);
    assert.ok(gap(await serverFeet(g),{...origin,x:10.5})<10);
  });
}
