import test from 'node:test';
import assert from 'node:assert/strict';
import { ComponentNbtOpsError,createComponentNbtOps } from '../src/adapters/minecraft/componentNbtOps.js';
import { nbtDataLimits } from '../src/contracts/nbt-data.js';

/** @param {string} type @param {any} value */
function tag(type,value) {return {type,value};}
/** @param {Record<string,any>} [value] */
function compound(value={}) {return tag('compound',value);}
/** @param {string|number} type @param {any[]} value */
function list(type,value) {return tag('list',{type,value});}
/** @param {()=>unknown} operation @param {string} code */
function rejected(operation,code) {
  assert.throws(operation,error=>error instanceof ComponentNbtOpsError&&error.code===code);
}

test('NBT Ops 只对真实Tag读取字符串、数值及Map，未知Map字段保持存在',()=>{
  const input=compound({text:tag('string','文字'),value:tag('int',12),extra:tag('string','保留')});
  const ops=createComponentNbtOps(input),map=ops.readMap(ops.root);
  assert.ok(Object.isFrozen(ops));assert.ok(Object.isFrozen(map));
  assert.equal(ops.readString(ops.readField(ops.root,'text')),'文字');
  assert.equal(ops.readNumber(ops.readField(ops.root,'value')),map.value);
  assert.equal(ops.readNumber(map.value).value,12);
  assert.equal(ops.readString(map.extra),'保留');
  assert.equal(ops.readField(ops.root,'missing'),undefined);
  assert.equal(ops.readField(ops.root,'constructor'),undefined);
  assert.equal(ops.readField(ops.root,'toString'),undefined);
  rejected(()=>ops.readString(map.value),'nbtTypeMismatch');
  rejected(()=>ops.readNumber(map.text),'nbtTypeMismatch');
  rejected(()=>ops.readMap(map.value),'nbtTypeMismatch');
  rejected(()=>ops.readList(ops.root),'nbtTypeMismatch');
});

test('NBT Ops Number保持6种原类型，解释float时按f32且不改写原始树',()=>{
  const input=compound({
    byte:tag('byte',-128),short:tag('short',-32768),int:tag('int',2147483647),
    long:tag('long',9007199254740993n),float:tag('float',0.1),double:tag('double',0.1),
  });
  const ops=createComponentNbtOps(input),map=ops.readMap(ops.root);
  for(const name of ['byte','short','int','long','float','double']) {
    assert.equal(ops.readNumber(map[name]),map[name]);assert.ok(Object.isFrozen(map[name]));
    assert.equal(ops.readNumber(map[name]).type,name);
  }
  assert.equal(ops.numberToDouble(map.long),9007199254740992);
  assert.equal(ops.readNumber(map.long).value,9007199254740993n);
  assert.equal(ops.numberToDouble(map.float),Math.fround(0.1));
  assert.equal(ops.numberToDouble(map.double),0.1);
  assert.equal(ops.readNumber(map.float).value,0.1);
});

test('NBT Ops Boolean使用Java Number.byteValue，不能按JS真值判断',()=>{
  /** @type {[string,number|bigint,boolean][]} */const values=[
    ['byte',0,false],['byte',-1,true],['short',256,false],['short',257,true],
    ['int',256,false],['int',65536,false],['int',2147483647,true],['int',-2147483648,false],
    ['long',256n,false],['long',9007199254740993n,true],['long',-(1n<<63n),false],
    ['float',0.9,false],['float',-0.9,false],['float',1.9,true],['float',256.9,false],
    ['double',NaN,false],['double',Infinity,true],['double',-Infinity,false],
    ['double',-0,false],['double',255.9,true],['double',256.9,false],
  ];
  for(const [type,value,expected] of values) {
    const ops=createComponentNbtOps(tag(type,value));
    assert.equal(ops.readBoolean(ops.root),expected,`${type} ${String(value)}`);
  }
  for(const input of [tag('string','true'),compound(),list('byte',[1]),tag('byteArray',[1])]) {
    const ops=createComponentNbtOps(input);rejected(()=>ops.readBoolean(ops.root),'nbtTypeMismatch');
  }
});

