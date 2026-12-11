import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerAttributes, playerAttributeLimits, PlayerAttributesError } from '../src/world/playerAttributes.js';

/** @typedef {ReturnType<typeof createPlayerAttributes>} Attributes */
/** @param {unknown} key @param {unknown} value @param {unknown} [modifiers] @returns {Record<string,any>} */
function property(key,value,modifiers=[]) {return {key,value,modifiers};}
/** @param {string} uuid @param {number} [amount] @param {number} [operation] */
function modifier(uuid,amount=0,operation=0) {return {uuid,amount,operation};}
/** @param {Attributes} port @param {number} sequence @param {unknown} properties */
function update(port,sequence,properties) {return port.apply({sequence,properties});}
/** @param {()=>unknown} run @param {string} code */
function rejected(run,code) {assert.throws(run,error=>error instanceof PlayerAttributesError&&error.code===code);}
/** @param {unknown} value */
function frozen(value) {
  if(value===null||typeof value!=='object')return;
  assert.ok(Object.isFrozen(value));
  for(const child of Object.values(value))frozen(child);
}

test('默认快照包含28项玩家supplier，读取不建立实例或服务器来源',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  const expected=Array.from({length:31},(_,id)=>id).filter(id=>![11,12,26].includes(id));
  assert.deepEqual(port.snapshot().attributes.map(item=>item.id),expected);
  assert.equal(port.read(2).base,1);assert.equal(port.read(18).value,20);
  for(const id of expected) {
    const value=port.read(id);assert.equal(value.instantiated,false);
    assert.deepEqual(value.source,{kind:'default',sequence:null,receivedBase:null});
    assert.deepEqual(value.modifiers,[]);
  }
  assert.equal(port.snapshot().lastSequence,0);
  assert.ok(port.snapshot().attributes.every(item=>!item.instantiated));frozen(port.snapshot());
});

test('modifier资源名称规范化默认namespace，空path与普通数据键均可用',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  update(port,1,[property(0,0,[modifier(''),modifier(':stone'),modifier('custom:path/a.b-c_d'),modifier('__proto__'),modifier('constructor')])]);
  assert.deepEqual(port.read(0).modifiers.map(item=>item.id),['minecraft:','minecraft:stone','custom:path/a.b-c_d','minecraft:__proto__','minecraft:constructor']);
  for(const uuid of ['Minecraft:stone','minecraft:Stone','a:b:c','a b','界','💧','a'.repeat(32768)]) {
    const before=port.snapshot();
    rejected(()=>update(port,2,[property(0,0,[modifier(uuid)])]),'invalidModifierId');
    assert.deepEqual(port.snapshot(),before);
  }
  update(port,2,[property(0,0,[modifier('stone')])]);assert.equal(port.read(0).modifiers[0].id,'minecraft:stone');
});

test('同一property内规范化重复ID跨operation也拒绝，失败不消耗线序',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  update(port,1,[property(0,4)]);
  for(const [first,second] of [['stone','minecraft:stone'],[':stone','stone'],['','minecraft:'],['',':']]) {
    const before=port.snapshot();
    rejected(()=>update(port,2,[property(0,9,[modifier(first,1,0),modifier(second,2,2)])]),'duplicateAttributeModifier');
    assert.deepEqual(port.snapshot(),before);
  }
  update(port,2,[property(0,5,[modifier('same')]),property(18,25,[modifier('same')])]);
  assert.equal(port.read(0).source.sequence,2);assert.equal(port.read(18).source.sequence,2);
});

test('重复property按线序替换该key，后条清除前条modifiers，未出现key保留',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  update(port,1,[property(18,24,[modifier('retained',1)])]);const retained=port.read(18);
  update(port,2,[property(0,1,[modifier('first',4)]),property('generic.armor',2,[modifier('second',3)])]);
  assert.equal(port.read(0).base,2);assert.equal(port.read(0).value,5);
  assert.deepEqual(port.read(0).modifiers,[{id:'minecraft:second',amount:3,operation:0}]);
  assert.deepEqual(port.read(18),retained);assert.equal(port.read(0).source.receivedBase,2);
});

test('未知注册key拒绝，11/12/26仅作已知非玩家输入校验且不实例化',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  const before=port.snapshot();
  for(const key of [-1,31,2147483647,1.5,NaN,Infinity,null,undefined,true,0n,'31','generic.unknown','minecraft:generic.armor']) {
    rejected(()=>port.read(key),'unknownAttribute');
    rejected(()=>update(port,1,[property(key,0)]),'unknownAttribute');assert.deepEqual(port.snapshot(),before);
  }
  for(const id of [11,12,26])rejected(()=>port.read(id),'notPlayerAttribute');
  update(port,1,[11,12,26].map(id=>property(id,0,[modifier('same',1,0),modifier('minecraft:same',2,1)])));
  assert.equal(port.snapshot().lastSequence,1);assert.ok(port.snapshot().attributes.every(item=>!item.instantiated));
  rejected(()=>update(port,2,[property(11,0,[modifier('Bad')])]),'invalidModifierId');
  assert.equal(port.snapshot().lastSequence,1);
});

