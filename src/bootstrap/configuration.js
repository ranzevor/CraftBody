import { Ajv2020 } from 'ajv/dist/2020.js';
import { isIP } from 'node:net';
import { resolve, isAbsolute, dirname } from 'node:path';
import { readFile, open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseSecretReference } from '../contracts/secret-reference.js';
/** @param {URL} url */
async function readJson(url){return JSON.parse(await readFile(url,'utf8'));}

const schema = await readJson(new URL('../../config/runtime.schema.json', import.meta.url));
const defaults = await readJson(new URL('../../config/runtime.defaults.json', import.meta.url));
const ajv = new Ajv2020({ strict: true, allErrors: true, coerceTypes: false, useDefaults: false, removeAdditional: false });
ajv.addSchema(schema);
const rawValidator = ajv.compile({ $ref: schema.$id + '#/$defs/RawConfig' });
/** @type {import('ajv').ValidateFunction<any>} */
const effectiveValidator = ajv.compile({ $ref: schema.$id + '#/$defs/EffectiveConfig' });

/** @param {any} value @returns {any} */
function freezeTree(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freezeTree(item);
    Object.freeze(value);
  }
  return value;
}

/** @param {any} base @param {any} value @returns {any} */
function fillDefaults(base, value) {
  if (value === undefined) return structuredClone(base);
  if (!base || typeof base !== 'object' || Array.isArray(base)) return structuredClone(value);
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(value)])].map((key) => [key, fillDefaults(base[key], value[key])]));
}

/** @param {string} host */
function validHost(host) {
  if (isIP(host)) return true;
  if (/^\d+(?:\.\d+){3}$/.test(host)) return false;
  const name = host.endsWith('.') ? host.slice(0, -1) : host;
  return name.length <= 253 && !name.includes(':') && name.split('.').every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}

/** @param {string} host */
function isLoopback(host) {
  return host.toLowerCase() === 'localhost' || host === '::1' || isIP(host) === 4 && host.split('.')[0] === '127';
}

/** @param {string} value @param {boolean} httpsOnly */
function assertOrigin(value, httpsOnly) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Origin 必须是有效来源地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || httpsOnly && url.protocol !== 'https:' || url.origin !== value || url.username || url.password) throw new Error('Origin 必须是规范来源地址，禁止路径、凭据及查询；远程来源要求 HTTPS。');
}

/** @param {string} value */
function assertIpRange(value) {
  const parts = value.split('/');
  const version = isIP(parts[0]);
  if (!version || parts.length > 2 || parts.length === 2 && (!/^(0|[1-9]\d*)$/.test(parts[1]) || Number(parts[1]) > (version === 4 ? 32 : 128))) throw new Error('可信代理仅接受明确 IP 或合法 CIDR。');
}

