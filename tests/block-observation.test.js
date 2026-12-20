import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { visibleTextSchema } from '../src/contracts/player-content.js';
import { blockObservationSchema } from '../src/contracts/block-observation.js';
import { createBlockObservation } from '../src/bootstrap/blockObservation.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig,minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../src/contracts/kernel.js').Position} Position */
/** @typedef {import('../src/contracts/block-observation.js').BlockObservation} Result */
const target={x:8,y:1,z:6},wall={x:8,y:1,z:4};
const validate=new Ajv2020({strict:true}).compile(blockObservationSchema);

/** @param {string} id @param {number} [rotation] */
function state(id,rotation){
  const value=rules.stateByName?.(id);
  assert.ok(value);
  if(rotation===undefined)return value.stateId;
  let first=value.stateId;
  while(first>0&&rules.stateById(first-1).name===value.name)first--;
  for(let i=first;i<rules.stateCount;i++){
    const row=rules.stateById(i);
    if(row.name!==value.name)break;
    const p=row.properties;
    if(p.rotation===String(rotation)&&p.waterlogged==='false'&&(!id.endsWith('_hanging_sign')||p.attached==='true'))return i;
  }
  return assert.fail('缺少告示牌状态 '+id+' rotation='+rotation);
}

/** @param {import('node:test').TestContext} t */
function fixture(t,filterText=false){
  const clock=new FakeClock(),controller=new AbortController();
  const binding={sessionRef:'sample',epoch:2,configurationEpoch:1,dimensionEpoch:3,worldRevision:1};
  const scope={...binding,entityRevision:1};
  const dimension={sessionEpoch:2,configurationEpoch:1,dimensionRef:'minecraft:overworld',dimensionTypeRef:'minecraft:overworld',
    dimensionTypeId:0,minY:0,worldHeight:16,logicalHeight:16};
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const session={...binding,state:'ready',gameVersion:'1.21.1',dimensionRef:dimension.dimensionRef,executionGeneration:1,isolated:false};
  let sequence=0,mode=/** @type {number|null} */(0),connected=true;
  /** @type {(context:Context)=>boolean} */let check=()=>false;
  const options={binding,clock,isCurrent:()=>true,validateRead:/** @param {Context} context */context=>check(context)};
  const world=createChunkWorld({...options,dimension,biomeRefs:['minecraft:plains'],blockStateCount:rules.stateCount,blockRules:rules});
  const entities=createEntityClientStore({...options,types:minecraftEntityTypes,localEntityId:7,math:trig,shulkerSupplier:minecraftShulkerSupplier});
  t.after(()=>{world.dispose();entities.dispose();});
  assert.ok(entities.clientPort);
  /** @param {number} z @param {number} [source] @param {number} [x] @param {number[]} [cells] */
  function column(z,source,x=0,cells=[]){
    const blockStates=new Uint32Array(4096);
    if(source!==undefined)blockStates[256+16*source+8]=state('glowstone');
    for(const index of cells)blockStates[256+index]=state('glowstone');
    world.replaceColumn({x,z,sections:[{nonAirBlockCount:source===undefined?cells.length:1,blockStates,biomes:new Uint32Array(64)}],
      heightmaps:{type:'compound',value:{}},blockEntities:[],light:{sky:[],block:[]}},++sequence);
  }
  column(0);
  world.applyBorder({kind:'initialize',centerX:0,centerZ:0,fromDiameter:256,toDiameter:256,durationMs:0n,
    maxCoordinate:29999984,warningBlocks:3,warningTime:7},++sequence);
  /** @param {Position} position @param {string} id @param {number} [rotation] */
  function set(position,id,rotation){world.changeBlocks([{position,stateId:state(id,rotation)}],++sequence);}
  /** @param {string} [name] @param {Position} [position] */
  function spawn(name='minecraft:player',position={x:8.5,y:0,z:3.5}){
    const entry=Array.from({length:minecraftEntityTypes.typeCount},(_,i)=>minecraftEntityTypes.typeById(i)).find(row=>row.name===name);
    assert.ok(entry);
    entities.apply({kind:'spawn',sequence:++sequence,entityId:9,uuid:'01234567-89ab-4cde-8123-456789abcdef',typeId:entry.typeId,
      position,rotation:{yaw:0,pitch:0,headYaw:0},velocity:{x:0,y:0,z:0},spawnData:0,experience:null});
  }
  /** @param {number} x */
  function smallStand(x){
    const client=entities.clientPort;
    assert.ok(client);
    const position={x,y:1.6,z:4.5};
    if(!client.snapshot().entities.length){
      spawn('minecraft:armor_stand',position);
      entities.apply({kind:'attributes',sequence:++sequence,entityId:9,properties:[{key:'generic.scale',value:0.1,modifiers:[]}]});
    }else{
      entities.apply({kind:'teleport',sequence:++sequence,entityId:9,position,rotation:{yaw:0,pitch:0},onGround:false});
    }
    for(let i=0;i<3;i++)client.tick();
    const bounds=client.snapshot().entities[0].bounds;
    assert.ok(bounds);
    return bounds;
  }
  /** @param {number|null} level */
  function illuminate(level){
    world.updateLight(0,0,{sky:[],block:[{sectionIndex:1,data:level===null?null:new Uint8Array(2048).fill(level*17)}]},++sequence);
  }
  const player={scope,identity:{resolvedDimension:dimension,entityId:7},deathObserved:false,coverage:{player:true},
    body:{eyePosition:{x:8.5,y:1.62,z:2.5}},position:{revision:1,replyCompleted:true,position:{yaw:180,pitch:0}}};
  /** @type {Context[]} */const reads=[];
  /** @type {Position[]} */const cells=[];
  const hooks={onRead:()=>{}};
  /** @type {import('../src/bootstrap/blockObservation.js').ReadDomain} */
  const domain={
    playerPort:{snapshot:()=>/** @type {import('../src/contracts/player-entity.js').PlayerEntitySnapshot} */(/** @type {unknown} */(player))},
    worldPort:{...world.readPort,receiveSequence:()=>sequence,
      readBlock(position,context){
        const value=world.readPort.readBlock(position,context);
        reads.push(context);cells.push(position);hooks.onRead();
        return value;
      }},
    entityPort:{readSnapshot:entities.readSnapshot,readClientSnapshot:entities.clientPort.readSnapshot,readPlayerMode:()=>mode}
  };
  const observer=createBlockObservation({getSession:()=>session,getDomain:()=>connected?domain:null,clock,trig,filterText});
  check=observer.validate;
  /** @param {Position} [position] */
  function read(position=target){
    const result=observer.read(position,controller.signal);
    assert.ok(validate(result),JSON.stringify(validate.errors));
    return result;
  }
  /** @param {Position} position @param {number} typeId @param {import('../src/contracts/nbt-data.js').NbtData|null} nbt */
  function updateSign(position,typeId,nbt){world.updateBlockEntity({position,typeId,nbt},++sequence);}
  return {world,player,session,set,illuminate,spawn,smallStand,column,read,observer,reads,cells,hooks,controller,updateSign,
    mode:/** @param {number|null} value */value=>{mode=value;},disconnect:()=>{connected=false;}};
}

