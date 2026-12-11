import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerIdentity } from '../src/world/playerIdentity.js';
import { PlayerStateError } from '../src/contracts/player-state.js';
import { playerLogin, playerRespawn } from './helpers/playerIdentity.js';

/** @param {()=>unknown} run @param {string} code */
function reject(run,code) {assert.throws(run,error=>error instanceof PlayerStateError&&error.code===code);}
/** @param {any} input @param {string[]} path @param {unknown} replacement */
function replace(input,path,replacement) {if(!path.length)return replacement;let owner=input;for(const key of path.slice(0,-1))owner=owner[key];owner[path[path.length-1]]=replacement;return input;}

test('身份所有嵌套记录拒绝隐藏读取、Proxy、继承和额外字段，普通null原型可用',()=>{
  const paths=[[],['scope'],['spawnInfo'],['resolvedDimension'],['spawnInfo','deathLocation'],['spawnInfo','deathLocation','position']];
  for(const path of paths)for(const form of ['proxy','revoked','accessor','prototype','hidden','symbol','nullPrototype']) {
    const input=playerLogin();/** @type {any} */(input.spawnInfo).deathLocation={dimensionRef:'the_end',position:{x:1,y:2,z:3}};
    let original=/** @type {any} */(input);for(const key of path)original=original[key];let reads=0;
    const get=()=>{reads++;throw new Error('隐藏读取不得执行');};
    let replacement;
    if(form==='proxy')replacement=new Proxy(original,{get,ownKeys:get,getPrototypeOf:get,getOwnPropertyDescriptor:get});
    else if(form==='revoked'){const proxy=Proxy.revocable(original,{});proxy.revoke();replacement=proxy.proxy;}
    else if(form==='accessor'){replacement={...original};Object.defineProperty(replacement,Object.keys(original)[0],{get,enumerable:true});}
    else if(form==='prototype')replacement=Object.assign(Object.create({extra:1}),original);
    else if(form==='hidden')replacement=Object.defineProperty({...original},'extra',{value:1});
    else if(form==='symbol')replacement=Object.assign({...original},{[Symbol('extra')]:1});
    else replacement=Object.assign(Object.create(null),original);
    const request=replace(input,path,replacement);
    if(form==='nullPrototype'){const state=createPlayerIdentity(request);state.dispose();}
    else reject(()=>createPlayerIdentity(request),'invalidPlayerState');
    assert.equal(reads,0);
  }
});

test('实体scope分别校验安全代次，禁止执行代次混入身份且边界失败不污染原实例',t=>{
  const input=playerLogin(),state=createPlayerIdentity(input);t.after(()=>{state.dispose();});const before=state.snapshot();
  for(const key of ['epoch','configurationEpoch','dimensionEpoch','entityRevision'])for(const value of [-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1',1n,null]) {
    const invalid=playerLogin();/** @type {any} */(invalid.scope)[key]=value;reject(()=>createPlayerIdentity(invalid),'invalidPlayerScope');
  }
  for(const key of ['epoch','configurationEpoch','entityRevision']) {
    const invalid=playerLogin();/** @type {any} */(invalid.scope)[key]=0;reject(()=>createPlayerIdentity(invalid),'invalidPlayerScope');
  }
  for(const sessionRef of ['',1,null,undefined,{}]) {
    const invalid=playerLogin();/** @type {any} */(invalid.scope).sessionRef=sessionRef;reject(()=>createPlayerIdentity(invalid),'invalidPlayerScope');
  }
  const extra=playerLogin();/** @type {any} */(extra.scope).executionGeneration=2;reject(()=>createPlayerIdentity(extra),'invalidPlayerState');
  for(const sequence of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1',1n,null])reject(()=>createPlayerIdentity(playerLogin({sequence})),'stalePlayerSequence');
  for(const scopeChange of [{dimensionEpoch:3},{entityRevision:3},{configurationEpoch:2},{epoch:2},{sessionRef:'bot-b'}]) {
    const invalid=playerRespawn(input);Object.assign(invalid.scope,scopeChange);reject(()=>state.respawn(invalid),'stalePlayerRespawn');assert.equal(state.snapshot(),before);
  }
  const max=playerLogin();max.scope.dimensionEpoch=Number.MAX_SAFE_INTEGER;max.scope.entityRevision=Number.MAX_SAFE_INTEGER;
  const terminal=createPlayerIdentity(max);t.after(()=>{terminal.dispose();});
  reject(()=>terminal.respawn(playerRespawn(max)),'invalidPlayerScope');assert.equal(terminal.snapshot().scope.entityRevision,Number.MAX_SAFE_INTEGER);
  const next=state.respawn(playerRespawn(input));t.after(()=>{next.dispose();});assert.equal(next.snapshot().scope.entityRevision,2);
});

test('身份资源与死亡记录异常明确拒绝，raw世界名不可用canonical上限绕过wire限制',()=>{
  for(const key of ['dimensionRef'])for(const value of ['Minecraft:a','a:b:c','界','a'.repeat(32768),null,1,{}]) {
    const input=playerLogin();/** @type {any} */(input.spawnInfo)[key]=value;reject(()=>createPlayerIdentity(input),'invalidPlayerResource');
  }
  for(const deathLocation of [undefined,false,0,[],{},new Map(),{dimensionRef:'other',position:{x:0,y:0}},{dimensionRef:'other',position:{x:0,y:0,z:0,extra:1}}]) {
    const input=playerLogin();/** @type {any} */(input.spawnInfo).deathLocation=deathLocation;reject(()=>createPlayerIdentity(input),'invalidPlayerState');
  }
});