test('NBT Ops Java整数转换按boxed Number截断、饱和及低位收窄',()=>{
  /** @type {[string,number|bigint,number,number,number,bigint][]} */const vectors=[
    ['byte',-128,-128,-128,-128,-128n],
    ['short',-32768,0,-32768,-32768,-32768n],
    ['int',2147483647,-1,-1,2147483647,2147483647n],
    ['long',(1n<<63n)-1n,-1,-1,-1,(1n<<63n)-1n],
    ['long',-(1n<<63n),0,0,0,-(1n<<63n)],
    ['long',(1n<<32n)+1n,1,1,1,(1n<<32n)+1n],
    ['double',-0.9,0,0,0,0n],['double',255.9,-1,255,255,255n],
    ['double',NaN,0,0,0,0n],
    ['double',Infinity,-1,-1,2147483647,(1n<<63n)-1n],
    ['double',-Infinity,0,0,-2147483648,-(1n<<63n)],
    ['double',-2147483649,0,0,-2147483648,-2147483649n],
    ['float',Math.fround(2147483647),-1,-1,2147483647,2147483648n],
  ];
  for(const [type,value,byte,short,int,long] of vectors) {
    const ops=createComponentNbtOps(tag(type,value));
    assert.equal(ops.numberToByte(ops.root),byte);assert.equal(ops.numberToShort(ops.root),short);
    assert.equal(ops.numberToInt(ops.root),int);assert.equal(ops.numberToLong(ops.root),long);
  }
});

test('NBT Ops 加载零归一，保留NaN及Infinity与转换后新产生的浮点负零',()=>{
  for(const type of ['float','double']) {
    const zero=createComponentNbtOps(tag(type,-0));
    assert.ok(Object.is(zero.readNumber(zero.root).value,-0));
    assert.ok(Object.is(zero.numberToDouble(zero.root),0));
    assert.ok(Object.is(zero.numberToFloat(zero.root),0));
    assert.ok(Object.is(zero.numberToInt(zero.root),0));
    assert.equal(zero.numberToLong(zero.root),0n);
    const nan=createComponentNbtOps(tag(type,NaN));
    assert.ok(Number.isNaN(nan.numberToFloat(nan.root)));assert.ok(Number.isNaN(nan.numberToDouble(nan.root)));
    for(const value of [Infinity,-Infinity]) {
      const ops=createComponentNbtOps(tag(type,value));
      assert.equal(ops.numberToFloat(ops.root),value);assert.equal(ops.numberToDouble(ops.root),value);
    }
  }
  const tinyFloat=createComponentNbtOps(tag('float',-Number.MIN_VALUE));
  assert.ok(Object.is(tinyFloat.numberToDouble(tinyFloat.root),0));
  assert.ok(Object.is(tinyFloat.numberToFloat(tinyFloat.root),0));
  const tinyDouble=createComponentNbtOps(tag('double',-Number.MIN_VALUE));
  assert.equal(tinyDouble.numberToDouble(tinyDouble.root),-Number.MIN_VALUE);
  assert.ok(Object.is(tinyDouble.numberToFloat(tinyDouble.root),-0));
  for(const type of ['byte','short','int']) {
    const ops=createComponentNbtOps(tag(type,-0));
    assert.ok(Object.is(ops.readNumber(ops.root).value,-0));
    assert.ok(Object.is(ops.numberToInt(ops.root),0));
    assert.ok(Object.is(ops.numberToFloat(ops.root),0));assert.ok(Object.is(ops.numberToDouble(ops.root),0));
  }
});