/** @param {string[]} lines @param {string[]} [filtered] */
function signFace(lines,filtered){
  /** @param {string[]} values */
  const list=values=>({type:'list',value:{type:'string',value:values}});
  return {type:'compound',value:{messages:list(lines),...(filtered?{filtered_messages:list(filtered)}:{})}};
}

const frontLines=[JSON.stringify({text:'正面',extra:[{text:'一'}],clickEvent:{action:'suggest_command',value:'hidden'}}),
  '""','["正文",{"text":"三"}]','"最后一行"'];
const backLines=['"背面"','""','""','""'];
/** @param {string[]} [front] @param {string[]} [filtered] */
function signTag(front=frontLines,filtered){
  return {type:'compound',value:{front_text:signFace(front,filtered),back_text:signFace(backLines),is_waxed:{type:'byte',value:1}}};
}

const signValid=new Ajv2020({strict:true}).compile(visibleTextSchema);
/** @param {ReturnType<typeof fixture>} f @param {'front'|'back'} [side] @param {Position} [position] */
function sign(f,side,position=target){
  const value=f.observer.readText({...position,side},f.controller.signal);
  assert.ok(signValid(value),JSON.stringify(signValid.errors));
  return value;
}

test('从不同位置只读实际可见的一面，主动选背面不穿透，侧视没有正文',t=>{
  const f=fixture(t);f.set(target,'oak_sign');f.updateSign(target,7,signTag());
  const back=sign(f);
  assert.equal(back.side,'back');assert.deepEqual(back.lines,['背面','','','']);
  assert.equal(back.block,'minecraft:oak_sign');
  const hidden=sign(f,'front');
  assert.equal(hidden.status,'not_visible');assert.equal(hidden.lines,null);assert.equal(hidden.side,null);
  f.player.body.eyePosition.z=9.5;
  const front=sign(f,'front');
  assert.equal(front.status,'observed');
  assert.deepEqual(front.lines,['正面一','','正文三','最后一行']);
  assert.doesNotMatch(JSON.stringify(front),/hidden|背面|clickEvent/);
  f.player.body.eyePosition={x:6.5,y:1.62,z:6.5};
  assert.equal(sign(f).status,'not_visible');
});

