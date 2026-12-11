import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readComponentEntitySelector,compileComponentEntitySelector } from '../src/adapters/minecraft/componentEntitySelector.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { ComponentExpressionSyntaxError,componentExpressionSyntaxDetails } from '../src/adapters/minecraft/componentExpressionCursor.js';
import { componentSelectorEntityTypes } from '../src/adapters/minecraft/componentSelectorEntityTypes.js';

/** @param {string} name */
function fixed(name) {
  const data=fs.readFileSync(new URL('../research/protocol/'+name,import.meta.url));
  return data.toString('utf8');
}
/** @param {any} value @param {any} kind @returns {any} */
function numeric(value,kind){if(value===null)return null;if(kind==='int')return value;if(kind==='long')return String(value);const b=Buffer.alloc(kind==='float'?4:8);if(kind==='float')b.writeFloatBE(value);else b.writeDoubleBE(value);return {type:kind,bits:b.toString('hex')};}
/** @param {any} value @returns {any} */
function refNumber(value){if(value===null)return null;if(value.type==='integer')return Number(value.value);if(value.type==='long')return value.value;if(value.type==='float'||value.type==='double')return {type:value.type,bits:value.bits};throw Error('number '+JSON.stringify(value));}
/** @param {any} value @param {any} reference @returns {any} */
function bounds(value,reference){if(value===null||reference&&value.anyIdentity)return null;const type=reference?(value.type==='doubleBounds'?'double':value.type==='intBounds'?'int':'wrappedFloat'):value.type;
/** @type {Record<string,any>} */const out={type,min:reference?refNumber(value.min):numeric(value.min,type==='wrappedFloat'?'float':type),max:reference?refNumber(value.max):numeric(value.max,type==='wrappedFloat'?'float':type)};
if(type==='double'||type==='int'){out.minSquared=reference?refNumber(value.minSq):numeric(value.minSquared,type==='int'?'long':'double');out.maxSquared=reference?refNumber(value.maxSq):numeric(value.maxSquared,type==='int'?'long':'double');}
return out;}
/** @param {any} entries @returns {any} */
function sorted(entries){return entries.sort(/** @param {any} a @param {any} b */(a,b)=>a.key<b.key?-1:a.key>b.key?1:0);}
/** @param {any} graph @returns {any} */
function tagTree(graph){const rows=new Map(graph.tags.map(/** @param {any} x */x=>[x.index,x]));
/** @param {any} id @returns {any} */
function read(id){const t=rows.get(id);if(!t)throw Error('tag pointer');const type=t.type;
if(type==='compound')return {type,value:sorted(t.entries.map(/** @param {any} x */x=>({key:x.name,value:read(x.tag)})))};
if(type==='list'){const refs=t.elements||t.elementIndexes||t.tags;if(!refs)throw Error('unknown list graph '+JSON.stringify(t));return{type,elementType:t.elementType,value:refs.map(/** @param {any} x */x=>read(typeof x==='number'?x:x.tag))};}
if(type.endsWith('Array'))return{type,value:t.values.map(/** @param {any} x */x=>type==='longArray'?String(x):x)};
if(type==='float'||type==='double'){if(!t.bits)throw Error('unknown floating tag '+JSON.stringify(t));return{type,value:{type,bits:t.bits}};}
return{type,value:type==='long'?String(t.value):t.value};}return read(graph.root);}
/** @param {any} t @returns {any} */
function actualTag(t){const type=t.type;if(type==='compound')return{type,value:sorted(Object.entries(t.value).map(([key,value])=>({key,value:actualTag(value)})))};
if(type==='list')return{type,elementType:t.value.type,value:t.value.value.map(/** @param {any} value */value=>actualTag({type:t.value.type,value}))};
if(type.endsWith('Array'))return{type,value:t.value.map(/** @param {any} x */x=>type==='longArray'?String(x):x)};
return{type,value:type==='long'?String(t.value):type==='float'||type==='double'?numeric(t.value,type):t.value};}
/** @param {any} map @param {any} convert @returns {any} */
function refMap(map,convert){assert.equal(map.type,'map');return sorted(map.entries.map(/** @param {any} x */x=>({key:x.key.value,value:convert(x.value)})));}
/** @param {any} value @returns {any} */
function refAdv(value){if(value.role==='advancementDone')return{kind:'done',done:value.captures[0]};
assert.equal(value.role,'advancementCriteria');return{kind:'criteria',entries:refMap(value.captures[0],/** @param {any} v */v=>{assert.equal(v.role,'advancementCriterion');return{kind:'criterion',done:v.captures[0]};})};}
/** @param {any} p @returns {any} */
function refCondition(p){assert.equal(p.type,'closure');const c=p.captures,k=p.role;switch(k){
case 'alive':return{kind:k};
case 'name':case 'team':case 'tag':case 'type':return{kind:k,inverse:c[1],value:c[0].value};
case 'typeTag':return{kind:k,inverse:c[1],value:c[0].location.value};
case 'gamemode':return{kind:k,inverse:c[0],value:c[1].name.toLowerCase()};
case 'nbt':return{kind:k,inverse:c[1],pattern:tagTree(c[0])};
case 'scores':return{kind:k,entries:refMap(c[0],/** @param {any} v */v=>bounds(v,true))};
case 'advancements':return{kind:k,entries:refMap(c[0],refAdv)};
case 'predicate':assert.equal(c[0].registry.value,'minecraft:predicate');return{kind:k,inverse:c[1],value:c[0].location.value};
case 'rotation':return{kind:k,axis:c[0].role==='xRotationAccessor'?'x':'y',min:refNumber(c[1]),max:refNumber(c[2])};
case 'level':return{kind:k,range:bounds(c[0].level,true)};
default:throw Error('predicate role '+k);}}
/** @param {any} v @returns {any} */
function actAdv(v){return v.kind==='criteria'?{kind:v.kind,entries:sorted(v.entries.map(/** @param {any} x */x=>({key:x.key,value:{kind:x.value.kind,done:x.value.done}})))}:{kind:v.kind,done:v.done};}
/** @param {any} p @returns {any} */
function actCondition(p){switch(p.kind){
case 'nbt':return{kind:p.kind,inverse:p.inverse,pattern:actualTag(p.pattern)};
case 'scores':return{kind:p.kind,entries:sorted(p.entries.map(/** @param {any} x */x=>({key:x.key,value:bounds(x.value,false)})))};
case 'advancements':return{kind:p.kind,entries:sorted(p.entries.map(/** @param {any} x */x=>({key:x.key,value:actAdv(x.value)})))};
case 'rotation':return{kind:p.kind,axis:p.axis,min:numeric(p.min,'double'),max:numeric(p.max,'double')};
case 'level':return{kind:p.kind,range:bounds(p.range,false)};
default:return{...p};}}
/** @param {any} value @param {any} seen @returns {any} */
function freezeCheck(value,seen=new Set()){if(value===null||typeof value!=='object'||seen.has(value))return;seen.add(value);assert.ok(Object.isFrozen(value));for(const v of Object.values(value))freezeCheck(v,seen);}
/** @param {any} input @param {any} r @param {any} actual @returns {any} */
function normalize(input,r,actual){const c=r.compiled,a=r.after;
const value=actual?c:{kind:c.usesSelector?'selector':c.entityUUID?'uuid':'name',selectorType:c.usesSelector?input.raw.charAt(input.cursor+1):null,name:c.playerName?.value??null,uuid:c.entityUUID?.value??null,maxResults:Number(c.maxResults.value),includesEntities:c.includesEntities,worldLimited:c.worldLimited,currentEntity:c.currentEntity,usesSelector:c.usesSelector,order:c.order,exactType:c.type?.type==='entityType'?c.type.value:null};
/** @type {Record<string,any>} */const out={};for(const k of ['kind','selectorType','name','uuid','maxResults','includesEntities','worldLimited','currentEntity','usesSelector','order','exactType'])out[k]=value[k];
out.distance=bounds(actual?c.distance:c.distance,!actual);out.level=bounds(actual?c.level:a.level,!actual);
out.coordinates={};out.deltas={};out.rotations={};
for(const axis of ['x','y','z']){out.coordinates[axis]=actual?numeric(c.coordinates[axis],'double'):refNumber(a[axis]);out.deltas[axis]=actual?numeric(c.deltas[axis],'double'):refNumber(a['delta'+axis.toUpperCase()]);}
for(const axis of ['x','y'])out.rotations[axis]=bounds(actual?c.rotations[axis]:a['rot'+axis.toUpperCase()],!actual);
const box=actual?c.relativeBox:c.aabb;out.relativeBox=box===null?null:Object.fromEntries(['minX','minY','minZ','maxX','maxY','maxZ'].map(/** @param {any} k */k=>[k,actual?numeric(box[k],'double'):refNumber(box[k])]));
out.conditions=actual?c.conditions.map(actCondition):c.predicates.map(refCondition);
if(!actual){assert.ok(['originalPosition','coordinateOverrides'].includes(c.position.role));if(c.position.role==='coordinateOverrides')for(const axis of ['x','y','z'])assert.deepEqual(refNumber(c.position.captures[0][axis]),out.coordinates[axis]);}
return out;}

