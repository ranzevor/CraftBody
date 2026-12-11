import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerAbilities } from '../src/world/playerAbilities.js';
import { PlayerStateError } from '../src/contracts/player-state.js';

/** @typedef {ReturnType<typeof createPlayerAbilities>} Abilities */
/** @param {Abilities} state @param {number} sequence @param {number} flags @param {number} [flyingSpeed] @param {number} [walkingSpeed] */
function abilities(state,sequence,flags,flyingSpeed=Math.fround(0.05),walkingSpeed=Math.fround(0.1)) {return state.applyAbilities({sequence,flags,flyingSpeed,walkingSpeed});}
/** @param {number} value */
function bits(value) {const data=Buffer.alloc(4);data.writeFloatBE(value);return data.toString('hex');}

test('能力构造默认与四种首次模式按官方矩阵建立，来源不冒充服务器能力',t=>{
  const rows=[
    {mode:0,flags:[false,false,false,false,true]},
    {mode:1,flags:[true,false,true,true,true]},
    {mode:2,flags:[false,false,false,false,false]},
    {mode:3,flags:[true,true,true,false,false]}
  ];
  for(const row of rows) {
    const state=createPlayerAbilities(/** @type {0|1|2|3} */(row.mode));t.after(()=>{state.dispose();});
    const result=state.snapshot(),client=result.client;
    assert.deepEqual([client.invulnerable,client.flying,client.mayfly,client.instabuild,client.mayBuild],row.flags);
    assert.equal(bits(client.flyingSpeed),'3d4ccccd');assert.equal(bits(client.walkingSpeed),'3dcccccd');
    assert.equal(result.lastAbilitiesInput,null);assert.equal(result.lastSequence,0);
    assert.equal(result.sources.flyingSpeed.kind,'default');assert.equal(result.sources.mayBuild.kind,'gamemode');
    if(row.mode===1)assert.deepEqual(result.sources.flying,{kind:'gamemode',sequence:null,gamemode:0,previousEntityMode:false});
  }
});

test('signed能力字节各位独立，未知高位保留raw且不增加权限或改mayBuild',t=>{
  const state=createPlayerAbilities(2);t.after(()=>{state.dispose();});
  const flags=[1,2,4,8,-128,-16,-1,0];
  for(const [index,flag] of flags.entries()) {
    const result=abilities(state,index+1,flag),client=result.client;
    assert.deepEqual([client.invulnerable,client.flying,client.mayfly,client.instabuild],[Boolean(flag&1),Boolean(flag&2),Boolean(flag&4),Boolean(flag&8)]);
    assert.equal(client.mayBuild,false);assert.equal(result.lastAbilitiesInput?.flags,flag);
    assert.equal(result.sources.mayBuild.kind,'gamemode');assert.equal(result.sources.flying.kind,'serverAbilities');
    if(flag===2){assert.equal(client.flying,true);assert.equal(client.mayfly,false);}
  }
});

test('能力速度按f32原样赋值，允许负值、NaN、Infinity和负零',t=>{
  const state=createPlayerAbilities();t.after(()=>{state.dispose();});
  const values=[Math.fround(-1.25),NaN,Infinity,-Infinity,-0];
  for(const [index,value] of values.entries()) {
    const result=abilities(state,index+1,0,value,value);
    assert.ok(Object.is(result.client.flyingSpeed,value));assert.ok(Object.is(result.client.walkingSpeed,value));
    assert.ok(Object.is(result.lastAbilitiesInput?.flyingSpeed,value));assert.ok(Object.is(result.lastAbilitiesInput?.walkingSpeed,value));
  }
});

test('普通模式变更覆盖权限，creative保留已有flying且所有模式保留速度',t=>{
  const state=createPlayerAbilities();t.after(()=>{state.dispose();});
  abilities(state,1,2,Math.fround(0.375),Math.fround(-0.25));
  const first=state.applyGamemode({sequence:2,gamemode:1});
  assert.equal(first.client.flying,true);assert.equal(first.sources.flying.kind,'serverAbilities');
  assert.deepEqual(first.sources.invulnerable,{kind:'gamemode',sequence:2,gamemode:1,previousEntityMode:false});
  assert.equal(first.sources.flyingSpeed.kind,'serverAbilities');
  const spectator=state.applyGamemode({sequence:3,gamemode:3});assert.equal(spectator.client.flying,true);assert.equal(spectator.client.mayBuild,false);
  const adventure=state.applyGamemode({sequence:4,gamemode:2});
  assert.deepEqual([adventure.client.invulnerable,adventure.client.flying,adventure.client.mayfly,adventure.client.instabuild,adventure.client.mayBuild],[false,false,false,false,false]);
  const survival=state.applyGamemode({sequence:5,gamemode:0});assert.equal(survival.client.mayBuild,true);
  for(const value of [first,spectator,adventure,survival]){assert.equal(value.client.flyingSpeed,Math.fround(0.375));assert.equal(value.client.walkingSpeed,Math.fround(-0.25));}
  assert.deepEqual(survival.lastModeInput,{sequence:5,gamemode:0});assert.equal(survival.lastAbilitiesInput?.sequence,1);
});