test('类型不符、原格变化、缺失 NBT 和撤销区块均不复用旧正文',t=>{
  const f=fixture(t);f.set(target,'oak_sign');
  assert.equal(sign(f).status,'unavailable');
  f.updateSign(target,8,signTag());
  assert.equal(sign(f).status,'unavailable');
  f.updateSign(target,7,signTag());
  assert.equal(sign(f).status,'observed');
  f.updateSign(target,7,null);
  assert.equal(sign(f).status,'observed');
  f.set(target,'stone');assert.equal(sign(f).status,'not_sign');
  f.set(target,'oak_sign');assert.equal(sign(f).status,'unavailable');
  f.updateSign(target,7,signTag());
  f.column(0);assert.equal(sign(f).status,'not_sign');assert.equal(sign(f).lines,null);
});

test('普通墙牌、悬挂牌和墙悬挂牌均需匹配实际方块实体，固墙背面不可读',t=>{
  const f=fixture(t);
  for(const name of ['oak_wall_sign','oak_hanging_sign','oak_wall_hanging_sign']){
    f.set(target,name);f.updateSign(target,name.endsWith('hanging_sign')?8:7,signTag());
    const side=rules.stateByName?.(name)?.properties.facing==='north'?'front':'back';
    assert.equal(sign(f).side,side,name);
    assert.equal(sign(f).status,'observed');
  }
  f.set(target,'oak_wall_sign');f.updateSign(target,7,signTag());
  f.player.body.eyePosition.z=9.5;
  assert.equal(sign(f).status,'not_visible');
});

test('按角色的过滤设置读牌，不退回未过滤的正文。无效组件、混淆和非字面内容不可读',t=>{
  const f=fixture(t,true);
  f.set(target,'oak_sign');f.player.body.eyePosition.z=9.5;
  f.updateSign(target,7,signTag(frontLines,['"过滤后"','""','""','""']));
  assert.deepEqual(sign(f).lines,['过滤后','','','']);
  for(const line of ['{','{"text":"遮盖","obfuscated":true}','{"translate":"key"}']){
    f.updateSign(target,7,signTag(frontLines,[line,'""','""','""']));
    const read=sign(f);
    assert.equal(read.status,'unavailable');assert.equal(read.lines,null);
  }
  f.updateSign(target,7,signTag(frontLines,['"残缺"']));
  assert.equal(sign(f).status,'unavailable');
  f.updateSign(target,7,signTag([JSON.stringify('第一行\n隐藏文字'),JSON.stringify('长'.repeat(91)),'""','""']));
  const read=sign(f);
  assert.equal(read.truncated,true);assert.equal(read.lines?.[0],'第一行');assert.equal(read.lines?.[1].length,90);
});

