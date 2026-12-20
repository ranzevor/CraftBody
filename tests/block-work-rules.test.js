import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blockStatePattern, formatBlockState, isPlainFullBlock, matchesBlockState, parseBlockState, placementCandidates } from '../src/contracts/block-work.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { equipmentActionResult } from '../src/application/inventoryActions.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftBlockMotion } from '../src/adapters/minecraft/blockMotionData.js';
import { createFluidEnvironmentQuery } from '../src/physics/fluidEnvironmentQuery.js';
import { minecraftEntityMath, minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { entityNetworkPacketInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { pickBlockTarget } from '../src/bootstrap/blockInteractionTransport.js';
import { createEntityPickTest } from '../src/world/entityPickRay.js';
import { traceBlockView } from '../src/world/blockInteractionRay.js';
import { destroyProgress, matchesDugBlock, placementState } from '../src/rules/blockWorkRules.js';
import { createBlockWorkControl } from '../src/bootstrap/blockWorkControl.js';

/** @typedef {import('../src/contracts/kernel.js').Position} Position */
/** @typedef {import('../src/bootstrap/blockWorkControl.js').BlockWorkSpec} Spec */
/** @typedef {import('../src/contracts/block-work.js').BlockWorkResult} Result */
/** @typedef {import('../src/contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {import('../src/contracts/world-state.js').WorldBlockValue} Block */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/server-tags.js').TagReadResult} Tag */
/** @param {string} name */
function rule(name) {
  const value = minecraftBlockRules.stateByName?.(name);
  assert.ok(value);
  return value;
}
/** @param {string} id @param {number} [count] @param {Stack['components']} [components] @returns {Stack} */
function stack(id,count=1,components=[]) {
  return {id:'minecraft:'+id,count,components:[{type:'minecraft:max_stack_size',value:64},...components],patch:[]};
}
const air=rule('air'), dirt=rule('dirt'), stone=rule('stone'), slab=rule('oak_slab');
const sourceWater=rule('water'), halfWet=minecraftBlockRules.stateById(slab.stateId-1);
const f=Math.fround, target={x:0,y:1,z:2};
/** @param {Position} p */
const key = p => [p.x,p.y,p.z].join(',');
/** @param {number} [efficiency] @param {Record<string,number>} [effects] */
function player(efficiency=0, effects={}) {
  return /** @type {Player} */(/** @type {unknown} */({
    attributes:{attributes:[{key:'player.mining_efficiency',value:efficiency},{key:'player.block_break_speed',value:1},
      {key:'player.submerged_mining_speed',value:0.2},{key:'player.block_interaction_range',value:4.5}]},
    effects:{effects:Object.entries(effects).map(([effect,amplifier]) => ({effect:'minecraft:'+effect,amplifier}))}
  }));
}
/** @param {number[]|null} ids @returns {Tag} */
function tag(ids) {
  return /** @type {Tag} */(/** @type {unknown} */({value:ids===null?null:{memberIds:ids},isCurrent:()=>ids!==null}));
}
const noTag=()=>{throw new Error('该操作不应查标签');};

test('方块状态只允许小写 ASCII、数字和各位置的合法符号，属性同尾不同键可以并存',()=>{
  const published=new RegExp(blockStatePattern,'u');
  for(const char of [...Array.from({length:128},(_,i)=>String.fromCharCode(i)),'é','石','Ａ','０','K','\u2028','\u2029','😀']){
    for(const [text,ok] of /** @type {const} */([
      [`a${char}b:c`,/^[a-z0-9_.-]$/.test(char)],
      [`a:b${char}c`,/^[a-z0-9_./-]$/.test(char)],
      [`a:b[k${char}=x]`,/^[a-z0-9_]$/.test(char)],
      [`a:b[k=v${char}]`,/^[a-z0-9_]$/.test(char)]
    ])){
      assert.equal(published.test(text),ok,JSON.stringify(text));
      assert.equal(Boolean(parseBlockState(text)),ok,JSON.stringify(text));
    }
  }
  for(const key of ['a','_','0','x_2']){
    assert.ok(published.test(`a[b${key}=0,${key}=1,${key}b=2]`));
    assert.ok(!published.test(`a[${key}=0,b${key}=1,${key}=2]`));
  }
});

test('方块名称与属性使用同一个语法，重复键、末尾换行、空键和错误分隔均拒绝',()=>{
  const pattern=new RegExp(blockStatePattern);
  for(const text of ['dirt','minecraft:dirt','foo:bar/baz','oak_slab[type=top,waterlogged=false]','a[b=1,b2=1]']){
    assert.ok(parseBlockState(text));assert.ok(pattern.test(text));
  }
  for(const text of ['','dirt[]','_a[a=b,a=c]','a[a=0,b=1,c=1,b=2]','a[x=1,y=2,x=3]',
    'a[a=b,]','a[=b]','a[a=b][b=c]','a[a=b,b=]','a[a=b\\n]','dirt\n',' minecraft:dirt','minecraft:']){
    assert.equal(parseBlockState(text),null,text);assert.equal(pattern.test(text),false,text);
  }
  assert.equal(parseBlockState('a'.repeat(201)),null);
  assert.deepEqual(parseBlockState('dirt'),{name:'minecraft:dirt',properties:{}});
  const filter=parseBlockState('oak_slab[type=bottom]');assert.ok(filter);
  assert.ok(matchesBlockState(filter,slab));assert.equal(matchesBlockState(filter,dirt),false);
});

test('生存挖掘逐 tick 按 Java float 叠加，空手泥土15 tick，石头空手151 tick',()=>{
  for(const [block,count] of /** @type {const} */([[dirt,15],[stone,151]])){
    const delta=destroyProgress(block,null,player(),true,false,noTag);assert.ok(delta);
    let ticks=0,progress=0;while(progress<1){ticks++;progress=f(progress+delta);}
    assert.equal(ticks,count);
  }
  assert.equal(destroyProgress(rule('torch'),null,player(),true,false,noTag),1);
  assert.equal(destroyProgress(rule('bedrock'),null,player(),true,false,noTag),null);
  assert.equal(destroyProgress(dirt,stack('debug_stick'),player(),true,false,noTag),null);
  assert.equal(destroyProgress(dirt,null,player(),null,false,noTag),null);
  assert.equal(destroyProgress(dirt,null,player(),true,null,noTag),null);
  assert.equal(destroyProgress(dirt,null,player(),false,true,noTag),f(f(f(f(0.2)/5)/0.5)/30));
});

test('工具用当前标签逐字段匹配速度、正确工具；效率属性、急迫、潮涌能量和疲劳严格按原版顺序',()=>{
  const pick=stack('iron_pickaxe',1,[{type:'minecraft:tool',value:{rules:[
    {blocks:'#minecraft:incorrect_for_iron_tool',correct_for_drops:false},
    {blocks:'#minecraft:mineable/pickaxe',speed:6,correct_for_drops:true}],default_mining_speed:1}}]);
  const read=/** @param {string} name */name=>tag(name.includes('mineable/')?[stone.blockId]:[]);
  const base=destroyProgress(stone,pick,player(),true,false,read);
  assert.equal(base,f(f(6/1.5)/30));
  assert.equal(destroyProgress(stone,pick,player(),true,false,()=>tag([stone.blockId])),f(f(6/1.5)/100));
  assert.equal(destroyProgress(stone,pick,player(),true,false,()=>tag(null)),null);
  const boosted=f(8*f(1+f(3*f(0.2))));
  assert.equal(destroyProgress(stone,pick,player(2,{haste:0,conduit_power:2,mining_fatigue:1}),true,false,read),
    f(f(f(boosted*f(0.09))/1.5)/30));
  assert.equal(destroyProgress(dirt,stack('stick'),player(40),true,false,noTag),f(f(1/0.5)/30));
});

test('普通整方块既是可见命中目标又能作支撑；未登记的自定义方块不套用同名后缀',()=>{
  for(const name of ['iron_block','clay','red_wool','warped_planks']){
    const block=rule(name);
    assert.ok(isPlainFullBlock(block.name));
    const ray=traceBlockView({x:0.5,y:1.5,z:0.5},0,0,4.5,p=>({stateId:0,rule:key(p)===key(target)?block:air}),minecraftEntityMath);
    assert.equal(ray.hit?.block,block.name);
    assert.ok(placementState(dirt,air,block,'up',1,false,false,stack('dirt')));
  }
  assert.equal(isPlainFullBlock('other:red_wool'),false);
});

test('半砖以实际面和接收的 float 光标定上下，源水含水，直接叠层排水；完整块和交互支撑分别处理',()=>{
  assert.equal(slab.slabType,'bottom');
  const item=stack('oak_slab');
  const plan=(/** @type {import('../src/contracts/block-work.js').Face} */ face,/** @type {number} */ y)=>placementState(slab,air,stone,face,f(y),false,false,item);
  assert.deepEqual(plan('up',1)?.state.properties,{type:'bottom',waterlogged:'false'});
  assert.equal(plan('down',0)?.state.properties.type,'top');
  assert.equal(plan('north',0.5)?.state.properties.type,'bottom');
  assert.equal(plan('north',0.5+1e-8)?.state.properties.type,'bottom');
  assert.equal(plan('north',0.501)?.state.properties.type,'top');
  assert.equal(placementState(slab,sourceWater,stone,'up',1,false,false,item)?.state.properties.waterlogged,'true');
  const flowing=minecraftBlockRules.stateById(sourceWater.stateId+1);
  assert.equal(placementState(slab,flowing,stone,'up',1,false,false,item)?.state.properties.waterlogged,'false');
  assert.deepEqual(placementState(slab,slab,slab,'up',0.5,true,false,item)?.state.properties,{type:'double',waterlogged:'false'});
  assert.equal(placementState(slab,slab,slab,'down',0,true,false,item),null);
  assert.equal(placementState(slab,air,slab,'up',0.5,false,false,item),null);
  assert.equal(placementState(dirt,air,rule('chest'),'up',1,false,false,stack('dirt')),null);
  assert.equal(matchesDugBlock(dirt,air),true);assert.equal(matchesDugBlock(dirt,stone),false);
  assert.equal(halfWet.properties.waterlogged,'true');assert.ok(matchesDugBlock(halfWet,sourceWater));assert.equal(matchesDugBlock(halfWet,air),false);
  assert.deepEqual(placementCandidates(target,'up',false),[{position:{...target,y:0},face:'up'}]);
});

/** 固定观测及传输收据，分别验证工作规则传给传输的条件和玩家结果的映射。 */
function controlFixture() {
  const scope={sessionRef:'s',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  const binding={sessionRef:scope.sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const controller=new AbortController();
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */(
    {...scope,clock:{nowMonoMs:()=>0},deadlineMonoMs:5000,signal:controller.signal}));
  const actor={...player(),scope,identity:{entityId:17},position:{replyCompleted:true,position:{yaw:0,pitch:0}},
    body:{eyePosition:{x:0.5,y:2.62,z:0.5},boundingBox:{minX:0.2,minY:1,minZ:0.2,maxX:0.8,maxY:2.8,maxZ:0.8}},
    coverage:{player:true},vitals:{client:{health:20}},abilities:{gamemode:0,client:{mayBuild:true,instabuild:false}}};
  /** @type {Map<string,typeof dirt>} */const blocks=new Map([[key({...target,y:0}),stone]]);
  /** @type {Set<string>} */const missing=new Set();
  const hands=[stack('dirt',3),stack('iron_block',3)];
  /** @type {{skyLight:number|null,blockLight:number|null,above?:number}} */const light={skyLight:15,blockLight:0};
  let selected=0, equipped=0, executions=0, reads=0;
  const win={scope,generation:1,window:null,lastSequence:2};
  const inventory=()=>({scope,selected,lastSequence:2,lastFullSequence:2,stateId:1,cursor:{kind:'empty'},
    slots:Array.from({length:46},(_,index)=>index>=36&&index<36+hands.length?{kind:'resolved',value:hands[index-36]}:{kind:'empty'})});
  /** @type {any} */const domain={
    worldPort:{readBlock:(/** @type {Position} */ p)=>{reads++;if(missing.has(key(p)))return {value:null,reason:'unloaded',stateRevision:1};
      const value=blocks.get(key(p))??air;return {value:{rule:value,stateId:value.stateId,...light,skyLight:p.y===target.y+1&&light.above!==undefined?light.above:light.skyLight},stateRevision:1};},
      readDimension:()=>({value:{minY:0,worldHeight:128},stateRevision:1,sampledMonoMs:0,coverage:{dimensionRef:'world',binding}}),hasColumn:()=>true,
      readBorder:()=>({value:{bounds:{minX:-100,maxX:100,minZ:-100,maxZ:100}}}),readTag:noTag},
    playerPort:{snapshot:()=>actor},inventoryPort:{snapshot:inventory,window:()=>win,
      equipment:()=>({slots:{main:{slot:36+selected,resolved:true,item:inventory().slots[36+selected]}}})},
    entityPort:{readClientSnapshot:()=>({value:{binding,entities:[],localVehicleId:null,lastSequence:3}}),
      readSnapshot:()=>({value:{binding,entities:[],lastSequence:3}}),readPlayerMode:()=>null}
  };
  const fluids=createFluidEnvironmentQuery({world:domain.worldPort,physics:minecraftBlockMotion,clock:context.clock});
  domain.worldPort.readFluidHeight=fluids.queryHeight;
  const point={x:0.5,y:1,z:2.25};
  /** @type {(spec:Spec)=>Result} */
  let execute=spec=>{
    const support=blocks.get(key({...target,y:0}))??air;
    const hit=spec.kind==='dig'?{position:target,face:/** @type {const} */('north'),direction:2,point,
      block:dirt.name,stateId:dirt.stateId,inside:false}:{position:{...target,y:0},face:/** @type {const} */('up'),direction:1,point,block:support.name,stateId:support.stateId,inside:false};
    assert.equal(spec.preflight(domain,hit),null);
    const initial=spec.kind==='dig'?dirt:air,after=spec.kind==='dig'?air:rule(hands[selected].id);
    if(spec.kind==='dig')assert.equal(spec.progress?.(domain,hit,true),f(f(1/0.5)/30));
    assert.equal(spec.matchesBlock(/** @type {Block} */({rule:after})),true);
    assert.equal(spec.matchesBlock(/** @type {Block} */({rule:rule('glass')})),false);
    return {outcome:'achieved',beforeBlock:initial.name,afterBlock:after.name,face:hit.face,hitPoint:point,sentToServer:true,
      consumedCount:spec.kind==='place'?1:null,reason:null};
  };
  /** @type {(item:string)=>import('../src/contracts/action-result.js').ActionResult} */
  let equip=id=>{selected=hands.findIndex(s=>s.id===id);return createActionResult(selected<0?'unmet':'achieved',{});};
  const control=createBlockWorkControl({getDomain:()=>domain,
    visible:position=>{
      const rule=blocks.get(key(position))??air;
      return {position,dimension:'world',reason:null,face:rule.isAir?null:'north',block:formatBlockState(rule),
        coverage:{strategy:'direct_line_of_sight',complete:true}};
    },execute:async spec=>{executions++;return execute(spec);},
    equipMain:async id=>{equipped++;return equip(id);},
    withControls:(_context, run)=>run(/** @type {any} */({}))});
  return {actor,blocks,domain,controller,control,context,fluids,missing,hands,light,counts:()=>({equipped,executions,reads}),
    onExecute:(/** @type {typeof execute} */ next)=>{execute=next;},onEquip:(/** @type {typeof equip} */ next)=>{equip=next;}};
}

test('下落水旁的活动活塞影响流向而不影响眼内水采掘，精确液面和缺失上格分别处理',async()=>{
  const fixture=controlFixture(), {domain,context,control,actor,blocks,fluids,missing}=fixture;
  const samples=JSON.parse(readFileSync(new URL('./fixtures/fluid-flow-java-1.21.1.json',import.meta.url),'utf8'));
  const native=samples.find(/** @param {any} row */row=>row.id==='water-falling-moving_piston');
  const at={x:0,y:1,z:0},side={x:1,y:1,z:0},above={x:0,y:2,z:0};
  for(const row of native.input.cells) {
    blocks.set(key({x:row.position[0],y:row.position[1]-63,z:row.position[2]}),minecraftBlockRules.stateById(row.stateId));
  }
  blocks.set(key(target),dirt);
  let membership=tag([1,2]);
  domain.worldPort.readTag=(/** @type {{registryRef:string,tagRef:string}} */ request)=>{
    assert.deepEqual(request,{registryRef:'minecraft:fluid',tagRef:'minecraft:water'});return membership;
  };
  assert.equal(fluids.query(at,context).reason,'blockSupportUnavailable');
  assert.equal(fluids.queryHeight(at,context).cell?.height,native.height);
  const dry=f(f(1/0.5)/30), wet=f(f(f(0.2)/0.5)/30);
  async function sample(/** @type {number} */ eyeY){
    actor.body.eyePosition.y=eyeY;
    /** @type {(number|null)[]} */const deltas=[];
    fixture.onExecute(spec=>{
      const hit={position:target,face:/** @type {const} */('north'),direction:2,point:target,block:dirt.name,stateId:dirt.stateId,inside:false};
      deltas.push(spec.progress?.(domain,hit,true)??null);
      return {outcome:'unmet',beforeBlock:null,afterBlock:null,face:null,hitPoint:null,sentToServer:false,consumedCount:0,reason:null};
    });
    await control.dig(target,context);assert.equal(deltas.length,1);return deltas[0];
  }
  assert.equal(await sample(1.4),wet);
  blocks.delete(key(side));assert.equal(await sample(1.4),wet);
  const surface=f(at.y+native.height);
  assert.equal(await sample(surface-1e-6),wet);assert.equal(await sample(surface),dry);assert.equal(await sample(surface+1e-6),dry);
  blocks.set(key(above),sourceWater);assert.equal(await sample(1.99),wet);
  missing.add(key(above));assert.equal(await sample(1.99),null);
  missing.clear();missing.add(key(at));assert.equal(await sample(1.4),null);
  missing.clear();membership=tag(null);assert.equal(await sample(1.4),null);
  blocks.set(key(at),air);missing.add(key(above));assert.equal(await sample(1.4),dry);
});

test('高层在同一槽已有三块泥土时直接工作，前后状态、命中面和实际扣料来自各自收据',async()=>{
  const fixture=controlFixture(),{blocks,control,context}=fixture;
  blocks.set(key(target),dirt);
  const dug=await control.dig({...target,expectedState:'dirt'},context);
  assert.equal(dug.outcome,'achieved');
  assert.deepEqual(dug.data,{position:target,beforeBlock:'minecraft:dirt',afterBlock:'minecraft:air',hand:'main',face:'north',hitPoint:{x:0.5,y:1,z:2.25},sentToServer:true,reason:null,dug:true});
  blocks.set(key(target),air);
  const placed=await control.place({...target,item:'dirt',expectedState:'air',desiredState:'dirt'},context);
  assert.equal(placed.outcome,'achieved');
  assert.deepEqual(placed.data,{position:target,beforeBlock:'minecraft:air',afterBlock:'minecraft:dirt',hand:'main',face:'up',hitPoint:{x:0.5,y:1,z:2.25},sentToServer:true,reason:null,
    item:'minecraft:dirt',placed:true,consumedCount:1});
  assert.equal(fixture.counts().equipped,0);assert.equal(fixture.counts().executions,2);
});

test('已持材料时发包前再次判断自动参考面，不能点到刚换入的岩浆块',async()=>{
  const fixture=controlFixture(),{control,context,blocks,domain}=fixture;
  const position={...target,y:0},block=rule('magma_block');
  fixture.onExecute(spec=>{
    blocks.set(key(position),block);
    const reason=spec.preflight(domain,{position,face:'up',direction:1,point:{x:0.5,y:1,z:2.25},
      stateId:block.stateId,block:block.name,inside:false});
    return {outcome:'unmet',beforeBlock:air.name,afterBlock:null,face:null,hitPoint:null,
      consumedCount:0,sentToServer:false,reason};
  });
  const stopped=await control.place({...target,item:'dirt'},context);
  assert.equal(stopped.outcome,'unmet');
  assert.equal(/** @type {any} */(stopped.data).reason,'unsupportedPlacement');
  assert.equal(/** @type {any} */(stopped.data).sentToServer,false);
  assert.equal(/** @type {any} */(stopped.data).consumedCount,0);
});

test('金块与岩浆块能提供完整参考面，自动选面跳过岩浆块，两者都不扩大材料准入',async()=>{
  const fixture=controlFixture(),{blocks,control,context}=fixture;
  const request={...target,item:'dirt',expectedState:'air'};
  blocks.set(key({...target,y:0}),rule('magma_block'));
  const skip=await control.place({...request,item:'iron_block'},context);
  assert.equal(skip.outcome,'unmet');
  assert.equal(fixture.counts().executions,0);
  assert.equal((await control.place({...request,face:'up'},context)).outcome,'achieved');
  blocks.set(key({...target,y:0}),rule('gold_block'));
  assert.equal((await control.place(request,context)).outcome,'achieved');
  for(const id of ['gold_block','magma_block']){
    const unsupported=await control.place({...request,item:id},context);
    assert.equal(/** @type {any} */(unsupported.data).reason,'unsupportedMaterial');
  }
  assert.equal(fixture.counts().executions,2);assert.equal(fixture.counts().equipped,0);
});

test('播种前、朝向完成后均检查种植面、光照与有效材料，不能将光照未知当成零',async()=>{
  const support={...target,y:0},farmland=rule('farmland');
  const hit={position:support,face:/** @type {const} */('up'),direction:1,point:{x:.5,y:15/16,z:2.5},
    block:farmland.name,stateId:farmland.stateId,inside:false};
  for(const [sky,light,cause] of /** @type {const} */([[8,0,null],[null,8,null],[7,7,'cropLightLow'],
    [null,7,'cropLightUnavailable'],[7,null,'cropLightUnavailable'],[null,null,'cropLightUnavailable']])){
    const f=controlFixture();
    f.blocks.set(key(support),farmland);f.hands[0]=stack('wheat_seeds',2);
    f.light.skyLight=sky;f.light.blockLight=light;
    f.onExecute(spec=>{
      assert.equal(spec.crop,true);
      assert.deepEqual(spec.candidates,[{position:support,face:'up'}]);
      const reason=spec.preflight(f.domain,hit);
      if(!cause){
        assert.equal(reason,null);
        const wheat=rule('wheat');
        assert.ok(spec.matchesBlock(/** @type {Block} */({rule:wheat})));
        assert.equal(spec.matchesBlock(/** @type {Block} */({rule:rule('beetroots')})),false);
        f.light.skyLight=7;f.light.blockLight=0;
        assert.equal(spec.preflight(f.domain,hit),'cropLightLow');
        f.light.skyLight=0;f.light.above=15;
        assert.equal(spec.preflight(f.domain,hit),null);
        const roof=key({...target,y:127});
        f.blocks.set(roof,stone);
        assert.equal(spec.preflight(f.domain,hit),'cropLightLow');
        f.blocks.delete(roof);f.missing.add(roof);
        assert.equal(spec.preflight(f.domain,hit),'cropLightLow');
        f.missing.delete(roof);f.light.above=14;
        assert.equal(spec.preflight(f.domain,hit),'cropLightLow');
        f.light.above=15;f.light.skyLight=null;
        assert.equal(spec.preflight(f.domain,hit),'cropLightUnavailable');
        f.light.skyLight=15;
        f.blocks.set(key(support),stone);
        assert.equal(spec.preflight(f.domain,hit),'targetChanged');
      }
      return {outcome:'unmet',beforeBlock:null,afterBlock:null,face:null,hitPoint:null,sentToServer:false,consumedCount:0,reason:reason??'targetChanged'};
    });
    const result=await f.control.plant({...target,item:'wheat_seeds'},f.context);
    assert.equal(/** @type {any} */(result.data).reason,cause??'targetChanged');
  }
});

test('幼苗状态、错误土壤和不支持的材料在自动换装前拒绝，未成熟作物不进入挖收',async()=>{
  const f=controlFixture(),support=key({...target,y:0});
  const sow={...target,item:'wheat_seeds'};
  f.hands[1]=stack('wheat_seeds',1);
  /** @param {typeof sow} input @param {string} reason */
  async function refused(input,reason){
    const result=await f.control.plant(input,f.context);
    assert.equal(/** @type {any} */(result.data).reason,reason);
    assert.equal(f.counts().equipped,0);assert.equal(f.counts().executions,0);
  }
  await refused(sow,'wrongSoil');
  await refused({...sow,item:'apple'},'unsupportedSeed');
  f.blocks.set(support,rule('farmland'));
  const other={...sow,desiredState:'wheat[age=1]'};
  await refused(other,'desiredStateMismatch');
  f.hands[1]=stack('wheat_seeds',1,[{type:'minecraft:block_state',value:{age:'7'}}]);
  await refused(sow,'seedComponentsUnsupported');
  f.blocks.set(key(target),rule('wheat'));
  await refused(sow,'targetOccupied');
  const early=await f.control.harvest(target,f.context);
  assert.equal(/** @type {any} */(early.data).reason,'cropImmature');
  assert.equal(f.counts().executions,0);
});

test('范围与模式先于世界读取，未见目标不披露方块名，目标占用及期望错误不触发装备或地形发送',async()=>{
  const far=controlFixture();
  const result=await far.control.dig({x:80,y:1,z:0,expectedState:'diamond_ore'},far.context);
  assert.equal(result.outcome,'unmet');assert.equal(/** @type {any} */(result.data).beforeBlock,null);assert.equal(far.counts().reads,0);
  far.actor.abilities.gamemode=3;
  await far.control.place({...target,item:'iron_block'},far.context);assert.equal(far.counts().reads,0);
  for (const why of ['targetOccupied','targetMismatch','desiredStateMismatch','occupiedByPlayer']) {
    const current=controlFixture();
    if(why==='targetOccupied'||why==='targetMismatch')current.blocks.set(key(target),stone);
    if(why==='occupiedByPlayer')current.actor.body.boundingBox={minX:0,minY:1,minZ:2,maxX:1,maxY:2,maxZ:3};
    const actual=await current.control.place({...target,item:'iron_block',
      ...(why==='targetMismatch'?{expectedState:'air'}:{}),...(why==='desiredStateMismatch'?{desiredState:'stone'}:{})},current.context);
    const data=/** @type {any} */(actual.data);
    assert.equal(actual.outcome,'unmet',why);assert.equal(data.reason,why);assert.equal(data.beforeBlock,null);assert.equal(data.afterBlock,null);
    assert.equal(data.consumedCount,0);assert.equal(current.counts().equipped,0);assert.equal(current.counts().executions,0);
  }
});

test('自动备料前先实际命中指定支撑面；相邻遮挡拒绝换装，开通同一路线后才取材',async()=>{
  const current=controlFixture();
  current.blocks.set(key({x:0,y:1,z:1}),stone);
  const hidden=await current.control.place({...target,item:'iron_block',face:'up'},current.context);
  assert.equal(hidden.outcome,'unmet');assert.equal(current.counts().equipped,0);assert.equal(current.counts().executions,0);
  assert.equal(/** @type {any} */(hidden.data).beforeBlock,null);
  current.blocks.delete(key({x:0,y:1,z:1}));
  const open=await current.control.place({...target,item:'iron_block',face:'up'},current.context);
  assert.equal(open.outcome,'achieved');assert.equal(current.counts().equipped,1);assert.equal(current.counts().executions,1);
});

test('真实备料收据区分已换主手、未知和未装备，三种结果均未放置或扣料',async()=>{
  const cases=/** @type {const} */([
    ['equipmentChanged',true,'partial',true,'equipmentChanged'],
    ['selectionUnknown',false,'unknown',null,'equipmentUnconfirmed'],
    ['equipmentControlUnavailable',false,'unmet',false,'equipmentUnavailable']
  ]);
  for(const [failure,changed,outcome,observedChanged,reason] of cases){
    const f=controlFixture();
    const gear=equipmentActionResult({name:'main',item:'minecraft:iron_block',from:37,to:37,displacedTo:null,
      selection:1,steps:[],reason:failure},[],changed,()=>null);
    assert.equal(gear.outcome,outcome);assert.equal(/** @type {any} */(gear.data).changed,observedChanged);
    f.onEquip(()=>gear);
    const result=await f.control.place({...target,item:'iron_block',face:'up'},f.context);
    assert.equal(result.outcome,outcome);
    const data=/** @type {any} */(result.data);
    assert.equal(data.reason,reason);assert.equal(data.placed,false);assert.equal(data.sentToServer,false);
    assert.equal(data.consumedCount,0);assert.equal(data.hitPoint,null);assert.equal(data.hand,'main');
    assert.equal(f.counts().equipped,1);assert.equal(f.counts().executions,0);
  }
});

test('未知备料在父操作收尾时取得主手转移证据，父 place 更新为部分完成且不发送地形',async()=>{
  for(const settled of [true,false]){
    const f=controlFixture(),source={stack:stack('iron_block',3),count:3},dest={stack:null,count:0};
    const step={kind:/** @type {const} */('transfer'),from:9,to:36,count:3,source,target:dest,goal:true};
    /** @type {import('../src/contracts/inventory-transaction.js').InventoryRecoveryProgress|null} */let recovered=null;
    const gear=equipmentActionResult({name:'main',item:'minecraft:iron_block',from:9,to:36,displacedTo:null,selection:null,steps:[step],reason:null},
      [{step,result:{status:'unknown',moved:0,requested:3,reason:null,clicks:[]}}],false,()=>recovered);
    assert.equal(gear.outcome,'unknown');f.onEquip(()=>gear);
    const accepted=await f.control.place({...target,item:'iron_block',face:'up'},f.context);
    assert.equal(accepted.outcome,'unknown');assert.equal(/** @type {any} */(accepted.data).reason,'equipmentUnconfirmed');
    if(settled)recovered={kind:'transfer',requested:3,moved:3,remaining:0};
    const cleanup={status:/** @type {const} */('settled'),releasedResources:[],confirmedChanges:[],unknownEffects:[],issues:[]};
    const final=settleActionResult(accepted,cleanup);
    assert.equal(final.outcome,settled?'partial':'unknown');
    const data=/** @type {any} */(final.data);
    assert.equal(data.reason,settled?'equipmentChanged':'equipmentUnconfirmed');assert.equal(data.sentToServer,false);
    assert.equal(data.consumedCount,0);assert.equal(data.placed,false);assert.equal(f.counts().executions,0);
    assert.equal(settleActionResult(accepted,cleanup),final);
  }
});

/** 来自固定版本 spawn / metadata / passengers 数据包的网络和客户端身体快照。
 * @param {ReturnType<typeof controlFixture>} fixture */
function entityScene(fixture) {
  const {context,domain}=fixture, binding={sessionRef:context.sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const store=createEntityClientStore({binding,types:minecraftEntityTypes,clock:context.clock,isCurrent:()=>true,
    validateRead:value=>value===context,localEntityId:17,math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier});
  const client=store.clientPort;assert.ok(client);
  domain.entityPort={readSnapshot:store.readSnapshot,readClientSnapshot:client.readSnapshot,readPlayerMode:()=>0};
  let sequence=0;
  /** @param {string} kind @param {Record<string,unknown>} packet */
  const send=(kind,packet)=>store.apply(entityNetworkPacketInput(kind,packet,++sequence));
  /** @param {string} name @param {number} id @param {Position} position */
  function spawn(name,id,position) {
    const type=Array.from({length:minecraftEntityTypes.typeCount},(_,i)=>minecraftEntityTypes.typeById(i)).find(entry=>entry.name==='minecraft:'+name);
    assert.ok(type);
    send('spawn_entity',{entityId:id,objectUUID:'01234567-89ab-4cde-8123-456789abcdef',type:type.typeId,...position,
      yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
  }
  return {client,send,spawn,dispose:store.dispose};
}

test('普通盔甲架在可见侧面占用目标格；marker、小型边缘和清除 marker 后按实际身体复核',async t=>{
  const fixture=controlFixture(), scene=entityScene(fixture);t.after(scene.dispose);
  const {control,context,domain}=fixture;
  scene.spawn('armor_stand',6,{x:1.18,y:1,z:2.7});
  const click=()=>pickBlockTarget(domain,{...target,y:0},context,true,minecraftEntityMath,{face:'up'});
  const place=()=>control.place({...target,item:'iron_block',face:'up'},context);
  assert.equal(click().hit?.face,'up');
  const denied=await place(), data=/** @type {any} */(denied.data);
  assert.equal(denied.outcome,'unmet');assert.equal(data.reason,'occupiedByEntity');
  assert.equal(data.sentToServer,false);assert.equal(data.hitPoint,null);assert.equal(data.consumedCount,0);
  assert.equal(fixture.counts().equipped,0);assert.equal(fixture.counts().executions,0);
  const flags=(/** @type {number} */ value)=>scene.send('entity_metadata',{entityId:6,metadata:[{key:15,type:'byte',value}]});
  flags(16);assert.equal(scene.client.snapshot().entities[0].armorStandMarker,true);
  assert.equal((await place()).outcome,'achieved');
  flags(1);const small=scene.client.snapshot().entities[0];assert.equal(small.armorStandMarker,false);assert.ok(small.bounds);
  assert.ok(small.bounds.minX>1);assert.equal((await place()).outcome,'achieved');
  flags(0);const ordinary=scene.client.snapshot().entities[0];assert.ok(ordinary.bounds);assert.ok(ordinary.bounds.minX<1);
  assert.equal((await place()).outcome,'unmet');assert.equal(fixture.counts().executions,2);
});

test('普通架在视线正前会被选中；同位置 marker 的选取和占位均穿过',async t=>{
  const fixture=controlFixture(), scene=entityScene(fixture);t.after(scene.dispose);
  scene.spawn('armor_stand',6,{x:0.5,y:1,z:2.5});
  const eye={x:0.5,y:1.1,z:0.5},wall={...target,z:3};
  const hit=traceBlockView(eye,0,0,4.5,p=>({stateId:0,rule:key(p)===key(wall)?stone:air}),minecraftEntityMath).hit;assert.ok(hit);
  const picked=()=>createEntityPickTest(fixture.domain.entityPort.readSnapshot(fixture.context).value,scene.client.snapshot(),17,fixture.context,()=>0);
  assert.equal(picked()?.(eye,hit.point),'entityOccluded');
  scene.send('entity_metadata',{entityId:6,metadata:[{key:15,type:'byte',value:16}]});
  assert.equal(picked()?.(eye,hit.point),null);
  assert.equal((await fixture.control.place({...target,item:'iron_block',face:'up'},fixture.context)).outcome,'achieved');
});

test('自身所乘的船和七类矿车占用放置格，其他未建模实体缺少真实身体时拒绝发送',async t=>{
  const own=controlFixture(),scene=entityScene(own);t.after(scene.dispose);
  scene.spawn('boat',6,{x:1.65,y:1,z:2.7});scene.spawn('item',7,{x:1.65,y:1,z:2.7});
  scene.send('set_passengers',{entityId:6,passengers:[7,17]});
  assert.equal(scene.client.snapshot().localVehicleId,6);assert.ok(scene.client.snapshot().entities[0].bounds);
  const result=await own.control.place({...target,item:'dirt'},own.context);
  assert.equal(/** @type {any} */(result.data).reason,'occupiedByEntity');assert.equal(own.counts().executions,0);
  const carts=['minecart','chest_minecart','hopper_minecart','furnace_minecart','tnt_minecart',
    'command_block_minecart','spawner_minecart'];
  for(const type of [...carts,'tnt','falling_block','end_crystal']){
    const f=controlFixture(), current=entityScene(f);t.after(current.dispose);current.spawn(type,21,{x:1.1,y:1,z:2.7});
    const blocked=await f.control.place({...target,item:'iron_block'},f.context);
    assert.equal(/** @type {any} */(blocked.data).reason,carts.includes(type)?'occupiedByEntity':'entityCoverageUnavailable',type);
    assert.equal(f.counts().executions,0,type);assert.equal(f.counts().equipped,0,type);
    if(!carts.includes(type))continue;
    current.send('entity_teleport',{entityId:21,x:4.5,y:1,z:2.7,yaw:0,pitch:0,onGround:false});
    const pending=await f.control.place({...target,item:'iron_block'},f.context);
    assert.equal(/** @type {any} */(pending.data).reason,'occupiedByEntity',type);
    assert.equal(f.counts().executions,0,type);
    for(let i=0;i<5;i++)current.client.tick();
    const clear=await f.control.place({...target,item:'iron_block'},f.context);
    assert.equal(clear.outcome,'achieved',type);assert.equal(f.counts().executions,1,type);
  }
});

test('已发送但缺少服务端相符状态或材料证据，保持未知并不重发；取消前不写地形',async()=>{
  const current=controlFixture();
  current.onExecute(()=>({outcome:'unknown',sentToServer:true,beforeBlock:air.name,afterBlock:null,face:'up',hitPoint:null,consumedCount:null,reason:'unconfirmed'}));
  const unconfirmed=await current.control.place({...target,item:'dirt'},current.context);
  assert.equal(unconfirmed.outcome,'unknown');assert.equal(/** @type {any} */(unconfirmed.data).placed,false);
  assert.equal(/** @type {any} */(unconfirmed.data).consumedCount,null);assert.equal(current.counts().executions,1);
  current.onExecute(()=>({outcome:'unmet',sentToServer:true,beforeBlock:air.name,afterBlock:air.name,face:'up',hitPoint:null,consumedCount:null,reason:'serverRefused'}));
  const refused=await current.control.place({...target,item:'dirt'},current.context);
  assert.equal(refused.outcome,'unmet');assert.equal(/** @type {any} */(refused.data).consumedCount,null);
  current.controller.abort();
  const cancelled=await current.control.place({...target,item:'dirt'},current.context);
  assert.equal(/** @type {any} */(cancelled.data).sentToServer,false);assert.equal(/** @type {any} */(cancelled.data).consumedCount,0);
  assert.equal(current.counts().executions,2);
});