test('玩家supplier中的非syncable项仍应用合法服务器更新',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  update(port,1,[property(2,5),property(3,0.25),property(15,0.5)]);
  for(const [id,base] of [[2,5],[3,0.25],[15,0.5]]) {
    const value=port.read(id);assert.equal(value.base,base);assert.equal(value.value,base);
    assert.equal(value.instantiated,true);assert.equal(value.source.kind,'server');
  }
});

test('setter保留已有零的位模式，最近raw base与实际base来源分别保存',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  update(port,1,[property(0,-0)]);const first=port.read(0);
  assert.ok(Object.is(first.base,0));assert.ok(Object.is(first.value,0));assert.ok(Object.is(first.source.receivedBase,-0));
  update(port,2,[property(0,1)]);update(port,3,[property(0,-0)]);update(port,4,[property(0,0)]);
  const current=port.read(0);assert.ok(Object.is(current.base,-0));assert.ok(Object.is(current.value,-0));
  assert.ok(Object.is(current.source.receivedBase,0));assert.equal(current.source.sequence,4);
  const baseOnly=port.respawn(false),all=port.respawn(true);t.after(()=>{baseOnly.dispose();all.dispose();});
  assert.ok(Object.is(baseOnly.read(0).base,0));assert.ok(Object.is(all.read(0).base,-0));
  for(const next of [baseOnly,all])assert.deepEqual(next.read(0).source,{kind:'previousEntity',sequence:4,receivedBase:0});
});

test('NaN raw base重复输入均保留真实来源，原始非有限值不会被输入校验抹掉',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  for(const sequence of [1,2]) {
    update(port,sequence,[property(0,NaN)]);const value=port.read(0);
    assert.ok(Number.isNaN(value.base));assert.ok(Number.isNaN(value.source.receivedBase));
    assert.equal(value.value,0);assert.equal(value.source.sequence,sequence);
  }
  update(port,3,[property(0,Infinity,[modifier('infinite',-Infinity)])]);
  assert.equal(port.read(0).base,Infinity);assert.equal(port.read(0).modifiers[0].amount,-Infinity);
  update(port,4,[property(0,-Infinity,[modifier('nan',NaN)])]);assert.ok(Number.isNaN(port.read(0).modifiers[0].amount));
});

test('合法前条后的坏后继不发布部分状态，同一线序修正后可提交',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  update(port,1,[property(0,4,[modifier('before',1)])]);const before=port.snapshot();
  rejected(()=>update(port,2,[property(0,9,[modifier('candidate',1)]),property(18,30,[modifier('Bad')])]),'invalidModifierId');
  assert.deepEqual(port.snapshot(),before);assert.equal(port.read(18).instantiated,false);
  update(port,2,[property(0,9),property(18,30)]);assert.equal(port.read(0).base,9);assert.equal(port.read(18).base,30);
});

test('线序严格递增，空批次记录线序，失败请求保留最新成功线序',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  update(port,1,[]);const before=port.snapshot();assert.equal(before.lastSequence,1);
  for(const sequence of [0,1,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,undefined,null,'2',2n]) {
    rejected(()=>port.apply({sequence,properties:[property(0,2)]}),'staleAttributeSequence');
    assert.deepEqual(port.snapshot(),before);
  }
  rejected(()=>update(port,2,[property(31,0)]),'unknownAttribute');update(port,2,[property(0,2)]);
  update(port,100,[]);rejected(()=>update(port,99,[]),'staleAttributeSequence');assert.equal(port.read(0).source.sequence,2);
});