/** @param {any} config */
function assertRelations(config) {
  if (![config.minecraft.host, config.web.host].every(validHost)) throw new Error('连接或监听主机无效。');
  if (config.control.maxInputDurationMs > config.scheduler.defaultTimeoutMs) throw new Error('输入期限上限不能超过默认动作期限。');
  const botNames = new Set(config.bots.map(/** @param {any} bot */ (bot) => bot.name));
  const usernames = new Set(config.bots.map(/** @param {any} bot */ (bot) => bot.username.toLowerCase()));
  if (botNames.size !== config.bots.length || usernames.size !== config.bots.length) throw new Error('Bot 名称或游戏身份重复。');
  if (config.bots.length > config.workers.maxBots) throw new Error('Bot 数量超过工作进程上限。');
  /** @param {string[]} names */
  const assertBots = (names) => { if (names.some((name) => !botNames.has(name))) throw new Error('授权范围只能引用已配置 Bot。'); };
  assertBots(config.mcp.allowedBotNames);
  if (config.mcp.defaultBotName !== null && !config.mcp.allowedBotNames.includes(config.mcp.defaultBotName)) throw new Error('默认 Bot 必须属于 MCP 白名单。');
  const principals = new Map();
  const secrets = new Set();
  for (const principal of config.authorization.principals) {
    if (principals.has(principal.name)) throw new Error('认证主体名称重复。');
    principals.set(principal.name, principal);
    assertBots(principal.botNames);
    const ref = principal.auth.secretRef;
    if (principal.auth.mode === 'bearer') {
      if (!ref) throw new Error('bearer 主体必须提供独立秘密引用。');
      const identity = parseSecretReference(ref).identity;
      if (secrets.has(identity)) throw new Error('认证主体不能共享秘密引用。');
      secrets.add(identity);
    } else if (ref !== undefined) throw new Error('本机一次性登录主体不能配置长期秘密引用。');
  }
  if (config.web.auth.idleTimeoutMs > config.web.auth.sessionTtlMs) throw new Error('空闲期限不能超过会话有效期。');
  const remote = !isLoopback(config.web.host) || config.web.proxy.publicOrigin !== null || config.web.proxy.trustedAddresses.length > 0;
  for (const origin of config.web.allowedOrigins) assertOrigin(origin, remote || config.web.proxy.publicOrigin !== null);
  if (config.web.proxy.publicOrigin !== null) assertOrigin(config.web.proxy.publicOrigin, true);
  for (const address of config.web.proxy.trustedAddresses) assertIpRange(address);
  if (config.web.enabled) {
    if (config.web.auth.mode === 'localToken') {
      if (remote || config.web.proxy.publicOrigin !== null || config.web.proxy.trustedAddresses.length) throw new Error('一次性本机登录仅适用于本机直接入口。');
      const principal = principals.get(config.web.auth.localPrincipal);
      if (!principal || principal.auth.mode !== 'localToken') throw new Error('本机登录必须绑定已配置的本机主体。');
    } else {
      if (config.web.auth.localPrincipal !== null) throw new Error('远程凭据登录不能使用本机主体选择。');
      if (![...principals.values()].some((principal) => principal.auth.mode === 'bearer')) throw new Error('凭据登录必须配置 bearer 主体。');
    }
    if ((remote || config.web.proxy.publicOrigin !== null) && (config.web.auth.mode !== 'bearer' || !config.web.proxy.publicOrigin || !config.web.proxy.trustedAddresses.length)) throw new Error('远程入口必须配置凭据登录、HTTPS 来源及明确可信代理。');
  }
  if (config.storage.maxQueryDays > config.storage.retentionDays) throw new Error('记录查询跨度不能超过保留期限。');
  if (config.storage.dataRoot.includes('\0')) throw new Error('数据目录包含非法字符。');
  if (config.viewer.resourceRoot !== null && config.viewer.resourceRoot.includes('\0')) throw new Error('观看素材目录包含非法字符。');
  if (config.test.mode === 'dedicated' && config.test.manifestPath === null) throw new Error('专用测试模式必须提供环境清单。');
  if (config.test.mode === 'disabled' && config.test.manifestPath !== null) throw new Error('禁用测试模式不能保留可执行环境引用。');
}

/**
 * @param {unknown} raw
 * @param {string} baseDirectory
 * @returns {any}
 */
export function normalizeConfigurationContract(raw, baseDirectory) {
  if (!rawValidator(raw)) {
    const fields = [...new Set(rawValidator.errors?.map((error) => error.instancePath || '/') ?? [])];
    throw new Error('配置字段、类型或范围不合法：' + fields.join('、'));
  }
  const config = fillDefaults(defaults, raw);
  config.bots = config.bots.map(/** @param {any} bot */ (bot) => ({ autoConnect: false, ...bot }));
  if (!effectiveValidator(config)) throw new Error('有效配置结构不完整。');
  assertRelations(config);
  config.storage.dataRoot = resolve(baseDirectory, config.storage.dataRoot);
  if (config.viewer.resourceRoot !== null) config.viewer.resourceRoot = resolve(baseDirectory, config.viewer.resourceRoot);
  if (config.test.manifestPath !== null) config.test.manifestPath = resolve(baseDirectory, config.test.manifestPath);
  return freezeTree(config);
}

/** @param {any} config @param {string} botName */
export function createWorkerConfigurationContract(config, botName) {
  if (!effectiveValidator(config) || !isAbsolute(config.storage.dataRoot) || config.test.manifestPath !== null && !isAbsolute(config.test.manifestPath)) throw new Error('工作进程配置必须从有效配置投影。');
  assertRelations(config);
  const bot = config.bots.find(/** @param {any} entry */ (entry) => entry.name === botName);
  if (!bot) throw new Error('工作进程只能取得已配置 Bot。');
  return freezeTree(structuredClone({ schemaVersion: 1, bot, minecraft: config.minecraft, scheduler: config.scheduler, control: config.control, viewer: { ...config.viewer, resourceRoot: null, enabled: config.web.enabled && config.viewer.enabled }, events: config.events, storage: config.storage, logging: config.logging, test: config.test }));
}


