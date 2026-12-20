import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createEntityObservation } from '../src/bootstrap/entityObservation.js';
import { createNotificationObservation } from '../src/bootstrap/notificationObservation.js';
import { entitiesSchema,entitySchema,entitiesParameters,entityParameters,EntityObservationError,isEntitiesRequest,
  entityInRange,entityMatches,validEntity } from '../src/contracts/entity-observation.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { traceEntitySight } from '../src/world/blockInteractionRay.js';
import { createEntityPickTest } from '../src/world/entityPickRay.js';
import { createEntityMetadataInput } from '../src/adapters/minecraft/entityMetadataInput.js';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath,minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../src/contracts/kernel.js').Position} Position */
/** @typedef {import('../src/contracts/entity-observation.js').EntitiesRequest} Request */
const input=/** @type {const} */({shape:'sphere',radius:8});
const signal=new AbortController().signal;
const ajv=new Ajv2020({strict:true});
const accepts=ajv.compile({type:'object',additionalProperties:false,...entitiesParameters});
const single=ajv.compile({type:'object',additionalProperties:false,...entityParameters});
const listValid=ajv.compile(entitiesSchema),readValid=ajv.compile(entitySchema);
const id='10112233-4455-6677-8899-aabbccddeeff';

/** @param {import('node:test').TestContext} t */
function fixture(t){
  const clock=new FakeClock();
  const binding={sessionRef:'observer-a',epoch:1,dimensionEpoch:1,configurationEpoch:1,worldRevision:1};
  const dimension={sessionEpoch:1,configurationEpoch:1,dimensionRef:'minecraft:overworld',minY:-64,worldHeight:384};
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const session={...binding,executionGeneration:1,dimensionRef:dimension.dimensionRef,state:'ready',gameVersion:'1.21.1',isolated:false};
  const eye={x:8.5,y:1.62,z:2.5};
  const player={identity:{entityId:7,resolvedDimension:dimension},scope:{...binding,entityRevision:1},
    coverage:{player:true},position:{replyCompleted:true,revision:1,position:{x:8.5,y:0,z:2.5}},body:{eyePosition:eye,revision:1,
      boundingBox:{minX:8.2,minY:0,minZ:2.2,maxX:8.8,maxY:1.8,maxZ:2.8}},deathObserved:false};
  const state={sequence:0,revision:1,read:0,mode:/** @type {number|null} */(0),loaded:true,available:true};
  const bounds={minX:-200,minZ:-200,maxX:200,maxZ:200};
  /** @type {(ctx:Context)=>boolean} */let valid=()=>false;
  function world(){
    const network=createEntityClientStore({binding,localEntityId:7,clock,isCurrent:()=>true,types:minecraftEntityTypes,
      validateRead:context=>valid(context),math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier});
    const client=network.clientPort;assert.ok(client);
    return {network,client};
  }
  let {network,client}=world();
  /** @type {Map<string,string|number>} */const blocks=new Map();
  /** @type {Context[]} */const contexts=[];
  /** @type {{duringRead:()=>void}} */const hooks={duringRead:()=>{}};
  let domain={
    worldPort:{
      receiveSequence:()=>state.sequence,readDimension:()=>({value:state.available?dimension:null,stateRevision:state.revision}),
      readBorder:()=>({value:{bounds},stateRevision:state.revision}),hasColumn:()=>state.loaded,
      /** @param {Position} cell @param {Context} context */
      readBlock(cell,context){
        state.read++;contexts.push(context);
        assert.equal(valid(context),true);
        const name=blocks.get(cell.x+','+cell.y+','+cell.z)??'minecraft:air';
        const rule=typeof name==='number'?rules.stateById(name):rules.stateByName?.(name);assert.ok(rule);
        const captured=state.revision;
        hooks.duringRead();
        return {...binding,reason:null,stateRevision:captured,value:{rule,stateId:rule.stateId}};
      }
    },
    playerPort:{snapshot:()=>player},
    entityPort:{readSnapshot:network.readSnapshot,readClientSnapshot:client.readSnapshot,readPlayerMode:()=>state.mode}
  };
  const observer=createEntityObservation({getSession:()=>session,clock,getDomain:()=>/** @type {import('../src/bootstrap/entityObservation.js').ReadDomain} */(/** @type {unknown} */(domain))});
  valid=observer.validate;
  const view=observer.open();
  t.after(()=>{view.dispose();network.dispose();assert.ok(contexts.every(c=>!valid(c)));});
  const metadataInput=createEntityMetadataInput();
  /** @param {number} entityId @param {string} species @param {number} [x] @param {number} [y] @param {number} [z] */
  function spawn(entityId,species,x=8.5,y=0,z=6.5){
    const type=Array.from({length:minecraftEntityTypes.typeCount},(_,i)=>minecraftEntityTypes.typeById(i))
      .find(row=>row.name==='minecraft:'+species);
    assert.ok(type);
    network.apply({kind:'spawn',sequence:++state.sequence,entityId,uuid:id,typeId:type.typeId,
      position:{x,y,z},rotation:{yaw:0,pitch:0,headYaw:0},velocity:{x:0,y:0,z:0},spawnData:0,experience:null});
  }
  /** @param {number} entityId @param {readonly object[]} metadata */
  function update(entityId,metadata){
    network.apply({kind:'metadata',sequence:++state.sequence,entityId,metadata});
  }
  /** @param {number} entityId @param {string} text @param {boolean} [visible] */
  function label(entityId,text,visible=true){
    const row=metadataInput.decode({entityId,metadata:[
      {key:2,type:'optional_component',value:{type:'string',value:text}},{key:3,type:'boolean',value:visible}]});
    update(entityId,row.metadata);
  }
  /** @param {number} entityId */
  const remove=entityId=>network.apply({kind:'remove',sequence:++state.sequence,entityIds:[entityId]});
  /** @param {Partial<Request>} [extra] */
  function list(extra={}){
    const value=view.list({...input,...extra},signal);
    assert.ok(listValid(value),JSON.stringify(listValid.errors));
    return value;
  }
  /** @param {string} ref */
  function read(ref){
    const value=view.read(ref,signal);
    assert.ok(readValid(value),JSON.stringify(readValid.errors));return value;
  }
  /** @param {boolean} visible */
  function wall(visible){
    for(let y=0;y<3;y++)blocks.set('8,'+y+',4',visible?'minecraft:stone':'minecraft:air');
    state.revision++;
  }
  function replaceWorld(){
    network.dispose();binding.worldRevision++;({network,client}=world());
    domain.entityPort.readSnapshot=network.readSnapshot;domain.entityPort.readClientSnapshot=client.readSnapshot;
  }
  return {spawn,update,label,remove,view,list,read,observer,state,player,session,bounds,wall,blocks,clock,hooks,
    get network(){return network;},get client(){return client;},replaceWorld,reconnect:()=>{domain={...domain};}};
}

