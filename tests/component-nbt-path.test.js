import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { readComponentNbtPath,compileComponentNbtPath } from '../src/adapters/minecraft/componentNbtPath.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentCodecControl } from '../src/adapters/minecraft/componentCodecControl.js';
import { ComponentExpressionBoundsError,ComponentExpressionSyntaxError,componentExpressionSyntaxDetails } from '../src/adapters/minecraft/componentExpressionCursor.js';

/** @typedef {{name:string,raw:string,cursor:number}} Input */
/** @typedef {NonNullable<ReturnType<typeof readComponentNbtPath>['compiled']>['nodes'][number]} NbtPathNode */
/** @typedef {{type:string,value:any}} Tag */
/** @typedef {{root:number,tagCount:number,maxContainerDepth:number,tags:Record<string,any>[]}} OfficialPattern */
/** @typedef {{kind:string,originalPosition:number,firstIdentityIndex:number,name?:string,index?:number,pattern?:OfficialPattern}} OfficialNode */
/** @typedef {{name:string,raw:string,initialCursor:number,cursor:number,remaining:string,status:string,exception?:string,exceptionCursor?:number,phase?:string,compiled?:{original:string,nodeCount:number,positionMapSize:number,nodes:OfficialNode[]}}} OfficialResult */

const reference=new URL('../research/protocol/reference/',import.meta.url);
/** @param {string} name */
function fixed(name) {
  const bytes=fs.readFileSync(new URL(name,reference));return bytes.toString('utf8');
}
const inputs=/** @type {Input[]} */(JSON.parse(fixed('nbt-path-java-1.21.1-inputs.json')));
const expected=fixed('nbt-path-java-1.21.1-results.jsonl').trimEnd().split('\n').map(line=>/** @type {OfficialResult} */(JSON.parse(line)));
const typeNames=['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray'];
/** @param {string} value */
function units(value){return Array.from({length:value.length},(_,index)=>value.charCodeAt(index));}
/** @param {number} value @param {boolean} single */
function bits(value,single) {
  const view=new DataView(new ArrayBuffer(single?4:8));
  if(single){view.setFloat32(0,value,false);return view.getUint32(0,false).toString(16).padStart(8,'0');}
  view.setFloat64(0,value,false);return view.getBigUint64(0,false).toString(16).padStart(16,'0');
}
/** @param {Tag} root @returns {OfficialPattern} */
function pattern(root) {
  /** @type {{tag:Tag,depth:number}[]} */const pending=[{tag:root,depth:1}];
  /** @type {Record<string,any>[]} */const tags=[];let maxDepth=1;
  const container=/** @param {string} type */type=>['byteArray','list','compound','intArray','longArray'].includes(type);
  for(let index=0;index<pending.length;index++){
    const {tag,depth}=pending[index],id=typeNames.indexOf(tag.type);
    /** @type {Record<string,any>} */const row={index,id,type:tag.type};
    if(container(tag.type))maxDepth=Math.max(maxDepth,depth);
    if(id>=1&&id<=6){
      if(id===4)row.value=String(tag.value);
      else if(id===5||id===6)row.bits=bits(tag.value,id===5);
      else row.value=tag.value;
    }else if(id===8){row.value=tag.value;row.units=units(tag.value);}
    else if(id===10){
      row.entries=[];
      for(const name of Object.keys(tag.value).sort()){
        const child=/** @type {Tag} */(tag.value[name]);
        row.entries.push({name,nameUnits:units(name),tag:pending.length});
        pending.push({tag:child,depth:depth+(container(child.type)?1:0)});
      }
    }else if(id===9){
      row.elementType=typeNames.indexOf(tag.value.type);row.elements=[];
      for(const value of tag.value.value){
        row.elements.push(pending.length);pending.push({tag:{type:tag.value.type,value},depth:depth+(container(tag.value.type)?1:0)});
      }
    }else if(id===7||id===11||id===12)row.values=tag.value.map(/** @param {number|bigint} value */value=>id===12?String(value):value);
    else assert.equal(id,0);
    tags.push(row);
  }
  return {root:0,tagCount:tags.length,maxContainerDepth:maxDepth,tags};
}
/** @param {OfficialPattern} value */
function officialPattern(value) {
  return {...value,tags:value.tags.map(row=>{
    const result={...row};delete result.class;
    if(row.id===5||row.id===6)delete result.value;return result;
  })};
}
/** @param {unknown} value */
function deeplyFrozen(value) {
  /** @type {unknown[]} */const pending=[value];const seen=new Set();
  while(pending.length){
    const object=pending.pop();if(!object||typeof object!=='object'||seen.has(object))continue;
    seen.add(object);assert.ok(Object.isFrozen(object));
    for(const key of Reflect.ownKeys(object)){
      const descriptor=Object.getOwnPropertyDescriptor(object,key);assert.ok(descriptor&&Object.hasOwn(descriptor,'value'));
      pending.push(descriptor.value);
    }
  }
}

