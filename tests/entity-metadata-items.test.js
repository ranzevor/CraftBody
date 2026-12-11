import test from 'node:test';
import assert from 'node:assert/strict';
import { builtinItemDefaults } from '../src/rules/itemRules.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { createNetworkItemSources, NetworkItemSourceError } from '../src/adapters/minecraft/networkItemSources.js';
import { createEntityMetadataInput, EntityMetadataInputError } from '../src/adapters/minecraft/entityMetadataInput.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';

const scope = Object.freeze({sessionRef:'metadata-items',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1});

/** @param {number} itemId @param {any[]} [components] */
function item(itemId,components=[]) {
  return {itemCount:1,itemId,addedComponentCount:components.length,removedComponentCount:0,components,removeComponents:[]};
}

/** @param {{entriesByRegistry:(registryRef:string)=>readonly string[]|null}} [registryEntries] */
async function setup(registryEntries) {
  let active=true,sequence=0;
  /** @type {ReturnType<ReturnType<typeof createEntityMetadataInput>['decode']>|null} */let latest=null;
  const sources=createNetworkItemSources({getScope:()=>active?scope:null});
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData,slotSources:sources});
  const input=createEntityMetadataInput({wireSources:sources,itemDefaults:builtinItemDefaults,registryEntries});
  const clock=createMonotonicClock(),controller=new AbortController();
  const protocol=createProtocolLifecycle({signal:controller.signal,clock,isCurrent:()=>active,
    endpoint:{host:'127.0.0.1',port:25565},username:'MetadataProbe',
    clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:true},
    sendPacket:(_packet,guard)=>{assert.equal(guard(),true);},setCompressionThreshold:()=>true,
    onConfiguration(){},getChunkRate:()=>1,onError(){},
    onPacket(packet,stamp){
      sequence++;
      if(packet.data.name!=='entity_metadata')return;
      sources.admit(packet,stamp,scope,sequence);
      latest=input.decode(packet.data.params,{scope,isCurrent:()=>active,sequence});
    }
  });
  await protocol.start();
  await protocol.receive({state:'login',direction:'toClient',data:{name:'success',params:{username:'MetadataProbe',uuid:offlinePlayerUuid('MetadataProbe'),properties:[]}}});
  await protocol.receive({state:'configuration',direction:'toClient',data:{name:'finish_configuration',params:{}}});
  return {
    input,boundary,sources,
    /** @param {any[]} metadata */
    async feed(metadata){
      const bytes=boundary.encode({name:'entity_metadata',params:{entityId:42,metadata}});
      const packet=boundary.decode(bytes);
      await protocol.receive(/** @type {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} */(packet));
      return {packet,value:latest};
    },
    latest:()=>latest,
    source:()=>({scope,isCurrent:()=>active,sequence}),
    revoke(){active=false;},
    close(){active=false;protocol.close();controller.abort();boundary.dispose();sources.dispose();clock.dispose();}
  };
}

test('实体metadata的附魔掉落物经真实包体来源解析，不再中断连接',async()=>{
  const state=await setup({entriesByRegistry:registry=>registry==='minecraft:enchantment'?['minecraft:sharpness']:null});
  try {
    const {value}=await state.feed([{key:8,type:'item_stack',value:item(838,[
      {type:'enchantments',data:{enchantments:[{id:0,level:5}],showTooltip:true}},
      {type:'custom_name',data:{type:'string',value:'拾取目标'}}
    ])}]);
    assert.ok(value);
    const stack=/** @type {any} */(value.metadata[0].value);
    assert.equal(stack.id,'minecraft:diamond_sword');
    assert.equal(stack.count,1);
    assert.equal(stack.components.find((/** @type {any} */entry)=>entry.type==='minecraft:custom_name').value.contents.text,'拾取目标');
    assert.deepEqual(stack.components.find((/** @type {any} */entry)=>entry.type==='minecraft:enchantments').value,
      {levels:[{id:'minecraft:sharpness',level:5}],showInTooltip:true});
    assert.ok(Object.isFrozen(stack));
    const next=await state.feed([{key:8,type:'item_stack',value:{itemCount:0}}]);
    assert.equal(next.value?.metadata[0].value,null);
  } finally {state.close();}
});

test('实体metadata物品复用子容器来源并与同包多个Slot保持隔离',async()=>{
  const state=await setup();
  try {
    const {value}=await state.feed([
      {key:8,type:'item_stack',value:item(1,[{type:'container',data:{contents:[item(838),{itemCount:0}]}}])},
      {key:9,type:'item_stack',value:item(800)},
      {key:10,type:'boolean',value:false}
    ]);
    assert.ok(value);
    const left=/** @type {any} */(value.metadata[0].value),right=/** @type {any} */(value.metadata[1].value);
    assert.equal(left.id,'minecraft:stone');
    assert.equal(right.id,'minecraft:apple');
    const nested=left.components.find((/** @type {any} */entry)=>entry.type==='minecraft:container').value.items;
    assert.equal(nested[0].id,'minecraft:diamond_sword');assert.equal(nested[1],null);
    assert.equal(value.metadata[2].value,false);
  } finally {state.close();}
});