/** @param {string} code */
const failed=code=>(/** @type {unknown} */ e)=>e instanceof EntityObservationError&&e.code===code;

test('候选占位只认本角色及可见的实体身体，墙后和隐形实例不会泄露，旧读资格随时撤销',t=>{
  const f=fixture(t);
  const occupied=(/** @type {number} */ z)=>f.observer.occupied({x:8,y:0,z},signal);
  assert.equal(occupied(2),true);assert.equal(occupied(3),false);
  f.spawn(61,'cow');
  assert.equal(occupied(6),true);
  assert.equal(f.observer.occupied({x:8,y:1,z:6},signal),null);
  f.wall(true);assert.equal(occupied(6),false);
  f.wall(false);
  f.update(61,[{key:0,type:'byte',value:32}]);assert.equal(occupied(6),false);
  f.update(61,[{key:0,type:'byte',value:0}]);assert.equal(occupied(6),true);
  f.hooks.duringRead=()=>{f.player.body.revision++;};
  assert.equal(occupied(6),null);
  f.hooks.duringRead=()=>{};
  f.state.available=false;
  assert.equal(occupied(6),null);
});

test('查询形状、精确范围和名称的公开输入与实体观察端口一致',()=>{
  for(const fields of [{},{species:'cow',category:'mob',name:'奶牛'},{radius:32,limit:16},{shape:'box',verticalRadius:0},
    {shape:'cylinder',verticalRadius:32,cursor:'next'}]){
    const args={...input,...fields};
    assert.ok(accepts(args),JSON.stringify(accepts.errors));assert.ok(isEntitiesRequest(args));
  }
  for(const fields of [{verticalRadius:1},{shape:'box'},{shape:'cylinder',verticalRadius:-1},{radius:0},{radius:33},
    {shape:'square'},{radius:1.5},{limit:0},{limit:17},{cursor:''},{category:'cow'},{species:'Minecraft:Cow'},
    {name:''},{name:'x'.repeat(65)},{name:'a\nb'},{entityId:4},{all:true}]){
    const args={...input,...fields};
    assert.equal(accepts(args),false);assert.equal(isEntitiesRequest(args),false);
  }
  assert.ok(single({entityRef:'ref'}));assert.equal(single({entityId:1}),false);
  const center={x:0,y:0,z:0},p={x:6,y:0,z:6};
  assert.ok(entityInRange({...input,shape:'box',verticalRadius:0},center,p));
  assert.equal(entityInRange({...input,shape:'cylinder',verticalRadius:0},center,p),false);
  assert.equal(entityInRange(input,center,p),false);
  assert.ok(entityInRange(input,center,{...p,x:0,y:8,z:0}));
});

test('从客户端眼位读取可见的具名实体，物种、类别、名称和掉落物各有独立含义',t=>{
  const f=fixture(t);
  f.spawn(61,'cow');f.label(61,'奶牛');
  f.spawn(62,'item',10);
  f.update(62,[{key:8,type:'item_stack',value:{id:'minecraft:bread',count:2,components:[],patch:[]}}]);
  f.spawn(63,'experience_orb',7);
  const result=f.list();
  assert.equal(result.status,'found');
  assert.deepEqual(result.center,f.player.body.eyePosition);
  assert.equal(result.coverage.complete,true);
  assert.deepEqual(result.entities.map(row=>row.category),['mob','item','experience']);
  const [cow,drop]=result.entities;
  assert.equal(cow.name,'奶牛');assert.equal(cow.species,'minecraft:cow');
  assert.equal(drop.item,'minecraft:bread');
  assert.ok(entityMatches({...input,name:'奶牛',species:'cow',category:'mob'},cow));
  assert.deepEqual(f.list({species:'minecraft:cow',name:'奶牛'}).entities,[cow]);
  assert.equal(f.list({category:'item',species:'cow'}).status,'not_found');
  assert.equal(f.list({name:'cow'}).status,'not_found');
  assert.deepEqual(f.read(cow.entityRef),{status:'observed',dimension:result.dimension,entity:cow});
  for(const key of ['sessionRef','entityId','incarnation','attributeInput','metadata','targetPosition',id]){
    assert.equal(JSON.stringify(result).includes(key),false);
  }
  assert.equal(readValid({status:'not_visible',dimension:result.dimension,entity:cow}),false);
  assert.equal(listValid({...result,entities:[{...cow,entityId:61}]}),false);
});

test('导航按脚位距离纳入边界实体，视线仍从眼位核对，分页不混用两个中心',t=>{
  const f=fixture(t);
  f.spawn(61,'cow');f.spawn(62,'cow',12.5,0,2.5);
  const scope={...input,radius:4,species:'cow',limit:1};
  assert.equal(f.list(scope).entities.length,0);
  const page=f.view.list(scope,signal,'feet');
  assert.deepEqual(page.center,f.player.position.position);
  assert.ok(page.nextCursor);assert.equal(page.entities.length,1);
  assert.equal(page.entities[0].position.z,6.5);
  const next={...scope,cursor:page.nextCursor};
  assert.throws(()=>f.list(next),failed('invalidCursor'));
  assert.equal(f.view.list(next,signal,'feet').entities[0].position.x,12.5);
  f.wall(true);
  assert.deepEqual(f.view.list(scope,signal,'feet').entities.map(e=>e.position.x),[12.5]);
});

test('实体自己不遮挡自己，墙或其他近处实体阻挡后不得泄露被挡对象',t=>{
  const f=fixture(t);
  const empty=f.list();
  f.spawn(8,'armor_stand');f.label(8,'被遮挡');
  const row=f.list().entities[0],ref=row.entityRef;
  f.wall(true);
  assert.deepEqual(f.list(),empty);
  assert.deepEqual(f.list({name:'被遮挡'}),empty);
  assert.deepEqual(f.read(ref),{status:'not_visible',dimension:empty.dimension,entity:null});
  f.wall(false);
  assert.deepEqual(f.read(ref).entity,row);
  f.spawn(9,'player',8.5,0,4.5);
  assert.equal(f.read(ref).status,'not_visible');
  assert.equal(f.list({species:'armor_stand'}).entities.length,0);
  f.state.mode=3;
  assert.equal(f.read(ref).status,'observed');
  assert.equal(f.list({category:'player'}).entities.length,0);
  f.state.mode=null;
  assert.equal(f.read(ref).status,'inconclusive');
});