test('166 官方向量：164 项构造语义匹配，2 项仅受项目512层预算约束',()=>{
  assert.equal(inputs.length,166);assert.equal(expected.length,166);let matched=0,limited=0;
  for(let index=0;index<inputs.length;index++){
    const input=inputs[index],upstream=expected[index];
    assert.equal(input.name,upstream.name);assert.equal(input.raw,upstream.raw);assert.equal(input.cursor,upstream.initialCursor);
    const tooDeep=upstream.compiled?.nodes.some(node=>(node.pattern?.maxContainerDepth??0)>512);
    if(tooDeep){
      for(const action of [readComponentNbtPath,compileComponentNbtPath]){
        const budget=createComponentDecodeBudget();
        assert.throws(()=>action(input.raw,budget,input.cursor),error=>{
          assert.ok(error instanceof ComponentDecodeBudgetError,input.name);assert.equal(error.code,'componentDepthLimit');return true;
        });
        assert.equal(budget.usage().depth,0,input.name);
      }
      limited++;continue;
    }
    if(upstream.status==='hardException'){
      for(const action of [readComponentNbtPath,compileComponentNbtPath])assert.throws(()=>action(input.raw,createComponentDecodeBudget(),input.cursor),error=>{
        assert.ok(error instanceof ComponentExpressionBoundsError,input.name);assert.equal(error.javaClass,upstream.exception);
        assert.equal(error.cursor,upstream.cursor);assert.equal(componentExpressionSyntaxDetails(error),undefined);return true;
      });
      matched++;continue;
    }
    const value=compileComponentNbtPath(input.raw,createComponentDecodeBudget(),input.cursor);
    assert.equal(value.raw,input.raw,input.name);assert.equal(value.start,input.cursor,input.name);
    assert.equal(value.cursor,upstream.cursor,input.name);assert.equal(value.consumed,input.raw.slice(input.cursor,upstream.cursor),input.name);
    assert.equal(value.raw.slice(value.cursor),upstream.remaining,input.name);deeplyFrozen(value);
    if(upstream.status==='syntaxError'){
      assert.equal(value.compiled,null,input.name);
      assert.throws(()=>readComponentNbtPath(input.raw,createComponentDecodeBudget(),input.cursor),error=>{
        const details=componentExpressionSyntaxDetails(error);assert.ok(details,input.name);
        assert.ok(error instanceof ComponentExpressionSyntaxError);assert.equal(details.cursor,upstream.exceptionCursor);
        assert.equal(error.javaClass,upstream.exception);return true;
      });
    }else{
      assert.equal(upstream.status,'success');assert.ok(upstream.compiled);assert.ok(value.compiled);
      assert.equal(value.compiled.original,upstream.compiled.original,input.name);
      assert.equal(value.compiled.nodes.length,upstream.compiled.nodeCount,input.name);
      assert.equal(value.compiled.positions.length,upstream.compiled.positionMapSize,input.name);
      const positions=new Map(value.compiled.positions.map(entry=>[entry.node,entry.position]));
      const identities=new Map();
      for(let ordinal=0;ordinal<value.compiled.nodes.length;ordinal++){
        const node=/** @type {NbtPathNode} */(value.compiled.nodes[ordinal]);
        const official=/** @type {OfficialNode} */(upstream.compiled.nodes[ordinal]);
        if(!identities.has(node))identities.set(node,ordinal);
        assert.equal(node.kind,official.kind,input.name);assert.equal(positions.get(node),official.originalPosition,input.name);
        assert.equal(identities.get(node),official.firstIdentityIndex,input.name);
        if('name'in node)assert.equal(node.name,official.name,input.name);
        if('index'in node)assert.equal(node.index,official.index,input.name);
        if('pattern'in node){assert.ok(official.pattern);assert.deepEqual(pattern(node.pattern),officialPattern(official.pattern),input.name);}
      }
      const read=readComponentNbtPath(input.raw,createComponentDecodeBudget(),input.cursor);
      assert.deepEqual(read,value,input.name);
    }
    matched++;
  }
  assert.equal(matched,164);assert.equal(limited,2);
});

test('AllElements 单例共享，位置表与冻结记录按每次解析隔离',()=>{
  const first=readComponentNbtPath('[][]',createComponentDecodeBudget()),second=readComponentNbtPath('[]',createComponentDecodeBudget());
  assert.ok(first.compiled);assert.ok(second.compiled);
  assert.equal(first.compiled.nodes[0],first.compiled.nodes[1]);assert.equal(first.compiled.nodes[0],second.compiled.nodes[0]);
  assert.equal(first.compiled.positions.length,1);assert.equal(first.compiled.positions[0].position,4);
  assert.equal(second.compiled.positions[0].position,2);assert.equal(first.compiled.positions[0].position,4);
  assert.notEqual(first.compiled.positions,second.compiled.positions);deeplyFrozen(first);deeplyFrozen(second);
  assert.equal(Reflect.set(first.compiled.positions,String(first.compiled.positions.length),{node:first.compiled.nodes[0],position:0}),false);
  assert.equal(Reflect.set(first.compiled.positions[0],'position',0),false);
  assert.equal(first.compiled.positions[0].position,4);
});