test('整墙、半砖下沿、实体及观察期间的变化不得泄露被挡文字',t=>{
  const f=fixture(t);
  f.set(target,'oak_hanging_sign');f.updateSign(target,8,signTag());
  f.set(wall,'stone');f.cells.length=0;
  assert.equal(sign(f).status,'not_visible');assert.ok(!f.cells.some(p=>p.z===target.z));
  f.set(wall,'oak_slab');
  assert.equal(sign(f).status,'not_visible');
  f.set(wall,'air');assert.equal(sign(f).status,'observed');
  f.spawn();assert.equal(sign(f).status,'not_visible');
  f.mode(3);assert.equal(sign(f).status,'observed');
  f.hooks.onRead=()=>{f.hooks.onRead=()=>{};f.set(target,'stone');};
  const stale=sign(f);
  assert.equal(stale.status,'expired');assert.equal(stale.lines,null);
});

test('缩小的盔甲架穿过相邻采样列之间的文字时不透读，移到牌面视线旁恢复',t=>{
  const f=fixture(t),tag=signTag();
  tag.value.back_text=signFace(Array(4).fill('"背面正文"'));
  f.set(target,'oak_sign');f.updateSign(target,7,tag);
  f.smallStand(8.82);
  const clear=sign(f,'back');
  assert.equal(clear.status,'observed');assert.deepEqual(clear.lines,Array(4).fill('背面正文'));
  const bounds=f.smallStand(8.5595);
  // z=4.5 处，眼位到牌面 x=8.6171875、y=1.75 的视线穿过实体，但左右两条采样线都从旁边经过。
  const distance=(4.5-2.5)/(6.4375-2.5),x=8.5+0.1171875*distance,y=1.62+0.13*distance;
  assert.ok(8.5<bounds.minX&&bounds.minX<x&&x<bounds.maxX&&bounds.maxX<8.5+0.234375*distance);
  assert.ok(bounds.minY<y&&y<bounds.maxY);
  const blocked=[sign(f),sign(f,'back')];
  f.smallStand(8.82);
  assert.deepEqual(sign(f),clear);
  for(const value of blocked){
    assert.equal(value.status,'not_visible');
    assert.equal(value.lines,null);assert.equal(value.side,null);
  }
});

for(const [name,typeId] of /** @type {const} */([['oak_sign',7],['birch_hanging_sign',8]])){
  test('斜向牌面按实际朝向区分正反，侧边看不到任一面的内容 '+name,t=>{
    const f=fixture(t);
    // 独立列出 22.5° 与四个对角朝向，避免用待测函数生成眼位。
    for(const [rotation,dx,dz] of [[1,1-Math.SQRT2,1],[2,-1,1],[6,-1,-1],[10,1,-1],[14,1,1]]){
      f.set(target,name,rotation);f.updateSign(target,typeId,signTag());
      for(const [side,factor] of /** @type {const} */([['front',2],['back',-2]])){
        f.player.body.eyePosition={x:8.5+factor*dx,y:1.62,z:6.5+factor*dz};
        const visible=sign(f);
        assert.equal(visible.status,'observed',name+' '+rotation+' '+side);
        assert.equal(visible.side,side);
        assert.deepEqual(visible.lines,side==='front'?['正面一','','正文三','最后一行']:['背面','','','']);
        assert.deepEqual(sign(f,side),visible);
        const opposite=sign(f,side==='front'?'back':'front');
        assert.equal(opposite.status,'not_visible');assert.equal(opposite.lines,null);
        f.player.body.eyePosition={x:8.5+factor*dz,y:1.62,z:6.5-factor*dx};
        for(const wanted of /** @type {const} */([undefined,'front','back'])){
          const edge=sign(f,wanted);
          assert.equal(edge.status,'not_visible',name+' '+rotation);
          assert.equal(edge.lines,null);assert.equal(edge.side,null);
        }
      }
    }
  });
}