test('精确身体顶部越过石块与下半砖可被读取，上半砖封住视线后不展示身份',t=>{
  const slab=rules.stateByName?.('minecraft:stone_slab');assert.ok(slab);
  const variants=Object.values(rules.propertiesByName?.(slab.name)??{}).reduce((n,group)=>n*group.length,1);
  const upper=Array.from({length:variants*2-1},(_,i)=>rules.stateById(slab.stateId-variants+1+i))
    .find(rule=>rule.name===slab.name&&rule.slabType==='top');
  assert.ok(upper);assert.equal(slab.slabType,'bottom');
  for(const kind of ['armor_stand','player']){
    const f=fixture(t);f.spawn(21,kind);f.label(21,'露头');
    const row=f.list().entities[0];
    f.blocks.set('8,0,5','minecraft:stone');f.blocks.set('8,1,5',slab.stateId);f.state.revision++;
    assert.deepEqual(f.list().entities,[row],kind);
    assert.deepEqual(f.read(row.entityRef).entity,row);
    f.blocks.set('8,1,3',upper.stateId);f.state.revision++;
    const hidden=f.list({name:'露头'});
    assert.equal(hidden.status,'not_found');assert.deepEqual(hidden.entities,[]);
    assert.equal(f.read(row.entityRef).status,'not_visible');
    f.blocks.delete('8,1,3');f.wall(true);
    assert.equal(f.read(row.entityRef).status,'not_visible');
  }
});

test('墙侧只露出部分身体时按当前实际宽度观察，小型和缩放后的盔甲架不借用成年宽度',t=>{
  for(const x of [7.885,9.115]){
    const f=fixture(t);f.spawn(21,'armor_stand',x);
    const row=f.list().entities[0];
    for(let y=0;y<3;y++)f.blocks.set('8,'+y+',5','minecraft:stone');
    f.state.revision++;
    assert.deepEqual(f.list().entities,[row]);
    f.update(21,[{key:15,type:'byte',value:1}]);
    assert.equal(f.read(row.entityRef).status,'not_visible');
    f.network.apply({kind:'attributes',entityId:21,sequence:++f.state.sequence,
      properties:[{key:'generic.scale',value:0.0625,modifiers:[]}]});
    f.client.tick();
    const bounds=f.client.snapshot().entities[0].bounds;assert.ok(bounds&&bounds.maxY<0.07);
    assert.equal(f.read(row.entityRef).status,'not_visible');
    f.blocks.clear();f.state.revision++;
    assert.deepEqual(f.read(row.entityRef).entity,row);
  }
});

test('范围边缘只露出的身体被范围外近处实体遮住后，续查不重放先前可见的引用',t=>{
  const f=fixture(t);
  f.player.body.eyePosition.x=8.32;
  f.spawn(21,'armor_stand',7.5,0,4);
  f.spawn(22,'armor_stand',12.32);
  for(let y=0;y<3;y++)f.blocks.set('10,'+y+',5','minecraft:stone');
  f.state.revision++;
  const scope={shape:/** @type {const} */('box'),radius:4,verticalRadius:2,limit:1};
  const {nextCursor}=f.list(scope);assert.ok(nextCursor);
  const next={...scope,cursor:nextCursor};
  const row=f.list(next).entities[0];assert.equal(row.position.x,12.32);
  f.spawn(23,'armor_stand',12.62,0,6.25);
  assert.equal(f.read(row.entityRef).status,'not_visible');
  assert.throws(()=>f.list(next),failed('cursorExpired'));
});

/** @param {ReturnType<typeof fixture>} f */
function pickAhead(f){
  const context={...f.network.binding,executionGeneration:1,clock:f.clock,signal,deadlineMonoMs:30000};
  const ray=createEntityPickTest(f.network.snapshot(),f.client.snapshot(),7,context,()=>0);
  assert.ok(ray);
  return ray(f.player.body.eyePosition,{x:8.5,y:1.62,z:6});
}

test('村民与流浪商人不挡无关射线，三帧插值穿过准星时不确认后方实体或方块',t=>{
  for(const type of ['villager','wandering_trader']){
    const f=fixture(t);
    f.spawn(21,'armor_stand');f.label(21,'目标');
    f.spawn(22,type,6.5,0,4.5);
    const target=f.list({name:'目标'}).entities[0];
    assert.equal(target.name,'目标');
    const other=f.list({species:type}).entities[0];
    assert.equal(other.species,'minecraft:'+type);assert.equal(other.category,'mob');
    assert.equal(pickAhead(f),null);
    f.network.apply({kind:'teleport',sequence:++f.state.sequence,entityId:22,
      position:{x:12.5,y:0,z:4.5},rotation:{yaw:0,pitch:0},onGround:true});
    for(const x of [6.5,8.5,10.5,12.5]){
      const blocked=x<=8.5;
      assert.equal(f.read(other.entityRef).entity?.position.x,x);
      assert.equal(pickAhead(f),blocked?'entityCoverageUnavailable':null);
      assert.equal(f.read(target.entityRef).status,blocked?'inconclusive':'observed');
      f.client.tick();
    }
  }
});

test('村民缩放期间取两帧外沿，未适配姿态不签发观察，骑乘后没有定位就不能排除遮挡',t=>{
  const f=fixture(t);
  f.spawn(22,'villager',9.5,0,4.5);
  const row=f.list().entities[0];
  const scale=(/** @type {number} */ value)=>f.network.apply({kind:'attributes',sequence:++f.state.sequence,
    entityId:22,properties:[{key:'generic.scale',value,modifiers:[]}]});
  assert.equal(pickAhead(f),null);
  scale(4);assert.equal(pickAhead(f),'entityCoverageUnavailable');
  f.client.tick();scale(1);assert.equal(pickAhead(f),'entityCoverageUnavailable');
  f.client.tick();assert.equal(pickAhead(f),null);
  f.update(22,[{key:6,type:'pose',value:2}]);
  assert.equal(f.read(row.entityRef).status,'inconclusive');
  f.update(22,[{key:6,type:'pose',value:0}]);
  assert.equal(f.read(row.entityRef).status,'observed');
  f.spawn(23,'boat',13.5,0,4.5);
  for(const passengers of [[22],[]]){
    f.network.apply({kind:'passengers',sequence:++f.state.sequence,entityId:23,passengers});
    f.client.tick();
    assert.equal(pickAhead(f),'entityCoverageUnavailable');
    assert.equal(f.read(row.entityRef).status,'inconclusive');
  }
  f.remove(22);assert.equal(pickAhead(f),null);
});

