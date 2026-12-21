import assert from 'node:assert/strict';
import { minecraftBlockRules as rules } from '../../src/adapters/minecraft/blockRulesData.js';

/** @typedef {import('../../src/contracts/walking.js').Point} Point */
/** @typedef {import('./survivalGame.js').SurvivalGame} Game */
/** @param {Game} g */
async function feet(g){
  const value=await g.command('data get entity '+g.player+' Pos');
  const match=value.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
  assert.ok(match,value);
  return {x:Number(match[1]),y:Number(match[2]),z:Number(match[3])};
}

/** @param {Game} g */
export async function testSwimming(g){
  const {command,player,movement}=g;
  const mode=/** @type {const} */('water_only');
  const bank={x:14.5,y:17,z:8.5,mode},bottom={...bank,x:11.5,y:15};
  /** @param {Point} target */
  const preview=async target=>(await g.call('observe_world',{intent:'route_preview',...target})).data;
  /** @param {Point} goal @param {string} key */
  const start=(goal,key)=>g.start('navigate',{intent:'reach',...goal,timeoutMs:16000},key);
  const position=()=>feet(g);
  /** @param {Point} target @param {string} key @param {'water'|'water_only'} [expected] */
  async function reach(target,key,expected=mode){
    const plan=await preview(target);
    assert.ok(plan.route?.length,JSON.stringify(plan));
    assert.equal(plan.mode,expected);
    const previous=movement.changes;
    /** @type {Point[]} */const path=[];
    let lastWrite=performance.now(),maxGapMs=0;
    movement.observe=p=>{
      const now=performance.now();
      if(path.length)maxGapMs=Math.max(maxGapMs,now-lastWrite);
      lastWrite=now;path.push(p);
    };
    try{
      const ref=await start(target,key),op=await g.done(ref,18000);
      assert.equal(op.outcome,'achieved',JSON.stringify({op,writes:path.length,maxGapMs,last:path.slice(-3)}));
      assert.ok(op.data.arrived&&op.data.sentToServer&&movement.changes>previous);
      const actual=await position();assert.deepEqual(actual,op.data.position);
      assert.ok(Math.hypot(actual.x-target.x,actual.z-target.z)<=0.2&&actual.y===target.y);
      assert.equal((await g.recover(key)).ref,ref);assert.equal(await start(target,key),ref);
      await g.afterTicks(4);
      assert.deepEqual(await position(),actual);
      return path;
    }finally{movement.observe=null;}
  }
  /** 只在本次实际发出的脚位进入深槽后改变场景，停步或失败时立即检查原操作。
   * @param {string} key @param {Point[]} path */
  async function crossToChannel(key,path){
    let lastWrite=performance.now(),maxGapMs=0;
    movement.observe=p=>{
      const now=performance.now();
      maxGapMs=Math.max(maxGapMs,now-lastWrite);
      lastWrite=now;path.push(p);
    };
    const ref=await start(bank,key);
    const status=async()=>(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
    try{
      await g.wait(async()=>{
        const op=await status();
        assert.equal(op.ref,ref);assert.equal(op.outcome,undefined);
        const p=path.at(-1);
        return !!p&&p.x>9.6&&p.x<11.5;
      });
      return ref;
    }catch(error){
      const op=await status(),actual=await position();
      assert.fail(JSON.stringify({op,actual,writes:path.length,maxGapMs,last:path.slice(-3),cause:String(error)}));
    }
  }
  async function reset(){
    await g.reset();
    await command('setblock 7 17 8 stone');
    await command('setblock 15 17 8 stone');
    await command('fill 7 17 7 15 17 7 stone');
    await command('fill 7 17 9 15 17 9 stone');
    await command('fill 8 17 8 14 17 8 water');
    await command('fill 9 14 8 13 14 8 stone');
    await command('fill 9 15 8 13 16 8 water');
    await g.afterTicks(6);
    assert.match(await command('execute if block 11 16 8 water[level=0]'),/Test passed/);
    // 没有实体轮廓的水格不能作为点选目标。等待角色读到两侧浅台之间的完整水路。
    await g.wait(async()=>!!(await preview(bank)).route?.length);
  }
  try{
    await g.scenario('只沿水路越过三格深槽，水面换气后在浅台停稳',async()=>{
      await reset();
      const route=await reach(bank,'surface-cross');
      assert.ok(route.some(row=>row.x>=11&&row.x<12&&row.y>17&&row.y<17.89));
      assert.ok(route.every(row=>row.y>=16.9&&row.y<17.89));
      assert.match(await command('data get entity '+player+' Air'),/\b300s\b/);
    });
    for(const bypass of [true,false]){
      await g.scenario('横渡途中出现低顶，'+(bypass?'水中绕行并在原目标停稳':'退回出发浅台且原目标未完成'),async()=>{
        await reset();const key=bypass?'swim-bypass':'swim-blocked';
        /** @type {Point[]} */const path=[];
        try{
          if(bypass){
            await command('fill 10 17 10 13 17 10 stone');
            await command('fill 10 17 9 13 17 9 water');
            await g.afterTicks(6);
          }
          const original=await preview(bank);
          assert.ok(original.route?.length&&original.route.every((/** @type {Point} */ p)=>p.z===bank.z),JSON.stringify(original));
          const ref=await crossToChannel(key,path);
          await command('setblock 12 18 8 stone');
          const op=await g.done(ref,18000),at=await position();
          assert.equal(op.outcome,bypass?'achieved':'partial',JSON.stringify({op,at,last:path.slice(-3)}));
          assert.equal(op.data.arrived,bypass);assert.equal(op.data.sentToServer,true);
          assert.deepEqual(at,op.data.position);
          assert.ok(Math.abs(at.x-(bypass?14.5:8.5))<=0.2&&Math.abs(at.z-8.5)<=0.2&&at.y===17,JSON.stringify(at));
          assert.ok(path.every(p=>p.y>=16.9&&p.y<17.89&&(p.x<=11.7||p.x>=13.3||p.z>=9.3)));
          if(bypass)assert.ok(path.some(p=>p.x>12&&p.x<13&&p.z>=9.3));
          else assert.match(op.data.message,/浅水处停稳/);
          assert.equal(await start(bank,key),ref);assert.equal((await g.recover(key)).ref,ref);
          await g.afterTicks(6);assert.deepEqual(await position(),at);
        }finally{
          movement.observe=null;
          await command('setblock 12 18 8 air');
          if(bypass){
            await command('fill 10 17 9 13 17 9 stone');
            await command('fill 10 17 10 13 17 10 air');
          }
        }
      });
    }
    await g.scenario('无水下呼吸时不下潜，有效果后潜至底部再上浮回浅台',async()=>{
      await reset();
      const changes=movement.changes;
      assert.equal((await preview(bottom)).route,null);
      const blocked=await g.done(await start(bottom,'no-breath'));
      assert.equal(blocked.outcome,'unmet');assert.equal(blocked.data.sentToServer,false);
      assert.match(blocked.data.message,/水下呼吸或潮涌能量时长不足/);
      assert.equal(movement.changes,changes);
      await command('effect give '+player+' minecraft:water_breathing 60 0 true');
      await g.afterTicks(6);
      const down=await reach(bottom,'dive');
      assert.ok(down.some(p=>p.y<16&&p.y>15));
      const up=await reach(bank,'surface');
      assert.ok(up.some(p=>p.y>16&&p.y<17));
    });
    await g.scenario('实测水底剩余氧气不足时不发起新行程，换气后仅新请求开始横渡',async()=>{
      await reset();
      async function airSupply(){
        const line=await command('data get entity '+player+' Air'),match=line.match(/:\s*(-?\d+)s\s*$/);
        assert.ok(match,line);return Number(match[1]);
      }
      const observedAir=async()=>(await g.call('get_game_context',{intent:'survival'})).data.survival.airSupply;
      const key='swim-low-air';
      let ref;
      try{
        await command('tp '+player+' 11.5 15 8.5 0 0');await g.afterTicks(8);
        const before=await feet(g);assert.deepEqual(before,{x:11.5,y:15,z:8.5});
        assert.ok((await preview(bank)).route?.length);
        // 在同一水底自然耗气，保留两格上浮和换气的余量。服务端和正式生存观察分别核对。
        await g.afterTicks(105);await g.afterTicks(105);
        await g.wait(async()=>{
          const air=await observedAir();return Number.isInteger(air)&&air>0&&air<=56;
        });
        const remaining=await airSupply();assert.ok(remaining>0&&remaining<=60,String(remaining));
        const changes=movement.changes,plan=await preview(bank);
        assert.equal(plan.route,null);assert.equal(Object.hasOwn(plan,'waterIssue'),false);
        ref=await start(bank,key);
        const op=await g.done(ref);
        assert.equal(op.outcome,'unmet',JSON.stringify(op));
        assert.equal(op.data.sentToServer,false);assert.equal(op.data.arrived,false);
        assert.match(op.data.message,/剩余氧气不足.*换气/);
        assert.equal(movement.changes,changes);assert.deepEqual(await position(),before);
        assert.ok(await airSupply()>0);
      }finally{
        await command('tp '+player+' 8.5 17 8.5 0 0');
        await g.wait(async()=>await airSupply()===300&&await observedAir()===300);
      }
      const before=await position(),changes=movement.changes;
      assert.equal(await start(bank,key),ref);assert.equal((await g.recover(key)).ref,ref);
      await g.afterTicks(4);assert.deepEqual(await position(),before);assert.equal(movement.changes,changes);
      await reach(bank,'swim-fresh-air');
    });
    await g.scenario('下潜期限不足时即使有水下呼吸也不出发',async()=>{
      await reset();
      await command('effect give '+player+' minecraft:water_breathing 60 0 true');
      await g.afterTicks(6);
      const before=await position(),changes=movement.changes;
      assert.ok((await preview(bottom)).route?.length);
      const ref=await g.start('navigate',{intent:'reach',...bottom,timeoutMs:1000},'short-dive');
      const op=await g.done(ref);
      assert.equal(op.outcome,'unmet',JSON.stringify(op));assert.equal(op.data.sentToServer,false);
      assert.equal(op.data.arrived,false);await g.afterTicks(6);
      assert.deepEqual(await position(),before);assert.equal(movement.changes,changes);
    });
    await g.scenario('水下呼吸充足时缓降仍阻止下潜，只移除缓降后恢复原路线',async()=>{
      await reset();
      await command('effect give '+player+' minecraft:water_breathing 60 0 true');
      await g.wait(async()=>!!(await preview(bottom)).route?.length);
      await command('effect give '+player+' minecraft:slow_falling 60 0 true');
      await g.afterTicks(5);
      const active=await command('data get entity '+player+' active_effects');
      assert.match(active,/minecraft:water_breathing/);assert.match(active,/minecraft:slow_falling/);
      const before=await position(),changes=movement.changes;
      assert.equal((await preview(bottom)).route,null);
      const op=await g.done(await start(bottom,'slow-falling-dive'));
      assert.equal(op.outcome,'unmet',JSON.stringify(op));
      assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,false);
      await command('effect clear '+player+' minecraft:slow_falling');
      await g.wait(async()=>!!(await preview(bottom)).route?.length);
      const remaining=await command('data get entity '+player+' active_effects');
      assert.match(remaining,/minecraft:water_breathing/);assert.doesNotMatch(remaining,/minecraft:slow_falling/);
      assert.deepEqual(await position(),before);assert.equal(movement.changes,changes);
    });
    await g.scenario('重力过大不能离底，零重力不能回落浅台，恢复后可重新预览',async()=>{
      await reset();
      const startAt=await position(),before=movement.changes;
      const setGravity='attribute '+player+' minecraft:generic.gravity base set ';
      try{
        for(const gravity of [1,0]){
          const change=await command(setGravity+gravity);
          assert.doesNotMatch(change,/Invalid|Unknown|Incorrect/,change);
          await g.afterTicks(5);
          await g.wait(async()=>(await preview(bank)).route===null);
          const op=await g.done(await start(bank,'gravity-'+gravity));
          assert.equal(op.outcome,'unmet',JSON.stringify(op));
          assert.equal(op.data.sentToServer,false);assert.equal(op.data.arrived,false);
          assert.deepEqual(await position(),startAt);assert.equal(movement.changes,before);
        }
      }finally{
        await command(setGravity+'0.08');
      }
      await g.wait(async()=>!!(await preview(bank)).route?.length);
    });
    await g.scenario('深槽中途失去重力，停止横渡并保留已发位移，重放不续游',async()=>{
      await reset();
      const key='swim-gravity-change',gravity='attribute '+player+' minecraft:generic.gravity base ';
      try{
        const ref=await crossToChannel(key,[]);
        const change=await command(gravity+'set 0');
        assert.doesNotMatch(change,/Invalid|Unknown|Incorrect/,change);
        const op=await g.done(ref,18000),at=await position();
        assert.equal(op.outcome,'partial',JSON.stringify({op,at}));
        assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,true);
        assert.match(op.data.message,/当前重力无法让角色在浅水处落脚/);
        assert.ok(at.x>9&&at.x<13&&at.y>=17,JSON.stringify({op,at}));
        assert.match(await command(gravity+'get'),/ 0(?:\.0)?$/);
        assert.equal(await start(bank,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(8);
        assert.ok((await position()).x<13);
      }finally{movement.observe=null;await command(gravity+'set 0.08');}
    });
    await g.scenario('深水横渡途中收到服务端位置校正，恢复请求不从旧脚位续发',async()=>{
      await reset();
      const key='swim-correction',ref=await start(bank,key);
      await g.wait(async()=>{
        if(movement.x>9.6&&movement.y>17)return true;
        const current=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
        assert.equal(current.outcome,undefined,JSON.stringify(current));return false;
      },16000);
      const midway=await position();
      assert.ok(midway.x>9&&midway.x<14,JSON.stringify(midway));
      await command('tp '+player+' 8.5 17 8.5 0 0');
      const op=await g.done(ref);
      assert.notEqual(op.outcome,'achieved',JSON.stringify(op));
      assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,true);
      await g.wait(async()=>{
        const p=(await g.call('get_game_context',{intent:'player'})).data.player?.position;
        return p?.x===8.5&&p.y===17&&p.z===8.5;
      });
      const corrected={x:8.5,y:17,z:8.5};
      assert.deepEqual(await position(),corrected);
      const count=movement.changes;
      assert.equal((await g.recover(key)).ref,ref);assert.equal(await start(bank,key),ref);
      await g.afterTicks(10);
      assert.equal(movement.changes,count);assert.deepEqual(await position(),corrected);
      assert.ok((await preview(bank)).route?.length);
    });
    const deepGoal={...bottom,y:12,timeoutMs:26000};
    /** @param {boolean} lost */
    async function deep(lost){
      const key=lost?'deep-air-recovery':'deep-conduit';
      await reset();
      try{
        await command('fill 9 11 8 13 11 8 stone');
        await command('fill 9 12 8 13 14 8 water');await g.afterTicks(8);
        assert.match(await command('execute if block 11 11 8 stone if block 11 12 8 water[level=0] if block 11 17 8 water[level=0]'),/Test passed/);
        const goal={...bottom,y:12},args={intent:'reach',...deepGoal};
        if(!lost){
          // 两个十秒效果同时消耗，不能把时长相加。
          for(const effect of ['water_breathing','conduit_power'])await command('effect give '+player+' minecraft:'+effect+' 10 0 true');
          await g.afterTicks(5);
          const count=movement.changes;
          assert.equal((await preview(goal)).route,null);
          const blocked=await g.done(await g.start('navigate',args));
          assert.equal(blocked.outcome,'unmet',JSON.stringify(blocked));
          assert.equal(blocked.data.sentToServer,false);assert.equal(movement.changes,count);
          assert.match(blocked.data.message,/水下呼吸或潮涌能量时长不足/);
          await command('effect clear '+player);
        }
        await command('effect give '+player+' minecraft:conduit_power 60 0 true');
        await g.afterTicks(6);
        const plan=await preview(goal);assert.deepEqual(plan.route?.at(-1),{x:11.5,y:12,z:8.5},JSON.stringify(plan));
        if(!lost){
          await command('fill 9 10 8 13 10 8 stone');await command('fill 9 11 8 13 11 8 water');await g.afterTicks(6);
          assert.equal((await preview({...goal,y:11})).route,null);
          const count=movement.changes;
          const blocked=await g.done(await g.start('navigate',{...args,y:11}));
          assert.equal(blocked.outcome,'unmet',JSON.stringify(blocked));
          assert.equal(blocked.data.sentToServer,false);assert.equal(movement.changes,count);
          await command('fill 9 11 8 13 11 8 stone');await g.afterTicks(6);
        }
        /** @type {Point[]} */const path=[];
        movement.observe=p=>{path.push(p);};
        const ref=await g.start('navigate',args,key);
        await g.wait(async()=>{
          if(movement.x>11&&movement.y<13.3)return true;
          const status=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
          assert.equal(status.outcome,undefined,JSON.stringify({status,last:path.slice(-2)}));return false;
        },24000);
        const submerged=await feet(g);
        assert.ok(submerged.y<13.6&&submerged.y>=12,JSON.stringify(submerged));
        assert.match(await command('data get entity '+player+' Air'),/\b300s\b/);
        if(lost){
          await command('effect clear '+player+' minecraft:conduit_power');
          await g.afterTicks(4);
          const line=await command('data get entity '+player+' Air'),air=Number(line.match(/\b(\d+)s\b/)?.[1]);
          assert.ok(air>0&&air<300,line);
        }
        const op=await g.done(ref,28000);
        assert.equal(op.outcome,lost?'partial':'achieved',JSON.stringify({op,last:path.slice(-3)}));
        assert.equal(op.data.arrived,!lost);assert.equal(op.data.sentToServer,true);
        const actual=await feet(g);assert.deepEqual(op.data.position,actual);
        assert.ok(Math.abs(actual.x-(lost?8.5:11.5))<=0.2&&actual.y===(lost?17:12),JSON.stringify(actual));
        assert.ok(path.some(p=>p.y<13.3)&&path.every(p=>p.y>=12&&p.y<17.89));
        if(lost)assert.match(op.data.message,/浅水处停稳/);
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(10);assert.deepEqual(await feet(g),actual);
        assert.match(await command('data get entity '+player+' Air'),/\b300s\b/);
        movement.observe=null;
        if(!lost){
          const up=await reach(bank,'deep-conduit-surface');
          assert.ok(up.some(p=>p.y>12&&p.y<13)&&up.some(p=>p.y>16&&p.y<17));
        }
      }finally{
        movement.observe=null;
        await command('tp '+player+' 8.5 17 8.5 0 0');
        await command('fill 9 14 8 13 14 8 stone');await command('fill 9 10 8 13 13 8 dirt');
        await command('effect clear '+player);
      }
    }
    await g.scenario('潮涌能量支持六格下潜和返岸，两种短效同时存在或水深七格时不出发',()=>deep(false));
    await g.scenario('六格下潜途中失去潮涌能量，气量实际下降后上浮撤回并恢复到满气',()=>deep(true));
    await g.scenario('脚盒仍搭浅台时先横移到完全离开台沿再下潜',async()=>{
      await reset();
      await command('effect give '+player+' minecraft:water_breathing 60 0 true');
      await command('tp '+player+' 9.28 17 8.5 0 0');
      await g.afterTicks(7);
      const from=await position();
      assert.ok(from.x<9.3&&from.y===17,JSON.stringify(from));
      const path=await reach({...bottom,x:9.34},'edge-dive');
      assert.ok(path.some(p=>p.x>=9.3&&p.y<17));
      assert.ok(path.every(p=>p.y>=17||p.x>=9.3));
    });
    await g.scenario('下潜途中失去水下呼吸，沿原水道上浮并回到浅台，原目标保留未完成',async()=>{
      await reset();
      await command('effect give '+player+' minecraft:water_breathing 60 0 true');
      await g.afterTicks(5);
      const ref=await start(bottom,'recover-air');
      await g.wait(async()=>{
        if(movement.x>11&&movement.y<16.15)return true;
        const status=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
        assert.equal(status.outcome,undefined,JSON.stringify(status));return false;
      },16000);
      await command('effect clear '+player+' minecraft:water_breathing');
      const op=await g.done(ref,18000);
      assert.equal(op.outcome,'partial',JSON.stringify(op));assert.equal(op.data.arrived,false);
      assert.equal(op.data.sentToServer,true);assert.match(op.data.message,/浅水处停稳/);
      const end=await position();
      assert.ok(Math.abs(end.x-8.5)<=0.2&&end.y===17,JSON.stringify(end));assert.deepEqual(op.data.position,end);
      await g.afterTicks(10);assert.deepEqual(await position(),end);
    });
    await g.scenario('两端都是水底时途中失去呼吸，寻找可达浅台并保持停稳',async()=>{
      await reset();
      await command('effect give '+player+' minecraft:water_breathing 60 0 true');
      await g.afterTicks(6);
      await reach(bottom,'bottom-origin');
      const next={...bottom,x:12.5},key='two-bottoms';
      assert.ok((await preview(next)).route?.length);
      const ref=await start(next,key);
      await g.wait(async()=>{
        if(movement.x>11.7&&movement.y>16.8)return true;
        const status=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
        assert.equal(status.outcome,undefined,JSON.stringify(status));return false;
      },16000);
      await command('effect clear '+player+' minecraft:water_breathing');
      const op=await g.done(ref,18000);
      assert.equal(op.outcome,'partial',JSON.stringify(op));
      assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,true);
      assert.match(op.data.message,/浅水处停稳/);
      const end=await position();assert.deepEqual(op.data.position,end);
      assert.ok(end.y===17&&(Math.floor(end.x)===8||Math.floor(end.x)===14),JSON.stringify(end));
      await g.afterTicks(14);assert.deepEqual(await position(),end);
      assert.equal((await g.recover(key)).ref,ref);
    });
    async function shore(){
      await reset();
      await command('fill 9 16 8 10 16 8 stone');
      await command('setblock 9 17 8 oak_fence_gate[facing=east,open=true]');
      await command('setblock 8 17 8 air');
      await g.afterTicks(8);
      assert.match(await command('execute if block 8 17 8 air if block 9 17 8 oak_fence_gate[open=true] '+
        'if block 10 17 8 water[level=0] if block 10 16 8 stone if block 11 16 8 water[level=0]'),/Test passed/);
      assert.deepEqual(await position(),{x:8.5,y:17,z:8.5});
    }
    const crossing={...bank,mode:'water'},submerged={...bottom,x:12.5,mode:'water'};
    await g.scenario('允许经过干地时从岸上步行入水再游过深槽，限定全程水路时不出发',async()=>{
      await shore();
      const count=movement.changes;
      assert.equal((await preview(bank)).route,null);
      const denied=await g.done(await start(bank,'shore-refused'));
      assert.equal(denied.outcome,'unmet');assert.equal(denied.data.sentToServer,false);
      assert.equal(movement.changes,count);
      const path=await reach(crossing,'shore-swim','water');
      assert.ok(path.some(p=>Math.abs(p.x-10.5)<0.1&&p.y===17));
      assert.ok(path.some(p=>p.x>=11.3&&p.x<=13.7&&p.y>17));
      assert.ok(path.every(p=>p.y>=16.9&&p.y<17.89));
      assert.match(await command('data get entity '+player+' Air'),/\b300s\b/);
    });
    await g.scenario('两段深水间通过干地，先游至浅台再步行入水，停稳后可原路返回',async()=>{
      await reset();
      await command('fill 10 16 8 12 16 8 stone');
      await command('setblock 11 17 8 oak_fence_gate[facing=east,open=true]');
      await g.afterTicks(8);
      assert.match(await command('execute if block 9 16 8 water[level=0] if block 10 16 8 stone '+
        'if block 11 17 8 oak_fence_gate[open=true] if block 12 16 8 stone if block 13 16 8 water[level=0]'),/Test passed/);
      assert.equal((await preview(bank)).route,null);
      const outgoing=await reach(crossing,'two-pools','water');
      const incoming=await reach({...crossing,x:8.5},'two-pools-return','water');
      for(const path of [outgoing,incoming]){
        for(const x of [9,13])assert.ok(path.some(p=>Math.floor(p.x)===x&&p.y>17),JSON.stringify(path.slice(-3)));
        for(const x of [10,11,12])assert.ok(path.some(p=>Math.floor(p.x)===x&&p.y===17));
      }
      assert.match(await command('data get entity '+player+' Air'),/\b300s\b/);
    });
    await g.scenario('水底目标先核对整段呼吸时间，满足后由岸上直接下潜到指定水底',async()=>{
      await shore();
      const count=movement.changes;
      assert.equal((await preview(submerged)).route,null);
      const denied=await g.done(await start(submerged,'shore-no-breath'));
      assert.equal(denied.outcome,'unmet');assert.equal(denied.data.sentToServer,false);assert.equal(movement.changes,count);
      await command('effect give '+player+' minecraft:water_breathing 60 0 true');await g.afterTicks(6);
      const path=await reach(submerged,'shore-dive','water');
      assert.ok(path.some(p=>Math.abs(p.x-10.5)<0.1&&p.y===17));
      assert.ok(path.some(p=>p.x>11.3&&p.y<16));
      await reach(bank,'shore-dive-return');
    });
    await g.scenario('入水途中失去呼吸效果，停在交接浅台且不下潜，原操作可恢复',async()=>{
      await shore();
      await command('effect give '+player+' minecraft:water_breathing 60 0 true');await g.afterTicks(6);
      assert.ok((await preview(submerged)).route?.length);
      const key='shore-cancel-dive',ref=await start(submerged,key);
      await g.wait(async()=>movement.x>=8.9);
      await command('effect clear '+player+' minecraft:water_breathing');
      const op=await g.done(ref,18000);
      assert.equal(op.outcome,'partial',JSON.stringify(op));
      assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,false);
      const actual=await position();assert.deepEqual(op.data.position,actual);
      assert.ok(actual.y===17&&Math.abs(actual.x-10.5)<=0.1,JSON.stringify(actual));
      assert.equal((await g.recover(key)).ref,ref);assert.equal(await start(submerged,key),ref);
      await g.afterTicks(10);assert.deepEqual(await position(),actual);
    });
  }finally{
    await command('effect clear '+player);
    await command('fill 9 15 8 13 16 8 stone');
    await command('fill 8 17 8 14 17 8 air');
    await command('fill 7 17 7 15 17 9 air');
    await command('fill 9 14 8 13 15 8 dirt');
    await g.reset();
  }
}