test('告示牌目标列已加载但中间列未知时不读牌面，补齐视线后才提供文字',t=>{
  const f=fixture(t),far={...target,z:34};
  f.column(2);f.set(far,'oak_sign',8);f.updateSign(far,7,signTag());
  const missing=sign(f,'front',far);
  assert.equal(missing.status,'not_loaded');assert.equal(missing.lines,null);
  assert.equal(missing.block,null);assert.equal(missing.side,null);
  assert.ok(f.cells.some(p=>p.z===16));assert.ok(!f.cells.some(p=>p.z===far.z));
  f.column(1);
  const visible=sign(f,'front',far);
  assert.equal(visible.status,'observed');assert.deepEqual(visible.position,far);
  assert.equal(visible.side,'front');
  assert.deepEqual(visible.lines,['正面一','','正文三','最后一行']);
});

/** @param {Result} result @param {Result['reason']} reason */
function unavailable(result,reason){
  assert.equal(result.reason,reason);
  assert.equal(result.block,null);assert.equal(result.face,null);
  assert.deepEqual(result.coverage,{strategy:'direct_line_of_sight',complete:false});
}

test('非准星单格按眼位和服务端属性查询，只返回方块状态与所见面',t=>{
  const f=fixture(t);f.set(target,'chest');
  const before=f.world.snapshot(),result=f.read();
  assert.deepEqual(result,{position:target,dimension:'minecraft:overworld',
    block:'minecraft:chest[facing=north,type=single,waterlogged=false]',face:'north',reason:null,
    coverage:{strategy:'direct_line_of_sight',complete:true}});
  assert.equal(f.player.position.position.yaw,180);assert.deepEqual(f.world.snapshot(),before);
  assert.equal(new Set(f.cells.map(p=>JSON.stringify(p))).size,f.cells.length);
  assert.equal(validate({...result,blockEntityInput:{}}),false);
  assert.equal(validate({...result,reason:'not_visible'}),false);
  assert.equal(validate({...result,block:null}),false);
  assert.equal(validate({...result,face:null}),false);
  assert.equal(validate({...result,block:'minecraft:air'}),false);
  assert.equal(validate({...result,coverage:{...result.coverage,complete:false}}),false);
  assert.equal(validate({...result,position:{...target,y:2048}}),false);
  f.set(target,'grass_block');assert.equal(f.read().block,'minecraft:grass_block[snowy=false]');
});

test('地表读取区分缺光、零光和实体遮挡，光照变化仅使含光照的修订失效',t=>{
  const f=fixture(t);
  const read=()=>f.observer.readSurface(target,f.controller.signal);
  const stamp=(light=false)=>f.world.readPort.blockColumnRevision(0,0,light);
  const blocks=stamp(),original=stamp(true);
  assert.ok(read().cell?.rule?.isAir);
  assert.equal(read().cell?.blockLight,null);
  f.illuminate(null);
  assert.equal(read().cell?.blockLight,0);
  assert.notEqual(stamp(true),original);
  f.illuminate(13);
  assert.equal(read().cell?.blockLight,13);
  const lit=stamp(true);
  f.illuminate(13);
  assert.equal(stamp(true),lit);
  f.illuminate(5);
  assert.notEqual(stamp(true),lit);
  assert.equal(stamp(),blocks);
  f.spawn();
  assert.equal(read().cell,null);
  assert.notEqual(read().observation.reason,null);
});

