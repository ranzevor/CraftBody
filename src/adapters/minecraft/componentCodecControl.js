import { types } from 'node:util';
import { ComponentDecodeBudgetError,requireComponentDecodeBudget,isComponentDecodeBudgetError } from './componentDecodeBudget.js';
import { componentNbtMismatchMessage } from './componentNbtError.js';

/** @typedef {Readonly<{message:string,budget?:import('./componentDecodeBudget.js').ComponentDecodeBudget,hasPartial:boolean,partial:unknown}>} DataFailure */
/** @type {WeakMap<object,DataFailure>} */
const dataFailures=new WeakMap();
/** @template T @typedef {Readonly<{present:false}>|Readonly<{present:true,value:T}>} ComponentCodecOptional */
/** @typedef {Readonly<{budget:import('./componentDecodeBudget.js').ComponentDecodeBudget,present:boolean,value?:unknown}>} OptionalValue */
/** @type {WeakMap<object,OptionalValue>} */const optionalValues=new WeakMap();
const ordinaryFunctionPrototype=Object.getPrototypeOf(()=>{});
/** @type {WeakMap<object,{budget:import('./componentDecodeBudget.js').ComponentDecodeBudget,create:()=>Generator<object,any,any>}>} */const programJobs=new WeakMap();

export class ComponentCodecDataError extends Error {
  /** @param {string} message */
  constructor(message) {
    if(typeof message!=='string')throw new TypeError('组件 CODEC 的失败原因需要文本。');
    super(message);this.name='ComponentCodecDataError';this.code='componentDataError';
    dataFailures.set(this,Object.freeze({message,hasPartial:false,partial:undefined}));
  }
}

/** @type {WeakSet<object>} */const javaNullErrors=new WeakSet();
/** @param {unknown} error */
export function isComponentCodecJavaNullError(error){return Boolean(error&&typeof error==='object'&&!types.isProxy(error)&&javaNullErrors.has(error));}
export class ComponentCodecNullError extends Error {
  /** @param {'partial'|'recordField'|'listElement'|'listPair'|'optionalValue'} [reason] */
  constructor(reason='partial') {
    super(reason==='optionalValue'?'组件 Optional.of 的值不能为 Java null。':reason==='partial'?'组件 CODEC 的 partial 不能为 Java null。':reason==='recordField'?'组件 record 的字段不能使用裸 Java null。':reason==='listPair'?'组件 list 元素解码不能返回空 Pair。':'组件 list 的元素值不能使用裸 Java null。');
    this.name='ComponentCodecNullError';this.code='componentCodecNull';this.javaClass='java.lang.NullPointerException';javaNullErrors.add(this);
  }
}

export class ComponentCodecMapPortError extends Error {
  /** @param {'keyPartial'|'sourcePartial'} reason */
  constructor(reason) {super('组件分派Map尚未支持此partial端口。');this.name='ComponentCodecMapPortError';this.code='componentDispatchedMapPortMissing';this.reason=reason;}
}

export class ComponentCodecCallbackError extends Error {
  /** @param {unknown} error */
  constructor(error) {
    super('组件 CODEC 构造回调不能返回或抛出数据失败。',{cause:error});
    this.name='ComponentCodecCallbackError';this.code='componentCodecCallback';
  }
}

/** 仅显式签发的数据错误参与默认与分支回退。 @param {unknown} value */
export function isComponentCodecDataError(value) {
  return Boolean(value&&typeof value==='object'&&!types.isProxy(value)&&dataFailures.has(value));
}

/** @param {unknown} value @returns {asserts value is (...args:any[])=>any} */
function reader(value) {
  if(typeof value!=='function'||types.isProxy(value)||Object.getPrototypeOf(value)!==ordinaryFunctionPrototype
    ||types.isAsyncFunction(value)||types.isGeneratorFunction(value)) {
    throw new TypeError('组件 CODEC 处理器必须为同步普通函数。');
  }
}

/** @template T @param {T} value @returns {T} */
function decodedValue(value) {
  if(isComponentCodecDataError(value)||types.isNativeError(value))throw value;
  if(types.isProxy(value)||types.isPromise(value)||types.isGeneratorObject(value)) {
    throw new TypeError('组件 CODEC 必须同步返回解码值。');
  }
  return value;
}

/** 控制完整成功与显式数据失败；所有分支沿用同一预算，其他错误直接传播。
 * @param {unknown} sharedBudget */