const overrideFields=Object.freeze({
 'data-root':['storage','dataRoot'],'log-level':['logging','level'],
 'web-host':['web','host'],'web-port':['web','port'],
 'minecraft-host':['minecraft','host'],'minecraft-port':['minecraft','port']
});
const environmentFields=Object.freeze({
 CRAFTBODY_DATA_ROOT:'data-root',CRAFTBODY_LOG_LEVEL:'log-level',
 CRAFTBODY_WEB_HOST:'web-host',CRAFTBODY_WEB_PORT:'web-port',
 CRAFTBODY_MINECRAFT_HOST:'minecraft-host',CRAFTBODY_MINECRAFT_PORT:'minecraft-port'
});
/** @param {string} key @param {unknown} value */
function overrideValue(key,value) {
 if(typeof value!=='string'||value.length===0)throw new TypeError('配置覆盖不能为空：'+key);
 if(key.endsWith('-port')) {
  if(!/^(0|[1-9][0-9]*)$/.test(value))throw new TypeError('端口覆盖必须使用十进制整数：'+key);
  const port=Number(value);if(!Number.isSafeInteger(port)||port>65535||key==='minecraft-port'&&port===0)throw new RangeError('端口覆盖超出范围：'+key);
  return port;
 }
 return value;
}
/** @param {readonly string[]} argv */
function commandOptions(argv) {
 /** @type {Record<string,string>} */const result={};
 for(let i=0;i<argv.length;i++){
  const match=/^--([a-z-]+)(?:=(.*))?$/.exec(argv[i]);
  if(!match||match[1]!=='config'&&!Object.hasOwn(overrideFields,match[1]))throw new TypeError('未知启动选项。');
  const key=match[1];if(Object.hasOwn(result,key))throw new TypeError('启动选项重复：'+key);
  const value=match[2]??argv[++i];if(typeof value!=='string'||value.length===0||value.startsWith('--'))throw new TypeError('启动选项缺少值：'+key);
  if(key!=='config')overrideValue(key,value);result[key]=value;
 }
 return result;
}
/** @param {string} path */
async function readConfigurationFile(path) {
 const file=await open(path,'r');
 try {
  const stat=await file.stat();if(!stat.isFile()||stat.size>1048576)throw new RangeError('配置文件必须是1MiB以内的普通文件。');
  const bytes=Buffer.alloc(Math.min(stat.size+1,1048577));
  let length=0;
  while(length<bytes.length){const part=await file.read(bytes,length,bytes.length-length,null);if(part.bytesRead===0)break;length+=part.bytesRead;}
  if(length!==stat.size||length>1048576)throw new Error('配置文件在读取时发生变化。');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length));
  return {value:JSON.parse(text),sha256:createHash('sha256').update(bytes.subarray(0,length)).digest('hex')};
 } finally {await file.close();}
}
/** 主进程唯一配置入口；worker不能重新读取配置或环境。
 * @param {{argv?:readonly string[],env?:Readonly<Record<string,string|undefined>>,cwd:string}} options */
export async function loadConfiguration({argv=[],env={},cwd}) {
 if(!isAbsolute(cwd))throw new TypeError('配置加载需要绝对启动目录。');
 const cli=commandOptions(argv);
 /** @type {Record<string,string|number>} */const overrides={};
 /** @type {Record<string,'environment'|'commandLine'>} */const origins={};
 for(const [name,key] of Object.entries(environmentFields)){
  const value=env[name];if(value!==undefined){overrides[key]=overrideValue(key,value);origins[key]='environment';}
 }
 const selectedEnvironment=env.CRAFTBODY_CONFIG;
 if(selectedEnvironment!==undefined&&selectedEnvironment.length===0)throw new TypeError('CRAFTBODY_CONFIG不能为空。');
 const selected=cli.config??selectedEnvironment;
 if(selected!==undefined&&selected.includes('\0'))throw new TypeError('配置路径不能包含NUL。');
 const configPath=selected===undefined?null:resolve(cwd,selected);
 const file=configPath===null?null:await readConfigurationFile(configPath);
 const raw=file===null?{schemaVersion:1}:file.value;
 // 文件本身也必须合法，较高优先级覆盖不能隐藏文件中的无效字段。
 normalizeConfigurationContract(raw,configPath===null?cwd:dirname(configPath));
 const merged=structuredClone(raw);
 for(const [key,value] of Object.entries(cli))if(key!=='config'){overrides[key]=overrideValue(key,value);origins[key]='commandLine';}
 for(const [key,value] of Object.entries(overrides)){
  const [section,field]=overrideFields[/** @type {keyof typeof overrideFields} */(key)];
  merged[section]={...merged[section],[field]:value};
 }
 const config=normalizeConfigurationContract(merged,configPath===null?cwd:dirname(configPath));
 const digest=createHash('sha256').update(JSON.stringify(config)).digest('hex');
 return freezeTree({config,source:{configPath,fileSha256:file?.sha256??null,overrides:origins,effectiveSha256:digest}});
}
export { createWorkerEnvironment } from '../contracts/worker-environment.js';
