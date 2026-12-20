import { randomUUID } from 'node:crypto';
import { types } from 'node:util';
import { snapshotBoundedJson } from './bounded-json.js';
import { playerCatalog } from './player-catalog.js';

/** 小帧按共同参数分组。oneOf 只让成功分支声明字段，未被该分支和公共规则覆盖的字段全部拒绝。
 * @param {any} input */
function worldInput(input){
  const {roleRef,shape,limit,cursor,species,name}=input.properties;
  // 根层保留 intent 必填约束。每个分支都已声明并限定该字段。
  if(input.properties.intent!==true)throw new TypeError('世界观察的公共意图约束已改变。');
  const branches=Object.fromEntries(input.oneOf.map((/** @type {any} */ option)=>[option.properties.intent.const,option]));
  /** @param {string} key */
  function fields(key){
    const {intent,roleRef,...rest}=branches[key].properties;
    return rest;
  }
  /** @param {string|string[]} key @param {Record<string,any>} [rest] @param {string[]} [required] */
  function branch(key,rest={},required=[]){
    return {properties:{intent:Array.isArray(key)?{enum:key}:{const:key},...rest},...(required.length?{required}:{})};
  }
  const {x,y,z}=input.else.properties;
  const {radius,verticalRadius,keyword,names}=fields('blocks');
  const {nearest,block}=fields('resolve');
  const {category,verticalRadius:height,radius:range}=fields('entities');
  const {$dynamicAnchor,...entityRadius}=range;
  const [sphere,vertical]=input.else.oneOf;
  if(input.else.oneOf.length!==2||JSON.stringify(vertical)!==JSON.stringify({properties:{verticalRadius:{}},required:['verticalRadius']}))
    throw new TypeError('世界扫描的高度条件已改变。');
  // 两种扫描已各自声明高度及范围。用“不能缺少高度”保留与球形互斥的必填条件。
  const scan={type:'object',properties:{shape,radius:{},limit,cursor:{$ref:'#c'}},required:['shape','radius'],
    oneOf:[sphere,{not:{properties:{verticalRadius:false}}}],$dynamicAnchor:'a'};
  const position=branches.block.required;
  const region=fields('region');
  const build=fields('build_preview');
  const {requireReach,requireVisibleReference,avoidHazards,avoidEntities,requireSafeSupport,...filters}=build;
  if(![requireReach,requireVisibleReference,avoidHazards,avoidEntities,requireSafeSupport].every(rule=>rule.type==='boolean'&&
    Object.keys(rule).length===1))throw new TypeError('放置候选筛选规则不符。');
  return {type:'object',properties:{roleRef},required:input.required,unevaluatedProperties:false,oneOf:[
    branch('danger'),branch('entity',{entityRef:cursor},branches.entity.required),
    branch('route_preview',fields('route_preview'),position),
    {properties:{x,y:{...y,$dynamicAnchor:'y'},z},required:position,oneOf:[
      branch(['block','redstone','workstation']),branch('interaction',{face:fields('interaction').face}),
      branch('resolve',{nearest,radius,block},['block']),
      {...branch('blocks',{names,keyword,radius,verticalRadius}),allOf:[scan],dependentSchemas:branches.blocks.dependentSchemas}
    ]},
    {properties:{species,name,radius:entityRadius},oneOf:[
      branch('resolve',{nearest,species:{}},['species']),
      {...branch('entities',{verticalRadius:height,category}),$ref:'#a'}
    ]},
    {...branch('region',{...region,x:{$ref:'#s'},y:{$ref:'#y'},z:{$ref:'#s'},cursor:{$ref:'#c'}}),
      dependentRequired:branches.region.dependentRequired},
    branch('lighting_preview',{...fields('lighting_preview'),cursor:{$ref:'#c'}}),
    {...branch('build_preview',{...filters,cursor:{$ref:'#c'}}),
      patternProperties:{'^(require(Reach|VisibleReference|SafeSupport)|avoid(Hazards|Entities))$':requireReach}}
  ]};
}

/** 两类操作把相同的引用约束提到公共层。仅允许字段和必填集合相同的意图合并，
 * 控制操作的 operationRef 只在原本接受该字段的分支内声明。
 * @param {any} input */