test('NBT Ops Long转float直接按24位尾数舍入，避免经过double的半值错误',()=>{
  const base=1n<<62n,half=1n<<38n,step=2**39;
  /** @type {[bigint,number][]} */const cases=[
    [base+half-1n,2**62],[base+half,2**62],[base+half+1n,2**62+step],
    [base+3n*half,2**62+2*step],[(1n<<63n)-1n,2**63],[-(1n<<63n),-(2**63)],
    [16777217n,16777216],[16777219n,16777220],
  ];
  for(const [value,expected] of cases) {
    const ops=createComponentNbtOps(tag('long',value));assert.equal(ops.numberToFloat(ops.root),expected);
    if(value>0n) {
      const negative=createComponentNbtOps(tag('long',-value));
      assert.equal(negative.numberToFloat(negative.root),-expected);
    }
  }
  assert.notEqual(Math.fround(Number(base+half+1n)),2**62+step);
});

test('NBT Ops List与byte/int/long数组读取为正确类型的冻结Tag流',()=>{
  for(const [type,values,elementType] of [
    ['byteArray',[-128,0,127],'byte'],['intArray',[-2147483648,2147483647],'int'],
    ['longArray',[-(1n<<63n),(1n<<63n)-1n],'long'],
  ]) {
    const ops=createComponentNbtOps(tag(/** @type {string} */(type),values)),result=ops.readList(ops.root);
    assert.ok(Object.isFrozen(result));
    assert.deepEqual(result,/** @type {any[]} */(values).map(value=>tag(/** @type {string} */(elementType),value)));
    for(const value of result)assert.equal(ops.readNumber(value),value);
  }
  const strings=createComponentNbtOps(list('string',['a','b']));
  const values=strings.readList(strings.root);
  assert.deepEqual(values.map(value=>strings.readString(value)),['a','b']);
  assert.ok(Object.isFrozen(values[0]));assert.ok(Object.isFrozen(values[1]));
  rejected(()=>strings.readNumber(values[0]),'nbtTypeMismatch');
});

test('NBT Ops 任意u8空List与空数值数组均可读取，不将其当非法元素',()=>{
  for(let type=0;type<=255;type++) {
    const ops=createComponentNbtOps(list(type,[]));
    assert.deepEqual(ops.readList(ops.root),[]);
  }
  for(const type of ['byteArray','intArray','longArray']) {
    const ops=createComponentNbtOps(tag(type,[]));assert.deepEqual(ops.readList(ops.root),[]);
  }
  const end=createComponentNbtOps(tag('end',undefined));
  assert.deepEqual(end.root,tag('end',undefined));
  rejected(()=>end.readList(end.root),'nbtTypeMismatch');rejected(()=>end.readMap(end.root),'nbtTypeMismatch');
});

test('NBT Ops 仅对List<Compound>单空名称展开一层，普通及多字段Compound不展开',()=>{
  const ops=createComponentNbtOps(list('compound',[
    {'':tag('string','包装文字')},
    {text:tag('string','普通内容')},
    {'':compound({'':tag('string','二层包装')})},
    {'':tag('string','字段一'),text:tag('string','字段二')},
    {},
  ]));
  const values=ops.readList(ops.root);
  assert.equal(values[0].type,'string');assert.equal(ops.readString(values[0]),'包装文字');
  assert.equal(values[1].type,'compound');assert.equal(ops.readString(ops.readField(values[1],'text')),'普通内容');
  assert.equal(values[2].type,'compound');assert.deepEqual(Object.keys(ops.readMap(values[2])),['']);
  assert.equal(ops.readString(ops.readField(values[2],'')),'二层包装');
  assert.deepEqual(Object.keys(ops.readMap(values[3])),['','text']);
  assert.deepEqual(ops.readMap(values[4]),{});
  const root=createComponentNbtOps(compound({'':tag('string','根字段')}));
  assert.equal(root.root.type,'compound');assert.equal(root.readString(root.readField(root.root,'')),'根字段');
  rejected(()=>root.readString(root.root),'nbtTypeMismatch');
});

test('NBT Ops 嵌套List中的Compound子Tag属于同一实例，包装载荷保持冻结',()=>{
  const ops=createComponentNbtOps(list('list',[
    {type:'compound',value:[{text:tag('string','内层')}]},
    {type:'long',value:[9007199254740993n]},
  ]));
  const outer=ops.readList(ops.root),inner=ops.readList(outer[0]),longs=ops.readList(outer[1]);
  assert.equal(ops.readString(ops.readField(inner[0],'text')),'内层');
  assert.equal(ops.numberToLong(longs[0]),9007199254740993n);
  assert.ok(Object.isFrozen(outer[0].value));assert.ok(Object.isFrozen(outer[0].value.value));
});

