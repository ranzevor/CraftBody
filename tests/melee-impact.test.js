import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeleeImpact, observedHealth } from '../src/bootstrap/meleeImpact.js';
import { damageEventInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';
import { meleeInterval, singleSwordTarget } from '../src/world/meleeRules.js';
import { defaultPlayerStack } from '../src/bootstrap/defaultItemStack.js';
import { livingInteractionBounds } from '../src/world/interactionBounds.js';

/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../src/contracts/entity-client.js').EntityClientRecord} Body */
/** @typedef {import('../src/contracts/combat.js').DamageEvent} Damage */

const feet={x:2,y:20,z:3},mob='minecraft:cow';
/** @param {number} [value] @param {number} [sequence] @param {string} [name] */
function entity(value=10,sequence=8,name=mob){
  return /** @type {Entity} */(/** @type {unknown} */({entityId:4,incarnation:1,wireTypeId:7,targetPosition:feet,
    type:{name,typeId:7,width:0.9,height:1.4},metadata:[{key:9,type:'float',value,sequence,entryOrdinal:0}]}));
}
const player=9,types=['minecraft:mob_attack','minecraft:player_attack'];
const input={entityId:4,sourceTypeId:1,sourceCauseId:10,sourceDirectId:10,sourcePosition:undefined};
/** @type {Damage} */
const event={entityId:4,sequence:11,kind:'minecraft:player_attack',cause:9,direct:9,atPosition:false};
const impact=()=>createMeleeImpact(entity(),player,10);

test('按本连接注册表解释伤害类型，实体零号和缺失来源不同，空间来源不能当作近战',()=>{
  assert.deepEqual(damageEventInput(input,types,11),event);
  assert.deepEqual(damageEventInput({...input,sourceCauseId:0,sourceDirectId:1},types,11),{...event,cause:null,direct:0});
  assert.deepEqual(damageEventInput({...input,sourcePosition:feet},types,11),{...event,atPosition:true});
  assert.equal(damageEventInput(input,types.slice().reverse(),11)?.kind,'minecraft:mob_attack');
  assert.equal(damageEventInput(input,null,11)?.kind,null);
  for(const bad of [{entityId:2.5},{sourceTypeId:null},{sourceCauseId:NaN},{sourceDirectId:2147483648}])
    assert.equal(damageEventInput({...input,...bad},types,11),null);
});

test('直接伤害回包不携带数值，原对象后续的新生命值才构成独立的损失事实',()=>{
  const i=impact();
  i.damage({...event,sequence:10});i.damage({...event,entityId:5});
  assert.equal(i.facts().hit,false);i.damage(event);
  i.observe(entity(10,8));assert.equal(i.facts().loss,null);assert.ok(!i.facts().resolved);
  i.observe(entity(4.5,12));i.observe(entity(4.5,12));
  assert.deepEqual(i.facts(),{hit:true,revision:11,loss:5.5,dead:false,defeated:false,other:false,gone:false,resolved:true});
  i.observe(null);
  assert.equal(i.facts().gone,true);assert.equal(i.facts().defeated,false);
  assert.equal(observedHealth(entity(-1)),null);assert.equal(observedHealth(entity(NaN)),null);
  const missing=createMeleeImpact({...entity(),metadata:[]},player,10);
  missing.damage(event);missing.observe(entity(2,12));assert.equal(missing.facts().loss,null);
});

test('先有本人直接命中，再收到死亡状态与零生命，末击只计剩余生命',()=>{
  const i=impact();
  i.damage(event);i.status(3,12);
  assert.equal(i.facts().dead,true);assert.equal(i.facts().defeated,true);assert.equal(i.facts().loss,null);
  i.observe(entity(0,13));i.observe(null);
  assert.deepEqual(i.facts(),{hit:true,revision:11,loss:10,dead:true,defeated:true,other:false,gone:true,resolved:true});
  const late=impact();late.damage(event);late.observe(entity(7,12));late.status(3,13);
  for(const read of [false,true,true]){
    if(read)late.observe(entity(0,14));
    const result=late.facts();
    assert.deepEqual([result.hit,result.loss,result.dead,result.defeated,result.other],[true,3,true,false,true]);
  }
  const early=impact();early.damage(event);early.observe(entity(0,12));early.status(3,13);
  assert.equal(early.facts().defeated,true);
  const revival=impact();revival.damage(event);revival.status(35,12);revival.observe(entity(1,13));
  assert.equal(revival.facts().defeated,false);assert.equal(revival.facts().loss,null);
});

test('其他来源、序号倒退或相互竞争的事件不能解释为本人造成的净损失或击败',()=>{
  for(const fields of [{cause:null},{direct:null},{cause:8},{direct:8},{atPosition:true},{kind:null},
    {kind:'minecraft:mob_attack'},{kind:'minecraft:arrow'}]){
    const i=impact();i.damage({...event,...fields});i.observe(entity(0,12));
    const r=i.facts();
    assert.deepEqual([r.hit,r.dead,r.loss,r.defeated],[false,true,null,null]);
  }
  for(const order of ['metadata','duplicate','other','rewind','revive']){
    const i=impact();
    if(order==='metadata')i.observe(entity(8,11));
    i.damage({...event,sequence:12});
    if(order==='duplicate')i.damage({...event,sequence:13});
    if(order==='other')i.damage({...event,cause:22,sequence:13});
    if(order==='rewind')i.damage({...event,sequence:11});
    i.status(3,14);i.observe(entity(order==='revive'?1:0,15));
    assert.equal(i.facts().other,true);assert.equal(i.facts().loss,null);assert.equal(i.facts().defeated,null);
  }
});

test('消失或编号复用不能当作击败，也不能用下一代的生命值确认上一击',()=>{
  for(const replacement of [null,{...entity(),entityId:77},{...entity(),incarnation:2},entity(0,12,'minecraft:creeper')]){
    const i=impact();i.damage(event);i.observe(replacement);i.status(3,14);i.observe(entity(0,15));
    const r=i.facts();assert.equal(r.gone,true);
    assert.deepEqual([r.hit,r.loss,r.dead,r.defeated,r.resolved],[true,null,null,null,false]);
  }
});

/** @param {string} [type] */
function body(type=mob){
  return /** @type {Body} */(/** @type {unknown} */({entityId:4,type,incarnation:1,position:feet,
    vehicleId:null,bodyReason:null,scale:1,passengers:[]}));
}

test('引爆方向不是年龄，幼年僵尸和插值未完的生物不能套用成年站姿',()=>{
  for(const type of ['minecraft:creeper','minecraft:zombie','minecraft:husk','minecraft:drowned','minecraft:spider']){
    const row=entity(10,5,type);
    const entry={key:16,type:'boolean',value:true,sequence:6,entryOrdinal:0};
    assert.ok(livingInteractionBounds(row,body(type)));
    assert.equal(livingInteractionBounds(row,{...body(type),position:{...feet,x:2.01}}),null);
    if(type==='minecraft:creeper')assert.ok(livingInteractionBounds({...row,metadata:[{...entry,type:'int',value:-1}]},body(type)));
    else if(type!=='minecraft:spider')assert.equal(livingInteractionBounds({...row,metadata:[entry]},body(type)),null);
  }
});

test('普通剑须排除隔墙旁击，边界外与掉落物不妨碍出手，位置或世界未同步时不放行',()=>{
  /** @param {number} dx @param {string} [type] @param {number} [revision] */
  function permits(dx,type='minecraft:pig',revision=1){
    const p={...feet,x:feet.x+dx};
    const other={...body(type),entityId:7,position:p,possiblePickBounds:{minX:p.x-0.45,maxX:p.x+0.45,
      minY:p.y,maxY:p.y+1.4,minZ:p.z-0.45,maxZ:p.z+0.45}};
    const subjects=[entity(),{...entity(10,8,type),entityId:7,targetPosition:p}];
    const a={lastSequence:14,binding:{worldRevision:1},entities:subjects};
    const b={lastSequence:14,binding:{worldRevision:revision},entities:[body(),other]};
    return singleSwordTarget(/** @type {any} */(a),/** @type {any} */(b),player,4);
  }
  assert.ok(!permits(1.89));assert.ok(permits(1.91));
  for(const kind of ['text_display','glow_item_frame','item_frame','arrow','minecart','boat'])
    assert.ok(permits(1,'minecraft:'+kind),kind);
  assert.ok(permits(1.1,'minecraft:item'));assert.ok(!permits(3,'minecraft:pig',2));
});

test('以实际同步的主手攻速计算间隔，换装前的旧修饰或错误武器不算冷却完成',()=>{
  /** @param {number} amount @param {string} [kind] */
  function playerWith(amount,kind='server'){
    return /** @type {any} */({attributes:{attributes:[{key:'generic.attack_speed',value:4+amount,source:{kind},
      modifiers:amount?[{id:'minecraft:base_attack_speed',amount,operation:0}]:[]}]}});
  }
  const sword=defaultPlayerStack('minecraft:iron_sword'),axe=defaultPlayerStack('minecraft:iron_axe');
  assert.ok(sword&&axe);
  const equipped=playerWith(Math.fround(-2.4));
  assert.equal(meleeInterval(equipped,sword),14);
  assert.equal(meleeInterval(playerWith(Math.fround(-3.1)),axe),23);
  assert.equal(meleeInterval(playerWith(0),null),12);
  assert.equal(meleeInterval(equipped,axe),null);assert.equal(meleeInterval(equipped,null),null);
  assert.equal(meleeInterval(playerWith(0),axe),null);
  assert.equal(meleeInterval(playerWith(Math.fround(-2.4),'previousEntity'),sword),null);
});