test('七种矿车均按载具观察、回读与校验，不能作为生物返回',t=>{
  const f=fixture(t);
  for(const species of ['minecart','chest_minecart','hopper_minecart','furnace_minecart',
    'command_block_minecart','tnt_minecart','spawner_minecart']){
    f.spawn(22,species);
    const page=f.list({category:'vehicle',species});
    assert.equal(page.entities.length,1,species);assert.equal(page.coverage.complete,true);
    const row=page.entities[0];
    assert.equal(row.species,'minecraft:'+species);assert.equal(row.category,'vehicle');
    assert.ok(validEntity(row));assert.equal(validEntity({...row,category:'mob'}),false);
    assert.deepEqual(f.read(row.entityRef).entity,row);assert.equal(f.list({category:'mob'}).status,'not_found');
    f.remove(22);assert.equal(f.read(row.entityRef).status,'expired');
  }
});

test('普通和动力矿车按当前车体观察与选取，缺少精确身体和回退类型保留遮挡未知',t=>{
  const f=fixture(t);
  f.spawn(22,'minecart',14.5,0,4.5);
  assert.equal(pickAhead(f),null);
  const car=f.list({category:'vehicle'}).entities[0];
  assert.equal(car?.species,'minecraft:minecart');
  assert.equal(f.read(car.entityRef).status,'observed');
  f.remove(22);f.spawn(22,'furnace_minecart',14.5,0,4.5);
  assert.equal(f.read(car.entityRef).status,'expired');
  assert.equal(pickAhead(f),null);
  f.remove(22);f.spawn(22,'furnace_minecart',8.5,1.25,4.5);
  assert.equal(pickAhead(f),'entityOccluded');
  f.remove(22);f.spawn(22,'end_crystal',14.5,0,4.5);
  assert.equal(pickAhead(f),'entityCoverageUnavailable');
  f.remove(22);
  f.network.apply({kind:'spawn',sequence:++f.state.sequence,entityId:23,uuid:id,typeId:minecraftEntityTypes.typeCount,
    position:{x:14.5,y:0,z:4.5},rotation:{yaw:0,pitch:0,headYaw:0},velocity:{x:0,y:0,z:0},spawnData:0,experience:null});
  assert.equal(pickAhead(f),'entityCoverageUnavailable');
  assert.equal(f.list().status,'inconclusive');
  f.remove(23);f.spawn(24,'pig',14.5,0,4.5);assert.equal(pickAhead(f),null);
});

test('村民身后不可确认的经验球不影响按物种找村民，换到前方的牛仍遮挡原目标',t=>{
  const f=fixture(t);
  f.spawn(20,'villager',8.5,0,4.5);f.spawn(21,'experience_orb',8.5,0,8.5);
  const query={category:/** @type {const} */('mob'),species:'villager',radius:8};
  const near=f.list({...query,radius:5});assert.equal(near.coverage.complete,true);
  assert.equal(near.entities.length,1);
  assert.equal(f.list({radius:8}).coverage.complete,false);
  assert.equal(f.list({species:'experience_orb',radius:8}).status,'inconclusive');
  assert.equal(f.list({category:'experience',radius:8}).status,'inconclusive');
  const mobs=f.list({category:'mob',radius:8});
  assert.equal(mobs.coverage.complete,true);assert.deepEqual(mobs.entities,near.entities);
  for(const species of ['villager','minecraft:villager']){
    const page=f.list({...query,species});
    assert.deepEqual(page.entities,near.entities);
    assert.equal(page.coverage.complete,true,JSON.stringify(page.coverage));
    const feet=f.view.list({...input,...query,species},signal,'feet');
    assert.deepEqual(feet.entities,page.entities);assert.equal(feet.coverage.complete,true);
  }
  f.spawn(22,'cow',8.5,0,3.5);
  const hidden=f.list(query);
  assert.equal(hidden.entities.length,0);assert.equal(hidden.status,'inconclusive');
  assert.equal(f.read(near.entities[0].entityRef).status,'inconclusive');
  f.remove(22);assert.deepEqual(f.list(query).entities,near.entities);
  f.state.loaded=false;assert.ok(f.list(query).coverage.reasons.includes('not_loaded'));
});

test('物种筛选仍保留同种生物的未知姿态和网络类型回退，不授予确定的无目标结论',t=>{
  const f=fixture(t);
  const query={category:/** @type {const} */('mob'),species:'villager',radius:8};
  f.spawn(22,'cow');f.blocks.set('8,0,5','minecraft:stone');f.state.revision++;
  assert.equal(f.list({species:'cow'}).status,'inconclusive');
  assert.equal(f.list(query).status,'not_found');
  f.remove(22);f.blocks.clear();f.state.revision++;
  f.spawn(23,'villager');f.update(23,[{key:6,type:'pose',value:2}]);
  assert.equal(f.list(query).status,'inconclusive');
  f.remove(23);
  f.network.apply({kind:'spawn',sequence:++f.state.sequence,entityId:24,uuid:id,typeId:minecraftEntityTypes.typeCount,
    position:{x:13.5,y:0,z:2.5},rotation:{yaw:0,pitch:0,headYaw:0},velocity:{x:0,y:0,z:0},spawnData:0,experience:null});
  assert.equal(f.list(query).status,'inconclusive');
});

test('生物脚下射线被挡且保守包围盒上部可见时保留未知，不用成年轮廓签发幼体引用',t=>{
  for(const baby of [false,true]){
    const f=fixture(t);f.spawn(21,'cow');f.label(21,'小牛');
    f.update(21,[{key:16,type:'boolean',value:baby}]);
    const row=f.list().entities[0];
    f.blocks.set('8,0,5','minecraft:stone');f.state.revision++;
    const uncertain=f.list({name:'小牛'});
    assert.equal(uncertain.status,'inconclusive');
    assert.equal(uncertain.coverage.complete,false);assert.deepEqual(uncertain.entities,[]);
    assert.equal(f.read(row.entityRef).status,'inconclusive');
    f.update(21,[{key:6,type:'pose',value:3}]);
    assert.equal(f.read(row.entityRef).status,'inconclusive');
    f.update(21,[{key:6,type:'pose',value:0}]);
    f.wall(true);
    assert.equal(f.read(row.entityRef).status,'not_visible');
    assert.equal(f.list({name:'小牛'}).status,'not_found');
    f.blocks.clear();f.state.revision++;
    assert.deepEqual(f.read(row.entityRef).entity,row);
  }
});

