import assert from 'node:assert/strict';
import { componentStyleEmpty,isComponentStyleEmpty,componentStyleFont,componentStyleFlag } from '../../src/adapters/minecraft/componentStyle.js';

/** @param {string} message @param {string} mode */
export function mappedMessage(message,mode) {
  return message.split('; ').map(part=>{
    if(part==='Not a number')return 'NBT 字段需要数值 Tag。';
    if(part.startsWith('Not a boolean: '))return 'JSON 字段需要 Boolean。';
    if(part.startsWith('Color value out of range: '))return '颜色 RGB 值必须在 0 至 0xFFFFFF 内。';
    if(part.startsWith('Invalid color name: '))return '颜色名称无效。';
    if(part.startsWith('Not a string'))return mode==='json'?'JSON 字段需要 String。':'NBT 字段需要 StringTag。';
    if(part.startsWith('Action not allowed: ')||part.startsWith('Unknown element name:'))return '点击动作不允许从组件输入。';
    if(part.startsWith('Not a JSON object: '))return 'JSON 字段需要映射。';
    if(part.startsWith('Not a map: '))return 'NBT 字段需要 CompoundTag。';
    if(part.startsWith('No key value in MapLike[')||part.startsWith('No key action in MapLike['))return '组件 CODEC 缺少必需字段。';
    if(part.startsWith('Not a valid resource location: '))return 'Style font 的资源名称无效。';
    assert.fail('未核定的Style消息分类：'+part);
  }).join('; ');
}
/** @param {unknown} value @param {any} expected @param {import('../../src/adapters/minecraft/componentDecodeBudget.js').ComponentDecodeBudget} budget @param {string} name */
export function snapshot(value,expected,budget,name) {
  const actual=/** @type {import('../../src/adapters/minecraft/componentStyle.js').ComponentStyle} */(value);
  assert.ok(Object.isFrozen(actual),name);assert.equal(expected.hoverEvent,null,name);
  assert.deepEqual(actual,{
    color:expected.color===null?null:{value:expected.color.rgb,name:expected.color.name?.value??null},
    bold:expected.bold,italic:expected.italic,underlined:expected.underlined,
    strikethrough:expected.strikethrough,obfuscated:expected.obfuscated,
    clickEvent:expected.clickEvent===null?null:{action:expected.clickEvent.action.name.value,value:expected.clickEvent.value.value},
    hoverEvent:null,insertion:expected.insertion?.value??null,font:expected.font?.value??null,
  },name);
  assert.equal(actual===componentStyleEmpty(budget),expected.emptyIdentity,name);
  assert.equal(isComponentStyleEmpty(actual,budget),expected.isEmpty,name);
  assert.equal(componentStyleFont(actual,budget),expected.effectiveFont.value,name);
  for(const flag of /** @type {const} */(['bold','italic','underlined','strikethrough','obfuscated'])) {
    assert.equal(componentStyleFlag(actual,flag,budget),expected.effectiveFlags[flag],name);
  }
  for(const [actualText,reference] of [[actual.insertion,expected.insertion],[actual.font,expected.font],
    [actual.clickEvent?.value,expected.clickEvent?.value]])if(reference) {
    const text=/** @type {string} */(actualText);
    assert.deepEqual(Array.from({length:text.length},(_,index)=>text.charCodeAt(index)),reference.units,name);
  }
}
