import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentNbtOps } from '../src/adapters/minecraft/componentNbtOps.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';

/** @param {number} fields */
function reader(fields) {
  const budget=createComponentDecodeBudget();
  const ops=createComponentNbtOps({type:'compound',value:Object.fromEntries(
    Array.from({length:fields},(_,index)=>['field'+index,{type:'int',value:index}]))},{},budget);
  return {budget,ops};
}

test('多个新列表浅复用宽Compound的签发分类，读取不重复枚举源字段',()=>{
  const narrow=reader(1),wide=reader(1000);
  let before=narrow.budget.usage().steps;
  const small=narrow.ops.createList([narrow.ops.root]);
  const createCost=narrow.budget.usage().steps-before;
  before=narrow.budget.usage().steps;
  narrow.ops.readList(small);
  const viewCost=narrow.budget.usage().steps-before;

  const outputs=[];
  for(let index=0;index<2;index++) {
    before=wide.budget.usage().steps;
    outputs.push(wide.ops.createList([wide.ops.root]));
    assert.equal(wide.budget.usage().steps-before,createCost);
  }
  wide.budget.step(wide.budget.remaining().maxSteps-viewCost*2);
  const ownKeys=Reflect.ownKeys;
  let enumerations=0;
  Reflect.ownKeys=value=>{
    if(value===wide.ops.root.value)enumerations++;
    return ownKeys(value);
  };
  try {
    for(const output of outputs) {
      const view=wide.ops.readList(output);
      assert.equal(view.length,1);assert.equal(view[0].type,'compound');
      assert.equal(view[0].value,wide.ops.root.value);
    }
    assert.equal(enumerations,0);
    assert.equal(wide.budget.remaining().maxSteps,0);
  } finally {Reflect.ownKeys=ownKeys;}
});

test('源List中普通Compound和单空键Compound读取均复用签发分类',()=>{
  const budget=createComponentDecodeBudget(),ops=createComponentNbtOps({
    type:'list',value:{type:'compound',value:[
      Object.fromEntries(Array.from({length:1000},(_,index)=>['field'+index,{type:'int',value:index}])),
      {'':{type:'string',value:'one-layer'}},
    ]},
  },{},budget);
  const ownKeys=Reflect.ownKeys;
  let enumerations=0;
  Reflect.ownKeys=value=>{
    if(value===ops.root.value.value[0]||value===ops.root.value.value[1])enumerations++;
    return ownKeys(value);
  };
  try {
    const view=ops.readList(ops.root);
    assert.equal(view[0].type,'compound');
    assert.equal(view[1].type,'string');assert.equal(view[1].value,'one-layer');
    assert.equal(enumerations,0);
  } finally {Reflect.ownKeys=ownKeys;}
});
