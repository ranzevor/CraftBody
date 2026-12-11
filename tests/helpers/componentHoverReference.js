import assert from 'node:assert/strict';
import { requireComponentDomain,componentDomainCollapsedText } from '../../src/adapters/minecraft/componentDomain.js';
import { requireComponentHoverEvent,requireComponentHoverEntity } from '../../src/adapters/minecraft/componentHover.js';
import { requireComponentStyle,componentStyleEmpty,isComponentStyleEmpty,componentStyleFont,componentStyleFlag } from '../../src/adapters/minecraft/componentStyle.js';
import { formatComponentNumber } from '../../src/adapters/minecraft/componentNumberText.js';

/** @typedef {import('../../src/adapters/minecraft/componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @param {unknown} value @param {any} reference @param {Budget} budget @param {string} name */
export function hover(value,reference,budget,name) {
  const actual=requireComponentHoverEvent(value,budget);
  assert.ok(Object.isFrozen(actual),name);assert.deepEqual(Object.keys(actual),['action','value'],name);
  assert.equal(actual.action,reference.action,name);assert.equal(reference.allowedFromServer,true,name);
  if(actual.action==='show_text')component(actual.value,reference.value,budget,name);
  else {
    const entity=requireComponentHoverEntity(actual.value,budget),expected=reference.value;
    assert.ok(Object.isFrozen(entity),name);assert.deepEqual(Object.keys(entity),['type','id','name'],name);
    assert.equal(entity.type,expected.type,name);assert.equal(entity.id,expected.id,name);
    if(entity.name===null)assert.equal(expected.name,null,name);else component(entity.name,expected.name,budget,name);
  }
}
/** @param {unknown} value @param {any} expected @param {Budget} budget @param {string} name */
export function style(value,expected,budget,name) {
  const actual=requireComponentStyle(value,budget);assert.ok(Object.isFrozen(actual),name);
  const keys=['color','bold','italic','underlined','strikethrough','obfuscated','clickEvent','hoverEvent','insertion','font'];
  assert.deepEqual(Object.keys(actual),keys,name);
  assert.deepEqual(actual.color,expected.color===null?null:{value:expected.color.rgb,name:expected.color.name?.value??null},name);
  for(const flag of /** @type {const} */(['bold','italic','underlined','strikethrough','obfuscated'])) {
    assert.equal(actual[flag],expected[flag],name);assert.equal(componentStyleFlag(actual,flag,budget),expected.effectiveFlags[flag],name);
  }
  assert.deepEqual(actual.clickEvent,expected.clickEvent===null?null:{action:expected.clickEvent.action.name.value,value:expected.clickEvent.value.value},name);
  if(actual.hoverEvent===null)assert.equal(expected.hoverEvent,null,name);else hover(actual.hoverEvent,expected.hoverEvent,budget,name);
  assert.equal(actual.insertion,expected.insertion?.value??null,name);assert.equal(actual.font,expected.font?.value??null,name);
  assert.equal(actual===componentStyleEmpty(budget),expected.emptyIdentity,name);assert.equal(isComponentStyleEmpty(actual,budget),expected.isEmpty,name);
  assert.equal(componentStyleFont(actual,budget),expected.effectiveFont.value,name);
  for(const [text,raw] of [[actual.insertion,expected.insertion],[actual.font,expected.font],[actual.clickEvent?.value,expected.clickEvent?.value]])if(raw) {
    const input=/** @type {string} */(text);assert.deepEqual(Array.from({length:input.length},(_,i)=>input.charCodeAt(i)),raw.units,name);
  }
}
/** @param {unknown} value @param {any} expected @param {Budget} budget @param {string} name */
export function component(value,expected,budget,name) {
  const actual=requireComponentDomain(value,budget);
  assert.ok(Object.isFrozen(actual)&&Object.isFrozen(actual.contents)&&Object.isFrozen(actual.siblings),name);
  assert.deepEqual(Object.keys(actual),['contents','style','siblings'],name);
  assert.equal(componentDomainCollapsedText(actual,budget),expected.collapsedText,name);style(actual.style,expected.style,budget,name);
  const content=actual.contents,ref=expected.contents;assert.deepEqual(Object.keys(content).sort(),Object.keys(ref).sort(),name);
  for(const [key,entry] of Object.entries(content)) {
    if(key==='separator'){if(entry===null)assert.equal(ref.separator,null,name);else component(entry,ref.separator,budget,name);}
    else if(key==='with'){
      const values=/** @type {readonly any[]} */(entry);assert.ok(Object.isFrozen(values),name);assert.equal(values.length,ref.with.length,name);
      values.forEach((item,i)=>{
        if(Object.hasOwn(item,'contents'))component(item,ref.with[i],budget,name);
        else {
          assert.ok(Object.isFrozen(item),name);assert.equal(item.type,ref.with[i].type,name);
          assert.equal(item.type==='string'||item.type==='boolean'?item.value:formatComponentNumber(item.type,item.value,budget),ref.with[i].value,name);
          if(ref.with[i].bits!==undefined&&!Number.isNaN(item.value)){
            const bytes=Buffer.alloc(item.type==='float'?4:8);if(item.type==='float')bytes.writeFloatBE(item.value);else bytes.writeDoubleBE(item.value);
            assert.equal(bytes.toString('hex'),ref.with[i].bits,name);
          }
        }
      });
    }else if(key==='source'){
      const source=/** @type {Record<string,unknown>} */(entry);assert.ok(Object.isFrozen(source),name);assert.deepEqual(Object.keys(source).sort(),Object.keys(ref.source).sort(),name);
      for(const [field,part] of Object.entries(source))assert.deepEqual(field.startsWith('compiled')?part!==null:part,ref.source[field],name);
    }else if(key.startsWith('compiled')){assert.equal(entry!==null,ref[key],name);if(entry!==null)assert.ok(Object.isFrozen(entry),name);}
    else assert.deepEqual(entry,ref[key],name);
  }
  assert.equal(actual.siblings.length,expected.siblings.length,name);
  actual.siblings.forEach((child,i)=>component(child,expected.siblings[i],budget,name));
}