test('NBT Ops 源树与其他实例隔离，拒绝外来Tag、Proxy和访问器且不触发读取',()=>{
  let calls=0;const trap=()=>{calls++;throw new Error('不得读取');};
  const input=compound({text:tag('string','原值')}),ops=createComponentNbtOps(input);
  input.value.text.value='变化';delete input.value.text;
  assert.equal(ops.readString(ops.readField(ops.root,'text')),'原值');
  const other=createComponentNbtOps(tag('string','原值'));
  const proxy=new Proxy(ops.root,{get:trap,ownKeys:trap,getPrototypeOf:trap});
  const revoked=Proxy.revocable(ops.root,{});revoked.revoke();
  const getter=Object.defineProperty({},'type',{get:trap});
  for(const foreign of [input,other.root,proxy,revoked.proxy,getter,tag('string','原值'),undefined,'原值']) {
    rejected(()=>ops.readString(foreign),'foreignNbtTag');
  }
  rejected(()=>ops.readField(ops.root,/** @type {any} */({toString:trap})),'invalidNbtField');
  assert.equal(calls,0);assert.equal(Object.isFrozen(input),false);
});

test('NBT Ops Map只取自有字段，保留特殊名称及文本原值',()=>{
  const payload=Object.create(null);
  for(const key of ['__proto__','constructor','toString','']) {
    Object.defineProperty(payload,key,{value:tag('string',key+'\0\ud800'),enumerable:false});
  }
  const ops=createComponentNbtOps(compound(payload));
  for(const key of ['__proto__','constructor','toString','']) {
    assert.equal(ops.readString(ops.readField(ops.root,key)),key+'\0\ud800');
  }
  assert.equal(ops.readField(ops.root,'valueOf'),undefined);
  assert.equal(Object.getPrototypeOf({}),Object.prototype);
});

test('NBT Ops 生成List视图在分配前累计节点及UTF8，缓存不重复收费',()=>{
  const input=list('int',[1,-1]);
  const ops=createComponentNbtOps(input,{maxNodes:14,maxTextBytes:53});
  assert.deepEqual(ops.usage(),{nodes:7,textBytes:27});
  const view=ops.readList(ops.root);
  assert.deepEqual(ops.usage(),{nodes:14,textBytes:53});
  assert.equal(ops.readList(ops.root),view);assert.deepEqual(ops.usage(),{nodes:14,textBytes:53});
  assert.ok(Object.isFrozen(ops.usage()));
  const nodes=createComponentNbtOps(input,{maxNodes:13});
  rejected(()=>nodes.readList(nodes.root),'nbtNodeLimit');
  assert.deepEqual(nodes.usage(),{nodes:7,textBytes:27});
  const text=createComponentNbtOps(input,{maxTextBytes:52});
  rejected(()=>text.readList(text.root),'nbtTextLimit');
  assert.deepEqual(text.usage(),{nodes:7,textBytes:27});
});

test('NBT Ops 单空名称解包复用既有Tag，仍累计新视图索引与引用节点',()=>{
  const ops=createComponentNbtOps(list('compound',[{'':tag('string','值')}]));
  const initial=ops.usage(),view=ops.readList(ops.root);
  assert.deepEqual(ops.usage(),{nodes:initial.nodes+2,textBytes:initial.textBytes+1});
  assert.equal(ops.readString(view[0]),'值');
  assert.equal(ops.readList(ops.root),view);
  assert.deepEqual(ops.usage(),{nodes:initial.nodes+2,textBytes:initial.textBytes+1});
});