test('隐形、标记和未展示的可选名称不对外泄露，显式恢复可见后仍绑定原实体',t=>{
  const f=fixture(t);f.spawn(12,'armor_stand');f.label(12,'Private',false);
  const row=f.list().entities[0];
  assert.equal(row.name,null);assert.equal(f.list({name:'Private'}).status,'not_found');
  f.update(12,[{key:0,type:'byte',value:32}]);
  assert.equal(f.list().entities.length,0);assert.equal(f.read(row.entityRef).status,'not_visible');
  f.update(12,[{key:0,type:'byte',value:0},{key:15,type:'byte',value:16}]);
  assert.equal(f.list().entities.length,0);
  f.update(12,[{key:15,type:'byte',value:0}]);
  f.label(12,'Public');
  assert.equal(f.read(row.entityRef).entity?.name,'Public');
  const hidden={contents:{type:'text',text:'secret'},siblings:[],style:{obfuscated:true,hoverEvent:{text:'hover'}}};
  f.update(12,[{key:2,type:'optional_component',value:hidden}]);
  assert.equal(f.read(row.entityRef).entity?.name,null);
  assert.equal(f.list({name:'secret'}).status,'inconclusive');
  assert.equal(f.list({category:'mob',name:'secret'}).status,'not_found');
});

test('隐形实体不产生观察分页或遮挡可见身份，但仍会阻挡实际方块选取',t=>{
  const f=fixture(t),empty=f.list();
  for(let i=0;i<34;i++){
    f.spawn(200+i,'armor_stand',8.5,0,4.5);
    f.update(200+i,[{key:0,type:'byte',value:32}]);
  }
  assert.deepEqual(f.list({limit:1}),empty);
  assert.equal(f.state.read,0);
  f.spawn(60,'armor_stand');f.label(60,'可见');
  const entity=f.list().entities[0];
  assert.equal(entity.name,'可见');
  const context={...f.network.binding,executionGeneration:1,clock:f.clock,signal,deadlineMonoMs:30000};
  const testRay=createEntityPickTest(f.network.snapshot(),f.client.snapshot(),7,context,()=>0);
  assert.ok(testRay);
  assert.equal(testRay(f.player.body.eyePosition,{x:8.5,y:1,z:6}),'entityOccluded');
  f.update(200,[{key:0,type:'byte',value:0}]);
  assert.equal(f.read(entity.entityRef).status,'not_visible');
});

test('角色、应用、执行代次和同编号重生隔离实体引用，移动只更新当前可见位置',t=>{
  const a=fixture(t),b=fixture(t);
  for(const f of [a,b])f.spawn(8,'armor_stand');
  const one=a.list().entities[0],second=b.list().entities[0];
  assert.notEqual(one.entityRef,second.entityRef);
  assert.equal(b.read(one.entityRef).status,'expired');
  const privateView=a.observer.open();t.after(privateView.dispose);
  assert.equal(privateView.read(one.entityRef,signal).status,'expired');
  const ref=privateView.list(input,signal).entities[0].entityRef;
  assert.notEqual(ref,one.entityRef);
  a.network.apply({kind:'teleport',entityId:8,sequence:++a.state.sequence,position:{x:11.5,y:0,z:6.5},rotation:{yaw:0,pitch:0},onGround:true});
  assert.equal(a.read(one.entityRef).entity?.position.x,8.5);
  a.client.tick();
  assert.equal(a.read(one.entityRef).entity?.position.x,9.5);
  a.client.tick();a.client.tick();
  assert.equal(a.read(one.entityRef).entity?.position.x,11.5);
  a.remove(8);a.spawn(8,'armor_stand');
  assert.equal(a.read(one.entityRef).status,'expired');
  const replaced=a.list().entities[0].entityRef;
  assert.notEqual(one.entityRef,replaced);
  a.session.executionGeneration++;
  assert.equal(a.read(replaced).status,'expired');
  const latest=a.list().entities[0].entityRef;
  assert.notEqual(replaced,latest);
  a.remove(8);
  assert.equal(a.read(latest).status,'expired');
  assert.equal(b.read(second.entityRef).status,'observed');
  privateView.dispose();
  assert.equal(privateView.read(ref,signal).status,'expired');
});

/** @param {ReturnType<typeof fixture>} f @param {number} count @param {string} species */
function surround(f,count,species){
  for(let i=0;i<count;i++){
    const angle=2*Math.PI*(i+0.5)/count;
    f.spawn(100+i,species,8.5+6*Math.sin(angle),0,2.5+6*Math.cos(angle));
  }
}

test('生物关注按物种先筛选，前十六只无关生物不占名额，也不改变玩家的分页或实体引用',t=>{
  const f=fixture(t),watch=f.observer.openMobWatch();t.after(watch.dispose);
  surround(f,16,'pig');f.spawn(200,'cow',8.5,0,10);
  const first=f.list({category:'mob',limit:16});
  assert.equal(first.entities.length,16);assert.ok(first.nextCursor);
  assert.ok(first.entities.every(row=>row.species==='minecraft:pig'));
  const sample=watch.list(new Set(['minecraft:cow']),signal);
  assert.equal(sample.dimension,'minecraft:overworld');assert.equal(sample.complete,true);
  assert.equal(sample.entities.length,1);
  const [cow]=sample.entities;
  assert.deepEqual(cow,{key:cow.key,species:'minecraft:cow',position:{x:8.5,y:0,z:10}});
  assert.equal(f.read(cow.key).status,'expired');
  assert.equal(f.read(first.entities[0].entityRef).status,'observed');
  const second=f.list({category:'mob',limit:16,cursor:first.nextCursor});
  assert.equal(second.entities[0].species,cow.species);assert.notEqual(second.entities[0].entityRef,cow.key);
  assert.equal(Object.hasOwn(second.entities[0],'key'),false);
});

test('生物关注限额后按实体轮转，观察者原地纠正与执行代次不重置进度或查重键',t=>{
  const f=fixture(t),watch=f.observer.openMobWatch(),names=new Set(['minecraft:cow']);t.after(watch.dispose);
  surround(f,20,'cow');
  const first=watch.list(names,signal);
  assert.equal(first.complete,false);assert.equal(first.entities.length,16);
  f.session.executionGeneration++;f.player.position.revision++;f.player.body.revision++;f.state.revision++;f.client.tick();
  const second=watch.list(names,signal);
  assert.equal(second.complete,false);assert.ok(second.entities.length<=16);
  const union=[...first.entities,...second.entities];
  assert.equal(new Set(union.map(row=>row.key)).size,20);
  assert.equal(new Set(union.map(row=>row.position.x+','+row.position.z)).size,20);
});