test('平面2048节点不耗递归深度，空路径保持完整成功值',()=>{
  const budget=createComponentDecodeBudget({maxDepth:0}),source=Array(2048).fill('x').join('.');
  const value=readComponentNbtPath(source,budget);assert.equal(value.compiled?.nodes.length,2048);
  assert.equal(budget.usage().peakDepth,0);assert.equal(budget.usage().depth,0);
  const empty=compileComponentNbtPath(' tail',budget);
  assert.ok(empty.compiled);assert.equal(empty.compiled.nodes.length,0);assert.equal(empty.cursor,0);assert.equal(empty.consumed,'');
});

test('matcher 沿用父层级，失败恢复到父深度且不重建预算',()=>{
  const raw='{a:{b:1}}',standalone=createComponentDecodeBudget({maxDepth:2});
  assert.ok(readComponentNbtPath(raw,standalone).compiled);assert.equal(standalone.usage().peakDepth,2);
  for(const action of [readComponentNbtPath,compileComponentNbtPath]){
    const budget=createComponentDecodeBudget({maxDepth:2}),release=budget.enter();
    try{
      assert.throws(()=>action(raw,budget),error=>{
        assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentDepthLimit');return true;
      });
      assert.equal(budget.usage().depth,1);
      assert.ok(action('foo{a:1}.bar',budget).compiled);assert.equal(budget.usage().depth,1);
    }finally{release();}
    assert.equal(budget.usage().depth,0);
  }
});

test('节点、文本与工作量资源不足保持硬异常并使用累计计数',()=>{
  for(const action of [readComponentNbtPath,compileComponentNbtPath]){
    for(const limits of [{maxNodes:0},{maxTextBytes:0},{maxSteps:0}]){
      assert.throws(()=>action('foo',createComponentDecodeBudget(limits)),error=>{
        assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(componentExpressionSyntaxDetails(error),undefined);return true;
      });
    }
    assert.throws(()=>action('foo '+ 'x'.repeat(64),createComponentDecodeBudget({maxTextBytes:8})),error=>{
      assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentTextLimit');return true;
    });
  }
  const baseline=createComponentDecodeBudget();compileComponentNbtPath('foo',baseline);
  const steps=baseline.usage().steps,budget=createComponentDecodeBudget({maxSteps:steps});
  assert.ok(compileComponentNbtPath('foo',budget).compiled);
  assert.throws(()=>compileComponentNbtPath('',budget),error=>{
    assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentStepLimit');return true;
  });
  assert.equal(budget.usage().steps,steps);
});

test('UTF16孤立代理、代理对中间start及带控制符名称原样保留',()=>{
  const high=String.fromCharCode(0xd800),low=String.fromCharCode(0xdc00),pair=String.fromCharCode(0xd83d,0xde80);
  const raw='{'+JSON.stringify(high)+':'+JSON.stringify(low)+'}';
  const real='{'+String.fromCharCode(34)+high+String.fromCharCode(34,58,34)+low+String.fromCharCode(34,125);
  const value=readComponentNbtPath(real,createComponentDecodeBudget());
  assert.ok(value.compiled);const node=value.compiled.nodes[0];assert.ok('pattern'in node);
  assert.ok(Object.hasOwn(node.pattern.value,high));assert.equal(node.pattern.value[high].value,low);
  assert.equal(value.raw,real);assert.throws(()=>readComponentNbtPath(raw,createComponentDecodeBudget()),ComponentExpressionSyntaxError);
  const middle=readComponentNbtPath(pair+'.foo',createComponentDecodeBudget(),1);
  assert.equal(middle.consumed,String.fromCharCode(0xde80)+'.foo');
  assert.ok(middle.compiled);const child=middle.compiled.nodes[0];assert.ok('name'in child);assert.equal(child.name,String.fromCharCode(0xde80));
  const control=readComponentNbtPath('a\tb\nc',createComponentDecodeBudget());
  assert.ok(control.compiled);const controlNode=control.compiled.nodes[0];assert.ok('name'in controlNode);assert.equal(controlNode.name,'a\tb\nc');
});

