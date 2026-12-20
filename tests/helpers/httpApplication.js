import { request as httpRequest } from 'node:http';
import { setImmediate as immediate } from 'node:timers/promises';
import { createPlayerApplication } from '../../src/application/playerTools.js';
import { prepareOperationResults } from '../../src/application/playerResults.js';
import { createWebAuthorization } from '../../src/management/webAuthorization.js';
import { createConfiguredWebAuthorization } from '../../src/bootstrap/secrets.js';
import { createManagementApplication } from '../../src/management/application.js';
import { startHttpServer } from '../../src/adapters/http/server.js';
import { normalizeConfigurationContract } from '../../src/bootstrap/configuration.js';
import { playerApplicationFixture } from './playerApplication.js';
import { FakeClock } from './fakeClock.js';
/** @param {()=>boolean} predicate */
export async function until(predicate) {
  for (let i = 0; i < 200; i++) { if (predicate()) return; await immediate(); }
  throw Error('condition not reached');
}
/** @param {any} [options] */
export async function httpFixture(options = {}) {
  const clock = /** @type {FakeClock} */ (options.clock ?? new FakeClock()), game = playerApplicationFixture({ clock, maxRetained: options.maxRetained ?? 8, maxTimeoutMs: options.maxTimeoutMs ?? 1000, observeHealth: options.observeHealth ?? true, unknownEffects: options.unknownEffects ?? false });
  const principals = options.principals ?? (options.bearer ? [
    { name: 'admin', roles: ['manager', 'developer', 'player'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:TEST_ADMIN' } },
    { name: 'observer', roles: ['viewer'], botNames: ['B'], auth: { mode: 'bearer', secretRef: 'env:TEST_OBSERVER' } },
    { name: 'player', roles: ['player'], botNames: ['B'], auth: { mode: 'bearer', secretRef: 'env:TEST_PLAYER' } }
  ] : [{ name: 'local', roles: ['manager', 'developer', 'player'], botNames: ['A'], auth: { mode: 'localToken' } }]);
  const secrets = options.secrets ?? { admin: 'admin-'.repeat(6), observer: 'observer-'.repeat(4), player: 'player-'.repeat(6) };
  const mode = options.bearer ? 'bearer' : 'localToken';
  const configuration = normalizeConfigurationContract({ schemaVersion: 1,
    bots: game.bots.map(bot => ({ name: bot.name, username: bot.username })),
    authorization: { principals },
    web: { enabled: true, port: 0, ...options.web, ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }), auth: { mode, localPrincipal: options.bearer ? null : 'local', sessionTtlMs: options.sessionTtlMs ?? 120000, idleTimeoutMs: options.idleTimeoutMs ?? 60000 },
      ...(options.proxy ? { proxy: { trustedAddresses: ['127.0.0.1'], publicOrigin: 'https://craft.example' } } : {}) }
  }, process.cwd());
  const configuredAuthorization = options.configuredAuthorization ? await createConfiguredWebAuthorization({
    configuration, environment: { TEST_ADMIN: secrets.admin, TEST_OBSERVER: secrets.observer, TEST_PLAYER: secrets.player }, clock
  }) : createWebAuthorization({ principals: configuration.authorization.principals, knownBotNames: ['A', 'B'],
    mode, localPrincipal: options.bearer ? null : 'local', bearerCredentials: options.bearer ?
      Object.entries(secrets).map(([principalName, secret]) => ({ principalName, secret })) : [], clock, sessionTtlMs: options.sessionTtlMs ?? 120000, idleTimeoutMs: options.idleTimeoutMs ?? 60000 });
  if (!configuredAuthorization) throw Error('HTTP fixture authorization missing');
  const authorization = configuredAuthorization;
  const management = createManagementApplication({ bots: game.bots, authorization, configuration });
  let executions = 0;
  /** @type {(()=>Promise<void>)|null} */ let hold = null;
  /** @type {((result:any)=>void)|null} */ let afterCall = null;
  // 与正式服务保持一致，在监听前编译操作契约，首个连接也使用同一组校验器。
  if(configuration.bots.length)prepareOperationResults();
  const server = await startHttpServer({ web: configuration.web, authorization, management, clock,
    createPlayer: names => {
      const actual = createPlayerApplication({ bots: game.bots, allowedBotNames: names, defaultBotName: names[0] ?? null, maxTimeoutMs: options.maxTimeoutMs ?? 1000, eventOptions: { clock, ...options.eventOptions } });
      return { ...actual,
        getAcceptedOperation:key=>options.getAcceptedOperation?options.getAcceptedOperation(key):actual.getAcceptedOperation(key),
        call: async (name, args, context) => {
          executions++;
          options.onPlayerCall?.(name,context);
          const result=await actual.call(name,args,context);
          if(hold)await hold();
          afterCall?.(result);
          return result;
        } };
    }, viewerSource: options.viewerSource, assets: options.assets ?? new Map([['/', { bytes: Buffer.from('<!doctype html><title>CraftBody 登录</title>'), type: 'text/html; charset=utf-8', public: true }],
      ['/app.js', { bytes: Buffer.from('export const product="CraftBody";'), type: 'text/javascript; charset=utf-8', public: false }]]),
    requestTimeoutMs: options.requestTimeoutMs ?? 120000 });
  /** @param {string} path @param {any} [input] */
  function request(path, input = {}) {
    const bytes = input.bytes ?? (Object.hasOwn(input, 'body') ? Buffer.from(JSON.stringify(input.body)) : null);
    const headers = { host: new URL(server.origin).host, ...(bytes ? { 'content-type': 'application/json', 'content-length': String(bytes.length) } : {}), ...input.headers };
    return new Promise(/** @param {(value:{status:number,headers:import('node:http').IncomingHttpHeaders,body:any,text:string})=>void} resolve */ (resolve, reject) => {
      const request = httpRequest({ host: server.address.address, port: server.address.port, path, method: input.method ?? (bytes ? 'POST' : 'GET'), headers, agent: false }, response => {
        /** @type {Buffer[]} */ const parts = [];
        response.on('data', part => parts.push(Buffer.from(part)));
        response.once('error', reject);
        response.once('end', () => {
          const text = Buffer.concat(parts).toString('utf8'); let body = null;
          try { body = JSON.parse(text); } catch {}
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body, text });
        });
      });
      request.once('error', reject); request.setTimeout(5000, () => { request.destroy(Error('HTTP fixture timed out')); });
      request.end(bytes ?? undefined);
    });
  }
  /** @param {string} [principal] */
  async function login(principal = 'admin') {
    const token = options.bearer ? secrets[/** @type {keyof typeof secrets} */ (principal)] : authorization.issueLocalToken().token;
    const headers = { origin: server.origin, ...(options.proxy ? { 'x-forwarded-host': new URL(server.origin).host, 'x-forwarded-proto': 'https' } : {}) };
    const response = await request('/api/session', { body: { mode, token }, headers });
    if (response.status !== 200) throw Error('login failed: ' + response.status);
    const cookie = response.headers['set-cookie']?.[0].split(';')[0];
    return { response, cookie, csrf: response.body.session.csrfToken,
      headers: { ...headers, cookie, 'x-craftbody-csrf': response.body.session.csrfToken } };
  }
  async function close() { const result = await server.dispose(); await game.close(); return result; }
  return { server, authorization, management, clock, game, request, login, close, secrets,
    setAfterCall: (/** @type {((result:any)=>void)|null} */ value) => { afterCall = value; },
    get executions() { return executions; }, setHold: (/** @type {(()=>Promise<void>)|null} */ value) => { hold = value; } };
}
