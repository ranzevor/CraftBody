import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createMinecraftBlockRules } from '../src/adapters/minecraft/blockRulesInput.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { BlockRulesError } from '../src/contracts/block-rules.js';
const input=JSON.parse(readFileSync(new URL('./fixtures/minecraft-block-rules-1.21.1.json',import.meta.url),'utf8'));
const offsets=JSON.parse(readFileSync(new URL('./fixtures/block-offset-java-1.21.1.json',import.meta.url),'utf8'));
const reference=JSON.parse(readFileSync(new URL('./fixtures/block-rules-java-1.21.1.json',import.meta.url),'utf8'));
const rules=minecraftBlockRules;
const origin=Object.freeze({x:0,y:0,z:0});
/** @param {Partial<import('../src/contracts/block-rules.js').BlockCollisionContext>} [change] */
function context(change={}){return Object.freeze({entityBottom:1,descending:false,fallDistance:0,canWalkOnPowderSnow:false,canStandOnWater:false,canStandOnLava:false,...change});}
/** @param {string} name @param {Record<string,string>} [properties] */
function state(name,properties={}) {
  const block=input.blocks.find(/** @param {any} row */row=>row.name===name);assert.ok(block);
  for(let id=block.minStateId;id<=block.maxStateId;id++)if(Object.entries(properties).every(([key,value])=>rules.stateById(id).properties[key]===value))return id;
  throw Error('fixture state not found');
}
/** @param {string} code */
function error(code){return /** @param {unknown} value */value=>value instanceof BlockRulesError&&value.code===code;}
/** @param {readonly import('../src/contracts/block-rules.js').CollisionBox[]} boxes */
function digest(boxes) {
  const values=boxes.map(box=>[box.minX,box.minY,box.minZ,box.maxX,box.maxY,box.maxZ]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

test('全部26684状态对照官方属性、空气、流体与空上下文碰撞，覆盖1060方块',()=>{
  assert.equal(rules.stateCount,26684);assert.equal(rules.blockCount,1060);assert.equal(reference.length,26684);
  for(let id=0;id<reference.length;id++) {
    const [description,shapeHash,isAir,,fluid]=reference[id],rule=rules.stateById(id);
    const properties=Object.entries(rule.properties).sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>key+'='+value).join(',');
    assert.equal('Block{'+rule.name+'}'+(properties?'['+properties+']':''),description,'state '+id);
    assert.equal(rule.isAir,isAir,'air '+id);
    if(fluid.name==='minecraft:empty')assert.equal(rule.fluid,null,'empty fluid '+id);
    else {assert.ok(rule.fluid);assert.equal(rule.fluid.kind,fluid.name.includes('lava')?'lava':'water');assert.equal(rule.fluid.amount,fluid.amount,'amount '+id);assert.equal(rule.fluid.source,fluid.source,'source '+id);assert.equal(rule.fluid.falling,fluid.falling,'falling '+id);}
    let shape=rules.collisionAt(id,origin,context({entityBottom:null}));
    if(rule.collisionFamily==='scaffolding')shape=rules.collisionAt(id,origin,context({entityBottom:2}));
    if(rule.collisionFamily==='blockEntity')shape=rules.collisionAt(id,origin,context({blockEntityShape:rule.name.includes('shulker_box')?[{minX:0,minY:0,minZ:0,maxX:1,maxY:1,maxZ:1}]:[]}));
    assert.ok(shape.boxes,'shape '+id);assert.equal(digest(shape.boxes),shapeHash,'collision '+id);
  }
});

test('复制后的属性、采掘数据、形状及默认状态不受原数据后续变更影响',()=>{
  const changed=structuredClone(input),snapshot=createMinecraftBlockRules(changed);
  changed.blocks[1].hardness=0;changed.collisionShapes.shapes[1][0][3]=0.5;changed.blocks[1].harvestTools={};
  const stone=snapshot.stateById(1);
  assert.equal(stone.hardness,1.5);assert.equal(stone.defaultStateId,1);assert.ok(stone.harvestTools.length>0);
  assert.equal(snapshot.collisionAt(1,origin,null).boxes?.[0].maxX,1);
  assert.throws(()=>{/** @type {any} */(stone).properties.facing='east';},TypeError);
  assert.throws(()=>snapshot.stateById(-1),error('invalidBlockRules'));
  assert.throws(()=>snapshot.stateById(26684),error('invalidBlockRules'));
});

test('脚手架使用脚底、下降输入、bottom及distance；未知上下文不默认为可通过',()=>{
  const id=state('scaffolding',{bottom:'true',distance:'1'}),bottom=rules.collisionAt(id,origin,context({entityBottom:0.3}));
  assert.equal(rules.collisionAt(id,origin,null).reason,'contextUnavailable');
  assert.equal(rules.collisionAt(id,origin,context({entityBottom:2})).boxes?.length,7);
  assert.equal(bottom.boxes?.[0].maxY,0.125);
  assert.equal(rules.collisionAt(id,origin,context({entityBottom:-0.1})).boxes?.length,0);
  assert.equal(rules.collisionAt(state('scaffolding',{bottom:'false',distance:'0'}),origin,context({entityBottom:0.2})).boxes?.length,0);
  assert.equal(rules.collisionAt(id,origin,context({entityBottom:1-9.999999747378752e-6,descending:true})).boxes?.[0].maxY,0.125);
  assert.throws(()=>rules.collisionAt(id,origin,/** @type {any} */({})),error('invalidBlockRules'));
});

test('细雪使用实际f32下落阈值和可站立来源，缺来源不会生成空形状',()=>{
  const id=state('powder_snow');
  assert.equal(rules.collisionAt(id,origin,context({fallDistance:null})).reason,'contextUnavailable');
  assert.equal(rules.collisionAt(id,origin,context({fallDistance:2.5,canWalkOnPowderSnow:false})).boxes?.length,0);
  assert.equal(rules.collisionAt(id,origin,context({fallDistance:2.5000002})).boxes?.[0].maxY,0.8999999761581421);
  assert.equal(rules.collisionAt(id,origin,context({canWalkOnPowderSnow:true,entityBottom:2})).boxes?.[0].maxY,1);
  assert.equal(rules.collisionAt(id,origin,context({canWalkOnPowderSnow:true,entityBottom:2,descending:true})).boxes?.length,0);
  assert.equal(rules.collisionAt(id,origin,context({canWalkOnPowderSnow:null})).reason,'contextUnavailable');
  assert.throws(()=>rules.collisionAt(id,origin,context({fallDistance:NaN})),error('invalidCollisionContext'));
});

test('流体表面取决于可站立来源与上方流体；全部下降流体amount固定8',()=>{
  const water=state('water',{level:'0'}),flowing=state('water',{level:'10'});
  assert.equal(rules.stateById(flowing).fluid?.amount,8);assert.equal(rules.stateById(flowing).fluid?.falling,true);
  assert.equal(rules.collisionAt(water,origin,context({canStandOnWater:true})).reason,'contextUnavailable');
  assert.equal(rules.collisionAt(water,origin,context({canStandOnWater:true,aboveFluidKind:'water'})).boxes?.length,0);
  assert.equal(rules.collisionAt(water,origin,context({canStandOnWater:true,aboveFluidKind:null})).boxes?.[0].maxY,8/9);
  assert.equal(rules.collisionAt(water,origin,context({canStandOnWater:false})).boxes?.length,0);
  assert.equal(rules.collisionAt(flowing,origin,context({canStandOnWater:true})).boxes?.length,0);
});

test('只有固定注册名与方块 ID 匹配且半砖类型有效时才提供半砖轮廓', () => {
  const altered = structuredClone(input);
  /** @param {string} name */
  const block = name => altered.blocks.find(/** @param {any} row */ row => row.name === name);
  const oak = block('oak_slab'), stone = block('stone_slab');
  [oak.name, stone.name] = [stone.name, oak.name];
  const unknown = block('smooth_stone_slab');
  altered.collisionShapes.blocks.unregistered_slab = altered.collisionShapes.blocks[unknown.name];
  unknown.name = 'unregistered_slab';
  const malformed = block('brick_slab');
  const type = malformed.states.find(/** @param {any} prop */ prop => prop.name === 'type');
  type.values = type.values.map(/** @param {string} value */ value => value === 'bottom' ? 'unknown' : value);
  const changed = createMinecraftBlockRules(altered);
  for (const source of [oak, stone, unknown, malformed]) {
    assert.equal(changed.stateById(source.defaultState).slabType, undefined, source.name);
  }
  assert.equal(rules.stateByName?.('stone_slab')?.slabType, 'bottom');
});

test('动态方块实体必须提供实际形状来源；空列表和未提供分别表达',()=>{
  const shulker=state('shulker_box'),piston=state('moving_piston');
  assert.equal(rules.collisionAt(shulker,origin,null).reason,'blockEntityShapeUnavailable');
  assert.equal(rules.collisionAt(piston,origin,context()).reason,'blockEntityShapeUnavailable');
  assert.deepEqual(rules.collisionAt(piston,origin,context({blockEntityShape:[]})).boxes,[]);
  assert.equal(rules.collisionAt(shulker,origin,context({blockEntityShape:[{minX:0,minY:0,minZ:0,maxX:1.5,maxY:1,maxZ:1}]})).boxes?.[0].maxX,1.5);
});

test('版本、缺形状、状态空缺、属性访问器及非法边界不会回退到空气或默认形状',()=>{
  assert.throws(()=>createMinecraftBlockRules({...input,version:{...input.version,minecraftVersion:'1.21'}}),error('unsupportedBlockRulesVersion'));
  const bad=structuredClone(input);delete bad.collisionShapes.blocks.stone;assert.throws(()=>createMinecraftBlockRules(bad),error('invalidBlockRules'));
  const gap=structuredClone(input);gap.blocks[1].minStateId=2;assert.throws(()=>createMinecraftBlockRules(gap),error('invalidBlockRules'));
  const accessor=structuredClone(input);Object.defineProperty(accessor.blocks[1],'hardness',{get(){throw Error('must not run');}});
  assert.throws(()=>createMinecraftBlockRules(accessor),error('invalidBlockRules'));
  const shape=structuredClone(input);shape.collisionShapes.shapes[1][0][3]=Infinity;
  assert.throws(()=>createMinecraftBlockRules(shape),error('invalidBlockShape'));
});

test('40组官方坐标偏移参考包含正负编码极值和int32乘法溢出',()=>{
  assert.equal(offsets.length,40);
  for(const row of offsets) {
    const actual=rules.collisionAt(row.stateId,row.position,null);assert.ok(actual.boxes);
    const expected=row.boxes.map(/** @param {number[]} box */box=>({minX:box[0],minY:box[1],minZ:box[2],maxX:box[3],maxY:box[4],maxZ:box[5]}));
    assert.equal(digest(actual.boxes),digest(expected),'offset '+row.stateId+' '+JSON.stringify(row.position));
  }
});

test('公开Version类只复制必要自身数据；比较方法和继承字段不进入规则',()=>{
  class Version {constructor(){Object.assign(this,input.version);this['>=']=()=>{throw Error('must not run');};}}
  const data=createMinecraftBlockRules({...input,version:new Version()});
  assert.equal(data.stateById(1).name,'minecraft:stone');
  const inherited=Object.create(input.version);
  assert.throws(()=>createMinecraftBlockRules({...input,version:inherited}),error('invalidBlockRules'));
});