function operationInput(input){
  const {oneOf,patternProperties,...schema}=input;
  const reference=patternProperties?.['Ref$']??oneOf[0].properties.roleRef;
  const shared=JSON.stringify(reference),link={$ref:'#r'};
  if(patternProperties&&(!patternProperties['Ref$']||Object.keys(patternProperties).length!==1)||
    Object.keys(schema.properties??{}).some(key=>key!=='intent'))return input;
  /** @type {Map<string,{targeted:boolean,intents:string[],fields:Record<string,any>,required:string[]}>} */
  const groups=new Map();
  for(const option of oneOf){
    const {properties,required=[],additionalProperties,type,description,...conditions}=option;
    const {intent,roleRef,...fields}=properties;
    // 新的条件或不同的分支约束仍按完整契约发布，不能通过分组丢失。
    if(additionalProperties!==false||type!==undefined&&type!=='object'||Object.keys(conditions).length||
      description!==oneOf[0].description||typeof intent.const!=='string'||Object.keys(intent).length!==1||
      !schema.required?.includes('intent')&&!required.includes('intent'))return input;
    const targeted=!!patternProperties&&Object.hasOwn(fields,'operationRef');
    if(patternProperties){
      if(JSON.stringify(roleRef)!=='{}'||Object.keys(fields).some(key=>key.endsWith('Ref')&&key!=='operationRef')||
        targeted&&JSON.stringify(fields.operationRef)!=='{}')return input;
      if(targeted&&!required.includes('operationRef'))delete fields.operationRef;
    }else{
      if(JSON.stringify(roleRef)!==shared)return input;
      for(const [key,rule] of Object.entries(fields))if(JSON.stringify(rule)===shared)fields[key]=link;
    }
    const needed=required.filter((/** @type {string} */ key)=>key!=='intent');
    const key=JSON.stringify([targeted,fields,needed]);
    const group=groups.get(key);
    if(group)group.intents.push(intent.const);
    else groups.set(key,{targeted,intents:[intent.const],fields,required:needed});
  }
  /** @typedef {{properties:Record<string,unknown>,required?:string[]}} Branch */
  /** @type {Branch[]} */const plain=[];
  /** @type {Branch[]} */const targeted=[];
  for(const group of groups.values()){
    const {intents,fields,required}=group;
    const intent=intents.length===1?{const:intents[0]}:{enum:intents};
    (group.targeted?targeted:plain).push({properties:{intent,...fields},...(required.length?{required}:{})});
  }
  if(targeted.length){
    // operationRef 的值域对所有接受该字段的控制相同，其他控制仍逐一禁止。
    for(const variant of plain)variant.properties.operationRef=false;
    for(const variant of targeted)delete variant.properties.operationRef;
  }
  const variants=[...plain,...targeted];
  // 不带 intent 时，无条件分支必匹配。另有互补的禁止和必填引用分支，oneOf 一定拒绝。
  const disjoint=targeted.length&&Object.keys(schema).every(k=>['type','required','properties'].includes(k))&&
    schema.required?.length===1&&schema.required[0]==='intent'&&
    JSON.stringify(schema.properties?.intent)==='{}'&&
    plain.some(v=>!v.required&&Object.keys(v.properties).length===2&&v.properties.operationRef===false)&&
    targeted.some(v=>!v.required&&Object.keys(v.properties).length===1)&&
    targeted.some(v=>v.required?.length===1&&v.required[0]==='operationRef'&&Object.keys(v.properties).length===1);
  if(disjoint){
    delete schema.required;delete schema.properties;
    return {...schema,patternProperties:{'^(role|operation)Ref$':reference},unevaluatedProperties:false,oneOf:variants};
  }
  return {...schema,required:schema.required??['intent'],properties:{intent:schema.properties?.intent??{},
    roleRef:{...reference,$dynamicAnchor:'r'},...(targeted.length?{operationRef:link}:{})},
    unevaluatedProperties:false,oneOf:variants};
}

/** 方块操作在目录外层定义共同范围，各分支决定哪些字段可用。先恢复每个分支的实际约束，
 * 再向上提取组内完全相同的规则，单独保留种植的面限制和红石的条件。
 * @param {any} input */