test('字段、值类型、对象原型与连续数组按结构契约拒绝，null原型普通对象可用',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  /** @type {{change:(input:any)=>unknown,code:string}[]} */
  const cases=[
    {change:input=>{input.extra=true;},code:'invalidAttributes'},
    {change:input=>{input.properties=new Array(1);},code:'invalidAttributes'},
    {change:input=>{input.properties.push(null);},code:'invalidAttributes'},
    {change:input=>{input.properties[0].extra=0;},code:'invalidAttributes'},
    {change:input=>{Object.setPrototypeOf(input.properties[0],{custom:true});},code:'invalidAttributes'},
    {change:input=>{input.properties[0].modifiers=new Array(1);},code:'invalidAttributes'},
    {change:input=>{input.properties[0].modifiers=null;},code:'invalidAttributes'},
    {change:input=>{input.properties[0].modifiers[0]=[];},code:'invalidAttributes'},
    {change:input=>{input.properties[0].modifiers[0].extra=0;},code:'invalidAttributes'},
    {change:input=>{input.properties[0].value='2';},code:'invalidAttributeValue'},
    {change:input=>{input.properties[0].modifiers[0].amount='1';},code:'invalidAttributeModifier'},
    {change:input=>{input.properties[0].modifiers[0].operation=3;},code:'invalidAttributeModifier'},
    {change:input=>{input.properties[0].modifiers[0].operation=-1;},code:'invalidAttributeModifier'},
    {change:input=>{input.properties[0].modifiers[0].operation=0n;},code:'invalidAttributeModifier'},
    {change:input=>{input.properties[0].modifiers[0].uuid=null;},code:'invalidModifierId'}
  ];
  const before=port.snapshot();
  for(const entry of cases) {
    const input={sequence:1,properties:[property(0,2,[modifier('valid')])]};entry.change(input);
    rejected(()=>port.apply(input),entry.code);assert.deepEqual(port.snapshot(),before);
  }
  const value=Object.assign(Object.create(null),modifier('valid'));
  const row=Object.assign(Object.create(null),property(0,2,[value]));
  port.apply(Object.assign(Object.create(null),{sequence:1,properties:[row]}));assert.equal(port.read(0).base,2);
});

test('Proxy与存取器在执行隐藏读取前拒绝，失败后普通输入仍可用',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});let reads=0;
  /** @type {ProxyHandler<any>} */
  const traps={get(){reads++;throw new Error('隐藏get不得执行。');},ownKeys(){reads++;throw new Error('隐藏ownKeys不得执行。');},
    getOwnPropertyDescriptor(){reads++;throw new Error('隐藏descriptor不得执行。');},getPrototypeOf(){reads++;throw new Error('隐藏prototype不得执行。');}};
  const before=port.snapshot();
  /** @type {((input:any)=>any)[]} */
  const changes=[
    input=>new Proxy(input,traps),
    input=>{input.properties=new Proxy(input.properties,traps);return input;},
    input=>{input.properties[0]=new Proxy(input.properties[0],traps);return input;},
    input=>{input.properties[0].modifiers=new Proxy(input.properties[0].modifiers,traps);return input;},
    input=>{input.properties[0].modifiers[0]=new Proxy(input.properties[0].modifiers[0],traps);return input;},
    input=>{Object.defineProperty(input,'sequence',{get(){reads++;return 1;},enumerable:true});return input;},
    input=>{Object.defineProperty(input.properties,'0',{get(){reads++;return property(0,2);},enumerable:true});return input;},
    input=>{Object.defineProperty(input.properties[0],'value',{get(){reads++;return 2;},enumerable:true});return input;},
    input=>{Object.defineProperty(input.properties[0].modifiers,'0',{get(){reads++;return modifier('valid');},enumerable:true});return input;},
    input=>{Object.defineProperty(input.properties[0].modifiers[0],'operation',{get(){reads++;return 0;},enumerable:true});return input;}
  ];
  for(const change of changes) {
    const input=change({sequence:1,properties:[property(0,2,[modifier('valid')])]});
    rejected(()=>port.apply(input),'invalidAttributes');assert.equal(reads,0);assert.deepEqual(port.snapshot(),before);
  }
  update(port,1,[property(0,2)]);assert.equal(port.read(0).base,2);
});

test('输入复制及冻结快照隔离调用方改写，后续更新不改变既有快照',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  const input={sequence:1,properties:[property(0,2,[modifier('initial',1)])]};
  const before=structuredClone(input),snapshot=port.apply(input);assert.deepEqual(input,before);frozen(snapshot);
  input.properties[0].value=20;input.properties[0].modifiers[0].amount=10;input.properties[0].modifiers[0].uuid='changed';
  assert.equal(port.read(0).base,2);assert.equal(port.read(0).modifiers[0].amount,1);
  assert.throws(()=>{/** @type {any} */(snapshot.attributes[0]).base=9;},TypeError);
  assert.throws(()=>{/** @type {any} */(snapshot.attributes[0].modifiers[0]).amount=9;},TypeError);
  assert.throws(()=>{/** @type {any} */(snapshot.attributes).push(snapshot.attributes[0]);},TypeError);
  update(port,2,[property(0,4)]);assert.equal(snapshot.attributes[0].base,2);assert.equal(snapshot.attributes[0].source.sequence,1);
});

