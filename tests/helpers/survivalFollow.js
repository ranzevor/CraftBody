import assert from 'node:assert/strict';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testFollowing(g){
  const animals='@e[type=cow,tag=cb_follow]',first='@e[type=cow,tag=cb_first,limit=1]';
  /** @param {number} x @param {boolean} [primary] */
  async function spawn(x,primary=false){
    const tags=primary?'["cb_follow","cb_first"]':'["cb_follow"]';
    const name=primary?',CustomName:\'{"text":"Moss"}\',CustomNameVisible:1b':'';
    const reply=await g.command('summon minecraft:cow '+x+' 17 8.5 {NoAI:1b,NoGravity:1b,Silent:1b,Tags:'+tags+name+'}');
    assert.match(reply,/Summoned new/);
  }
  async function target(){
    const result=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:12,species:'cow',limit:1});
    return result.data.entities[0];
  }
  async function acquire(){
    await g.wait(async()=>!!(await target()));
    const row=await target();
    assert.equal(row.species,'minecraft:cow');return row.entityRef;
  }
  /** @param {string} operationRef */
  const status=async operationRef=>(await g.call('inspect_operations',{intent:'status',operationRef})).data.operation;
  /** @param {string} [operationRef] */
  const stop=operationRef=>g.call('control_operations',{intent:'stop_behavior',...(operationRef?{operationRef}:{})});
  /** @param {string} title @param {()=>Promise<void>} run */
  async function scenario(title,run){
    await g.scenario(title,async()=>{
      await g.reset();await g.command('kill '+animals);
      try{await run();}finally{await g.command('kill '+animals);}
    });
  }
  /** @param {number} distance @param {number} x */
  async function verifyDistance(distance,x){
    const reply=await g.command('data get entity '+g.player+' Pos');
    const coords=reply.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
    assert.ok(coords,reply);
    assert.ok(Math.hypot(Number(coords[1])-x,Number(coords[2])-17,Number(coords[3])-8.5)<=distance,reply);
  }

  await scenario('保持距离时持续运行，目标移远后沿地面接近，定向停止不取消无关操作',async()=>{
    await spawn(10.5,true);
    const entityRef=await acquire(),distance=3,command={intent:'follow',entityRef,distance,range:12,timeoutMs:24000};
    const changes=g.movement.changes,key='follow-original',ref=await g.start('navigate',command,key);
    await g.afterTicks(8);
    const active=await status(ref);
    assert.equal(active.state,'running',JSON.stringify(active));
    assert.equal(g.movement.changes,changes);assert.equal(await g.start('navigate',command,key),ref);
    const queued=await g.start('wait_for',{intent:'duration',durationMs:250});
    assert.equal((await stop(queued)).data.changed,false);
    const waiting=await status(queued);
    assert.equal(waiting.state,'queued',JSON.stringify({waiting,follow:await status(ref)}));
    await g.command('tp '+first+' 14.5 17 8.5');
    try{await g.wait(()=>g.movement.x>=11.5);}
    catch(error){
      const operation=await status(ref),{x,y,z,changes}=g.movement;
      const feet=await g.command('data get entity '+g.player+' Pos');
      throw new Error('跟随未到达指定范围。'+JSON.stringify({operation,x,y,z,changes,feet}),{cause:error});
    }
    await g.afterTicks(18);
    await verifyDistance(distance,14.5);
    assert.equal((await status(ref)).state,'running');
    const stopped=await stop(ref);
    assert.equal(stopped.data.changed,true);assert.equal(stopped.data.targetOperation.ref,ref);
    const op=await g.done(ref);
    assert.equal(op.state,'interrupted',JSON.stringify(op));
    assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,true);assert.equal(op.outcome,'partial');
    assert.equal((await g.done(queued)).outcome,'achieved');
    assert.equal((await stop(ref)).data.changed,false);
    assert.equal((await g.recover(key)).ref,ref);assert.equal(await g.start('navigate',command,key),ref);
    const after=g.movement.changes;
    await g.command('tp '+first+' 8.5 17 8.5');await g.afterTicks(8);
    assert.equal(g.movement.changes,after);
  });

  await scenario('用步行目标接替当前跟随，拒绝错指，收尾后依序执行并保持原请求幂等',async()=>{
    await spawn(10.5,true);
    const entityRef=await acquire(),before=g.movement.changes;
    const firstRef=await g.start('navigate',{intent:'follow',entityRef,distance:3,timeoutMs:24000});
    await g.wait(async()=>(await status(firstRef)).state==='running');await g.afterTicks(5);
    const queued=await g.start('wait_for',{intent:'duration',durationMs:900});
    const list=async()=>(await g.call('inspect_operations',{intent:'list',includeFinished:false})).data;
    assert.equal((await list()).replaceableRef,firstRef);
    const target={intent:'reach',x:8.5,y:17,z:11.5,timeoutMs:12000};
    await assert.rejects(g.start('navigate',{...target,replaceOperationRef:queued}),/OPERATION_NOT_RUNNING/);
    assert.equal((await status(firstRef)).state,'running');assert.equal(g.movement.changes,before);
    const command={...target,replaceOperationRef:firstRef},key='replace-follow';
    const next=await g.start('navigate',command,key);assert.notEqual(firstRef,next);
    const original=await g.done(firstRef);assert.equal(original.state,'interrupted',JSON.stringify(original));
    assert.equal(original.data.sentToServer,false);assert.match(original.message,/后续导航/);
    assert.equal((await status(next)).state,'queued');assert.equal(g.movement.changes,before);
    assert.equal((await list()).replaceableRef,undefined);
    assert.equal((await g.done(queued)).outcome,'achieved');
    const op=await g.done(next);assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
    assert.ok(Math.hypot(g.movement.x-target.x,g.movement.z-target.z)<=0.2);
    assert.match(await g.command('execute positioned 8.5 17 11.5 if entity @a[name='+g.player+',distance=..0.2]'),/Test passed/);
    const after=g.movement.changes;
    assert.equal((await g.recover(key)).ref,next);assert.equal(await g.start('navigate',command,key),next);
    await assert.rejects(g.start('navigate',command,'expired-follow'),/OPERATION_NOT_RUNNING/);
    await g.command('tp '+first+' 14.5 17 8.5');await g.afterTicks(6);assert.equal(g.movement.changes,after);
  });

  await scenario('按最近可见实体只选择一次，达成连续保持时长才完成',async()=>{
    await spawn(13.5,true);await spawn(2.5);
    await g.wait(async()=>(await target())?.position.x===13.5);
    const ref=await g.start('navigate',{intent:'follow',nearest:'cow',range:12,distance:3,holdMs:500,timeoutMs:12000});
    const op=await g.done(ref);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.data.arrived,true);
    assert.equal(op.data.sentToServer,true);assert.ok(op.data.position.x>=10.5);
    await verifyDistance(3,13.5);
    assert.equal((await stop()).data.changed,false);
  });

  await scenario('只跟随可见名称相符的实体，原实体被墙遮住后不改跟更近的同类',async()=>{
    await spawn(12.5,true);await spawn(6.5);
    await g.wait(async()=>(await g.call('observe_world',
      {intent:'entities',shape:'sphere',radius:12,species:'cow',name:'Moss',limit:1})).data.entities[0]?.position.x===12.5);
    const before=g.movement.changes;
    const command={intent:'follow',nearest:'cow',name:'Moss',distance:3,range:12,timeoutMs:16000};
    const held=await g.done(await g.start('navigate',{...command,holdMs:350}));
    assert.equal(held.outcome,'achieved',JSON.stringify(held));assert.equal(held.data.sentToServer,true);
    assert.ok(g.movement.changes>before);await verifyDistance(3,12.5);
    const ref=await g.start('navigate',{...command,distance:4});
    await g.afterTicks(4);
    assert.equal((await status(ref)).state,'running');
    const count=g.movement.changes;
    try{
      await g.command('fill 11 17 7 11 20 9 stone');
      const lost=await g.done(ref);
      assert.equal(lost.outcome,'unmet',JSON.stringify(lost));assert.equal(lost.data.sentToServer,false);
      assert.equal(g.movement.changes,count);
    }finally{await g.command('fill 11 17 7 11 20 9 air');}
  });

  await scenario('原目标消失不改跟同种实体，过期引用不产生移动',async()=>{
    await spawn(10.5,true);await spawn(2.5);
    const entityRef=await acquire(),before=g.movement.changes;
    const ref=await g.start('navigate',{intent:'follow',nearest:'cow',distance:3,range:12,timeoutMs:12000});
    await g.afterTicks(6);
    assert.equal((await status(ref)).state,'running');
    await g.command('kill '+first);
    const lost=await g.done(ref);
    assert.equal(lost.outcome,'unmet',JSON.stringify(lost));assert.equal(lost.data.sentToServer,false);
    const stale=await g.done(await g.start('navigate',{intent:'follow',entityRef,holdMs:200,timeoutMs:3000}));
    assert.equal(stale.outcome,'unmet');assert.equal(stale.data.sentToServer,false);
    assert.equal(g.movement.changes,before);
  });

  await scenario('跟随按脚位确认正好处于两格边界的同层实体',async()=>{
    await spawn(10.5,true);await acquire();
    const before=g.movement.changes;
    const held=await g.done(await g.start('navigate',{intent:'follow',nearest:'cow',distance:2,range:2,holdMs:250}));
    assert.equal(held.outcome,'achieved',JSON.stringify(held));assert.equal(held.data.sentToServer,false);
    assert.equal(g.movement.changes,before);await verifyDistance(2,10.5);
  });

  await scenario('在距离内到期仍报告未完成，停止旁边的等待操作不生效',async()=>{
    await spawn(10.5,true);const entityRef=await acquire(),before=g.movement.changes;
    const result=await g.done(await g.start('navigate',{intent:'follow',entityRef,timeoutMs:950}));
    assert.equal(result.state,'failed');assert.equal(result.outcome,'unmet');assert.equal(result.error.code,'BUDGET_EXCEEDED');
    assert.equal(g.movement.changes,before);
    const other=await g.start('wait_for',{intent:'duration',durationMs:800});
    assert.equal((await stop()).data.changed,false);assert.equal((await stop(other)).data.changed,false);
    assert.equal((await g.done(other)).outcome,'achieved');
  });
}
