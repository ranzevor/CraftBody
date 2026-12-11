import { WireReadError } from './wireCursor.js';
import { prepareMetadataEntry } from './metadataWire.js';
import { prepareParticleWire, validateParticleTypes } from './particleWire.js';

/** @typedef {{kind:string,[key:string]:any}} WireSchemaNode */
/** @typedef {{value:Record<string,any>,parent:WireScope|null}} WireScope */
/** @typedef {WireSchemaNode} Node */
/** @typedef {WireScope} Scope */

const natives = new Set(['i8','u8','i16','u16','i32','i64','f32','f64','varint','varlong','bool','UUID','void','restBuffer','anonymousNbt','anonOptionalNbt']);
const maxSchemaNodes = 65536;

/** @param {string} message @returns {never} */
function invalidSchema(message) { throw new WireReadError('invalidSchema', message); }
/** @param {unknown} value @returns {Record<string,any>} */
function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidSchema('协议描述符需要对象。');
  return /** @type {Record<string,any>} */ (value);
}
/** @param {unknown} value @returns {string} */
function fieldName(value) {
  if (typeof value !== 'string' || !value || value.includes('/')) invalidSchema('协议字段名称无效。');
  return /** @type {string} */ (value);
}
/** @param {unknown} value @returns {readonly string[]} */
function fieldPath(value) {
  if (typeof value !== 'string' || !value) invalidSchema('协议字段路径无效。');
  const parts = /** @type {string} */ (value).split('/');
  let named = false;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' && named) invalidSchema('协议相对字段路径无效。');
    if (part !== '..') named = true;
  }
  if (!named) invalidSchema('协议字段路径缺少字段。');
  return Object.freeze(parts.slice());
}

/** @param {any} type */
function slotPayload(type) {
  const fields=Array.isArray(type)&&type[0]==='container'?type[1]:null;
  const count=fields?.[0];
  const branch=fields?.[1];
  const selector=Array.isArray(branch?.type)&&branch.type[0]==='switch'?branch.type[1]:null;
  const payload=selector?.default;
  const rows=Array.isArray(payload)&&payload[0]==='container'?payload[1]:null;
  const simple=['itemId','addedComponentCount','removedComponentCount'];
  const added=rows?.[3];
  const removed=rows?.[4];
  const addedArgs=Array.isArray(added?.type)&&added.type[0]==='array'?added.type[1]:null;
  const removedArgs=Array.isArray(removed?.type)&&removed.type[0]==='array'?removed.type[1]:null;
  const removedFields=Array.isArray(removedArgs?.type)&&removedArgs.type[0]==='container'?removedArgs.type[1]:null;
  if(!Array.isArray(fields)||fields.length!==2||count?.name!=='itemCount'||count.type!=='varint'||count.anon||
    branch?.anon!==true||branch.name!==undefined||selector?.compareTo!=='itemCount'||
    !selector.fields||Object.keys(selector.fields).length!==1||selector.fields['0']!=='void'||
    !Array.isArray(rows)||rows.length!==5||simple.some((name,index)=>rows[index]?.name!==name||rows[index].type!=='varint'||rows[index].anon)||
    added?.name!=='components'||added.anon||addedArgs?.count!=='addedComponentCount'||addedArgs.countType!==undefined||addedArgs.type!=='SlotComponent'||
    removed?.name!=='removeComponents'||removed.anon||removedArgs?.count!=='removedComponentCount'||removedArgs.countType!==undefined||
    !Array.isArray(removedFields)||removedFields.length!==1||removedFields[0]?.name!=='type'||removedFields[0].type!=='SlotComponentType'||removedFields[0].anon)
    invalidSchema('Slot 描述符不符合 Java 1.21.1 可空物品定义。');
  return payload;
}