test('官方346项选择器参考核对341项组件域、完整过滤载荷、数值位和语法游标',()=>{
  fixed('probes/SelectorProbe.java');
  /** @type {{name:string,raw:string,cursor:number,allowSelectors:boolean}[]} */
  const inputs=JSON.parse(fixed('reference/selector-java-1.21.1-inputs.json'));
  /** @type {any[]} */const references=fixed('reference/selector-java-1.21.1-results.jsonl').trimEnd().split('\n').map(line=>JSON.parse(line));
  const sources=JSON.parse(fixed('reference/selector-java-1.21.1-sources.json'));
  assert.equal(inputs.length,346);assert.equal(references.length,346);
  assert.deepEqual(componentSelectorEntityTypes,sources.entityTypeRegistry.entries.map(/** @param {any} entry */entry=>entry.key));
  let componentDomain=0,success=0,syntax=0,depth=0,parserOnly=0;
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],reference=references[index];assert.equal(input.name,reference.name);
    if(!input.allowSelectors){parserOnly++;continue;}
    componentDomain++;
    if(reference.status==='syntaxError') {
      syntax++;
      assert.throws(()=>readComponentEntitySelector(input.raw,createComponentDecodeBudget(),input.cursor),error=>{
        assert.ok(error instanceof ComponentExpressionSyntaxError,input.name);
        const details=componentExpressionSyntaxDetails(error);assert.ok(details);
        assert.equal(details.cursor,reference.exceptionCursor,input.name);assert.equal(error.cursor,reference.cursor,input.name);return true;
      });
      const compiled=compileComponentEntitySelector(input.raw,createComponentDecodeBudget(),input.cursor);
      assert.equal(compiled.compiled,null);assert.equal(compiled.cursor,reference.cursor);assert.equal(compiled.consumed,reference.consumed);
      freezeCheck(compiled,new Set());continue;
    }
    assert.equal(reference.status,'success');
    const tooDeep=reference.compiled.predicates.some(/** @param {any} condition */condition=>condition.role==='nbt'&&condition.captures[0].maxContainerDepth>512);
    if(tooDeep) {
      depth++;
      for(const read of [readComponentEntitySelector,compileComponentEntitySelector])assert.throws(
        ()=>read(input.raw,createComponentDecodeBudget(),input.cursor),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
      continue;
    }
    const actual=readComponentEntitySelector(input.raw,createComponentDecodeBudget(),input.cursor);assert.ok(actual.compiled);
    freezeCheck(actual,new Set());assert.equal(actual.raw,input.raw);assert.equal(actual.start,input.cursor);
    assert.equal(actual.cursor,reference.cursor);assert.equal(actual.consumed,reference.consumed);
    assert.equal(input.raw.slice(actual.cursor),reference.remaining);
    assert.deepEqual(normalize(input,actual,true),normalize(input,reference,false),input.name);
    for(const condition of actual.compiled.conditions)if(condition.kind==='rotation')assert.deepEqual(
      bounds(condition.range,false),bounds(actual.compiled.rotations[/** @type {'x'|'y'} */(condition.axis)],false));
    assert.deepEqual(compileComponentEntitySelector(input.raw,createComponentDecodeBudget(),input.cursor),actual);success++;
  }
  assert.deepEqual({componentDomain,success,syntax,depth,parserOnly},{componentDomain:341,success:149,syntax:191,depth:1,parserOnly:5});
});