test('重生仅复制已实例化项，读取默认值不扩大复制范围或创建继承来源',t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  for(const value of port.snapshot().attributes)port.read(value.key);
  const empty=port.respawn(true);t.after(()=>{empty.dispose();});assert.ok(empty.snapshot().attributes.every(item=>!item.instantiated&&item.source.kind==='default'));
  update(port,1,[property(0,4,[modifier('kept',1)]),property(18,25),property(11,10)]);port.read(21);
  for(const keep of [false,true]) {
    const next=port.respawn(keep);t.after(()=>{next.dispose();});
    assert.deepEqual(next.snapshot().attributes.filter(item=>item.instantiated).map(item=>item.id),[0,18]);
    assert.equal(next.read(21).source.kind,'default');assert.equal(next.read(0).source.kind,'previousEntity');
    assert.equal(next.read(0).source.sequence,1);assert.equal(next.read(0).source.receivedBase,4);
    assert.equal(next.read(0).modifiers.length,keep?1:0);assert.equal(next.read(0).value,keep?5:4);frozen(next.snapshot());
  }
  for(const keep of [undefined,null,0,'all',{},[]])rejected(()=>port.respawn(/** @type {any} */(keep)),'invalidRespawnAttributes');
});

test('新旧实体属性与其他Bot实例相互隔离，任一侧更新和关闭不改变另一侧',t=>{
  const port=createPlayerAttributes(),other=createPlayerAttributes();t.after(()=>{port.dispose();other.dispose();});
  update(port,1,[property(0,1,[modifier('original')])]);const next=port.respawn(true);t.after(()=>{next.dispose();});
  update(port,2,[property(0,2,[modifier('old')])]);assert.equal(next.read(0).base,1);assert.equal(next.read(0).modifiers[0].id,'minecraft:original');
  update(next,2,[property(18,30)]);assert.equal(port.read(18).instantiated,false);
  assert.equal(other.read(0).base,0);assert.equal(other.snapshot().lastSequence,0);
  const retained=port.snapshot();port.dispose();assert.equal(next.read(18).base,30);assert.equal(retained.attributes[0].base,2);
});

test('dispose幂等且撤销所有新调用，既有冻结结果保持可读',()=>{
  const port=createPlayerAttributes();update(port,1,[property(0,2)]);const before=port.snapshot();
  assert.equal(port.dispose(),true);assert.equal(port.dispose(),false);
  for(const call of [()=>port.read(0),()=>port.snapshot(),()=>update(port,2,[]),()=>port.respawn(false),()=>port.respawn(true)])rejected(call,'disposedAttributes');
  assert.equal(before.attributes[0].base,2);frozen(before);
});

test('各单批合法仍受跨属性累计节点预算约束，拒绝超限状态后可复用线序',{timeout:10000},t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  const rows=Array.from({length:32767},(_,index)=>modifier('n'+String(index).padStart(5,'0')));
  assert.ok(1+4+rows.length*4<playerAttributeLimits.maxNodes);
  assert.equal(1+8+rows.length*8,playerAttributeLimits.maxNodes+1);
  update(port,1,[property(0,0,rows)]);const before=port.snapshot();
  rejected(()=>update(port,2,[property(1,0,rows)]),'attributeBudget');assert.deepEqual(port.snapshot(),before);
  const independent=createPlayerAttributes();t.after(()=>{independent.dispose();});update(independent,1,[property(1,0,rows)]);
  update(port,2,[property(0,0),property(1,0,rows)]);assert.equal(port.read(0).modifiers.length,0);assert.equal(port.read(1).modifiers.length,32767);
});

test('规范化namespace计入累计文本预算，raw总量未越界仍拒绝超限持有',{timeout:10000},t=>{
  const port=createPlayerAttributes();t.after(()=>{port.dispose();});
  const rows=Array.from({length:1039},(_,index)=>modifier('a'.repeat(996)+index.toString(36).padStart(4,'0')));
  const raw=rows.reduce((total,item)=>total+item.uuid.length,0),canonical=raw+rows.length*10;
  assert.ok(raw*2<=playerAttributeLimits.maxTextUnits);assert.ok(canonical<playerAttributeLimits.maxTextUnits);assert.ok(canonical*2>playerAttributeLimits.maxTextUnits);
  update(port,1,[property(0,0,rows)]);const before=port.snapshot();
  rejected(()=>update(port,2,[property(1,0,rows)]),'attributeBudget');assert.deepEqual(port.snapshot(),before);
  const independent=createPlayerAttributes();t.after(()=>{independent.dispose();});update(independent,1,[property(1,0,rows)]);
  update(port,2,[property(0,0),property(1,0,rows)]);assert.equal(port.snapshot().lastSequence,2);assert.equal(port.read(1).modifiers.length,1039);
});