/** @param {Record<string,any>} types @param {any} root */
export function compileWireSchema(types, root) {
  record(types);
  /** @type {Map<string,Node>} */ const named = new Map();
  /** @type {WeakMap<object,Node>} */ const descriptors = new WeakMap();
  /** @type {{node:Node,type:any}[]} */ const pending = [];
  /** @type {Node[]} */ const nodes = [];
  /** @param {Node} node */
  function add(node) {
    if (nodes.length >= maxSchemaNodes) invalidSchema('协议描述符数量超过上限。');
    nodes.push(node);
    return node;
  }
  /** @param {any} type @returns {Node} */
  function ref(type) {
    if (type === undefined) return invalidSchema('协议字段缺少类型定义。');
    if (typeof type === 'string') {
      const existing = named.get(type);
      if (existing) return existing;
      const declared = Object.hasOwn(types, type) ? types[type] : 'native';
      if (declared === 'native') {
        if (!natives.has(type)) invalidSchema('包表使用未支持的原生协议类型：' + type);
        const node = add({kind:type});
        named.set(type, node);
        return node;
      }
      if(type==='Slot') {
        const payload=slotPayload(declared);
        const node=add({kind:'slot'});
        named.set(type,node);
        node.type=ref(payload);
        return node;
      }
      if(type==='Particle')validateParticleTypes(types);
      const node = add({kind:'ref'});
      named.set(type, node);
      pending.push({node,type:type==='entityMetadataEntry'?prepareMetadataEntry(declared):type==='Particle'?prepareParticleWire(declared):declared});
      return node;
    }
    if (!Array.isArray(type) || type.length !== 2 || typeof type[0] !== 'string') invalidSchema('协议类型描述符无效。');
    const existing = descriptors.get(type);
    if (existing) return existing;
    const node = add({kind:'ref'});
    descriptors.set(type, node);
    pending.push({node,type});
    return node;
  }
  /** @param {Record<string,any>} args */
  function length(args) {
    if (Object.hasOwn(args,'countType')) {
      if (args.countType !== 'varint' || Object.hasOwn(args,'count')) invalidSchema('集合计数类型不符合固定版本。');
      return {lengthKind:'varint'};
    }
    if (typeof args.count === 'number' && Number.isSafeInteger(args.count) && args.count >= 0) return {lengthKind:'fixed',count:args.count};
    if (typeof args.count === 'string') return {lengthKind:'path',path:fieldPath(args.count)};
    return invalidSchema('集合缺少有效计数声明。');
  }
  /** @param {any} type @returns {Node} */
  function shape(type) {
    if (typeof type === 'string') return ref(type);
    const [kind,raw] = type;
    if (kind === 'container') {
      if (!Array.isArray(raw)) invalidSchema('容器字段需要数组。');
      const seen = new Set();
      const fields = raw.map(field => {
        record(field);
        const name = field.anon ? null : fieldName(field.name);
        if (name !== null && seen.has(name)) invalidSchema('容器字段名称重复。');
        if (name !== null) seen.add(name);
        return Object.freeze({name,type:ref(field.type)});
      });
      return add({kind,fields:Object.freeze(fields)});
    }
    if (kind === 'option') return add({kind,type:ref(raw)});
    if (kind === 'bitfield') {
      if (!Array.isArray(raw) || !raw.length) invalidSchema('位字段需要非空声明。');
      const names = new Set();
      let bits = 0;
      const fields = raw.map(field => {
        record(field);
        const name = fieldName(field.name);
        if (names.has(name) || !Number.isSafeInteger(field.size) || field.size < 1 || field.size > 64 || typeof field.signed !== 'boolean') invalidSchema('位字段名称、宽度或符号无效。');
        names.add(name); bits += field.size;
        return Object.freeze({name,size:field.size,signed:field.signed});
      });
      if (![8,32,64].includes(bits)) invalidSchema('位字段总宽度不符合固定版本。');
      return add({kind,fields:Object.freeze(fields),bits});
    }
    const args = record(raw);
    if(kind==='particleItem'||kind==='recipeItem'){
      const particle=kind==='particleItem';
      return add({kind:'requiredItem',type:ref(args.type),errorCode:particle?'invalidParticleItem':'invalidRecipeItem',
        message:particle?'物品粒子需要非空且不是空气的物品。':'配方列举的原料和静态产物需要非空且不是空气的物品。'});
    }
    if(kind==='particleBlockState') {if(Reflect.ownKeys(args).length)invalidSchema('块粒子节点不能包含附加定义。');return add({kind});}
    if(kind==='compoundNbt') {
      if(Reflect.ownKeys(args).length)invalidSchema('Compound节点不能包含附加定义。');
      return add({kind});
    }
    if (['array','buffer','pstring'].includes(kind)) {
      const sizing = length(args);
      if (kind === 'pstring' && sizing.lengthKind !== 'varint') invalidSchema('字符串计数必须符合1.21.1 VarInt定义。');
      return add({kind,...sizing,...(kind === 'array' ? {type:ref(args.type)} : {})});
    }
    if (kind === 'switch' || kind === 'mapper') {
      const source = record(kind === 'switch' ? args.fields : args.mappings);
      const branches = Object.create(null);
      for (const [key,value] of Object.entries(source)) {
        if (kind === 'mapper' && !['string','number','boolean'].includes(typeof value)) invalidSchema('映射结果必须为标量。');
        const canonical = kind === 'mapper' && /^(?:-?[0-9]+|0x[0-9a-f]+)$/i.test(key) ? String(Number(key)) : key;
        if (Object.hasOwn(branches,canonical)) invalidSchema('协议映射键重复。');
        branches[canonical] = kind === 'mapper' ? value : ref(value);
      }
      Object.freeze(branches);
      return add(kind === 'mapper' ? {kind,type:ref(args.type),mappings:branches,rejectUnknown:args.rejectUnknown===true,unknownErrorCode:typeof args.unknownErrorCode==='string'?args.unknownErrorCode:'unknownMetadataSerializer'} : {kind,path:fieldPath(args.compareTo),fields:branches,default:Object.hasOwn(args,'default') ? ref(args.default) : ref('void')});
    }
    if (kind === 'bitflags') {
      if (args.type !== 'u8' || !Array.isArray(args.flags) || args.flags.length > 8) invalidSchema('位标记声明不符合固定版本。');
      const flags = args.flags.map(fieldName);
      if (new Set(flags).size !== flags.length || flags.includes('_value')) invalidSchema('位标记名称重复或占用保留字段。');
      return add({kind,flags:Object.freeze(flags)});
    }
    if (kind === 'registryEntryHolder') return add({kind,baseName:fieldName(args.baseName),otherwiseName:fieldName(record(args.otherwise).name),type:ref(args.otherwise.type)});
    if (kind === 'registryEntryHolderSet') return add({kind,baseName:fieldName(record(args.base).name),otherwiseName:fieldName(record(args.otherwise).name),baseType:ref(args.base.type),type:ref(args.otherwise.type)});
    if (kind === 'entityMetadataLoop') {
      if (args.endVal !== 255) invalidSchema('实体元数据终止值不符合固定版本。');
      return add({kind,type:ref(args.type)});
    }
    if (kind === 'topBitSetTerminatedArray') return add({kind,type:ref(args.type)});
    return invalidSchema('包表使用未支持的结构协议类型：' + kind);
  }
  const entry = ref(root);
  for (let index = 0; index < pending.length; index += 1) pending[index].node.target = shape(pending[index].type);
  /** @type {Map<Node,Node[]>} */const parents=new Map(nodes.map(node=>[node,[]]));
  /** @type {Node[]} */const slotNodes=[];
  /** @type {Node[]} */const mappingNodes=[];
  for(const node of nodes) {
    node.containsSlot=node.kind==='slot';if(node.containsSlot)slotNodes.push(node);
    node.containsMapping=node.kind==='mapper'||node.kind==='bitflags'||['compoundNbt','requiredItem','particleBlockState'].includes(node.kind);if(node.containsMapping)mappingNodes.push(node);
    /** @type {Node[]} */let children=[];
    switch(node.kind) {
      case 'ref':children=[node.target];break;
      case 'container':children=node.fields.map(/** @param {any} field */field=>field.type);break;
      case 'switch':children=[...Object.values(node.fields),node.default];break;
      case 'registryEntryHolderSet':children=[node.type,node.baseType];break;
      default:if(node.type)children=[node.type];
    }
    for(const child of children)parents.get(child)?.push(node);
  }
  /** @param {Node[]} queue @param {string} key */
  function markParents(queue,key) {
    for(let index=0;index<queue.length;index++)for(const parent of parents.get(queue[index])??[]) {
      if(!parent[key]){parent[key]=true;queue.push(parent);}
    }
  }
  markParents(slotNodes,'containsSlot');markParents(mappingNodes,'containsMapping');
  for (const node of nodes) Object.freeze(node);
  return entry;
}

/** @param {Scope|null} scope @param {readonly string[]} path */
export function selectWireField(scope,path) {
  let current = scope;
  let index = 0;
  while (path[index] === '..') { current = current?.parent ?? null; index += 1; }
  let value = current?.value;
  for (; index < path.length; index += 1) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value,path[index])) throw new WireReadError('missingSelector','协议条件引用了尚未读取的字段。');
    value = value[path[index]];
  }
  return value;
}
