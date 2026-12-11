import test from 'node:test';
import assert from 'node:assert/strict';
import { createEntityMetadataInput, EntityMetadataInputError } from '../src/adapters/minecraft/entityMetadataInput.js';
import { requireCompleteComponentDomain } from '../src/adapters/minecraft/componentDomain.js';
import { NbtDataError } from '../src/contracts/nbt-data.js';

/** @param {Record<string,any>[]} metadata */
function packet(metadata){return {entityId:7,metadata};}
/** @param {string} code */
function error(code){return /** @param {unknown} value */value=>value instanceof EntityMetadataInputError&&value.code===code;}

test('Optional空值按wire转换，Component须完整解码且只归当前连接来源',()=>{
  const a=createEntityMetadataInput(),b=createEntityMetadataInput();
  const result=a.decode(packet([
    {key:2,type:'optional_component',value:undefined},
    {key:14,type:'optional_block_pos',value:undefined},
    {key:2,type:'optional_component',value:{type:'string',value:'名字'}}
  ]));
  assert.equal(result.metadata[0].value,null);assert.equal(result.metadata[1].value,null);
  const component=requireCompleteComponentDomain(result.metadata[2].value);
  assert.deepEqual(component.contents,{type:'text',text:'名字'});
  assert.equal(a.complex.validateComponent(component),true);assert.equal(b.complex.validateComponent(component),false);
  assert.ok(a.complex.usage(component).nodes>0);assert.ok(a.complex.usage(component).textBytes>=6);
  assert.equal(a.complex.validateComponent(Object.freeze({contents:component.contents})),false);
  assert.throws(()=>b.complex.usage(component),TypeError);
  assert.ok(Object.isFrozen(result));assert.ok(Object.isFrozen(result.metadata));assert.ok(Object.isFrozen(result.metadata[2]));
});

test('完整解码后保持原索引与重复线序，玩家布局留在匹配实体后的应用阶段',()=>{
  const state=createEntityMetadataInput(),result=state.decode(packet([
    {key:9,type:'float',value:50},{key:254,type:'int',value:-1},{key:9,type:'float',value:-0},
    {key:6,type:'pose',value:-1},{key:10,type:'particles',value:[]}
  ]));
  assert.deepEqual(result.metadata.map(entry=>entry.key),[9,254,9,6,10]);
  assert.ok(Object.is(result.metadata[2].value,-0));assert.equal(result.metadata[3].value,-1);
  assert.deepEqual(result.metadata[4].value,[]);assert.ok(Object.isFrozen(result.metadata[4].value));
});

test('后项Component或粒子数据失败使整包解码失败，不返回已解析前缀',()=>{
  const state=createEntityMetadataInput(),first={key:9,type:'float',value:5};
  assert.throws(()=>state.decode(packet([first,{key:2,type:'optional_component',value:{type:'int',value:1}}])));
  assert.throws(()=>state.decode(packet([first,{key:10,type:'particles',value:[{type:0,data:undefined}]}])),TypeError);
  assert.throws(()=>state.decode(packet([first,{key:0,type:'particle',value:{type:0,data:undefined}}])),TypeError);
  assert.throws(()=>state.decode(packet([first,{key:0,type:'item_stack',value:{itemCount:1}}])),error('itemStackNotBound'));
  assert.throws(()=>state.decode(packet([first,{key:19,type:'compound_tag',value:{type:'string',value:'错误'}}])),value=>value instanceof NbtDataError);
});

test('肩膀完整NBT独立冻结，特殊f32及signed64不经JSON丢失',()=>{
  const state=createEntityMetadataInput(),source={type:'compound',value:{seed:{type:'long',value:-9223372036854775808n},number:{type:'float',value:NaN}}};
  const result=state.decode(packet([{key:19,type:'compound_tag',value:source},{key:20,type:'compound_tag',value:source}]));
  source.value.seed.value=0n;
  const left=/** @type {import('../src/contracts/nbt-data.js').NbtData} */(result.metadata[0].value);
  const right=/** @type {import('../src/contracts/nbt-data.js').NbtData} */(result.metadata[1].value);
  assert.equal(left.value.seed.value,-9223372036854775808n);assert.ok(Number.isNaN(left.value.number.value));
  assert.notEqual(left,right);assert.notEqual(left.value,right.value);assert.ok(Object.isFrozen(left.value));
});

test('数组、条目与NBT访问器在读取前拒绝，外来Optional null不冒充wire空值',()=>{
  const state=createEntityMetadataInput();let reads=0;
  /** @type {unknown[]} */const array=[];Object.defineProperty(array,'0',{get(){reads++;return {};}});array.length=1;
  const entry={key:9,type:'float'};Object.defineProperty(entry,'value',{get(){reads++;return 5;}});
  for(const value of [array,[entry],new Proxy([],{get(){reads++;return 0;}})])assert.throws(()=>state.decode({entityId:7,metadata:value}));
  assert.equal(reads,0);
  assert.throws(()=>state.decode(packet([{key:2,type:'optional_component',value:null}])));
  assert.throws(()=>state.decode(packet([{key:10,type:'particles',value:new Array(1)}])),error('invalidEntityMetadata'));
});

test('多项Compound与Component共用包级节点、文本及工作量上限',()=>{
  const state=createEntityMetadataInput(),long='x'.repeat(1100000);
  const source={type:'compound',value:{text:{type:'string',value:long}}};
  assert.throws(()=>state.decode(packet([{key:19,type:'compound_tag',value:source},{key:20,type:'compound_tag',value:source}])),
    /** @param {any} value */value=>value.code==='nbtTextLimit');
  const result=state.decode(packet([{key:2,type:'optional_component',value:{type:'string',value:'后续'}}]));
  assert.equal(requireCompleteComponentDomain(result.metadata[0].value).contents.type,'text');
});

test('六类Component名称及嵌套样式均能经实际metadata入口保留完整冻结领域图',()=>{
  /** @param {string} value */const string=value=>({type:'string',value});
  /** @param {Record<string,any>} value */const compound=value=>({type:'compound',value});
  const sources=[
    compound({text:string('文本'),extra:{type:'list',value:{type:'string',value:['后继']}},
      hoverEvent:compound({action:string('show_text'),contents:compound({text:string('说明')})})}),
    compound({translate:string('chat.type.text'),with:{type:'list',value:{type:'string',value:['玩家','消息']}}}),
    compound({keybind:string('key.forward')}),
    compound({score:compound({name:string('@s'),objective:string('score')})}),
    compound({selector:string('@e[type=minecraft:zombie]'),separator:string(',')}),
    compound({nbt:string('foo[*].bar'),entity:string('@s'),interpret:{type:'byte',value:1}})
  ];
  const state=createEntityMetadataInput(),kinds=[];
  for(const source of sources) {
    const result=state.decode(packet([{key:2,type:'optional_component',value:source}]));
    const component=requireCompleteComponentDomain(result.metadata[0].value);
    kinds.push(component.contents.type);assert.equal(state.complex.validateComponent(component),true);
    assert.ok(state.complex.usage(component).nodes>0);assert.ok(state.complex.usage(component).textBytes>0);
  }
  assert.deepEqual(kinds,['text','translatable','keybind','score','selector','nbt']);
});