/** @param {Game} g */
export async function testUpstream(g){
  const {command,player,movement}=g;
  const levels='execute if block 8 17 8 water[level=3] if block 9 17 8 water[level=2] if block 10 17 8 water[level=1] '+
    'if block 11 17 8 water[level=0] if block 12 17 8 water[level=0] if block 13 17 8 water[level=0]';
  const air=async()=>assert.match(await command('data get entity '+player+' Air'),/\b300s\b/);
  /** @param {Point} p */
  const atStart=p=>Math.abs(p.x-8.3)<1e-5&&p.y===17&&Math.abs(p.z-8.5)<1e-5;
  async function prepare(deep=false){
    await g.reset();
    await command('fill 8 16 8 13 16 8 stone');
    await command('fill 7 17 7 14 17 7 stone');
    await command('fill 7 17 9 14 17 9 stone');
    await command('setblock 7 17 8 stone');
    await command('setblock 14 17 8 stone');
    await command('fill 11 17 8 13 17 8 water');
    await g.wait(async()=>/Test passed/.test(await command(levels)));
    if(deep){
      // 先在平底形成连续水流，再把中段换成静水水柱并等待水流更新。
      await command('fill 9 14 8 10 14 8 stone');
      await command('fill 9 15 8 10 16 8 water');
      await g.afterTicks(25);
      for(const x of [8,9,10,11,12,13]){
        const level=Math.max(0,11-x);
        const actual=await command('execute if block '+x+' 17 8 water[level='+level+']');
        assert.match(actual,/Test passed/,'水面 X='+x+' 应为 level='+level+'，'+actual);
      }
    }
    await command('tp '+player+' 8.3 17 8.5 0 0');
    await g.afterTicks(8);
    await g.wait(async()=>{
      const p=(await g.call('get_game_context',{intent:'player'})).data.player?.position;
      return p&&atStart(p)&&atStart(movement);
    });
    assert.match(await command(levels),/Test passed/);
    if(deep)for(const x of [9,10])assert.match(await command(
      'execute if block '+x+' 16 8 water[level=0] if block '+x+' 15 8 water[level=0] if block '+x+' 14 8 stone'),/Test passed/);
    assert.ok(atStart(await feet(g)));await air();
  }
  /** @param {'water_only'|'water'} mode @param {boolean} changed @param {boolean} [fast] @param {boolean} [deep] @param {boolean} [cut] */
  async function run(mode,changed,fast=false,deep=false,cut=false){
    const target={x:12.5,y:17,z:8.5,mode};
    const key='upstream-'+(deep?'deep-':'')+(cut?'cut-'+mode:changed?'blocked':fast?'fast':mode);
    const trigger=cut&&mode==='water'?10.15:deep&&changed?10:9;
    const preview=async()=>(await g.call('observe_world',{intent:'route_preview',...target})).data;
    const start=()=>g.start('navigate',{intent:'reach',...target,timeoutMs:20000},key);
    /** @type {Point[]} */const path=[];
    /** @type {{x:number,level:number|null,at:number}[]} */const surface=[];
    try{
      await prepare(deep);
      const water=rules.stateByName?.('water');assert.ok(water);
      if(cut)movement.block=(x,y,z,id)=>{
        if(y===17&&z===8&&x>=8&&x<=11&&surface.length<32)
          surface.push({x,level:id>=water.stateId&&id<water.stateId+16?id-water.stateId:null,at:movement.x});
      };
      if(fast){
        await command('attribute '+player+' minecraft:generic.movement_speed base set 0.2');
        await command('attribute '+player+' minecraft:generic.water_movement_efficiency base set 1');
        await g.afterTicks(6);
      }
      const plan=await preview();
      assert.equal(plan.mode,mode);assert.ok(plan.route?.length,JSON.stringify(plan));
      const before=movement.changes;
      movement.observe=p=>path.push(p);
      const ref=await start();
      await g.wait(async()=>{
        if(movement.x>=trigger)return true;
        const status=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
        assert.equal(status.outcome,undefined,JSON.stringify(status));return false;
      },20000);
      const midway=await feet(g);
      assert.ok(midway.x>8.3&&(deep?midway.y>=17&&midway.y<17+5/9:midway.y===17),JSON.stringify(midway));
      if(changed){
        assert.ok(midway.x<10.7,JSON.stringify(midway));
        const obstruction=deep&&!cut?'11 18 8':'11 17 8';
        await command('setblock '+obstruction+' stone');
        assert.match(await command('execute if block '+obstruction+' stone'),/Test passed/);
      }
      await air();
      const op=await g.done(ref,22000);
      assert.equal(op.outcome,changed?'partial':'achieved',JSON.stringify(op));
      assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,!changed);
      assert.ok(movement.changes>before&&path.length>1);
      assert.equal((await g.recover(key)).ref,ref);
      if(!changed){
        const end=await feet(g);
        assert.deepEqual(end,op.data.position);
        assert.ok(end.y===17&&Math.hypot(end.x-target.x,end.z-target.z)<=0.2,JSON.stringify(end));
        assert.match(await command('execute at '+player+' if block ~ ~ ~ water[level=0] if block ~ ~1 ~ air'),/Test passed/);
        const changes=movement.changes;
        assert.equal(await start(),ref);
        await g.afterTicks(8);
        assert.equal(movement.changes,changes);assert.deepEqual(await feet(g),end);
        for(let x=8;x<=12;x++)assert.ok(path.some(p=>Math.floor(p.x)===x),'未经过水道 x='+x);
      }else{
        // 撤去输入后可能被水流推回。只核对未越过障碍，不能以漂移推断输入仍在继续。
        assert.ok(op.data.position.x<=10.700001);
        if(deep){
          assert.match(op.data.message,/退回下游/,JSON.stringify({op,midway,surface,tail:path.slice(-4)}));
          assert.ok(atStart(op.data.position),JSON.stringify({op,midway,surface,tail:path.slice(-4)}));
          const actual=await feet(g);
          assert.ok(atStart(actual),JSON.stringify({actual,op,midway,surface,tail:path.slice(-7)}));
        }
        await g.afterTicks(10);
        const end=await feet(g);
        assert.ok(end.x>=8.299999&&end.x<=10.700001&&end.y===17,JSON.stringify(end));
        if(deep){
          assert.deepEqual(end,op.data.position,JSON.stringify({end,op,midway,surface,tail:path.slice(-7)}));
          const changes=movement.changes;
          assert.equal(await start(),ref);
          await g.afterTicks(8);
          assert.equal(movement.changes,changes);
          assert.deepEqual(await feet(g),end);
        }
        assert.equal((await preview()).route,null);
      }
      await air();
      if(deep){
        assert.ok(path.some(p=>p.x>9.3&&p.x<10.7&&p.y>17.03),'没有离开支撑面横渡深槽');
        if(cut){
          assert.match(await command('execute if block 11 17 8 stone'),/Test passed/);
          assert.ok(surface.some(c=>c.x===11&&c.level===null)&&surface.some(c=>c.x<11&&
            (c.level===null||c.level>11-c.x)),JSON.stringify(surface));
        }else assert.match(await command(levels),/Test passed/);
      }
      if(fast)assert.ok(path.some((p,i)=>i>0&&p.x-path[i-1].x>0.32),'未出现高速跨越路点的实际位移');
      for(const [i,p] of path.entries()){
        const prev=path[i-1]??{x:8.3,z:8.5};
        assert.ok((deep?p.y>=17&&p.y<17+5/9:p.y===17)&&Math.abs(p.z-8.5)<=0.200001&&
          p.x>=8.299999&&p.x<=(changed?10.700001:13.700001),
          JSON.stringify({i,p}));
        assert.ok(Math.hypot(p.x-prev.x,p.z-prev.z)<1,JSON.stringify({i,prev,p}));
      }
    }finally{
      movement.observe=movement.block=null;
      if(fast){
        await command('attribute '+player+' minecraft:generic.water_movement_efficiency base set 0');
        await command('attribute '+player+' minecraft:generic.movement_speed base set 0.1');
      }
      await command('fill 8 17 8 13 17 8 air');
      if(deep){
        await command('setblock 11 18 8 air');
        await command('fill 9 16 8 10 16 8 stone');
        await command('fill 9 14 8 10 15 8 dirt');
      }
      await command('fill 7 17 7 14 17 9 air');
      await g.reset();
    }
  }
  for(const mode of /** @type {const} */(['water_only','water']))
    await g.scenario(mode+' 沿单向浅水逆流到静水源，原请求不再移动',()=>run(mode,false));
  await g.scenario('移动速度和水中效率提高后跨过中间路点，松键滑入静水并停稳',()=>run('water_only',false,true));
  await g.scenario('逆流中上游水源被石头截断，保留已移动事实且不越障',()=>run('water_only',true));
  for(const mode of /** @type {const} */(['water_only','water']))
    await g.scenario(mode+' 逆着表层水流游过三格深槽，在静水浅台停稳',()=>run(mode,false,false,true));
  await g.scenario('深槽中前方净空被堵，保持升力退回原浅台，原目标保持未完成',()=>run('water_only',true,false,true));
  await g.scenario('深槽上游源头被截断，沿可用的下游水柱撤回，原目标保持未完成',()=>run('water_only',true,false,true,true));
  await g.scenario('水中终点模式继续上溯后断流，退回浅台挡墙前，重复请求不再次移动',()=>run('water',true,false,true,true));
}