test('NBT Ops 硬预算拒绝大数组流且不改变已经隔离的完整源树',()=>{
  const ops=createComponentNbtOps(tag('byteArray',Array(90000).fill(0))),before=ops.usage();
  rejected(()=>ops.readList(ops.root),'nbtNodeLimit');
  assert.equal(ops.root.value.length,90000);assert.equal(ops.root.value[89999],0);
  assert.deepEqual(ops.usage(),before);
  rejected(()=>createComponentNbtOps(tag('string','x'),{maxNodes:nbtDataLimits.maxNodes+1}),'invalidNbtLimits');
  rejected(()=>createComponentNbtOps(tag('string','x'),{maxTextBytes:nbtDataLimits.maxTextBytes+1}),'invalidNbtLimits');
  rejected(()=>createComponentNbtOps(tag('string','x'),{maxNodes:0}),'nbtNodeLimit');
});

test('NBT Ops 完整NBT结构验证先于字段读取，不把普通JSON及错误Tag当可选字段',()=>{
  let calls=0;const trap=()=>{calls++;throw new Error('不得读取');};
  const proxy=new Proxy({maxNodes:10},{get:trap,ownKeys:trap,getPrototypeOf:trap});
  const getter=Object.defineProperty({},'maxTextBytes',{get:trap});
  for(const options of [proxy,getter,{extra:1},{maxNodes:undefined},null]) {
    rejected(()=>createComponentNbtOps(tag('string','x'),/** @type {any} */(options)),'invalidNbtLimits');
  }
  for(const source of [
    {text:'x'},compound({text:'x'}),compound({text:tag('string',undefined)}),
    list('int',[,1]),tag('byte',128),tag('long',1),tag('string',new String('x')),
  ])assert.throws(()=>createComponentNbtOps(source),ComponentNbtOpsError);
  assert.equal(calls,0);
});

test('NBT Ops 512层NBT容器使用显式栈处理，513层完整拒绝',()=>{
  /** @type {any} */let input=tag('int',1);
  for(let depth=0;depth<512;depth++)input=compound({x:input});
  const ops=createComponentNbtOps(input);
  let current=ops.root;
  while(current.type==='compound')current=/** @type {any} */(ops.readField(current,'x'));
  assert.equal(ops.numberToInt(current),1);
  rejected(()=>createComponentNbtOps(compound({x:input})),'nbtDepthLimit');
});

test('NBT Ops 预算拒绝不计费，随后较小视图可成功读取并缓存',()=>{
  const input=compound({large:list('int',[1,2,3,4]),small:list('int',[7])});
  for(const [options,code] of [
    [{maxNodes:22},'nbtNodeLimit'],[{maxTextBytes:95},'nbtTextLimit'],
  ]) {
    const ops=createComponentNbtOps(input,/** @type {any} */(options));
    assert.deepEqual(ops.usage(),{nodes:18,textBytes:82});
    const large=ops.readField(ops.root,'large'),small=ops.readField(ops.root,'small');
    rejected(()=>ops.readList(large),/** @type {string} */(code));
    assert.deepEqual(ops.usage(),{nodes:18,textBytes:82});
    const view=ops.readList(small);
    assert.equal(ops.numberToInt(view[0]),7);
    assert.deepEqual(ops.usage(),{nodes:22,textBytes:95});
    assert.equal(ops.readList(small),view);
    rejected(()=>ops.readList(large),/** @type {string} */(code));
    assert.deepEqual(ops.usage(),{nodes:22,textBytes:95});
  }
});

test('NBT Ops 生成视图Tag不能跨实例直接读取，显式重新隔离后属于新实例',()=>{
  const source=list('string',['值']),first=createComponentNbtOps(source),second=createComponentNbtOps(source);
  const a=first.readList(first.root)[0],b=second.readList(second.root)[0];
  assert.equal(first.readString(a),'值');assert.equal(second.readString(b),'值');
  rejected(()=>second.readString(a),'foreignNbtTag');
  rejected(()=>first.readString(b),'foreignNbtTag');
  const isolated=createComponentNbtOps(a);
  assert.equal(isolated.readString(isolated.root),'值');assert.notEqual(isolated.root,a);
  rejected(()=>first.readString(isolated.root),'foreignNbtTag');
  rejected(()=>isolated.readString(a),'foreignNbtTag');
});