function blockInput(input){
  const {properties:shared,oneOf,...root}=input;
  if('if' in root||'then' in root||'else' in root||'unevaluatedProperties' in root)return input;
  const branches=new Map();
  for(const option of oneOf){
    const {properties,additionalProperties,required=[],...rest}=option;
    if(additionalProperties!==false||typeof properties.intent.const!=='string')return input;
    /** @type {Record<string,any>} */const fields={};
    /** @type {Record<string,unknown>} */const local={};
    for(const [key,rule] of Object.entries(properties)){
      const base=shared[key];
      if(base===undefined||base===true){fields[key]=rule;continue;}
      fields[key]=base;
      if(rule!==true&&!(base.type==='integer'&&JSON.stringify(rule)==='{"type":"integer"}'))local[key]=rule;
    }
    if(Object.keys(local).length)rest.allOf=[...(rest.allOf??[]),{properties:local}];
    branches.set(properties.intent.const,{properties:fields,...(required.length?{required:[...required]}:{}),...rest});
  }
  /** @param {...Record<string,any>} children */
  function group(...children){
    const first=children[0];
    /** @type {Record<string,any>} */const properties={};
    /** @type {string[]} */const required=[];
    /** @type {Record<string,any>} */const result={properties,oneOf:children};
    for(const [key,rule] of Object.entries(first.properties)){
      if(!children.every(child=>Object.hasOwn(child.properties,key)&&JSON.stringify(child.properties[key])===JSON.stringify(rule)))continue;
      properties[key]=rule;
      const needed=children.every(child=>child.required?.includes(key));
      if(needed)required.push(key);
      for(const child of children){
        if(needed){
          child.required=child.required.filter((/** @type {string} */ field)=>field!==key);
          if(!child.required.length)delete child.required;
        }
        // 子分支仍有必填条件时保留同层声明，实际值域由共同规则检查。
        if(child.required?.includes(key))child.properties[key]={};
        else delete child.properties[key];
      }
    }
    if(required.length)result.required=required;
    for(const key of ['description','dependentRequired','not']){
      if(!first[key]||!children.every(child=>JSON.stringify(child[key])===JSON.stringify(first[key])))continue;
      result[key]=first[key];
      for(const child of children)delete child[key];
    }
    return result;
  }
  const names=['dig','harvest','place','plant','interact','redstone','sleep','spawn_point','wake','treat'];
  if(oneOf.length!==names.length||!names.every(name=>branches.has(name)))return input;
  const block=Object.fromEntries(branches);
  if(!Array.isArray(block.redstone.allOf))return input;
  const place=group(block.place,block.plant),work=group(group(block.dig,block.harvest),group(block.treat,place));
  const exact=group(block.interact,group(block.redstone,work));
  const rest=group(block.sleep,block.spawn_point);
  const result=group(block.wake,group(rest,exact));
  // 红石条件会读取 operation。只在选中该意图后评估，避免其他分支的额外字段被视作已校验。
  result.if={properties:{intent:block.redstone.properties.intent}};
  result.then={allOf:block.redstone.allOf};
  delete block.redstone.allOf;
  if(work.properties.expectedState&&JSON.stringify(work.properties.expectedState)===JSON.stringify(place.properties.desiredState)){
    work.properties.expectedState={...work.properties.expectedState,$dynamicAnchor:'e'};
    place.properties.desiredState={$ref:'#e'};
  }
  result.properties.intent=shared.intent;
  return {...root,...result,unevaluatedProperties:false};
}

/** 小帧中复用规则查询完全相同的物品选择、工作站和操作引用约束。 @param {any} input */
function ruleInput(input){
  const result=JSON.parse(JSON.stringify(input));
  // intent 与角色引用由外层约束。游标只在允许续查的意图声明，封闭其余字段。
  const {cursor}=result.properties;
  delete result.properties.cursor;
  for(const branch of result.oneOf){
    if(branch.properties.cursor===true)branch.properties.cursor={...cursor};
    delete branch.properties.roleRef;
    delete branch.additionalProperties;
    if(branch.description==='可调用')delete branch.description;
  }
  result.unevaluatedProperties=false;
  /** @type {Map<string,{fields:any,key:string}[]>} */const uses=new Map();
  for(const fields of [result.properties,...result.oneOf.map((/** @type {any} */ v)=>v.properties)]){
    for(const [key,rule] of Object.entries(fields)){
      if(typeof rule!=='object')continue;
      const encoded=JSON.stringify(rule);
      const list=uses.get(encoded)??[];
      list.push({fields,key});uses.set(encoded,list);
    }
  }
  let n=0;
  for(const [text,list] of uses){
    if(list.length<2)continue;
    const name=n<26?String.fromCharCode(97+n):'r'+n,link={$ref:'#'+name};
    if((list.length-1)*(text.length-JSON.stringify(link).length)<JSON.stringify({$dynamicAnchor:name}).length)continue;
    const [first,...repeated]=list;
    first.fields[first.key].$dynamicAnchor=name;
    for(const {fields,key} of repeated)fields[key]={...link};
    n++;
  }
  return result;
}