/** @param {Game} g */
export async function testTurningStream(g){
  const {command,player,movement}=g;
  const levels='execute if block 8 17 8 water[level=3] if block 9 17 8 water[level=2] if block 10 17 8 water[level=1] '+
    'if block 10 17 9 water[level=0] if block 10 17 10 water[level=0] if block 10 17 11 water[level=0]';
  const atStart=(/** @type {Point} */ p)=>Math.abs(p.x-8.3)<1e-5&&p.y===17&&Math.abs(p.z-8.5)<=0.2;
  async function prepare(){
    await g.reset();
    await command('tp '+player+' 8.5 17 6.5 0 0');await g.afterTicks(4);
    await command('fill 7 17 7 11 17 12 stone');
    await command('fill 8 17 8 10 17 8 air');
    await command('fill 10 17 9 10 17 11 water');
    await g.wait(async()=>/Test passed/.test(await command(levels)));
    await command('fill 9 14 8 10 14 8 stone');await command('fill 9 15 8 10 16 8 water');
    await g.afterTicks(25);
    assert.match(await command(levels),/Test passed/);
    for(const x of [9,10])assert.match(await command(
      'execute if block '+x+' 16 8 water[level=0] if block '+x+' 15 8 water[level=0] if block '+x+' 14 8 stone'),/Test passed/);
    await command('tp '+player+' 8.3 17 8.5 0 0');await g.afterTicks(8);
    await g.wait(async()=>atStart(movement)&&atStart(await feet(g)));
  }
  for(const mode of /** @type {const} */(['water_only','water','blocked'])){
    await g.scenario(mode==='blocked'?'上溯转弯后前方低顶，沿原弯道撤到下游浅台':
      mode+' 逆流穿过三格深的直角水道，在上游静水停稳',async()=>{
      const blocked=mode==='blocked';
      const target={x:10.5,y:17,z:11.5,mode:blocked?'water_only':mode},key='turning-'+mode;
      const args={intent:'reach',...target,timeoutMs:20000};
      /** @type {Point[]} */const path=[];
      try{
        await prepare();
        const plan=(await g.call('observe_world',{intent:'route_preview',...target})).data;
        assert.equal(plan.mode,target.mode);assert.ok(plan.route?.length===5,JSON.stringify(plan));
        assert.deepEqual(plan.route[1],{x:10.5,y:17,z:8.5});
        movement.observe=p=>{path.push(p);};
        const ref=await g.start('navigate',args,key);
        if(blocked){
          await g.wait(async()=>{
            if(movement.x>10.25&&movement.z>9)return true;
            const op=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
            assert.equal(op.outcome,undefined,JSON.stringify({op,last:path.slice(-4)}));return false;
          },16000);
          await command('setblock 10 18 10 stone');
        }
        const op=await g.done(ref,22000);
        assert.equal(op.outcome,blocked?'partial':'achieved',JSON.stringify({op,writes:path.length,last:path.slice(-4)}));
        assert.equal(op.data.arrived,!blocked);assert.equal(op.data.sentToServer,true);
        const actual=await feet(g);assert.deepEqual(op.data.position,actual);
        if(blocked){assert.ok(atStart(actual),JSON.stringify(actual));assert.match(op.data.message,/退回下游浅台并停稳/);}
        else assert.ok(Math.hypot(actual.x-target.x,actual.z-target.z)<=0.2&&actual.y===17,JSON.stringify(actual));
        assert.ok(path.some(p=>p.x>9&&p.x<10&&p.y>17));
        assert.ok(path.some(p=>p.x>10.3&&p.z>8.8));
        for(const p of path){
          assert.ok(p.y>=17&&p.y<17+5/9&&p.x>=8.299999&&p.x<=10.700001&&p.z>=8.299999&&
            p.z<=(blocked?9.700001:11.700001)&&(p.z<=8.700001||p.x>=10.299999),JSON.stringify(p));
        }
        assert.match(await command(levels),/Test passed/);
        assert.match(await command('data get entity '+player+' Air'),/\b300s\b/);
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(6);assert.deepEqual(await feet(g),actual);
      }finally{
        movement.observe=null;
        await command('setblock 10 18 10 air');await command('fill 7 17 7 11 17 12 air');
        await command('fill 9 16 8 10 16 8 stone');await command('fill 9 14 8 10 15 8 dirt');await g.reset();
      }
    });
  }
}

