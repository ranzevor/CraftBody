import { BlockList, isIP } from 'node:net';

export class HttpBoundaryError extends Error {
  /** @param {number} status @param {string} code @param {string} message */
  constructor(status, code, message) { super(message); this.name = 'HttpBoundaryError'; this.status = status; this.code = code; }
}
/** @param {import('node:http').IncomingMessage} request @param {string} name */
export function singleHeader(request, name) {
  const values = request.headersDistinct[name];
  if (!values) return null;
  if (values.length !== 1) throw new HttpBoundaryError(400, 'ambiguousHeader', '请求头重复。');
  return values[0];
}
/** @param {string} value */
function canonicalOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError('Web来源无效。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value || url.username || url.password) throw new TypeError('Web来源必须使用规范来源地址。');
  return url;
}
/** @param {readonly string[]} ranges */
function addresses(ranges) {
  const allowed = new BlockList();
  for (const range of ranges) {
    const [address, suffix, extra] = range.split('/'), version = isIP(address);
    if (!version || extra !== undefined || suffix !== undefined && (!/^(0|[1-9][0-9]*)$/.test(suffix) || Number(suffix) > (version === 4 ? 32 : 128))) throw new TypeError('代理地址范围无效。');
    const type = version === 4 ? 'ipv4' : 'ipv6';
    if (suffix === undefined) allowed.addAddress(address, type);
    else allowed.addSubnet(address, Number(suffix), type);
  }
  return allowed;
}
/** @param {BlockList} allowed @param {string|undefined} address */
function contains(allowed, address) {
  if (!address) return false;
  const type = isIP(address);
  return Boolean(type && allowed.check(address, type === 4 ? 'ipv4' : 'ipv6'));
}
const loopback = addresses(['127.0.0.0/8', '::1']);
/** @param {string} host @param {number} port */
function localOrigin(host, port) { return new URL('http://' + (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port).origin; }

/** 每个实际监听地址创建一次；来源白名单不替代身份或逐Bot授权。
 * @param {{host:string,address:string,port:number,mode:'localToken'|'bearer',allowedOrigins:readonly string[],proxy:Readonly<{trustedAddresses:readonly string[],publicOrigin:string|null}>}} options */
export function createHttpRequestPolicy({ host, address, port, mode, allowedOrigins, proxy }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !isIP(address) || !['localToken', 'bearer'].includes(mode) ||
      !Array.isArray(allowedOrigins) || allowedOrigins.length > 64 || !Array.isArray(proxy.trustedAddresses) || proxy.trustedAddresses.length > 64) throw new TypeError('HTTP请求边界配置无效。');
  const trusted = addresses(proxy.trustedAddresses), proxied = proxy.publicOrigin !== null;
  const origin = proxied ? canonicalOrigin(/** @type {string} */ (proxy.publicOrigin)).origin : localOrigin(host, port);
  if (proxied && (!origin.startsWith('https://') || proxy.trustedAddresses.length === 0 || mode !== 'bearer') ||
      !proxied && (host.toLowerCase() !== 'localhost' && !contains(loopback, host) || !contains(loopback, address)) ||
      mode === 'localToken' && (proxied || proxy.trustedAddresses.length !== 0)) throw new TypeError('HTTP入口必须满足本机或显式HTTPS代理边界。');
  const allowed = new Set(allowedOrigins.length ? allowedOrigins : [origin]);
  for (const value of allowed) canonicalOrigin(value);
  const publicHost = new URL(origin).host;
  const directHosts = new Set([new URL(localOrigin(host, port)).host, new URL(localOrigin(address, port)).host]);
  /** @param {import('node:http').IncomingMessage} request @param {{write?:boolean}} [options] */
  function inspect(request, { write = false } = {}) {
    const hostHeader = singleHeader(request, 'host');
    if (hostHeader === null || hostHeader.includes(',') || /[\s\\/#?@]/.test(hostHeader)) throw new HttpBoundaryError(400, 'invalidHost', '请求主机无效。');
    const forwarded = singleHeader(request, 'forwarded'), forwardedHost = singleHeader(request, 'x-forwarded-host'), forwardedProto = singleHeader(request, 'x-forwarded-proto');
    if (proxied) {
      if (!contains(trusted, request.socket.remoteAddress) || forwarded !== null ||
          hostHeader !== publicHost || forwardedHost !== publicHost || forwardedProto !== 'https') throw new HttpBoundaryError(403, 'untrustedProxy', '代理来源或转发信息不符合配置。');
    } else if (!contains(loopback, request.socket.remoteAddress) || !directHosts.has(hostHeader) ||
        forwarded !== null || forwardedHost !== null || forwardedProto !== null ||
        Object.keys(request.headersDistinct).some(name => name.startsWith('x-forwarded-'))) throw new HttpBoundaryError(403, 'untrustedOrigin', '请求不属于本机直接入口。');
    const requestOrigin = singleHeader(request, 'origin'), fetchSite = singleHeader(request, 'sec-fetch-site');
    if (requestOrigin !== null && !allowed.has(requestOrigin) || write && requestOrigin === null ||
        requestOrigin === null && fetchSite !== null && !['same-origin', 'same-site', 'none'].includes(fetchSite)) throw new HttpBoundaryError(403, 'originRejected', '请求来源未获允许。');
    const target = request.url;
    if (typeof target !== 'string' || target.length > 2048 || !target.startsWith('/') || target.startsWith('//') || /[\\#\u0000-\u0020\u007f]/.test(target) ||
        /%(?![0-9A-Fa-f]{2})/.test(target)) throw new HttpBoundaryError(400, 'invalidTarget', '请求路径无效。');
    return Object.freeze({ origin, secure: proxied, requestOrigin, target });
  }
  return Object.freeze({ origin, secure: proxied, cookieName: proxied ? '__Host-CraftBodySession' : 'CraftBodySession', inspect });
}
/** @param {import('node:http').IncomingMessage} request @param {string} name */
export function sessionCookie(request, name) {
  const header = singleHeader(request, 'cookie');
  if (header === null) return null;
  if (header.length > 8192) throw new HttpBoundaryError(400, 'invalidCookie', '会话Cookie无效。');
  let token = null;
  for (const part of header.split(';')) {
    const pair = part.trim(), equals = pair.indexOf('=');
    if (equals < 1) throw new HttpBoundaryError(400, 'invalidCookie', '会话Cookie无效。');
    if (pair.slice(0, equals) !== name) continue;
    if (token !== null) throw new HttpBoundaryError(400, 'ambiguousCookie', '会话Cookie重复。');
    token = pair.slice(equals + 1);
  }
  return token;
}