test('实体metadata来源拒绝复制改写、跨连接和再次消费',async()=>{
  const first=await setup(),other=await setup();
  try {
    const {packet}=await first.feed([{key:8,type:'item_stack',value:item(838)}]);
    assert.throws(()=>first.input.decode(packet.data.params,first.source()),NetworkItemSourceError);
    assert.throws(()=>other.input.decode(packet.data.params,other.source()),NetworkItemSourceError);
    assert.throws(()=>first.input.decode(structuredClone(packet.data.params),first.source()),NetworkItemSourceError);
  } finally {first.close();other.close();}
});

test('实体metadata整包失败不返回成功前缀，后续缺失组件不伪装成空槽',async()=>{
  const state=await setup();
  try {
    await state.feed([{key:8,type:'item_stack',value:item(838)}]);
    const before=state.latest();
    await assert.rejects(state.feed([
      {key:8,type:'item_stack',value:item(800)},
      {key:9,type:'item_stack',value:item(1,[{type:'enchantments',data:{enchantments:[{id:0,level:1}],showTooltip:true}}])}
    ]),error=>error instanceof Error&&error.cause instanceof EntityMetadataInputError&&error.cause.code==='itemStackIncomplete');
    assert.equal(state.latest(),before);
  } finally {state.close();}
});

test('实体metadata没有当前来源时拒绝物品，标量仍按已有入口读取',async()=>{
  const state=createEntityMetadataInput();
  assert.throws(()=>state.decode({entityId:42,metadata:[{key:8,type:'item_stack',value:item(838)}]}),
    error=>error instanceof EntityMetadataInputError&&error.code==='itemStackNotBound');
  assert.deepEqual(state.decode({entityId:42,metadata:[{key:0,type:'byte',value:1}]}).metadata,
    [{key:0,type:'byte',value:1}]);
});

test('实体metadata完整109种粒子复用物品来源并签发连接内的粒子列表',async()=>{
  const state=await setup(),other=await setup();
  try {
    const types=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:particle_type');assert.ok(types);
    const values=types.map(name=>{
      const type=name.slice('minecraft:'.length);
      /** @type {any} */let data;
      if(['block','block_marker','falling_dust','dust_pillar'].includes(type))data=1;
      else if(type==='dust')data={red:1,green:0.5,blue:0,scale:2};
      else if(type==='dust_color_transition')data={fromRed:1,fromGreen:0,fromBlue:0,toRed:0,toGreen:1,toBlue:1,scale:1};
      else if(type==='entity_effect')data=-1;
      else if(type==='sculk_charge')data=0.5;
      else if(type==='shriek')data=20;
      else if(type==='item')data=item(838);
      else if(type==='vibration')data={positionType:'block',position:{x:-5,y:64,z:10},ticks:20};
      return {type,data};
    });
    const {value}=await state.feed([{key:10,type:'particles',value:values}]);assert.ok(value);
    const particles=/** @type {any[]} */(value.metadata[0].value);
    assert.equal(particles.length,109);
    assert.equal(particles.find(particle=>particle.type==='minecraft:item').item.id,'minecraft:diamond_sword');
    assert.equal(particles.find(particle=>particle.type==='minecraft:block').block_state.name,'minecraft:stone');
    assert.equal(state.input.complex.validateParticles(particles),true);
    assert.equal(other.input.complex.validateParticles(particles),false);
    assert.ok(state.input.complex.usage(particles).nodes>109);
  } finally {state.close();other.close();}
});

test('单粒子与粒子列表中的子物品分别绑定位置，空物品在真实边界拒绝',async()=>{
  const state=await setup();
  try {
    const {value}=await state.feed([
      {key:8,type:'particle',value:{type:'item',data:item(1,[{type:'container',data:{contents:[item(800)]}}])}},
      {key:9,type:'particles',value:[{type:'item',data:item(838)},{type:'item',data:item(800)}]}
    ]);assert.ok(value);
    const first=/** @type {any} */(value.metadata[0].value),list=/** @type {any[]} */(value.metadata[1].value);
    assert.equal(first.item.components.find((/** @type {any} */ entry)=>entry.type==='minecraft:container').value.items[0].id,'minecraft:apple');
    assert.deepEqual(list.map(particle=>particle.item.id),['minecraft:diamond_sword','minecraft:apple']);
    const before=state.latest();
    await assert.rejects(state.feed([{key:10,type:'particles',value:[{type:'item',data:{itemCount:0}}]}]));
    assert.equal(state.latest(),before);
  } finally {state.close();}
});

test('粒子领域执行原生缩放钳制并保留特殊颜色值及实体振动来源',()=>{
  const state=createEntityMetadataInput();
  for(const scale of [-Infinity,-1,0,0.5,9,Infinity,NaN]) {
    const result=state.decode({entityId:42,metadata:[{key:10,type:'particles',value:[
      {type:'dust',data:{red:NaN,green:Infinity,blue:-0,scale}},
      {type:'vibration',data:{positionType:'entity',position:{entityId:7,entityEyeHeight:1.62},ticks:-1}}
    ]}]});
    const particles=/** @type {any[]} */(result.metadata[0].value),expected=Math.min(Math.max(scale,Math.fround(0.01)),4);
    assert.ok(Number.isNaN(expected)?Number.isNaN(particles[0].scale):Object.is(particles[0].scale,expected));
    assert.ok(Number.isNaN(particles[0].color[0]));assert.equal(particles[0].color[1],Infinity);assert.ok(Object.is(particles[0].color[2],-0));
    assert.deepEqual(particles[1],{type:'minecraft:vibration',destination:{type:'minecraft:entity',entity_id:7,eye_height:1.62},arrival_in_ticks:-1});
  }
});