const compactInputs=new Map([
  ['query_rules',ruleInput],
  ['observe_world',worldInput],
  ['operate_block',blockInput],
  ['inspect_operations',operationInput],
  ['control_operations',operationInput]
]);

/** 在应用生成目录时选定输入表示。分页器只切分列表，不改写应用给出的任何条目。
 * @param {readonly any[]} tools @param {number} maxBytes */
export function catalogForPage(tools,maxBytes){
  let changed=false;
  const entries=tools.map((tool,index)=>{
    const compact=compactInputs.get(tool.name);
    if(!compact)return tool;
    const page=index===tools.length-1?{tools:[tool]}:{tools:[tool],nextCursor:'0'.repeat(36)};
    if(Buffer.byteLength(JSON.stringify(page))<=maxBytes)return tool;
    const inputSchema=compact(tool.inputSchema);
    if(inputSchema===tool.inputSchema)return tool;
    changed=true;
    return snapshotBoundedJson({...tool,inputSchema});
  });
  return changed?Object.freeze(entries):tools;
}

/** 每个工具独立验证，目录页共用业务JSON上限；游标只在此目录实例中有效。
 * @param {unknown} input @param {{maxBytes?:number}} [options] */
export function createToolCatalogPages(input, { maxBytes = 65536 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 262144) throw new RangeError('工具目录页限额无效。');
  if (!Array.isArray(input) || types.isProxy(input) || Object.getPrototypeOf(input) !== Array.prototype || input.length !== playerCatalog.tools.length ||
      Reflect.ownKeys(input).some((key, index) => key !== (index < input.length ? String(index) : 'length')) || Reflect.ownKeys(input).length !== input.length + 1) throw new TypeError('玩家应用必须提供固定24工具目录。');
  const tools = playerCatalog.tools.map((expected, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw new TypeError('工具目录必须是普通数据数组。');
    const tool = snapshotBoundedJson(descriptor.value);
    if (!tool || typeof tool !== 'object' || Array.isArray(tool) || tool.name !== expected.name ||
        !tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema) ||
        Object.keys(tool).some(key => !['name', 'title', 'description', 'inputSchema', 'outputSchema', 'annotations', '_meta'].includes(key))) throw new TypeError('玩家工具元数据无效。');
    return tool;
  });
  /** @type {Map<string,Readonly<{tools:readonly any[],nextCursor?:string}>>} */ const pages = new Map();
  /** @type {Readonly<{tools:readonly any[],nextCursor?:string}>|null} */ let first = null;
  let offset = 0, capacity = false;
  /** @type {string|null} */ let currentCursor = null;
  while (offset < tools.length) {
    const nextCursor = randomUUID();
    /** @type {any[]} */ const selected = [];
    while (offset + selected.length < tools.length) {
      const candidate = [...selected, tools[offset + selected.length]];
      const more = offset + candidate.length < tools.length;
      try {
        // 为JSON-RPC/HTTP外壳保留节点和深度；字节预留由传输入口提供。
        snapshotBoundedJson({ tools: candidate, ...(more ? { nextCursor } : {}) }, { maxNodes: 4080, maxDepth: 30, maxBytes });
        selected.push(candidate[candidate.length - 1]);
      } catch (error) { if (!(error instanceof RangeError)) throw error; break; }
    }
    if (selected.length === 0) { capacity = true; pages.clear(); first = null; break; }
    offset += selected.length;
    const page = snapshotBoundedJson({ tools: selected, ...(offset < tools.length ? { nextCursor } : {}) }, { maxNodes: 4080, maxDepth: 30, maxBytes });
    if (currentCursor === null) first = page; else pages.set(currentCursor, page);
    currentCursor = nextCursor;
  }
  /** @param {unknown} [cursor] */
  function read(cursor) {
    if (cursor !== undefined && (typeof cursor !== 'string' || !pages.has(cursor))) throw new TypeError('工具目录游标无效。');
    if (capacity || first === null) throw new RangeError('单个工具说明超过当前传输限额。');
    return cursor === undefined ? first : /** @type {Readonly<{tools:readonly any[],nextCursor?:string}>} */ (pages.get(/** @type {string} */ (cursor)));
  }
  return Object.freeze({ read });
}