test('生物关注接入通知时轮转补齐二十只可见生物，持续可见只通知一次，不向玩家交付内部键',t=>{
  const f=fixture(t);
  surround(f,20,'cow');
  const notices=createNotificationObservation({getSession:()=>f.session,clock:f.clock,rules,entities:minecraftEntityTypes,
    read:()=>assert.fail('仅关注生物'),open:f.observer.openMobWatch});
  t.after(notices.dispose);
  /** @type {import('../src/contracts/notification-rules.js').Notice[]} */const received=[];
  const sub=notices.port.subscribe(event=>received.push(event),{blocks:[],mobs:['minecraft:cow']});
  notices.tick();assert.equal(received.length,16);
  f.session.executionGeneration++;f.player.position.revision++;f.player.body.revision++;
  f.clock.advanceTo(1000);notices.tick();assert.equal(received.length,20);
  assert.equal(new Set(received.map(row=>row.position.x+','+row.position.z)).size,20);
  for(const row of received)assert.deepEqual(row,{watch:'mobs',name:'minecraft:cow',dimension:'minecraft:overworld',position:row.position});
  f.clock.advanceTo(2000);notices.tick();assert.equal(received.length,20);
  const {x,y,z}=received[0].position;
  f.remove(100);f.spawn(100,'cow',x,y,z);
  for(const time of [3000,4000]){f.clock.advanceTo(time);notices.tick();}
  assert.equal(received.length,21);assert.deepEqual(received[20],received[0]);
  sub.release();
});

test('生物关注越过未归约姿态和单轮扫描预算，仍会观察后方编号的可见目标',t=>{
  const f=fixture(t),watch=f.observer.openMobWatch();t.after(watch.dispose);
  const names=new Set(['minecraft:cow']);
  for(let id=100;id<134;id++){
    f.spawn(id,'cow',12.5,0,3.5);
    f.update(id,[{key:6,type:'pose',value:3}]);
  }
  f.spawn(200,'cow');
  const first=watch.list(names,signal);assert.equal(first.complete,false);assert.deepEqual(first.entities,[]);
  const next=watch.list(names,signal);assert.equal(next.complete,false);
  assert.deepEqual(next.entities.map(row=>row.position),[{x:8.5,y:0,z:6.5}]);
});

test('生物关注在视线检查超出时间片后从下个实体继续，不因首个未知目标重复耗尽时间片',t=>{
  const f=fixture(t),watch=f.observer.openMobWatch();t.after(watch.dispose);
  const sample=()=>watch.list(new Set(['minecraft:cow']),signal);
  surround(f,4,'cow');f.update(100,[{key:6,type:'pose',value:3}]);
  f.hooks.duringRead=()=>f.clock.advanceTo(f.clock.nowMonoMs()+9);
  const first=sample();assert.deepEqual(first.entities,[]);assert.equal(first.complete,false);
  const seen=new Set();
  for(let i=0;i<3;i++){
    f.player.position.revision++;f.session.executionGeneration++;
    const next=sample();assert.equal(next.complete,false);assert.equal(next.entities.length,1);
    seen.add(next.entities[0].key);
  }
  assert.equal(seen.size,3);
  f.hooks.duringRead=()=>{};f.update(100,[{key:6,type:'pose',value:0}]);
  const full=sample();assert.equal(full.complete,true);assert.equal(full.entities.length,4);
});

test('生物关注在同维度重新建世界时区分重复编号与相同的首个实体代次',t=>{
  const f=fixture(t),watch=f.observer.openMobWatch();t.after(watch.dispose);
  const sample=()=>watch.list(new Set(['minecraft:cow']),signal);
  f.spawn(11,'cow');
  const first=sample(),incarnation=f.network.snapshot().entities[0].incarnation;
  f.replaceWorld();f.spawn(11,'cow');
  const second=sample();
  assert.equal(f.network.snapshot().entities[0].incarnation,incarnation);
  assert.equal(first.dimension,second.dimension);assert.notEqual(first.entities[0].key,second.entities[0].key);
  f.bounds.minX=1;
  const partial=sample();assert.equal(partial.complete,false);assert.deepEqual(partial.entities,second.entities);
  f.state.loaded=false;const missing=sample();assert.equal(missing.complete,false);assert.deepEqual(missing.entities,[]);
});

test('生物关注键跨位置修正保持稳定，同编号重生和连接替换则更新，公开引用仍按执行代次失效',t=>{
  const f=fixture(t),watch=f.observer.openMobWatch();t.after(watch.dispose);
  const sample=()=>watch.list(new Set(['minecraft:villager']),signal).entities[0];
  f.spawn(21,'villager');
  const first=sample(),ref=f.list().entities[0].entityRef;
  f.session.executionGeneration++;f.player.position.revision++;f.player.body.revision++;
  f.player.body.eyePosition.x+=0.1;f.player.scope.entityRevision++;
  assert.equal(sample().key,first.key);assert.equal(f.read(ref).status,'expired');
  f.network.apply({kind:'teleport',entityId:21,sequence:++f.state.sequence,position:{x:11.5,y:0,z:6.5},rotation:{yaw:0,pitch:0},onGround:true});
  f.client.tick();assert.equal(sample().position.x,9.5);assert.equal(sample().key,first.key);
  f.remove(21);f.spawn(21,'villager');
  const replacement=sample();assert.notEqual(replacement.key,first.key);
  f.reconnect();assert.notEqual(sample().key,replacement.key);
});

test('动态尺寸生物只凭可见脚位授予身份，尺寸异常、特殊姿态和墙后不通知，恢复后沿用同一实体',t=>{
  const f=fixture(t),watch=f.observer.openMobWatch();t.after(watch.dispose);
  for(const name of ['slime','magma_cube','phantom','polar_bear','warden']){
    const species='minecraft:'+name,names=new Set([species]);
    const sample=()=>watch.list(names,signal);
    f.spawn(21,name);
    const first=sample();assert.equal(first.entities[0]?.species,species);assert.equal(first.complete,true);
    const observed=f.list({species}).entities[0];assert.ok(observed);
    const field=name==='polar_bear'?{key:17,type:'boolean',value:true}:{key:16,type:'int',value:4};
    f.update(21,[field]);assert.deepEqual(sample().entities,first.entities);
    f.wall(true);assert.deepEqual(sample().entities,[]);f.wall(false);
    f.update(21,[{key:field.key,type:'byte',value:1}]);
    assert.deepEqual(sample().entities,[]);assert.equal(sample().complete,false);
    assert.equal(f.read(observed.entityRef).status,'inconclusive');
    f.update(21,[field,{key:6,type:'pose',value:name==='warden'?14:2}]);
    assert.deepEqual(sample().entities,[]);
    f.update(21,[{key:6,type:'pose',value:0}]);
    assert.deepEqual(sample().entities,first.entities);assert.equal(f.read(observed.entityRef).status,'observed');
  }
});