/** 两种语言的叶错误归一到相同契约类别，保留Either和record的顺序。 @param {string} text @returns {string[]} */
export function messageSequence(text) {
  /** @type {string[]} */const result=[];let cursor=0;
  const first='Failed to parse either. First: ',second='; Second: ';
  while(cursor<text.length){
    if(text.startsWith(first,cursor)){result.push('either');cursor+=first.length;continue;}
    if(text.startsWith(second,cursor)){result.push('second');cursor+=second.length;continue;}
    if(text.startsWith('; ',cursor)){result.push('record');cursor+=2;continue;}
    let end=cursor,depth=0,quote='',escaped=false;
    for(;end<text.length;end++){
      const c=text[end];
      if(quote){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c===quote)quote='';continue;}
      if(c==='"'||c==="'"){quote=c;continue;}
      if(c==='['||c==='{')depth++;else if(c===']'||c==='}')depth--;
      if(c===';'&&depth===0&&text[end+1]===' ')break;
    }
    const atom=text.slice(cursor,end);
    /** @type {string|undefined} */let token;
    const rules=[
      [/^(?:No key .* in MapLike\[|Input does not contain a key \[|组件 CODEC 缺少必需字段。)/,'required'],
      [/^(?:Unknown element name:|悬浮动作不允许从组件输入。)/,'hoverAction'],
      [/^(?:Not a string|(?:JSON 字段需要 String|NBT 字段需要 StringTag)\。)/,'string'],
      [/^(?:Not a boolean:|JSON 字段需要 Boolean。)/,'boolean'],
      [/^(?:Not a number|Some elements are not ints:|(?:JSON 字段需要 Number|NBT 字段需要数值 Tag)\。)/,'number'],
      [/^(?:Not a json array:|Not a list|(?:JSON 字段需要列表|NBT 字段需要 ListTag 或 byte\/int\/long 数组)\。)/,'list'],
      [/^(?:Not a JSON object:|Not a map:|(?:JSON 字段需要映射|NBT 字段需要 CompoundTag)\。)/,'map'],
      [/^(?:This value needs to be parsed as component|翻译参数需要字符串、布尔值、数值或组件。)/,'argument'],
      [/^(?:No matching codec found|组件字段没有匹配的解码分支。)/,'fuzzy'],
      [/^(?:List must have contents|Unexpected empty list of components|组件列表需要至少一项。)/,'emptyList'],
      [/^(?:Invalid UUID |UUID字符串无效。)/,'uuid'],
      [/^Input is not a list of 4 ints/,'uuidLength'],
      [/^(?:Unknown registry key in ResourceKey\[|实体悬浮信息的类型未注册。)/,'entityRegistry'],
      [/^(?:Not a valid resource location:|Style font 的资源名称无效。|实体悬浮信息的类型名称无效。)/,'resource'],
      [/^(?:Invalid color name:|颜色名称无效。)/,'color'],
      [/^(?:旧式实体悬浮信息的类型名称无效。|Failed to parse tooltip: Non \[)/,'legacyResource'],
      [/^(?:旧式实体悬浮信息的 UUID 无效。|Failed to parse tooltip: Invalid UUID)/,'legacyUuid'],
      [/^(?:旧式实体悬浮信息的名称 JSON 无效。|Failed to parse tooltip: java.io.EOFException)/,'legacyJson'],
      [/^(?:旧式实体悬浮信息的名称数值无法转换。|Failed to parse tooltip: Too many nonzero exponent digits)/,'legacyNumber'],
      [/^(?:旧式实体悬浮信息的名称包含 Java null。|Failed to parse tooltip: Cannot invoke)/,'legacyNull'],
      [/^(?:旧式实体悬浮信息的名称表达式超出范围。|Failed to parse tooltip: Index .* out of bounds)/,'legacyBounds'],
      [/^(?:旧式实体悬浮信息的 SNBT 无效。|Failed to parse tooltip: (?:Expected |Unexpected trailing data|Can't insert|parsing.expected))/,'legacySnbt'],
    ];
    for(const [pattern,category] of rules)if(/** @type {RegExp} */(pattern).test(atom)){token=/** @type {string} */(category);break;}
    assert.ok(token,'未核定的Hover错误类别：'+atom);result.push(token);cursor=end;
  }
  return result;
}