test('首次creative与旧creative或spectator重生到creative的flying按构造顺序区分',t=>{
  const creative=createPlayerAbilities(1),spectator=createPlayerAbilities(3);
  t.after(()=>{creative.dispose();spectator.dispose();});
  assert.equal(creative.snapshot().client.flying,false);abilities(creative,1,15,Math.fround(0.5),Math.fround(0.7));
  const fromCreative=creative.respawn(1),fromSpectator=spectator.respawn(1);t.after(()=>{fromCreative.dispose();fromSpectator.dispose();});
  assert.equal(fromCreative.snapshot().client.flying,false);assert.equal(fromCreative.snapshot().sources.flying.kind,'default');
  assert.equal(fromSpectator.snapshot().client.flying,true);
  assert.deepEqual(fromSpectator.snapshot().sources.flying,{kind:'gamemode',sequence:null,gamemode:3,previousEntityMode:true});
  for(const result of [fromCreative.snapshot(),fromSpectator.snapshot()]) {
    assert.equal(bits(result.client.flyingSpeed),'3d4ccccd');assert.equal(bits(result.client.walkingSpeed),'3dcccccd');
  }
});

test('前置abilities输入在重生后只保留来源，后置包才覆盖新镜像',t=>{
  const state=createPlayerAbilities(0);t.after(()=>{state.dispose();});
  abilities(state,8,15,Math.fround(0.75),Math.fround(0.5));
  const next=state.respawn(0);t.after(()=>{next.dispose();});
  const first=next.snapshot();assert.equal(first.lastSequence,8);
  assert.deepEqual(first.lastAbilitiesInput,{sequence:8,flags:15,flyingSpeed:Math.fround(0.75),walkingSpeed:Math.fround(0.5),origin:'previousEntity'});
  assert.deepEqual([first.client.invulnerable,first.client.flying,first.client.mayfly,first.client.instabuild],[false,false,false,false]);
  assert.equal(first.client.flyingSpeed,Math.fround(0.05));
  assert.throws(()=>abilities(next,8,0),e=>e instanceof PlayerStateError&&e.code==='stalePlayerSequence');
  const after=abilities(next,9,4,Math.fround(0.375),Math.fround(0.125));
  assert.equal(after.lastAbilitiesInput?.origin,'server');assert.equal(after.client.mayfly,true);assert.equal(after.client.flyingSpeed,Math.fround(0.375));
  assert.equal(state.snapshot().client.flyingSpeed,Math.fround(0.75));assert.equal(first.lastAbilitiesInput?.origin,'previousEntity');
});

test('能力与模式更新共享线序，异常模式拒绝后同一序号仍可使用',t=>{
  const state=createPlayerAbilities();t.after(()=>{state.dispose();});abilities(state,4,0);
  const before=state.snapshot();
  assert.throws(()=>state.applyGamemode({sequence:4,gamemode:1}),e=>e instanceof PlayerStateError&&e.code==='stalePlayerSequence');
  assert.throws(()=>state.applyGamemode({sequence:5,gamemode:4}),e=>e instanceof PlayerStateError&&e.code==='invalidPlayerInteger');
  assert.deepEqual(state.snapshot(),before);state.applyGamemode({sequence:5,gamemode:1});
  assert.throws(()=>abilities(state,5,0),e=>e instanceof PlayerStateError&&e.code==='stalePlayerSequence');
  abilities(state,6,0);assert.equal(state.snapshot().client.mayBuild,true);
});

test('能力快照、新旧玩家和其他Bot隔离，关闭任一实例不会修改副本',t=>{
  const state=createPlayerAbilities(),other=createPlayerAbilities();t.after(()=>{state.dispose();other.dispose();});
  const input={sequence:1,flags:4,flyingSpeed:Math.fround(0.5),walkingSpeed:Math.fround(0.25)};
  const before=state.applyAbilities(input);input.flags=15;input.flyingSpeed=1;
  const next=state.respawn(3);t.after(()=>{next.dispose();});
  abilities(next,2,2);assert.equal(state.snapshot().client.flying,false);assert.equal(other.snapshot().lastSequence,0);
  assert.ok(Object.isFrozen(before));assert.ok(Object.isFrozen(before.client));assert.ok(Object.isFrozen(before.sources));
  assert.ok(Object.isFrozen(before.lastAbilitiesInput));for(const source of Object.values(before.sources))assert.ok(Object.isFrozen(source));
  assert.throws(()=>{/** @type {any} */(before.client).flying=true;},TypeError);
  assert.equal(state.dispose(),true);assert.equal(state.dispose(),false);
  for(const run of [()=>state.snapshot(),()=>abilities(state,2,0),()=>state.applyGamemode({sequence:2,gamemode:1}),()=>state.respawn(0)]) {
    assert.throws(run,e=>e instanceof PlayerStateError&&e.code==='disposedPlayerAbilities');
  }
  assert.equal(next.snapshot().client.flying,true);assert.equal(before.client.flyingSpeed,Math.fround(0.5));
});