test('输入、start与预算仅接受签发类型，不触发Proxy或访问器',()=>{
  let accesses=0;const fakeBudget={get step(){accesses++;return ()=>{};}};
  const proxy=new Proxy(createComponentDecodeBudget(),{get(){accesses++;throw new Error('getter');}});
  for(const budget of [fakeBudget,proxy])assert.throws(()=>compileComponentNbtPath('foo',budget),ComponentDecodeBudgetError);
  let coercions=0;const fakeSource={toString(){coercions++;return 'foo';}};
  assert.throws(()=>compileComponentNbtPath(fakeSource,createComponentDecodeBudget()),TypeError);
  const sourceProxy=new Proxy({}, {get(){accesses++;throw new Error('source getter');}});
  assert.throws(()=>compileComponentNbtPath(sourceProxy,createComponentDecodeBudget()),TypeError);
  assert.equal(accesses,0);assert.equal(coercions,0);
  for(const start of [-1,4,0.5,NaN,Infinity])assert.throws(()=>compileComponentNbtPath('foo',createComponentDecodeBudget(),start),TypeError);
  const forged=Object.assign(Object.create(ComponentExpressionSyntaxError.prototype),{code:'componentExpressionSyntax',cursor:0});
  assert.equal(componentExpressionSyntaxDetails(forged),undefined);
});

test('compiled:null 与零节点都是 fuzzy 成功构造，bounds及预算不能回退',()=>{
  for(const raw of ['foo..bar','']){
    const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);let nextCalls=0;
    const value=control.fuzzy([()=>compileComponentNbtPath(raw,budget),()=>{nextCalls++;return compileComponentNbtPath('other',budget);}]);
    assert.equal(value.raw,raw);assert.equal(nextCalls,0);
    if(raw==='')assert.equal(value.compiled?.nodes.length,0);else assert.equal(value.compiled,null);
  }
  const boundsBudget=createComponentDecodeBudget(),boundsControl=createComponentCodecControl(boundsBudget);
  assert.throws(()=>boundsControl.orElse(()=>compileComponentNbtPath('[',boundsBudget),null),ComponentExpressionBoundsError);
  const limited=createComponentDecodeBudget({maxDepth:0}),limitedControl=createComponentCodecControl(limited);
  assert.throws(()=>limitedControl.orElse(()=>compileComponentNbtPath('{}',limited),null),ComponentDecodeBudgetError);
});

test('完整物化临界预算先预占，语法失败尝试累计计费',()=>{
  const raw='foo{a:1}.[][].bar[-2]';
  for(const action of [readComponentNbtPath,compileComponentNbtPath]){
    const baseline=createComponentDecodeBudget();assert.ok(action(raw,baseline).compiled);
    const usage=baseline.usage();
    /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */
    const boundaries=[['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps]];
    for(const [name,value] of boundaries){
      const exact=createComponentDecodeBudget({[name]:value});deeplyFrozen(action(raw,exact));
      const limited=createComponentDecodeBudget({[name]:value-1});
      assert.throws(()=>action(raw,limited),error=>{
        assert.ok(error instanceof ComponentDecodeBudgetError);
        assert.equal(componentExpressionSyntaxDetails(error),undefined);return true;
      });
      assert.equal(limited.usage().depth,0);
    }
  }
  const failed=createComponentDecodeBudget();
  assert.equal(compileComponentNbtPath('foo..bar',failed).compiled,null);
  const first=failed.usage();
  assert.equal(compileComponentNbtPath('foo..bar',failed).compiled,null);
  const second=failed.usage();
  assert.equal(second.nodes,first.nodes*2);assert.equal(second.textBytes,first.textBytes*2);
  assert.equal(second.steps,first.steps*2);assert.equal(second.depth,0);
  const exact=createComponentDecodeBudget({maxSteps:first.steps});
  assert.equal(compileComponentNbtPath('foo..bar',exact).compiled,null);
  assert.throws(()=>compileComponentNbtPath('foo..bar',exact),ComponentDecodeBudgetError);
});

test('read 的语法错误与伪造错误保持硬传播，零节点可作默认完整值',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  let nextCalls=0;
  assert.throws(()=>control.fuzzy([
    ()=>readComponentNbtPath('foo..bar',budget),
    ()=>{nextCalls++;return readComponentNbtPath('other',budget);}
  ]),ComponentExpressionSyntaxError);
  assert.equal(nextCalls,0);
  const forged=Object.assign(Object.create(ComponentExpressionSyntaxError.prototype),{code:'componentExpressionSyntax',cursor:0});
  assert.throws(()=>control.fuzzy([
    ()=>{throw forged;},
    ()=>{nextCalls++;return readComponentNbtPath('other',budget);}
  ]),error=>error===forged);
  assert.equal(nextCalls,0);
  const empty=compileComponentNbtPath('',budget);
  assert.equal(control.orElse(()=>compileComponentNbtPath('foo..bar',budget),empty).compiled,null);
  assert.equal(control.orElse(()=>control.required(undefined,()=>empty),empty),empty);
});