test('整列重发只在已加载列的相关材料改变后撤销邻列旧光照，首次加载和同值重发不影响旧列',t=>{
  const f=fixture(t),read=()=>f.observer.readSurface(target,f.controller.signal);
  f.illuminate(7);
  const revision=f.world.readPort.blockColumnRevision(0,0,true);
  f.column(1,14);
  f.column(1,14);
  assert.equal(read().cell?.blockLight,7);
  f.column(1);
  assert.equal(f.world.readPort.blockColumnRevision(0,0,true),revision);
  f.column(1,0);
  assert.equal(read().cell?.blockLight,null);
  assert.notEqual(f.world.readPort.blockColumnRevision(0,0,true),revision);
  f.illuminate(9);
  f.column(1,0);
  assert.equal(read().cell?.blockLight,9);
  f.column(1);
  assert.equal(read().cell?.blockLight,null);
});

test('整列两角的独立变化不拼出跨角影响，未加载区块收到邻边变化也不能继续引用旧光',t=>{
  const f=fixture(t);
  const light=()=>f.observer.readSurface(target,f.controller.signal).cell?.blockLight;
  f.illuminate(5);
  f.column(-1,undefined,1);
  f.column(-1,undefined,1,[0,255]);
  assert.equal(light(),5);
  f.column(-1,undefined,1,[0,240,255]);
  assert.equal(light(),null);
  f.illuminate(5);
  f.set({...target,z:16},'glowstone');
  assert.equal(light(),null);
});

test('相邻区块的材料变化使旧方块光失效，重复值回包可重新确认而不挪动普通扫描的修订',t=>{
  const f=fixture(t),read=()=>f.observer.readSurface(target,f.controller.signal);
  f.column(1);
  f.illuminate(null);
  const blocks=f.world.readPort.blockColumnRevision(0,0),start=f.world.readPort.blockColumnRevision(0,0,true);
  assert.equal(read().cell?.blockLight,0);
  f.set({...target,z:16},'glowstone');
  const stale=f.world.readPort.blockColumnRevision(0,0,true);
  assert.notEqual(stale,start);
  assert.equal(f.world.readPort.blockColumnRevision(0,0),blocks);
  assert.equal(read().cell?.blockLight,null);
  f.illuminate(null);
  assert.notEqual(f.world.readPort.blockColumnRevision(0,0,true),stale);
  assert.equal(read().cell?.blockLight,0);
  f.set({...target,z:16},'glowstone');
  assert.equal(read().cell?.blockLight,0);
  f.set({...target,z:30},'stone');
  assert.equal(read().cell?.blockLight,0);
});

test('地表水要求实际水层可见，单格查询不签发水的命中面，遮挡和重入更新不泄露光照',t=>{
  const f=fixture(t),read=()=>f.observer.readSurface(target,f.controller.signal);
  f.set(target,'water');
  f.illuminate(7);
  unavailable(f.read(),'unsupported');
  assert.equal(read().cell?.rule?.name,'minecraft:water');
  assert.equal(read().cell?.blockLight,7);
  assert.equal(read().observation.face,null);
  f.set(wall,'stone');
  assert.equal(read().cell,null);
  f.set(wall,'air');
  f.hooks.onRead=()=>f.illuminate(3);
  const stale=read();
  assert.equal(stale.observation.reason,'expired');
  assert.equal(stale.cell,null);
});

test('金块具有完整可见轮廓，挡住后方时不泄露隐藏的材料',t=>{
  const f=fixture(t);
  f.set(target,'gold_block');
  assert.equal(f.read().block,'minecraft:gold_block');
  f.set(wall,'gold_block');f.set(target,'dirt');
  assert.equal(f.read(wall).block,'minecraft:gold_block');
  unavailable(f.read(),'not_visible');
});

test('眼位非常靠近前表面仍可观察，眼位尚在遮挡体内时不得穿出',t=>{
  const f=fixture(t);
  f.set(wall,'stone');f.set(target,'chest');
  f.player.body.eyePosition.z=4.99;
  unavailable(f.read(),'not_visible');
  f.player.body.eyePosition.z=3.99;
  assert.equal(f.read(wall).block,'minecraft:stone');
});

