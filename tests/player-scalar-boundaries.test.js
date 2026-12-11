import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerVitals } from '../src/world/playerVitals.js';
import { createPlayerAbilities } from '../src/world/playerAbilities.js';
import { PlayerStateError } from '../src/contracts/player-state.js';

/** @type {{name:string,create:()=>any,apply:(owner:any,input:unknown)=>unknown,input:Record<string,any>}[]} */
const entries=[
  {name:'health',create:createPlayerVitals,apply:(owner,input)=>owner.applyHealth(input),input:{sequence:1,health:10,food:20,saturation:5,maxHealth:20}},
  {name:'metadata health',create:createPlayerVitals,apply:(owner,input)=>owner.applyMetadataHealth(input),input:{sequence:1,health:10}},
  {name:'abilities',create:createPlayerAbilities,apply:(owner,input)=>owner.applyAbilities(input),input:{sequence:1,flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)}},
  {name:'gamemode',create:createPlayerAbilities,apply:(owner,input)=>owner.applyGamemode(input),input:{sequence:1,gamemode:1}}
];
/** @param {()=>unknown} run @param {string} code */
function reject(run,code) {assert.throws(run,error=>error instanceof PlayerStateError&&error.code===code);}

test('所有标量入口拒绝Proxy、访问器、继承与额外字段，失败后可使用同一线序',t=>{
  for(const entry of entries) {
    const owner=entry.create();t.after(()=>{owner.dispose();});const before=owner.snapshot();let reads=0;
    const get=()=>{reads++;throw new Error('隐藏读取不应执行');};
    const proxy=new Proxy({...entry.input},{get,ownKeys:get,getPrototypeOf:get,getOwnPropertyDescriptor:get});
    const revoked=Proxy.revocable({...entry.input},{});revoked.revoke();
    const accessor={...entry.input};Object.defineProperty(accessor,'sequence',{get,enumerable:true});
    const hidden=Object.defineProperty({...entry.input},'extra',{value:1});
    const symbolic=Object.assign({...entry.input},{[Symbol('extra')]:1});
    const inherited=Object.assign(Object.create({extra:1}),entry.input),missing={...entry.input};delete missing.sequence;
    for(const input of [null,[],proxy,revoked.proxy,accessor,hidden,symbolic,inherited,missing]) {
      reject(()=>entry.apply(owner,input),'invalidPlayerState');assert.equal(reads,0);assert.deepEqual(owner.snapshot(),before);
    }
    const normal=Object.assign(Object.create(null),entry.input);entry.apply(owner,normal);assert.equal(owner.snapshot().lastSequence,1);
  }
});

test('标量线序要求严格递增安全整数，异常输入不消耗线序',t=>{
  for(const entry of entries) {
    const owner=entry.create();t.after(()=>{owner.dispose();});const before=owner.snapshot();
    for(const sequence of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1',1n,null,undefined]) {
      reject(()=>entry.apply(owner,{...entry.input,sequence}),'stalePlayerSequence');assert.deepEqual(owner.snapshot(),before);
    }
    entry.apply(owner,{...entry.input,sequence:Number.MAX_SAFE_INTEGER});
    reject(()=>entry.apply(owner,{...entry.input,sequence:1}),'stalePlayerSequence');assert.equal(owner.snapshot().lastSequence,Number.MAX_SAFE_INTEGER);
  }
});

test('f32结构资格拒绝未归一Number，不把错误输入静默舍入为服务器值',t=>{
  const cases=[
    {entry:entries[0],keys:['health','saturation']},
    {entry:entries[1],keys:['health']},
    {entry:entries[2],keys:['flyingSpeed','walkingSpeed']}
  ];
  for(const {entry,keys} of cases) {
    const owner=entry.create();t.after(()=>{owner.dispose();});const before=owner.snapshot();
    for(const key of keys)for(const value of [0.1,1e40,Number.MIN_VALUE,'1',1n,null,undefined]) {
      reject(()=>entry.apply(owner,{...entry.input,[key]:value}),'invalidPlayerFloat');assert.deepEqual(owner.snapshot(),before);
    }
    entry.apply(owner,entry.input);assert.equal(owner.snapshot().lastSequence,1);
  }
});

test('food、flags与已解释模式各按字段宽度核验，整数零归一为Java零',t=>{
  const rows=[
    {entry:entries[0],key:'food',values:[-2147483649,2147483648,0.5,NaN,Infinity,'1',1n,null]},
    {entry:entries[2],key:'flags',values:[-129,128,255,0.5,NaN,Infinity,'1',1n,null]},
    {entry:entries[3],key:'gamemode',values:[-1,4,128,0.5,NaN,Infinity,'1',1n,null]}
  ];
  for(const {entry,key,values} of rows) {
    const owner=entry.create();t.after(()=>{owner.dispose();});const before=owner.snapshot();
    for(const value of values) {
      reject(()=>entry.apply(owner,{...entry.input,[key]:value}),'invalidPlayerInteger');assert.deepEqual(owner.snapshot(),before);
    }
    const result=/** @type {any} */(entry.apply(owner,{...entry.input,[key]:-0}));
    assert.ok(Object.is(key==='food'?result.client.food:key==='flags'?result.lastAbilitiesInput.flags:result.gamemode,0));
  }
});

test('最大健康值只接受已sanitize属性范围，构造和重生失败保持原所有者',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});const before=state.snapshot();
  for(const maximum of [0,0.999,1024.001,NaN,Infinity,-Infinity,'20',20n,null,undefined]) {
    const value=/** @type {any} */(maximum);
    reject(()=>state.applyHealth({...entries[0].input,maxHealth:value}),'invalidMaxHealth');
    reject(()=>state.respawn(value),'invalidMaxHealth');
    if(maximum!==undefined)reject(()=>createPlayerVitals(value),'invalidMaxHealth');
    assert.deepEqual(state.snapshot(),before);
  }
  for(const maximum of [1,1024,20.123456789]) {
    const next=state.respawn(maximum);t.after(()=>{next.dispose();});assert.equal(next.snapshot().client.health,Math.fround(maximum));
  }
  state.applyHealth(entries[0].input);assert.equal(state.snapshot().lastSequence,1);
});

test('关闭后的入口先拒绝，恶意输入不会执行隐藏读取',()=>{
  for(const entry of entries) {
    const owner=entry.create();owner.dispose();let reads=0;
    const input=new Proxy(entry.input,{get(){reads++;throw new Error('不得读取');},ownKeys(){reads++;throw new Error('不得读取');}});
    assert.throws(()=>entry.apply(owner,input),error=>error instanceof PlayerStateError&&error.code.startsWith('disposedPlayer'));
    assert.equal(reads,0);
  }
});
