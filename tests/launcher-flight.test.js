import assert from 'node:assert/strict';
import test from 'node:test';
import { clearShot, ownProjectile, planShot } from '../src/world/launcherFlight.js';
import { minecraftBlockRules as blocks } from '../src/adapters/minecraft/blockRulesData.js';

const eye={x:8.5,y:18.62,z:8.5},point={x:8.5,y:18,z:14.5};
const air=blocks.stateByName?.('air')??assert.fail();
const stone=blocks.stateByName?.('stone')??assert.fail();
const bounds={minX:-64,minZ:-64,maxX:64,maxZ:64};
for(const [weapon,velocity] of /** @type {const} */([['bow',3],['crossbow',Math.fround(3.15)],['trident',2.5]])){
  test(weapon+' 的低抛轨迹逐刻积分，只有对应射手、起点、速度与弹体种类可以确认发射',()=>{
    const shot=planShot('minecraft:'+weapon,eye,point);
    assert.ok(shot);
    assert.ok(Math.abs(Math.hypot(...Object.values(shot.arc.velocity))-velocity)<1e-8);
    let p=shot.start,v=shot.arc.velocity;
    for(let i=1;i<shot.arc.path.length;i++){
      const dt=Math.min(1,shot.arc.ticks-i+1),end=shot.arc.path[i];
      p={x:p.x+v.x*dt,y:p.y+v.y*dt,z:p.z+v.z*dt};
      assert.ok(Math.hypot(p.x-end.x,p.y-end.y,p.z-end.z)<1e-8);
      v={x:v.x*Math.fround(0.99),y:v.y*Math.fround(0.99)-0.05,z:v.z*Math.fround(0.99)};
    }
    const row=/** @type {import('../src/contracts/entity-network.js').EntityNetworkRecord} */(/** @type {unknown} */({
      type:{name:weapon==='trident'?'minecraft:trident':'minecraft:arrow'},spawnData:7,targetPosition:shot.start,
      velocity:{...shot.arc.velocity,x:0.01}
    }));
    assert.ok(ownProjectile(shot,row,7));
    for(const changed of [{spawnData:8},{targetPosition:eye},{velocity:{...shot.arc.velocity,z:0}},
      {velocity:null},{type:{...row.type,name:'minecraft:spectral_arrow'}}])assert.ok(!ownProjectile(shot,{...row,...changed},7));
  });
}

test('出手前检查每段散布、边界和其他身体，不能跨越未加载格或从方块背面射击',()=>{
  const shot=planShot('minecraft:bow',eye,point);assert.ok(shot);
  assert.ok(clearShot(shot,()=>air,bounds,[]));
  assert.ok(!clearShot(shot,p=>p.z===10?null:air,bounds,[]));
  assert.ok(!clearShot(shot,p=>p.z===11&&p.y===18?stone:air,bounds,[]));
  const box={minX:8.75,maxX:9.2,minZ:10,maxZ:11,minY:17,maxY:19};
  assert.ok(!clearShot(shot,()=>air,bounds,[box]));
  assert.ok(clearShot(shot,()=>air,bounds,[{...box,minX:9.3,maxX:9.7}]));
  assert.ok(!clearShot(shot,()=>air,{...bounds,maxZ:14.52},[]));
  const wall={x:8,y:18,z:11};
  assert.equal(planShot('minecraft:bow',eye,wall,'south'),null);
  const target=planShot('minecraft:bow',eye,wall,'north');assert.ok(target);
  assert.ok(!clearShot(target,()=>air,bounds,[],wall));
  assert.ok(clearShot(target,p=>p.z===11?stone:air,bounds,[],wall));
  assert.equal(planShot('minecraft:bow',eye,{...point,z:30}),null);
  assert.equal(planShot('minecraft:bow',eye,{...point,x:NaN}),null);
});