export function createComponentCodecControl(sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);

  /** @param {unknown} error @returns {DataFailure|undefined} */
  function failure(error) {
    if(!isComponentCodecDataError(error))return undefined;
    const entry=/** @type {DataFailure} */(dataFailures.get(/** @type {object} */(error)));
    if(entry.budget!==undefined&&entry.budget!==budget) {
      throw new ComponentDecodeBudgetError('foreignComponentFailure','组件 CODEC 数据失败不属于当前共享预算。');
    }
    return entry;
  }
  /** @template T @param {T} value @returns {T} */
  function acceptedValue(value) {
    try {return decodedValue(value);} catch(error) {failure(error);throw error;}
  }
  /** @template T @param {()=>T} decode @returns {T} */
  function attempt(decode) {
    reader(decode);budget.step();
    try {return acceptedValue(decode());} catch(error) {failure(error);throw error;}
  }
  /** @template T @param {()=>T} construct @returns {T} */
  function constructValue(construct) {
    try {return attempt(construct);} catch(error) {
      if(failure(error)||componentNbtMismatchMessage(error)!==undefined)throw new ComponentCodecCallbackError(error);
      throw error;
    }
  }
  /** @param {string} message @param {boolean} hasPartial @param {unknown} partial */
  function issueFailure(message,hasPartial,partial) {
    if(typeof message!=='string')throw new TypeError('组件 CODEC 的失败原因需要文本。');
    budget.reserve(1,Buffer.byteLength(message,'utf8'));
    const error=new ComponentCodecDataError(message);
    dataFailures.set(error,Object.freeze({message,budget,hasPartial,partial}));
    return error;
  }
  /** partial 已由字段端口生成并计费；这里只预占新错误记录。
   * @param {string} message @param {unknown} partial */
  function partialFailure(message,partial) {
    budget.step();acceptedValue(partial);
    if(partial===null||partial===undefined)throw new ComponentCodecNullError();
    return issueFailure(message,true,partial);
  }
  /** @template T @param {()=>T} decode @returns {T} */
  function nbt(decode) {
    try {return attempt(decode);} catch(error) {
      const message=componentNbtMismatchMessage(error);
      if(message!==undefined)throw new ComponentCodecDataError(message);
      throw error;
    }
  }
  /** @template T @param {unknown} input @param {(input:any)=>T} decode @returns {T} */
  function required(input,decode) {
    budget.step();
    if(input===undefined)throw new ComponentCodecDataError('组件 CODEC 缺少必需字段。');
    return attempt(()=>{reader(decode);return decode(input);});
  }
  /** @template T @param {unknown} input @param {(input:any)=>T} decode @param {T} [defaultValue] @returns {T|undefined} */
  function optional(input,decode,defaultValue) {
    budget.step();
    return input===undefined?acceptedValue(defaultValue):attempt(()=>{reader(decode);return decode(input);});
  }
  /** @returns {ComponentCodecOptional<never>} */
  function emptyOptional() {
    budget.step(4);budget.reserve(3,7);
    const token=Object.freeze({present:/** @type {const} */(false)});
    optionalValues.set(token,Object.freeze({budget,present:false}));return token;
  }
  /** @template T @param {T} value @returns {ComponentCodecOptional<T>} */
  function someOptional(value) {
    budget.step();
    if(value===null||value===undefined)throw new ComponentCodecNullError('optionalValue');
    budget.step(6);budget.reserve(5,12);
    const token=Object.freeze({present:/** @type {const} */(true),value});
    optionalValues.set(token,Object.freeze({budget,present:true,value}));return token;
  }
  /** strict OptionalFieldCodec 保留原 parsed 的 resultOrPartial；映射硬故障先于 setPartial。
   * @template T @param {unknown} input @param {(input:any)=>T} decode @returns {ComponentCodecOptional<T>} */
  function strictOptional(input,decode) {
    budget.step();
    if(input===undefined)return emptyOptional();
    /** @type {DataFailure|undefined} */let parsedFailure;
    try {
      return map(()=>{
        reader(decode);
        try {return acceptedValue(decode(input));}
        catch(error) {parsedFailure=failure(error);throw error;}
      },someOptional);
    } catch(error) {
      const mappedFailure=failure(error);
      if(!mappedFailure||!parsedFailure)throw error;
      const replacement=parsedFailure.hasPartial?someOptional(/** @type {T} */(parsedFailure.partial)):emptyOptional();
      throw issueFailure(mappedFailure.message,true,replacement);
    }
  }
  /** 私有签发先于任何token字段读取；同预算其他control可复用包装。
   * @template T @param {ComponentCodecOptional<T>} token @returns {T|undefined} */
  function unwrapOptional(token) {
    budget.step();
    if(!token||typeof token!=='object'||types.isProxy(token))throw new TypeError('组件 Optional 需要已签发的包装。');
    const entry=optionalValues.get(token);
    if(!entry)throw new TypeError('组件 Optional 需要已签发的包装。');
    if(entry.budget!==budget)throw new ComponentDecodeBudgetError('foreignComponentOptional','组件 Optional 不属于当前共享预算。');
    return entry.present?/** @type {T} */(entry.value):undefined;
  }
  /** @template T @param {unknown} input @param {(input:any)=>T} decode @param {T} [defaultValue] @returns {T|undefined} */
  function lenientOptional(input,decode,defaultValue) {
    try {return optional(input,decode,defaultValue);} catch(error) {
      if(failure(error))return acceptedValue(defaultValue);
      throw error;
    }
  }
  /** @template T @param {()=>T} decode @param {T} defaultValue @returns {T} */
  function orElse(decode,defaultValue) {
    try {return attempt(decode);} catch(error) {
      if(failure(error))return acceptedValue(defaultValue);
      throw error;
    }
  }
  /** @template A,B @param {()=>A} decode @param {(value:A)=>B} mapper @returns {B} */
  function map(decode,mapper) {
    reader(mapper);
    /** @type {A} */let value;
    /** @type {DataFailure|undefined} */let entry;
    try {value=attempt(decode);} catch(error) {
      entry=failure(error);if(!entry||!entry.hasPartial)throw error;
      value=/** @type {A} */(entry.partial);
    }
    const mapped=constructValue(()=>mapper(value));
    if(!entry)return mapped;
    throw issueFailure(entry.message,mapped!==null&&mapped!==undefined,mapped);
  }
  /** @template A,B @param {()=>A} decode @param {(value:A)=>B} next @returns {B} */
  function flatMap(decode,next) {
    reader(next);
    /** @type {A} */let value;
    /** @type {DataFailure|undefined} */let entry;
    try {value=attempt(decode);} catch(error) {
      entry=failure(error);if(!entry||!entry.hasPartial)throw error;
      value=/** @type {A} */(entry.partial);
    }
    if(!entry)return attempt(()=>next(value));
    /** @type {B} */let mapped;
    try {mapped=attempt(()=>next(value));} catch(error) {
      const nextEntry=failure(error);if(!nextEntry)throw error;
      throw mergeFailures([entry,nextEntry],nextEntry.hasPartial,nextEntry.partial);
    }
    if(mapped===null||mapped===undefined)throw new ComponentCodecNullError();
    throw issueFailure(entry.message,true,mapped);
  }
  /** @param {readonly DataFailure[]} entries @param {boolean} hasPartial @param {unknown} partial */
  function mergeFailures(entries,hasPartial,partial) {
    let bytes=entries.length>0?(entries.length-1)*2:0;
    for(const entry of entries) {budget.step();bytes+=Buffer.byteLength(entry.message,'utf8');}
    budget.reserve(1,bytes);
    const message=entries.map(entry=>entry.message).join('; ');
    const error=new ComponentCodecDataError(message);
    dataFailures.set(error,Object.freeze({message,budget,hasPartial,partial}));
    return error;
  }
  /** @template A,B @param {()=>A} first @param {()=>B} second @returns {A|B} */
  function alternative(first,second) {
    try {return attempt(first);} catch(error) {
      if(!failure(error))throw error;
      return attempt(second);
    }
  }
  /** EitherCodec 的第二成功优先；双方失败依次保留首/次partial，无partial时合并私有消息。
   * @template A,B @param {()=>A} first @param {()=>B} second @returns {A|B} */
  function withAlternative(first,second) {
    /** @type {unknown} */let firstError;
    /** @type {DataFailure} */let firstFailure;
    try {return attempt(first);} catch(error) {
      const entry=failure(error);if(!entry)throw error;
      firstError=error;firstFailure=entry;
    }
    try {return attempt(second);} catch(error) {
      const secondFailure=failure(error);if(!secondFailure)throw error;
      if(firstFailure.hasPartial)throw firstError;
      if(secondFailure.hasPartial)throw error;
      budget.step(2);
      const prefix='Failed to parse either. First: ',separator='; Second: ';
      budget.reserve(1,prefix.length+separator.length
        +Buffer.byteLength(firstFailure.message,'utf8')+Buffer.byteLength(secondFailure.message,'utf8'));
      const message=prefix+firstFailure.message+separator+secondFailure.message;
      const merged=new ComponentCodecDataError(message);
      dataFailures.set(merged,Object.freeze({message,budget,hasPartial:false,partial:undefined}));
      throw merged;
    }
  }
  /** 同步字段按序解码；数据失败继续后继字段，只有都有值才执行构造。
   * @template T @param {readonly (()=>any)[]} decoders @param {(...values:any[])=>T} construct @returns {T} */
  function record(decoders,construct) {
    budget.step();reader(construct);
    if(types.isProxy(decoders)||!Array.isArray(decoders)||Object.getPrototypeOf(decoders)!==Array.prototype
      ||decoders.length<1||decoders.length>16)throw new TypeError('组件 record 需要一至十六个有序字段处理器。');
    budget.step();const keys=Reflect.ownKeys(decoders);
    if(keys.length!==decoders.length+1)throw new TypeError('组件 record 字段数组不能包含空缺或额外字段。');
    /** @type {(()=>any)[]} */const prepared=[];
    for(let index=0;index<decoders.length;index++) {
      budget.step();const field=Object.getOwnPropertyDescriptor(decoders,String(index));
      if(!field||!Object.hasOwn(field,'value'))throw new TypeError('组件 record 字段不能包含访问器。');
      reader(field.value);prepared.push(field.value);
    }
    budget.reserve(prepared.length*2+2,0);
    /** @type {unknown[]} */const values=[];
    /** @type {DataFailure[]} */const errors=[];
    let hasValues=true,hasNull=false;
    for(const decode of prepared) {
      try {
        const value=attempt(decode);values.push(value);hasNull=hasNull||value===null;
      } catch(error) {
        const entry=failure(error);if(!entry)throw error;
        errors.push(entry);values.push(entry.partial);hasValues=hasValues&&entry.hasPartial;
      }
    }
    if(hasNull)throw new ComponentCodecNullError('recordField');
    if(!hasValues)throw mergeFailures(errors.reverse(),false,undefined);
    const result=constructValue(()=>construct(...values));
    if(errors.length===0)return result;
    throw mergeFailures(errors.reverse(),result!==null&&result!==undefined,result);
  }
  /** source producer 与元素 Pair 沿官方 decode 顺序执行，余项由所属 Ops 物化。
   * @template S,V,R
   * @param {()=>((accept:(input:S)=>void)=>void)} decodeSource
   * @param {(input:S,index:number)=>Readonly<{value:V}>} decodeElement
   * @param {(failed:readonly S[])=>R} createRemainder
   * @param {{min?:number,max?:number}} [options]
   * @returns {Readonly<{values:readonly V[],remainder:R}>} */
  function list(decodeSource,decodeElement,createRemainder,options={}) {
    budget.step();reader(decodeSource);reader(decodeElement);reader(createRemainder);
    if(!options||typeof options!=='object'||types.isProxy(options)||Object.getPrototypeOf(options)!==Object.prototype) {
      throw new TypeError('组件 list 的上下界需要普通配置对象。');
    }
    let min=0,max=2147483647;
    budget.step();const optionKeys=Reflect.ownKeys(options);
    if(optionKeys.length>2)throw new TypeError('组件 list 配置只能包含 min 和 max。');
    for(const key of optionKeys) {
      budget.step();
      if(key!=='min'&&key!=='max')throw new TypeError('组件 list 配置只能包含 min 和 max。');
      const field=Object.getOwnPropertyDescriptor(options,key);
      if(!field||!Object.hasOwn(field,'value')||!Number.isInteger(field.value)||field.value<0||field.value>2147483647) {
        throw new TypeError('组件 list 上下界需要零至 signed32 上限的整数数据字段。');
      }
      if(key==='min')min=field.value;else max=field.value;
    }
    if(min>max)throw new TypeError('组件 list 的 min 不能大于 max。');
    /** @param {number} value */
    function decimalDigits(value) {
      let digits=1;
      while(value>=10) {budget.step();value=Math.floor(value/10);digits++;}
      return digits;
    }
    /** @template T @param {T[]} target @param {T} value */
    function append(target,value) {
      budget.step();budget.reserve(1,decimalDigits(target.length));target.push(value);
    }
    /** @param {'short'|'long'} reason @param {number} size @param {boolean} hasPartial @param {unknown} partial */
    function sizeFailure(reason,size,hasPartial,partial) {
      budget.step();
      const prefix=reason==='short'?'List is too short: ':'List is too long: ';
      const bytes=prefix.length+decimalDigits(size)+', expected range ['.length+decimalDigits(min)+1+decimalDigits(max)+1;
      budget.reserve(1,bytes);
      const message=prefix+size+', expected range ['+min+'-'+max+']';
      const error=new ComponentCodecDataError(message);
      dataFailures.set(error,Object.freeze({message,budget,hasPartial,partial}));return error;
    }
    /** @param {unknown} pair @returns {V} */
    function elementValue(pair) {
      budget.step();
      if(pair===null||pair===undefined)throw new ComponentCodecNullError('listPair');
      if(typeof pair!=='object'||types.isProxy(pair)||![Object.prototype,null].includes(Object.getPrototypeOf(pair))) {
        throw new TypeError('组件 list 元素解码需要含 value 数据字段的 Pair。');
      }
      budget.step();const field=Object.getOwnPropertyDescriptor(pair,'value');
      if(!field||!Object.hasOwn(field,'value'))throw new TypeError('组件 list 元素 Pair 需要自有 value 数据字段。');
      return constructValue(()=>acceptedValue(/** @type {V} */(field.value)));
    }

    return flatMap(decodeSource,produce=>{
      reader(produce);budget.step();budget.reserve(3,0);
      /** @type {V[]} */const values=[];
      /** @type {S[]} */const failed=[];
      /** @type {DataFailure[]} */const errors=[];
      let total=0,accepting=true,busy=false,hardFailed=false;
      /** @type {unknown} */let hardFailure;
      /** @param {S} input */
      function consume(input) {
        budget.step();const index=total++;
        if(values.length>=max) {append(failed,input);return;}
        /** @type {unknown} */let pair;
        try {pair=attempt(()=>decodeElement(input,index));} catch(error) {
          const entry=failure(error);if(!entry)throw error;
          append(errors,entry);append(failed,input);
          if(!entry.hasPartial)return;
          pair=entry.partial;
        }
        append(values,elementValue(pair));
      }
      /** @param {S} input */
      function accept(input) {
        if(!accepting)throw new TypeError('组件 list 来源只能在本次同步读取期间提供元素。');
        if(hardFailed)throw hardFailure;
        if(busy) {
          hardFailed=true;hardFailure=new TypeError('组件 list 来源不能重入正在处理的元素。');throw hardFailure;
        }
        busy=true;
        try {consume(input);} catch(error) {hardFailed=true;hardFailure=error;throw error;} finally {busy=false;}
      }
      try {
        try {
          constructValue(()=>{
            const returned=produce(accept);
            if(returned!==undefined)throw new TypeError('组件 list 来源必须同步提供元素并返回 undefined。');
          });
        } catch(error) {if(hardFailed)throw hardFailure;throw error;}
        if(hardFailed)throw hardFailure;
      } finally {accepting=false;}
      if(values.length<min)throw sizeFailure('short',values.length,false,undefined);
      budget.step(failed.length+1);Object.freeze(failed);
      const remainder=constructValue(()=>createRemainder(failed));
      for(const value of values) {
        budget.step();if(value===null||value===undefined)throw new ComponentCodecNullError('listElement');
      }
      budget.step(values.length+3);budget.reserve(3,15);Object.freeze(values);
      const pair=Object.freeze({values,remainder});
      if(total>max)throw sizeFailure('long',total,true,pair);
      if(errors.length>0) {budget.step(errors.length+1);throw mergeFailures(errors.reverse(),true,pair);}
      return pair;
    });
  }

  /** @template T @param {readonly (()=>T)[]} decoders @returns {T} */
  function fuzzy(decoders) {
    budget.step();
    if(types.isProxy(decoders)||!Array.isArray(decoders)||Object.getPrototypeOf(decoders)!==Array.prototype
      ||decoders.length<1||decoders.length>6)throw new TypeError('组件 fuzzy 分支需要一至六个有序处理器。');
    budget.step();const keys=Reflect.ownKeys(decoders);
    if(keys.length!==decoders.length+1)throw new TypeError('组件 fuzzy 分支数组不能包含空缺或额外字段。');
    /** @type {(()=>T)[]} */const prepared=[];
    for(let index=0;index<decoders.length;index++) {
      budget.step();const field=Object.getOwnPropertyDescriptor(decoders,String(index));
      if(!field||!Object.hasOwn(field,'value'))throw new TypeError('组件 fuzzy 分支不能包含访问器。');
      reader(field.value);prepared.push(field.value);
    }
    for(const decode of prepared) {
      try {return attempt(decode);} catch(error) {
        if(!failure(error))throw error;
      }
    }
    budget.step();
    throw issueFailure('组件字段没有匹配的解码分支。',false,undefined);
  }
  /** MapLike 查找已将缺失归一为 undefined；JSON null 的归一由 JsonOps 负责。
   * @template T @param {unknown} typeInput @param {(input:any)=>T} typed @param {()=>T} untyped @returns {T} */
  function typedOrFuzzy(typeInput,typed,untyped) {
    return typeInput===undefined?attempt(untyped):attempt(()=>{reader(typed);return typed(typeInput);});
  }
  /** @template T @param {()=>T} decode @returns {T} */
  function nested(decode) {
    reader(decode);const release=budget.enter();
    try {return attempt(decode);} finally {release();}
  }

  /** @type {ReturnType<typeof createProgram>|undefined} */let programControl;
  function program() {return programControl??=createProgram();}
  function createProgram() {
    const jobs=programJobs;
    const nativeGenerator=(function*(){})();
    const generatorPrototype=Object.getPrototypeOf(Object.getPrototypeOf(nativeGenerator));
    const advance=generatorPrototype.next,raise=generatorPrototype.throw;
    /** @param {()=>Generator<object,any,any>} create */
    function job(create) {
      budget.step();budget.reserve(1,0);const token=Object.freeze({});jobs.set(token,Object.freeze({budget,create}));return token;
    }
    /** @param {unknown} value @returns {()=>Generator<object,any,any>} */
    function task(value) {
      if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('组件解码程序需要本实例签发的任务。');
      const entry=jobs.get(value);if(!entry)throw new TypeError('组件解码程序需要已签发的任务。');
      if(entry.budget!==budget)throw new ComponentDecodeBudgetError('foreignComponentProgram','组件解码程序不属于当前共享预算。');return entry.create;
    }
    /** @param {()=>any} decode */
    function invoke(decode) {
      return job(function*(){
        reader(decode);budget.step();
        try {
          const value=decode();
          if(value&&typeof value==='object'&&!types.isProxy(value)&&jobs.has(value)){task(value);return yield value;}
          return acceptedValue(value);
        }catch(error){failure(error);throw error;}
      });
    }
    /** @param {()=>any} construct */
    function construct(construct) {
      return constructValue(()=>{
        const value=construct();
        if(value&&typeof value==='object'&&!types.isProxy(value)&&jobs.has(value))throw new TypeError('组件纯构造不能返回解码程序任务。');
        return value;
      });
    }
    /** @param {unknown} root */
    function run(root) {
      const first=task(root);budget.step();budget.reserve(1,0);
      /** @type {{iterator:Generator<object,any,any>}[]} */const frames=[{iterator:first()}];
      let throwing=false,unwinding=false;
      /** @type {any} */let delivered;
      while(frames.length>0) {
        if(!unwinding)try{budget.step();}catch(error){delivered=error;throwing=true;unwinding=true;}
        const current=frames[frames.length-1];
        /** @type {IteratorResult<object,any>} */let state;
        try {
          state=(throwing?raise:advance).call(current.iterator,delivered);
        } catch(error) {
          frames.pop();delivered=error;throwing=true;unwinding=!isComponentCodecDataError(error);continue;
        }
        if(state.done) {
          frames.pop();
          try{delivered=acceptedValue(state.value);throwing=false;}catch(error){delivered=error;throwing=true;unwinding=!isComponentCodecDataError(error);}
          continue;
        }
        try {
          const create=task(state.value);budget.step();budget.reserve(1,0);
          frames.push({iterator:create()});delivered=undefined;throwing=false;
        }catch(error){delivered=error;throwing=true;unwinding=!isComponentCodecDataError(error);}
      }
      if(throwing)throw delivered;return delivered;
    }
    /** @param {()=>any} decode @param {(value:any)=>any} mapper */
    function mapped(decode,mapper) {
      return job(function*(){
        reader(mapper);let value;
        /** @type {DataFailure|undefined} */let entry;
        try{value=yield invoke(decode);}catch(error){entry=failure(error);if(!entry||!entry.hasPartial)throw error;value=entry.partial;}
        const result=construct(()=>mapper(value));
        if(entry)throw issueFailure(entry.message,result!==null&&result!==undefined,result);return result;
      });
    }
    /** @param {()=>any} decode @param {(value:any)=>any} next */
    function chained(decode,next) {
      return job(function*(){
        reader(next);let value;
        /** @type {DataFailure|undefined} */let entry;
        try{value=yield invoke(decode);}catch(error){entry=failure(error);if(!entry||!entry.hasPartial)throw error;value=entry.partial;}
        if(!entry)return yield invoke(()=>next(value));
        let result;
        try{result=yield invoke(()=>next(value));}catch(error){const later=failure(error);if(!later)throw error;throw mergeFailures([entry,later],later.hasPartial,later.partial);}
        if(result===null||result===undefined)throw new ComponentCodecNullError();throw issueFailure(entry.message,true,result);
      });
    }
    /** @param {()=>any} decode @param {(error:unknown)=>any} recover */
    function recoverProgram(decode,recover) {
      return job(function*(){reader(recover);try{return yield invoke(decode);}catch(error){if(isComponentDecodeBudgetError(error))throw error;failure(error);return yield invoke(()=>recover(error));}});
    }
    /** @param {()=>any} first @param {()=>any} second */
    function either(first,second) {
      return job(function*(){
        /** @type {unknown} */let firstError;
        /** @type {DataFailure} */let initial;
        try{return yield invoke(first);}catch(error){const entry=failure(error);if(!entry)throw error;firstError=error;initial=entry;}
        try{return yield invoke(second);}catch(error){
          const later=failure(error);if(!later)throw error;
          if(initial.hasPartial)throw firstError;if(later.hasPartial)throw error;
          budget.step(2);const prefix='Failed to parse either. First: ',separator='; Second: ';
          budget.reserve(1,prefix.length+separator.length+Buffer.byteLength(initial.message,'utf8')+Buffer.byteLength(later.message,'utf8'));
          const message=prefix+initial.message+separator+later.message,merged=new ComponentCodecDataError(message);
          dataFailures.set(merged,Object.freeze({message,budget,hasPartial:false,partial:undefined}));throw merged;
        }
      });
    }
    /** @param {unknown} input @param {(input:any)=>any} decode */
    function requiredProgram(input,decode) {
      return job(function*(){budget.step();if(input===undefined)throw new ComponentCodecDataError('组件 CODEC 缺少必需字段。');return yield invoke(()=>{reader(decode);return decode(input);});});
    }
    /** @param {unknown} input @param {(input:any)=>any} decode @param {any} [defaultValue] */
    function optionalProgram(input,decode,defaultValue) {
      return job(function*(){budget.step();return input===undefined?acceptedValue(defaultValue):yield invoke(()=>{reader(decode);return decode(input);});});
    }
    /** @param {unknown} input @param {(input:any)=>any} decode @param {any} [defaultValue] */
    function lenientProgram(input,decode,defaultValue) {
      return job(function*(){try{return yield optionalProgram(input,decode,defaultValue);}catch(error){if(failure(error))return acceptedValue(defaultValue);throw error;}});
    }
    /** @param {unknown} input @param {(input:any)=>any} decode */
    function strictProgram(input,decode) {
      return job(function*(){
        budget.step();if(input===undefined)return emptyOptional();
        /** @type {DataFailure|undefined} */let parsed;
        try {
          return yield mapped(()=>job(function*(){
            reader(decode);
            try{return yield invoke(()=>decode(input));}catch(error){parsed=failure(error);throw error;}
          }),someOptional);
        }catch(error){
          const mappedFailure=failure(error);if(!mappedFailure||!parsed)throw error;
          const replacement=parsed.hasPartial?someOptional(parsed.partial):emptyOptional();
          throw issueFailure(mappedFailure.message,true,replacement);
        }
      });
    }
    /** @param {readonly (()=>any)[]} decoders @param {(...values:any[])=>any} constructor */
    function recordProgram(decoders,constructor) {
      return job(function*(){
        budget.step();reader(constructor);
        if(types.isProxy(decoders)||!Array.isArray(decoders)||Object.getPrototypeOf(decoders)!==Array.prototype||decoders.length<1||decoders.length>16)throw new TypeError('组件 record 需要一至十六个有序字段处理器。');
        budget.step();if(Reflect.ownKeys(decoders).length!==decoders.length+1)throw new TypeError('组件 record 字段数组不能包含空缺或额外字段。');
        /** @type {(()=>any)[]} */const prepared=[];
        for(let index=0;index<decoders.length;index++){
          budget.step();const field=Object.getOwnPropertyDescriptor(decoders,String(index));
          if(!field||!Object.hasOwn(field,'value'))throw new TypeError('组件 record 字段不能包含访问器。');reader(field.value);prepared.push(field.value);
        }
        budget.reserve(prepared.length*2+2,0);
        /** @type {unknown[]} */const values=[];
        /** @type {DataFailure[]} */const errors=[];let hasValues=true,hasNull=false;
        for(const decode of prepared){
          try{const value=yield invoke(decode);values.push(value);hasNull=hasNull||value===null;}
          catch(error){const entry=failure(error);if(!entry)throw error;errors.push(entry);values.push(entry.partial);hasValues=hasValues&&entry.hasPartial;}
        }
        if(hasNull)throw new ComponentCodecNullError('recordField');
        if(!hasValues)throw mergeFailures(errors.reverse(),false,undefined);
        const result=construct(()=>constructor(...values));
        if(errors.length>0)throw mergeFailures(errors.reverse(),result!==null&&result!==undefined,result);return result;
      });
    }
    /** @param {readonly (()=>any)[]} decoders */
    function fuzzyProgram(decoders) {
      return job(function*(){
        budget.step();
        if(types.isProxy(decoders)||!Array.isArray(decoders)||Object.getPrototypeOf(decoders)!==Array.prototype||decoders.length<1||decoders.length>6)throw new TypeError('组件 fuzzy 分支需要一至六个有序处理器。');
        budget.step();if(Reflect.ownKeys(decoders).length!==decoders.length+1)throw new TypeError('组件 fuzzy 分支数组不能包含空缺或额外字段。');
        /** @type {(()=>any)[]} */const prepared=[];
        for(let index=0;index<decoders.length;index++){budget.step();const field=Object.getOwnPropertyDescriptor(decoders,String(index));if(!field||!Object.hasOwn(field,'value'))throw new TypeError('组件 fuzzy 分支不能包含访问器。');reader(field.value);prepared.push(field.value);}
        for(const decode of prepared){try{return yield invoke(decode);}catch(error){if(!failure(error))throw error;}}
        budget.step();throw issueFailure('组件字段没有匹配的解码分支。',false,undefined);
      });
    }
    /** @param {unknown} input @param {(input:any)=>any} typed @param {()=>any} untyped */
    function typedProgram(input,typed,untyped) {
      return input===undefined?invoke(untyped):invoke(()=>{reader(typed);return typed(input);});
    }
    /** @param {()=>any} decode */
    function nestedProgram(decode) {
      return job(function*(){reader(decode);const release=budget.enter();try{return yield invoke(decode);}finally{release();}});
    }
    /** @param {any[]} target @param {any} value */
    function appendProgram(target,value) {
      budget.step();let digits=1;for(let index=target.length;index>=10;index=Math.floor(index/10)){budget.step();digits++;}
      budget.reserve(1,digits);target.push(value);
    }
    /** @param {()=>readonly any[]} decodeSource @param {(input:any,index:number)=>any} decodeElement @param {(failed:readonly any[])=>any} createRemainder */
    function listProgram(decodeSource,decodeElement,createRemainder) {
      return chained(decodeSource,source=>job(function*(){
        reader(decodeElement);reader(createRemainder);budget.step();
        if(types.isProxy(source)||!Array.isArray(source)||Object.getPrototypeOf(source)!==Array.prototype||!Object.isFrozen(source))throw new TypeError('组件程序列表需要已冻结的源数组。');
        budget.step();budget.reserve(3,0);
        /** @type {any[]} */const values=[];
        /** @type {any[]} */const failed=[];
        /** @type {DataFailure[]} */const errors=[];
        for(let index=0;index<source.length;index++){
          budget.step();let pair;
          try{pair=yield invoke(()=>decodeElement(source[index],index));}
          catch(error){const entry=failure(error);if(!entry)throw error;appendProgram(errors,entry);appendProgram(failed,source[index]);if(!entry.hasPartial)continue;pair=entry.partial;}
          budget.step();
          if(pair===null||pair===undefined)throw new ComponentCodecNullError('listPair');
          if(typeof pair!=='object'||types.isProxy(pair)||![Object.prototype,null].includes(Object.getPrototypeOf(pair)))throw new TypeError('组件 list 元素解码需要含 value 数据字段的 Pair。');
          budget.step();const field=Object.getOwnPropertyDescriptor(pair,'value');if(!field||!Object.hasOwn(field,'value'))throw new TypeError('组件 list 元素 Pair 需要自有 value 数据字段。');
          appendProgram(values,construct(()=>acceptedValue(field.value)));
        }
        budget.step(failed.length+1);Object.freeze(failed);const remainder=construct(()=>createRemainder(failed));
        for(const value of values){budget.step();if(value===null||value===undefined)throw new ComponentCodecNullError('listElement');}
        budget.step(values.length+3);budget.reserve(3,15);Object.freeze(values);const pair=Object.freeze({values,remainder});
        if(errors.length>0){budget.step(errors.length+1);throw mergeFailures(errors.reverse(),true,pair);}return pair;
      }));
    }
    /** 注册组件的窄字符串键Map；不接受任意对象键或partial键/源。
     * @param {()=>any} decodeSource @param {(key:any)=>any} decodeKey
     * @param {(key:string,value:any)=>any} decodeValue @param {(key:string)=>string} duplicateMessage */
    function dispatchedMapProgram(decodeSource,decodeKey,decodeValue,duplicateMessage) {
      return nestedProgram(()=>job(function*(){
        reader(decodeKey);reader(decodeValue);reader(duplicateMessage);
        let source;
        try{source=yield invoke(decodeSource);}catch(error){
          const entry=failure(error);if(entry?.hasPartial)throw new ComponentCodecMapPortError('sourcePartial');throw error;
        }
        // 先验证代理/描述符，不触发外部getter；冻结不足以排除访问器或稀疏数组。
        budget.step();
        if(!source||typeof source!=='object'||types.isProxy(source)||!Array.isArray(source)||!Object.isFrozen(source))throw new TypeError('组件分派Map源需要冻结数据数组。');
        const lengthField=Object.getOwnPropertyDescriptor(source,'length');
        if(!lengthField||!Object.hasOwn(lengthField,'value'))throw new TypeError('组件分派Map源需要数组长度。');
        const length=lengthField.value;
        budget.step(length+1);
        if(Reflect.ownKeys(source).length!==length+1)throw new TypeError('组件分派Map源不能有额外属性或洞。');
        for(let index=0;index<length;index++) {
          budget.step();for(let rest=index;rest>=10;rest=Math.floor(rest/10))budget.step();
          const field=Object.getOwnPropertyDescriptor(source,String(index));
          if(!field||!Object.hasOwn(field,'value'))throw new TypeError('组件分派Map源不能有洞或访问器。');
          const pair=field.value;
          if(!pair||typeof pair!=='object'||types.isProxy(pair)||!Object.isFrozen(pair)||![Object.prototype,null].includes(Object.getPrototypeOf(pair)))throw new TypeError('组件分派Map条目需要冻结数据Pair。');
          budget.step(3);const keys=Reflect.ownKeys(pair);
          if(keys.length!==2||!keys.includes('key')||!keys.includes('value'))throw new TypeError('组件分派Map条目只允许key/value。');
          for(const name of ['key','value']) {const descriptor=Object.getOwnPropertyDescriptor(pair,name);if(!descriptor||!Object.hasOwn(descriptor,'value'))throw new TypeError('组件分派Map条目不能有访问器。');}
        }
        budget.reserve(4,0);
        /** @type {Map<string,unknown>} */const values=new Map();
        /** @type {Readonly<{key:string,value:unknown}>[]} */const entries=[];
        /** @type {unknown[]} */const remainder=[];
        /** @type {DataFailure[]} */const errors=[];
        for(let index=0;index<length;index++) {
          budget.step();const pair=source[index];
          /** @type {string|undefined} */let key;
          /** @type {DataFailure|undefined} */let dataError;
          try {key=yield invoke(()=>decodeKey(pair.key));}
          catch(error) {
            const entry=failure(error);if(!entry)throw error;
            if(entry.hasPartial)throw new ComponentCodecMapPortError('keyPartial');
            // key.map(valueCodec).flatMap(parse)继承无值key错，apply2stable再次合并同一key错。
            dataError=failure(mergeFailures([entry,entry],false,undefined));
          }
          if(!dataError&&typeof key!=='string')throw new TypeError('组件分派Map规范键需要字符串。');
          let value;let hasValue=false;
          if(!dataError) {
            const canonical=/** @type {string} */(key);
            try {value=yield invoke(()=>decodeValue(canonical,pair.value));hasValue=true;}
            catch(error){dataError=failure(error);if(!dataError)throw error;if(dataError.hasPartial){value=dataError.partial;hasValue=true;}}
            if(hasValue) {
              if(value===null||value===undefined)throw new ComponentCodecNullError('listElement');
              if(values.has(canonical)) {
                const message=construct(()=>duplicateMessage(canonical));
                if(typeof message!=='string')throw new TypeError('组件分派Map重复诊断需要字符串。');
                // 官方duplicate分支只累加duplicate，本项value partial错误不进入累计。
                dataError=failure(issueFailure(message,false,undefined));
              } else {
                budget.step();budget.reserve(4,8);const entry=Object.freeze({key:canonical,value});
                values.set(canonical,value);appendProgram(entries,entry);
              }
            }
          }
          if(dataError){appendProgram(errors,dataError);appendProgram(remainder,pair);}
        }
        budget.step(entries.length+remainder.length+3);budget.reserve(3,16);
        Object.freeze(entries);Object.freeze(remainder);const result=Object.freeze({entries,remainder});
        if(errors.length){budget.step(errors.length);throw mergeFailures(errors.reverse(),true,result);}return result;
      }));
    }
    return Object.freeze({run,attempt:invoke,map:mapped,flatMap:chained,recover:recoverProgram,withAlternative:either,required:requiredProgram,
      optional:optionalProgram,lenientOptional:lenientProgram,strictOptional:strictProgram,unwrapOptional,record:recordProgram,
      fuzzy:fuzzyProgram,typedOrFuzzy:typedProgram,nested:nestedProgram,list:listProgram,dispatchedMap:dispatchedMapProgram});
  }
  return Object.freeze({attempt,nbt,required,optional,strictOptional,unwrapOptional,lenientOptional,orElse,alternative,fuzzy,typedOrFuzzy,nested,partialFailure,map,flatMap,withAlternative,record,list,program});
}
