export class ResourceLocationError extends TypeError {
  /** @param {string} message */
  constructor(message) {super(message);this.name='ResourceLocationError';}
}

/** @param {string} namespace @param {string} path */
function validResourceLocation(namespace,path) {
  return namespace.length>0&&!/[^a-z0-9_.-]/.test(namespace)&&!/[^a-z0-9/._-]/.test(path);
}

/** 先验证词法并返回首冒号位置，不分配名称子串；生成预算由调用领域持有。 @param {unknown} value */
export function resourceLocationSeparator(value) {
  if(typeof value!=='string')throw new ResourceLocationError('资源名称需要字符串。');
  const separator=value.indexOf(':');
  for(let index=0;index<value.length;index++) {
    if(index===separator)continue;
    const code=value.charCodeAt(index);
    const ordinary=code>=97&&code<=122||code>=48&&code<=57||code===95||code===46||code===45;
    if(!ordinary&&!(code===47&&(separator<0||index>separator))) {
      throw new ResourceLocationError('资源名称包含无效命名空间或路径。');
    }
  }
  return separator;
}

/** 按 1.21.1 ResourceLocation.CODEC 解析词法，输入预算由调用领域持有。 @param {unknown} value */
export function parseResourceLocation(value) {
  const separator=resourceLocationSeparator(value),text=/** @type {string} */(value);
  const namespace=separator<1?'minecraft':text.slice(0,separator),path=separator<0?text:text.slice(separator+1);
  return namespace+':'+path;
}

/** 校验网络 raw 名称并补齐 namespace。 @param {unknown} value */
export function resourceLocation(value) {
  if(typeof value!=='string'||value.length>32767)throw new ResourceLocationError('资源名称需要有界字符串。');
  return parseResourceLocation(value);
}

/** 校验可由合法raw名称生成的canonical键，不再次补namespace。 @param {unknown} value */
export function canonicalResourceLocation(value) {
  if(typeof value!=='string'||value.length>32777)throw new ResourceLocationError('规范资源键需要有界字符串。');
  const separator=value.indexOf(':'),namespace=value.slice(0,separator),path=value.slice(separator+1);
  if(separator<1||!validResourceLocation(namespace,path)
    ||value.length>32767&&namespace!=='minecraft') {
    throw new ResourceLocationError('规范资源键不能由合法原始名称生成。');
  }
  return value;
}