test('未关注的史莱姆、岩浆怪和幻翼增大后仍挡住后方生物，缩回后不误挡',t=>{
  const f=fixture(t),watch=f.observer.openMobWatch();t.after(watch.dispose);
  const sample=()=>watch.list(new Set(['minecraft:cow']),signal);
  f.spawn(21,'cow');
  const original=sample().entities;assert.equal(original.length,1);
  for(const name of ['slime','magma_cube','phantom']){
    f.spawn(22,name,9.5,0,4.5);
    assert.deepEqual(sample().entities,original);
    f.update(22,[{key:16,type:'int',value:name==='phantom'?15:5}]);
    const blocked=sample();assert.deepEqual(blocked.entities,[]);assert.equal(blocked.complete,false);
    f.update(22,[{key:16,type:'int',value:name==='phantom'?0:1}]);
    assert.deepEqual(sample().entities,original);
  }
});

test('生物关注限定眼位八格球、当前可见性和一致快照，取消或释放后不返回目标',t=>{
  const f=fixture(t),watch=f.observer.openMobWatch();t.after(watch.dispose);
  const names=new Set(['minecraft:cow','minecraft:armor_stand']);
  const sample=()=>watch.list(names,signal);
  f.spawn(21,'cow',8.5,1.62,10.5);f.spawn(22,'cow',0.5,0,2.5);f.spawn(23,'armor_stand',12.5,0,3.5);
  assert.deepEqual(sample().entities.map(row=>row.position),[{x:8.5,y:1.62,z:10.5}]);
  f.wall(true);assert.deepEqual(sample().entities,[]);f.wall(false);
  f.update(21,[{key:0,type:'byte',value:32}]);assert.deepEqual(sample().entities,[]);
  f.update(21,[{key:0,type:'byte',value:0}]);
  const unavailable={dimension:null,entities:[],complete:false};
  f.hooks.duringRead=()=>{f.hooks.duringRead=()=>{};f.state.revision++;};
  assert.deepEqual(sample(),unavailable);assert.equal(sample().entities.length,1);
  assert.deepEqual(watch.list(names,AbortSignal.abort()),unavailable);
  f.hooks.duringRead=watch.dispose;
  assert.deepEqual(sample(),unavailable);assert.deepEqual(sample(),unavailable);
  assert.equal(f.list({species:'cow'}).entities.length,1);
});

test('翻页保留原范围、过滤和可见快照，普通节拍、收包与纯光照变化不影响续查',t=>{
  const f=fixture(t);
  for(const [index,x] of [8.5,10.5,5.5].entries())f.spawn(11+index,'armor_stand',x);
  const conditions={limit:1,category:/** @type {const} */('decoration')};
  const first=f.list(conditions);
  assert.equal(first.coverage.complete,false);
  assert.deepEqual(first.coverage.reasons,['truncated']);assert.ok(first.nextCursor);
  const next={...conditions,cursor:first.nextCursor};
  for(const extra of [{limit:2},{radius:7},{category:/** @type {const} */('mob')},{species:'armor_stand'},{name:'A'}]){
    assert.throws(()=>f.list({...next,...extra}),failed('invalidCursor'));
  }
  const sibling=f.observer.open();t.after(sibling.dispose);
  assert.throws(()=>sibling.list({...input,...next},signal),failed('invalidCursor'));
  f.client.tick();f.state.sequence++;f.state.revision++;f.player.position.revision++;f.player.body.revision++;
  f.update(12,[{key:0,type:'byte',value:8}]);
  const second=f.list(next);
  assert.deepEqual(f.list(next),second);assert.ok(second.nextCursor);
  f.state.revision++;f.client.tick();
  const lastPage={...conditions,cursor:second.nextCursor};
  const complete=f.list(lastPage);
  assert.deepEqual(complete.coverage,{strategy:'direct_line_of_sight',complete:true,truncated:false,reasons:[]});
  assert.equal(complete.nextCursor,null);
  const actors=[first,second,complete].map(value=>value.entities[0]);
  assert.deepEqual(actors.map(row=>row.position.x),[8.5,10.5,5.5]);
  assert.equal(new Set(actors.map(row=>row.entityRef)).size,3);
  f.wall(true);
  assert.throws(()=>f.list(lastPage),failed('cursorExpired'));
  f.wall(false);
  assert.throws(()=>f.list(next),failed('cursorExpired'));
});

test('续查忽略远处无关实体的移动，仍能检测进入范围的实体和相关物品变化',t=>{
  const f=fixture(t);
  f.spawn(11,'armor_stand');f.spawn(12,'item',10.5);f.spawn(13,'experience_orb',80);
  const bread={key:8,type:'item_stack',value:{id:'minecraft:bread',count:1}};
  f.update(12,[bread]);
  const {nextCursor:firstCursor}=f.list({limit:1});assert.ok(firstCursor);
  const move=(/** @type {number} */ x)=>f.network.apply({kind:'teleport',entityId:13,sequence:++f.state.sequence,
    position:{x,y:0,z:6.5},rotation:{yaw:0,pitch:0},onGround:true});
  move(120);
  const second=f.list({limit:1,cursor:firstCursor});
  assert.equal(second.entities[0].item,'minecraft:bread');
  assert.equal(second.coverage.complete,true);
  move(6);
  assert.throws(()=>f.list({limit:1,cursor:firstCursor}),failed('cursorExpired'));
  const {nextCursor:next}=f.list({limit:1});assert.ok(next);
  f.update(12,[{...bread,value:{id:'minecraft:apple',count:1}}]);
  assert.throws(()=>f.list({limit:1,cursor:next}),failed('cursorExpired'));
});

