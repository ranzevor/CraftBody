import { compileWireSchema, selectWireField } from './wireSchema.js';
import { createWireWriter, WireWriteError } from './wireWriter.js';
import { isNetworkItemWriteReference, requireNetworkItemWriter } from './networkItemEncoding.js';

/** @typedef {import('./wireSchema.js').WireSchemaNode} Node */
/** @typedef {import('./wireSchema.js').WireScope} Scope */
/** @typedef {{parent:ValuePath|null,key:string|number}} ValuePath */
/** @typedef {{kind:string,[key:string]:any}} Task */

/** @param {any} value */
function container(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new WireWriteError('invalidValue','物品路径的容器无效。');
  return value;
}

/** 包参数先安全复制；此端口约束可达Slot与metadata，其他标量使用注入端口契约。
 * @param {{types:Record<string,any>,root:any,itemWriter?:ReturnType<typeof import('./networkItemEncoding.js').createNetworkItemEncoding>['writer']}} options
 */
export function createSlotParameterValidator({types,root,itemWriter}) {
  if(itemWriter!==undefined)requireNetworkItemWriter(itemWriter);
  const entry=compileWireSchema(types,root);
  /** @param {any} input */
  function validate(input) {
    const budget=createWireWriter();
    /** @type {(readonly (string|number)[])[]} */const emptyPaths=[];
    /** @type {Task[]} */const stack=[{kind:'visit',type:entry,value:input,scope:null,path:null,assign:()=>{}}];
    /** @param {Node} type @param {any} value @param {Scope|null} scope @param {ValuePath|null} path @param {(value:any)=>void} assign */
    function visit(type,value,scope,path,assign) {stack.push({kind:'visit',type,value,scope,path,assign});}
    /** @param {ValuePath|null} path */
    function recordPath(path) {
      const result=[];
      for(let current=path;current;current=current.parent){budget.step();budget.node();result.push(current.key);}
      return Object.freeze(result.reverse());
    }
    while(stack.length) {
      budget.step();const task=/** @type {Task} */(stack.pop());
      if(task.kind==='container') {
        if(task.index===task.type.fields.length){task.assign(task.scope.value);continue;}
        const field=task.type.fields[task.index++];stack.push(task);
        visit(field.type,field.name===null?task.value:task.value[field.name],task.scope,
          field.name===null?task.path:{parent:task.path,key:field.name},normalized=>{
            if(field.name===null){if(normalized!==null&&normalized!==undefined)Object.assign(task.scope.value,container(normalized));}
            else task.scope.value[field.name]=normalized;
          });
        continue;
      }
      if(task.kind==='array') {
        if(task.index===task.value.length){task.assign(task.value);continue;}
        const index=task.index++;stack.push(task);
        visit(task.type,task.value[index],task.scope,{parent:task.path,key:index},()=>{});continue;
      }
      let node=/** @type {Node} */(task.type);
      while(node.kind==='ref'){budget.step();node=node.target;}
      budget.node();
      const scope=/** @type {Scope|null} */(task.scope);
      const path=/** @type {ValuePath|null} */(task.path);
      const value=task.value;const assign=/** @type {(value:any)=>void} */(task.assign);
      if(!node.containsSlot&&!node.containsMapping){assign(value);continue;}
      if(node.kind==='slot') {
        if(isNetworkItemWriteReference(value)) {
          if(!itemWriter)throw new WireWriteError('unboundItemWriter','物品编码器没有当前连接写端。');
          itemWriter.preserve(value);
          if(itemWriter.count(value)===0)emptyPaths.push(recordPath(path));
          assign(value);continue;
        }
        const slot=container(value);const itemCount=slot.itemCount;
        if(typeof itemCount!=='number'||!Number.isSafeInteger(itemCount)||itemCount<0||itemCount>2147483647)throw new WireWriteError('invalidInteger','物品数量必须为非负32位整数。');
        const slotScope={value:Object.assign(Object.create(null),{itemCount}),parent:scope};
        if(itemCount===0) {
          if(Reflect.ownKeys(slot).some(key=>key!=='itemCount'))throw new WireWriteError('invalidSlot','空物品只接受 itemCount=0。');
          emptyPaths.push(recordPath(path));assign(slotScope.value);
        } else visit(node.type,slot,slotScope,path,normalized=>assign(Object.assign(slotScope.value,normalized)));
        continue;
      }
      if(node.kind==='requiredItem') {
        const item=container(value);
        if(!Number.isInteger(item.itemCount)||item.itemCount<=0||item.itemCount>2147483647||!Number.isInteger(item.itemId)||item.itemId<=0||item.itemId>2147483647)throw new WireWriteError(node.errorCode,node.message);
        visit(node.type,item,scope,path,assign);continue;
      }
      if(node.kind==='particleBlockState') {
        if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>2147483647)throw new WireWriteError('invalidParticleBlockState','块粒子状态需要非负signed32编号。');assign(value);continue;
      }
      if(node.kind==='compoundNbt') {
        if(!value||typeof value!=='object'||value.type!=='compound')throw new WireWriteError('invalidNbtRoot','metadata Compound字段需要Compound根。');
        assign(value);continue;
      }
      if(node.kind==='container'){stack.push({kind:'container',type:node,value:container(value),scope:{value:Object.create(null),parent:scope},path,index:0,assign});continue;}
      if(node.kind==='switch') {
        const key=String(selectWireField(scope,node.path));visit(Object.hasOwn(node.fields,key)?node.fields[key]:node.default,value,scope,path,assign);continue;
      }
      if(node.kind==='mapper'){
        if(node.rejectUnknown&&!(typeof value==='number'&&Number.isInteger(value)&&Object.hasOwn(node.mappings,String(value)))
          &&!(typeof value==='string'&&Object.values(node.mappings).includes(value)))
          throw new WireWriteError(node.unknownErrorCode,'严格映射使用未注册的编号或名称。');
        visit(node.type,value,scope,path,normalized=>assign(Object.hasOwn(node.mappings,String(normalized))?node.mappings[String(normalized)]:normalized));continue;
      }
      if(node.kind==='bitflags') {
        const flags=container(value);let bits=flags._value;
        if(bits===undefined){bits=0;for(let index=0;index<node.flags.length;index++)if(flags[node.flags[index]])bits|=2**index;}
        const normalized=Object.assign(Object.create(null),{_value:bits});budget.node(node.flags.length+1);
        for(let index=0;index<node.flags.length;index++)normalized[node.flags[index]]=Boolean(bits&2**index);
        assign(normalized);continue;
      }
      if(node.kind==='option'){if(value!==undefined&&value!==null)visit(node.type,value,scope,path,assign);else assign(undefined);continue;}
      if(node.kind==='array'||node.kind==='entityMetadataLoop'||node.kind==='topBitSetTerminatedArray') {
        if(!Array.isArray(value))throw new WireWriteError('invalidValue','物品路径的数组无效。');
        budget.count(value.length);stack.push({kind:'array',type:node.type,value,scope,path,index:0,assign});continue;
      }
      if(node.kind==='registryEntryHolder') {
        const holder=container(value);
        if(holder[node.baseName]!==undefined)assign(holder);
        else visit(node.type,holder[node.otherwiseName],scope,{parent:path,key:node.otherwiseName},normalized=>assign({[node.otherwiseName]:normalized}));
        continue;
      }
      if(node.kind==='registryEntryHolderSet') {
        const holder=container(value);
        if(holder[node.baseName]!==undefined)visit(node.baseType,holder[node.baseName],scope,{parent:path,key:node.baseName},()=>assign(holder));
        else {
          const ids=holder[node.otherwiseName];
          if(!Array.isArray(ids))throw new WireWriteError('invalidValue','物品路径的注册集合无效。');
          budget.count(ids.length);stack.push({kind:'array',type:node.type,value:ids,scope,path:{parent:path,key:node.otherwiseName},index:0,assign:()=>assign(holder)});
        }
        continue;
      }
      assign(value);
    }
    return Object.freeze(emptyPaths);
  }
  return Object.freeze({validate});
}