test('可见空气必须有实际空格输入，封闭空间中的空气、箱子和不支持的方块均不泄漏',t=>{
  const f=fixture(t);
  const air=f.read();assert.equal(air.block,'minecraft:air');assert.equal(air.face,null);
  f.set(wall,'stone');
  const hidden=f.read();unavailable(hidden,'not_visible');
  for(const id of ['chest','oak_stairs','cave_air']){
    f.set(target,id);f.cells.length=0;
    assert.deepEqual(f.read(),hidden);
    assert.equal(f.cells.some(p=>p.x===target.x&&p.y===target.y&&p.z===target.z),false);
  }
  f.set(wall,'air');f.set(target,'oak_stairs');unavailable(f.read(),'unsupported');
  assert.equal(validate({...hidden,face:'up'}),false);
  assert.equal(validate({...hidden,coverage:{...hidden.coverage,complete:true}}),false);
});

test('半砖空隙能看到后方，完整遮挡与岩浆不能透视，实体遮挡与未知覆盖分开',t=>{
  const f=fixture(t);f.set(target,'dirt');f.set(wall,'oak_slab');
  assert.equal(f.read().block,'minecraft:dirt');
  f.set(wall,'lava');unavailable(f.read(),'not_visible');
  f.set(wall,'air');f.spawn();
  unavailable(f.read(),'not_visible');
  f.mode(null);unavailable(f.read(),'not_synced');
  f.mode(3);assert.equal(f.read().block,'minecraft:dirt');
});

test('维度高度、世界边界、射线范围、目标列与中途缺列分别确认',t=>{
  const f=fixture(t);
  unavailable(f.read({...target,y:-1}),'out_of_bounds');
  unavailable(f.read({...target,y:16}),'out_of_bounds');
  unavailable(f.read({...target,x:128}),'out_of_bounds');
  unavailable(f.read({...target,z:67}),'out_of_range');
  unavailable(f.read({...target,z:16}),'not_loaded');
  f.column(2);const far={...target,z:34};f.set(far,'stone');
  unavailable(f.read(far),'not_loaded');
  f.column(1);assert.equal(f.read(far).block,'minecraft:stone');
  f.player.position.replyCompleted=false;unavailable(f.read(),'not_synced');
  f.player.position.replyCompleted=true;f.player.deathObserved=true;unavailable(f.read(),'not_synced');
  f.disconnect();unavailable(f.read(),'not_synced');
});

test('只读资格仅属于当前同步查询，不可复制、重入、跨角色使用或保留',t=>{
  const f=fixture(t),other=fixture(t);
  let checked=false;
  f.hooks.onRead=()=>{
    const context=f.reads[0];
    checked=f.observer.validate(context)&&!f.observer.validate({...context})&&!other.observer.validate(context)&&
      !('authorizationScope' in context)&&!('operationRef' in context)&&f.read().reason==='expired';
  };
  assert.equal(f.read().block,'minecraft:air');assert.equal(checked,true);
  assert.ok(f.reads.every(c=>c===f.reads[0]));
  assert.equal(f.observer.validate(f.reads[0]),false);
  assert.equal(f.world.readPort.readBlock(target,f.reads[0]).reason,'stale');
});

test('查询期间换代、断开、取消、位置或世界更新不得返回旧结果',t=>{
  for(const phase of ['execution','dimension','disconnect','abort','position','world']){
    const f=fixture(t);f.set(target,'dirt');
    f.hooks.onRead=()=>{
      f.hooks.onRead=()=>{};
      if(phase==='execution')f.session.executionGeneration++;
      if(phase==='dimension')f.session.dimensionEpoch++;
      if(phase==='disconnect')f.disconnect();
      if(phase==='abort')f.controller.abort();
      if(phase==='position')f.player.position.revision++;
      if(phase==='world')f.set(target,'stone');
    };
    unavailable(f.read(),'expired');
  }
});
