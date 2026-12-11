import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotBoundedJson} from '../src/contracts/bounded-json.js';

test('普通JSON复制、冻结与准确编码字节边界',()=>{
 const input={text:'方块😀\u0000\n"\\',values:[true,false,null,1.25,-0],nested:{x:1}};
 const size=Buffer.byteLength(JSON.stringify(input),'utf8');
 const result=snapshotBoundedJson(input,{maxBytes:size});
 assert.deepEqual(result,input);assert.ok(Object.isFrozen(result));assert.ok(Object.isFrozen(result.values));
 input.nested.x=2;assert.equal(result.nested.x,1);
 assert.throws(()=>snapshotBoundedJson(input,{maxBytes:size-1}),RangeError);
});
test('不执行getter/toJSON/Proxy；拒绝循环、空洞及可变内建值',()=>{
 let reads=0;
 const getter={get x(){reads++;return 1;}};
 const proxy=new Proxy({},{ownKeys(){reads++;return [];}});
 /** @type {any} */const cycle={};cycle.self=cycle;
 for(const value of [getter,proxy,cycle,[,1],new Map(),new Set(),new Date(),Buffer.from([1]),()=>1,NaN,Infinity,1n,Symbol('x')])assert.throws(()=>snapshotBoundedJson(value));
 assert.equal(reads,0);
 assert.throws(()=>snapshotBoundedJson({toJSON(){reads++;return {};}}));assert.equal(reads,0);
});
test('深度、节点及原型污染键有明确行为',()=>{
 const value=JSON.parse('{"__proto__":{"x":1}}'),result=snapshotBoundedJson(value);
 assert.equal(Object.getPrototypeOf(result),Object.prototype);assert.equal(Object.hasOwn(result,'__proto__'),true);assert.equal(Object.hasOwn({},'x'),false);
 assert.throws(()=>snapshotBoundedJson({a:{b:1}},{maxDepth:1}),RangeError);
 assert.throws(()=>snapshotBoundedJson([1,2],{maxNodes:2}),RangeError);
 assert.deepEqual(snapshotBoundedJson([1,2],{maxNodes:3}),[1,2]);
});