test('实体状态、视点、世界边界和执行代次变化后不再接受原游标',t=>{
  for(const change of ['wall','name','invisible','geometry','replacement','position','boundary','generation','age']){
    const f=fixture(t);
    f.spawn(15,'armor_stand');f.spawn(16,'armor_stand',10.5);
    const {nextCursor}=f.list({limit:1});assert.ok(nextCursor);
    if(change==='wall')f.wall(true);
    if(change==='name')f.label(16,'changed');
    if(change==='invisible')f.update(16,[{key:0,type:'byte',value:32}]);
    if(change==='geometry')f.update(16,[{key:15,type:'byte',value:1}]);
    if(change==='replacement'){f.remove(16);f.spawn(16,'armor_stand',10.5);}
    if(change==='position')f.player.body.eyePosition.z+=0.1;
    if(change==='boundary')f.bounds.maxX=9.9;
    if(change==='generation')f.session.executionGeneration++;
    if(change==='age')f.clock.advanceTo(120000);
    assert.throws(()=>f.list({limit:1,cursor:nextCursor}),failed('cursorExpired'),change);
  }
});

test('未同步、缺失列、未识别实体与截断均不会返回确定无匹配的结论',t=>{
  const f=fixture(t);
  f.state.available=false;
  assert.deepEqual(f.list().coverage.reasons,['not_synced']);
  f.state.available=true;f.state.loaded=false;
  assert.equal(f.list().status,'inconclusive');assert.deepEqual(f.list().coverage.reasons,['not_loaded']);
  f.state.loaded=true;f.bounds.maxX=9;
  assert.equal(f.list().status,'inconclusive');
  f.bounds.maxX=200;
  f.spawn(20,'furnace_minecart');
  assert.equal(f.list().entities[0]?.species,'minecraft:furnace_minecart');
  f.remove(20);f.spawn(20,'end_crystal');
  assert.equal(f.list().entities.length,0);
  assert.equal(f.list().status,'inconclusive');
  f.remove(20);
  for(let i=0;i<34;i++)f.spawn(100+i,'experience_orb');
  const request={category:/** @type {const} */('vehicle')};
  const first=f.list(request);assert.equal(first.status,'inconclusive');assert.ok(first.nextCursor);
  const final=f.list({...request,cursor:first.nextCursor});
  assert.equal(final.status,'not_found');assert.equal(final.coverage.complete,true);
  assert.equal(final.entities.length,0);assert.equal(final.nextCursor,null);
  f.spawn(200,'boat');
  const initial=f.list(request);assert.ok(initial.nextCursor);
  const last=f.list({...request,cursor:initial.nextCursor});
  assert.equal(last.status,'found');assert.equal(last.entities.length,1);
});

test('未同步物品、错误展示标志或未归约姿态不授予实体引用，补齐后按真实物种返回',t=>{
  const f=fixture(t);
  f.spawn(15,'item');
  const missing=f.list();
  assert.equal(missing.status,'inconclusive');assert.deepEqual(missing.coverage.reasons,['unsupported']);
  assert.deepEqual(missing.entities,[]);
  f.update(15,[{key:8,type:'item_stack',value:{id:'minecraft:bread',count:2}}]);
  assert.equal(f.list().entities[0].item,'minecraft:bread');
  f.remove(15);
  f.spawn(16,'cow');f.label(16,'小牛');
  f.update(16,[{key:6,type:'pose',value:3}]);
  assert.equal(f.list({name:'小牛'}).status,'inconclusive');
  f.update(16,[{key:6,type:'pose',value:0},{key:0,type:'int',value:0}]);
  assert.equal(f.list().status,'inconclusive');
  f.update(16,[{key:0,type:'byte',value:0}]);
  assert.equal(f.list({name:'小牛'}).entities[0].species,'minecraft:cow');
});

test('缓存续查复核期间撤销应用，不能再次返回原有实体或继续使用引用',t=>{
  const f=fixture(t);
  f.spawn(11,'armor_stand');f.spawn(12,'armor_stand',10.5);
  const first=f.list({limit:1});assert.ok(first.nextCursor);
  const next={limit:1,cursor:first.nextCursor};
  const second=f.list(next);assert.equal(second.entities.length,1);
  f.state.revision++;
  f.hooks.duringRead=()=>f.view.dispose();
  assert.throws(()=>f.list(next),failed('cancelled'));
  assert.equal(f.read(second.entities[0].entityRef).status,'expired');
});

test('读期间角色、实体或方块修订变化时丢弃整个未发布页，取消不会留下混合引用',t=>{
  for(const mutation of ['block','generation','client','cancel','dispose']){
    const f=fixture(t),control=new AbortController();
    f.spawn(8,'armor_stand');
    f.hooks.duringRead=()=>{
      f.hooks.duringRead=()=>{};
      if(mutation==='block')f.state.revision++;
      if(mutation==='client')f.client.tick();
      if(mutation==='generation')f.session.executionGeneration++;
      if(mutation==='cancel')control.abort();
      if(mutation==='dispose')f.view.dispose();
    };
    if(mutation==='cancel'||mutation==='dispose'){
      assert.throws(()=>f.view.list(input,control.signal),failed('cancelled'),mutation);
    }else{
      const page=f.list();
      assert.equal(page.status,'inconclusive',mutation);assert.equal(page.entities.length,0);
      assert.deepEqual(page.coverage.reasons,['expired'],mutation);
      assert.equal(f.list().status,'found');
    }
  }
});

test('观察线段不越过贴面的遮挡或误读采样点后方的墙，半砖空隙可以看到实体',()=>{
  const eye={x:8.5,y:1.62,z:4};
  const front={...eye,z:6.5},back={...eye,z:2};
  for(const block of ['stone','lava','short_grass']){
    const rule=rules.stateByName?.('minecraft:'+block),air=rules.stateByName?.('minecraft:air');
    assert.ok(rule&&air);
    const read=(/** @type {Position} */ p)=>{const row=p.z===4?rule:air;return {rule:row,stateId:row.stateId};};
    assert.ok(traceEntitySight(eye,front,read));
    assert.equal(traceEntitySight(eye,back,read),null);
    assert.ok(traceEntitySight({...eye,z:4-1e-8},{...eye,z:4+1e-8},read));
    assert.equal(traceEntitySight({...eye,z:2.5},eye,read),null);
    assert.equal(traceEntitySight({...eye,z:2.5},{...eye,z:3.25},read),null);
    assert.equal(traceEntitySight({...eye,z:2.5},{...eye,z:4-1e-8},read),null);
  }
  const slab=rules.stateByName?.('minecraft:stone_slab'),air=rules.stateByName?.('minecraft:air');
  assert.ok(slab&&air);assert.equal(slab.slabType,'bottom');
  const read=(/** @type {Position} */ p)=>{const row=p.z===4?slab:air;return {rule:row,stateId:row.stateId};};
  assert.equal(traceEntitySight({...eye,z:2.5},front,read),null);
  assert.equal(traceEntitySight({...eye,y:1.25,z:2.5},{...front,y:1.25},read),'occluded');
});