/** @param {Game} g @param {boolean} [nestedOnly] */
export async function testStreamBends(g,nestedOnly=false){
  const {command,player,movement}=g;
  if(!nestedOnly)for(const [name,label,tail] of /** @type {const} */([
    ['stair','相邻双弯',[[10,9],[11,9],[12,9]]],
    ['hook','水源处折返',[[9,10],[8,10],[7,10]]],
    ['third','相邻三弯',[[10,9],[10,10],[10,11]]],
    ['north','丁字口向北',[[9,6],[9,5],[9,4]]],
    ['south','丁字口向南',[[9,10],[9,11],[9,12]]],
    ['lower','丁字口进入低水位支流',[[9,6],[9,5],[9,4]]],
    ['higher','丁字口进入高水位支流',[[9,10],[9,11],[9,12]]],
    ['lower-turn','丁字口沿低水位支流到水源再向东转弯',[[9,6],[9,5],[10,5],[11,5]]],
    ['higher-turn','丁字口沿高水位支流到水源再向西折回',[[9,10],[8,10],[7,10]]]
  ])){
    const unequal=name.startsWith('lower')||name.startsWith('higher'),fork=unequal||name==='north'||name==='south';
    const side=name==='north'||name.startsWith('lower')?-1:1;
    const lane=[[8,8],[9,8],[9,8+side],...tail];
    const other=fork?[1,2,3,4].map(offset=>[9,8-side*offset]):[];
    const area=fork?'6 17 3 13 17 13':'6 17 7 13 17 12',low=fork?7:8;
    const route=lane.slice(1).map(([x,z])=>({x:x+0.5,y:17,z:z+0.5}));
    const end=route.at(-1)??assert.fail();
    // 北侧水源比南侧远一格。以实际表层水位确认来水，深槽底部独立核对。
    const points=[...lane,...other].map(([x,z],i)=>{
      const level=unequal&&z<8?Math.max(0,z-5):i<lane.length?Math.max(0,3-i):Number(i===lane.length);
      return {x,z,level};
    });
    const levels='execute '+points.map(({x,z,level})=>'if block '+x+' 17 '+z+' water[level='+level+']').join(' ');
    const bed=unequal?11:14;
    const wet=new Set(lane.map(([x,z])=>x+','+z));
    /** @param {Point} p */
    const back=p=>Math.abs(p.x-8.3)<1e-5&&p.y===17&&Math.abs(p.z-8.5)<=0.08;
    /** @param {Point} p @param {Point} q */
    const near=(p,q)=>Math.hypot(p.x-q.x,p.z-q.z)<=0.24;
    for(const obstacle of unequal?['none','end','source']:['none','end']){
      const blocked=obstacle!=='none',early=obstacle==='source';
      const [endX,endZ]=early?tail[side<0?1:0]:tail.at(-1)??assert.fail();
      const stop=early?0:blocked?route.length-3:route.length-1;
      const mode=blocked?'water_only':'water',key='bends-'+name+'-'+obstacle;
      const success=unequal?'通过六格深槽并在上游静水停靠':'逆流通过三格深水，在上游静水停靠';
      const labelEnd=early?'前水源上方出现低顶，保持来水且从交点退回原浅台':
        blocked?'后末端封路，按相反次序退回原浅台':success;
      await g.scenario(label+labelEnd,async()=>{
        /** @type {Point[]} */const path=[];
        try{
          await g.reset();
          await command('tp '+player+' 5.5 17 8.5 0 0');await g.afterTicks(4);
          await command('fill '+area+' stone');
          for(const {x,z,level} of points)if(level)await command('setblock '+x+' 17 '+z+' air');
          for(const {x,z,level} of points)if(!level)await command('setblock '+x+' 17 '+z+' water');
          await g.wait(async()=>/Test passed/.test(await command(levels)));
          await command('fill 9 '+bed+' '+low+' 9 '+bed+' 9 stone');
          await command('fill 9 '+(bed+1)+' '+low+' 9 16 9 water');
          await g.afterTicks(25);assert.match(await command(levels),/Test passed/);
          for(let z=low;z<=9;z++){
            let check='execute if block 9 '+bed+' '+z+' stone';
            for(let y=bed+1;y<=16;y++)check+=' if block 9 '+y+' '+z+' water[level=0]';
            assert.match(await command(check),/Test passed/);
          }
          await command('tp '+player+' 8.3 17 8.5 0 0');await g.afterTicks(8);
          await g.wait(async()=>back(movement)&&back(await feet(g)));
          const plan=(await g.call('observe_world',{intent:'route_preview',...end,mode})).data;
          assert.equal(plan.mode,mode);assert.deepEqual(plan.route,route,JSON.stringify(plan));
          const args={intent:'reach',...end,mode,timeoutMs:20000};
          movement.observe=p=>{path.push(p);};
          const ref=await g.start('navigate',args,key);
          if(blocked){
            await g.wait(async()=>{
              if(near(movement,route[stop]))return true;
              const op=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
              assert.equal(op.outcome,undefined,JSON.stringify({op,last:path.slice(-4)}));return false;
            },16000);
            await command('setblock '+endX+' 18 '+endZ+' stone');
          }
          const op=await g.done(ref,22000);
          assert.equal(op.outcome,blocked?'partial':'achieved',JSON.stringify({op,writes:path.length,last:path.slice(-4)}));
          assert.equal(op.data.arrived,!blocked);assert.equal(op.data.sentToServer,true);
          const actual=await feet(g);assert.deepEqual(op.data.position,actual);
          if(blocked){
            assert.ok(back(actual),JSON.stringify({actual,op,last:path.slice(-4)}));assert.match(op.data.message,/退回下游浅台并停稳/);
            assert.match(await command('execute if block '+endX+' 18 '+endZ+' stone'),/Test passed/);
          }else assert.ok(Math.hypot(actual.x-end.x,actual.z-end.z)<=0.2&&actual.y===17,JSON.stringify(actual));
          let index=-1;
          const visits=Array.from({length:stop+1},(_,i)=>i);
          if(blocked)visits.push(...visits.slice(0,-1).reverse());
          for(const target of visits){
            const next=path.findIndex((p,i)=>i>index&&near(p,route[target]));
            assert.ok(next>index,JSON.stringify({target,index,writes:path.length}));index=next;
          }
          assert.ok(path.some(p=>p.x>9&&p.y>17));
          for(const p of path){
            assert.ok(p.y>=17&&p.y<17+5/9,JSON.stringify(p));
            for(const dx of [-0.299999,0.299999])for(const dz of [-0.299999,0.299999]){
              const x=Math.floor(p.x+dx),z=Math.floor(p.z+dz);
              assert.ok(wet.has(x+','+z)&&(!blocked||x!==endX||z!==endZ),JSON.stringify(p));
            }
          }
          assert.match(await command(levels),/Test passed/);
          assert.match(await command('data get entity '+player+' Air'),/\b300s\b/);
          assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
          await g.afterTicks(6);assert.deepEqual(await feet(g),actual);
        }finally{
          movement.observe=null;
          await command('setblock '+endX+' 18 '+endZ+' air');
          await command('fill '+area+' air');
          await command('fill 9 '+bed+' '+low+' 9 16 9 dirt');
          await g.reset();
        }
      });
    }
  }

  /** @param {-1|1} weak */
  async function nestedConfluence(weak){
    const area='5 11 5 12 17 13',nodeZ=8+weak*2,oppositeZ=8-weak,oppositeFarZ=8-weak*2,wallZ=8+weak*3;
    const deep=[[9,8],[9,8+weak],[9,nodeZ],[9,oppositeZ],[9,oppositeFarZ],[8,nodeZ],[10,nodeZ]];
    const points=[
      [8,8,3],[9,8,2],[9,8+weak,2],[9,nodeZ,1],[9,oppositeZ,1],[9,oppositeFarZ,0],
      [8,nodeZ,1],[10,nodeZ,0],[7,nodeZ,0],[6,nodeZ,0]
    ];
    const levels='execute '+points.map(([x,z,level])=>'if block '+x+' 17 '+z+' water[level='+level+']').join(' ');
    const target={x:6.5,y:17,z:nodeZ+0.5,mode:/** @type {const} */('water_only')};
    const route=[
      {x:9.5,y:17,z:8.5},{x:9.5,y:17,z:8.5+weak},{x:9.5,y:17,z:nodeZ+0.5},
      {x:8.5,y:17,z:nodeZ+0.5},{x:7.5,y:17,z:nodeZ+0.5},{x:6.5,y:17,z:nodeZ+0.5}
    ];
    /** @param {Point} p @param {Point} q */
    const near=(p,q)=>Math.hypot(p.x-q.x,p.z-q.z)<=0.24;
    try{
      await g.reset();
      await command('fill '+area+' stone');
      for(const [x,z] of deep)await command('fill '+x+' 15 '+z+' '+x+' 16 '+z+' water');
      for(const [x,z,level] of points){
        if(level)await command('setblock '+x+' 17 '+z+' water[level='+level+']');
        else await command('setblock '+x+' 17 '+z+' water');
      }
      await g.afterTicks(25);
      const surface=await command(levels);
      if(!/Test passed/.test(surface)){
        const blocks=[];
        for(const [x,z] of points){
          let level='other';
          for(let candidate=0;candidate<8;candidate++)
            if(/Test passed/.test(await command('execute if block '+x+' 17 '+z+' water[level='+candidate+']'))){level=String(candidate);break;}
          blocks.push([x,z,level]);
        }
        assert.match(surface,/Test passed/,JSON.stringify({surface,blocks}));
      }
      for(const [x,z] of deep){
        let check='execute';
        for(let y=15;y<=16;y++)check+=' if block '+x+' '+y+' '+z+' water[level=0]';
        assert.match(await command(check),/Test passed/,x+','+z);
      }
      assert.match(await command('execute if block 9 17 '+wallZ+' stone if block 9 17 '+oppositeZ+' water[level=1] if block 10 17 '+nodeZ+' water[level=0]'),/Test passed/);
      await command('tp '+player+' 8.3 17 8.5 0 0');await g.afterTicks(5);
      await g.wait(async()=>Math.abs(movement.x-8.3)<0.35&&movement.y===17&&Math.abs(movement.z-8.5)<0.35);
      const preview=(await g.call('observe_world',{intent:'route_preview',...target})).data;
      const probes=[];
      if(!preview.route)for(const [x,z] of [[9,6],[7,10],[10,10],[6,10]]){
        const data=(await g.call('observe_world',{intent:'route_preview',x:x+0.5,y:17,z:z+0.5,mode:'water_only'})).data;
        probes.push({x,z,route:data.route,reason:data.reason});
      }
      assert.equal(preview.mode,'water_only');assert.deepEqual(preview.route,route,JSON.stringify({preview,start:await feet(g),probes}));
      const args={intent:'reach',...target,timeoutMs:30000},key='nested-asymmetric-bends-'+weak;
      /** @type {Point[]} */const path=[];
      movement.observe=p=>{path.push(p);};
      const before=movement.changes;
      const ref=await g.start('navigate',args,key);
      const operation=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
      assert.equal(operation.ref,ref);assert.equal(operation.outcome,undefined);
      const result=await g.done(ref,32000);
      assert.equal(result.outcome,'achieved',JSON.stringify({result,writes:path.length,last:path.slice(-4)}));
      assert.equal(result.data.arrived,true);assert.equal(result.data.sentToServer,true);
      const actual=await feet(g);
      assert.deepEqual(result.data.position,actual);
      assert.ok(Math.hypot(actual.x-target.x,actual.z-target.z)<=0.2&&actual.y===17,JSON.stringify(actual));
      assert.ok(movement.changes>before);
      let index=-1;
      for(let step=0;step<route.length;step++){
        const next=path.findIndex((p,i)=>i>index&&near(p,route[step]));
        assert.ok(next>index,JSON.stringify({step,index,writes:path.length}));index=next;
      }
      const wet=new Set(points.map(([x,z])=>x+','+z));
      for(const p of path){
        assert.ok(p.y>=17&&p.y<17+5/9,JSON.stringify(p));
        for(const dx of [-0.299999,0.299999])for(const dz of [-0.299999,0.299999])
          assert.ok(wet.has(Math.floor(p.x+dx)+','+Math.floor(p.z+dz)),JSON.stringify(p));
      }
      assert.match(await command(levels),/Test passed/);
      assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
      await g.afterTicks(6);assert.deepEqual(await feet(g),actual);
    }finally{
      movement.observe=null;
      await command('fill '+area+' air');
      await command('fill 5 16 5 12 16 13 stone');
      await g.reset();
    }
  }
  for(const weak of /** @type {const} */([-1,1]))
    await g.scenario('外层丁字汇流转入'+(weak<0?'北':'南')+'侧非对称 T 支流并停稳',()=>nestedConfluence(weak));
}
