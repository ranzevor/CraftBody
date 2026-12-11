import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { parseSecretReference } from '../../src/contracts/secret-reference.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { readJson } from './contracts.mjs';
import { playerCatalog } from '../../src/contracts/player-catalog.js';

const schema = await readJson(new URL('../../config/test-environment.schema.json', import.meta.url));
const ajv = new Ajv2020({ strict: true, allErrors: true });
ajv.addSchema(schema);
const validateManifest = ajv.getSchema(schema.$id);
const validateVerification = ajv.compile({ $ref: schema.$id + '#/$defs/Verification' });
const validateEvidence = ajv.compile({ $ref: schema.$id + '#/$defs/RunEvidence' });

/** @param {boolean} condition @param {string} message */
function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

/** @param {any} value @returns {any} */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

/** @param {any[]} values @param {(value: any) => string} key @param {string} label */
function unique(values, key, label) {
  const keys = values.map(key);
  requireCondition(new Set(keys).size === keys.length, label + '重复。');
}

/** @param {string} reference */
function secretKey(reference) {
  return parseSecretReference(reference).identity;
}

/** @param {any} endpoint */
function endpointKey(endpoint) {
  const name = endpoint.host.replace(/\.$/, '');
  const valid = isIP(name) !== 0 || !/^\d+(?:\.\d+){3}$/.test(name) && !name.includes(':') && name.split('.').every((/** @type {string} */ label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
  requireCondition(valid, '测试连接主机格式无效。');
  let host = name.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') host = 'loopback';
  return host + ':' + endpoint.port;
}

/** @param {string} address */
function addressKey(address) {
  requireCondition(isIP(address) !== 0, '解析证据必须是有效 IP 地址。');
  const normalized = isIP(address) === 6 ? new URL('http://[' + address + ']').hostname.slice(1, -1) : address;
  return normalized === '127.0.0.1' || normalized === '::1' ? 'loopback' : normalized;
}

/** @param {string} value */
function timestamp(value) {
  const parsed = Date.parse(value);
  requireCondition(Number.isFinite(parsed) && new Date(parsed).toISOString() === value, '证据时间无效。');
  return parsed;
}

/** @param {unknown} value @returns {any} */
export function assertTestEnvironmentManifest(value) {
  requireCondition(Boolean(validateManifest?.(value)), '专用测试清单不符合 Schema。');
  const manifest = /** @type {any} */ (value);
  requireCondition(manifest.server.marker.value === manifest.environmentRef, '服务端标记与环境不匹配。');
  requireCondition(manifest.world.marker.value === manifest.world.worldRef, '世界标记不匹配。');
  requireCondition(!manifest.isolation.excludedWorldRefs.includes(manifest.world.worldRef), '测试世界与排除世界重合。');
  requireCondition(!manifest.isolation.excludedEndpoints.some((/** @type {any} */ endpoint) => endpointKey(endpoint) === endpointKey(manifest.server.endpoint)), '测试端点与排除端点重合。');
  unique(manifest.isolation.excludedEndpoints, endpointKey, '排除端点');
  unique(manifest.accounts, (account) => account.accountRef, '账号引用');
  unique(manifest.accounts, (account) => account.username.toLowerCase(), '游戏身份');
  const credentials = [manifest.server.controllerSecretRef, ...manifest.accounts.map((/** @type {any} */ account) => account.credentialRef).filter((/** @type {any} */ reference) => reference !== null)];
  unique(credentials, secretKey, '测试凭据引用');
  unique(manifest.accounts.filter((/** @type {any} */ account) => account.exclusiveLeaseRef !== null), (account) => account.exclusiveLeaseRef, '独占租约');
  const excludedNames = new Set(manifest.isolation.excludedUsernames.map((/** @type {string} */ name) => name.toLowerCase()));
  requireCondition(manifest.accounts.every((/** @type {any} */ account) => !excludedNames.has(account.username.toLowerCase())), '测试账号与日常账号重合。');
  const accountRefs = new Set(manifest.accounts.map((/** @type {any} */ account) => account.accountRef));
  unique(manifest.fixtures, (fixture) => fixture.fixtureRef, '夹具');
  const fixtures = new Map(manifest.fixtures.map((/** @type {any} */ fixture) => [fixture.fixtureRef, fixture]));
  for (const fixture of manifest.fixtures) {
    requireCondition(fixture.worldRef === manifest.world.worldRef, '夹具指向其他世界。');
    requireCondition(manifest.world.dimensions.includes(fixture.dimension), '夹具维度未声明。');
    for (const axis of ['x', 'y', 'z']) requireCondition(fixture.region.min[axis] <= fixture.region.max[axis], '夹具区域倒置。');
    unique(fixture.assertions, (assertion) => assertion.assertionRef, '夹具断言');
    requireCondition(fixture.requiredCheckCategories.every((/** @type {string} */ category) => fixture.assertions.some((/** @type {any} */ assertion) => assertion.category === category)), '夹具缺少必要断言类别。');
    for (const assertion of fixture.assertions) {
      if (assertion.category === 'effect') requireCondition(assertion.confirmation !== 'runtimeInvariant' && assertion.allowedSources.every((/** @type {string} */ source) => source === 'serverState'), '效果断言必须核验服务端状态。');
      if (assertion.category === 'cleanup') requireCondition(assertion.confirmation === 'runtimeInvariant' && assertion.allowedSources.every((/** @type {string} */ source) => source === 'runtimeState'), '清理断言必须核验运行资源。');
    }
    requireCondition(fixture.reset.postAssertionRefs.every((/** @type {string} */ reference) => fixture.assertions.some((/** @type {any} */ assertion) => assertion.assertionRef === reference)), '复位断言未定义。');
    requireCondition(['reset', 'cleanup'].every((category) => fixture.assertions.some((/** @type {any} */ assertion) => assertion.category === category && fixture.reset.postAssertionRefs.includes(assertion.assertionRef))), '复位须核验初态及资源释放。');
  }
  unique(manifest.faults, (fault) => fault.faultRef, '故障');
  for (const fault of manifest.faults) {
    const fixture = /** @type {any} */ (fixtures.get(fault.fixtureRef));
    requireCondition(Boolean(fixture) && accountRefs.has(fault.accountRef), '故障对象未声明。');
    requireCondition(fault.recoveryFixtureRef === fault.fixtureRef, '故障复位必须对应受影响夹具。');
    requireCondition(fault.expectedAssertionRefs.every((/** @type {string} */ assertion) => fixture.assertions.some((/** @type {any} */ item) => item.assertionRef === assertion)), '故障断言未定义。');
  }
  unique(manifest.measurement.loads, (load) => load.loadRef, '负载');
  for (const load of manifest.measurement.loads) {
    requireCondition(load.accountRefs.every((/** @type {string} */ account) => accountRefs.has(account)), '负载账号未声明。');
    requireCondition(load.scenarioRefs.every((/** @type {string} */ scenario) => fixtures.has(scenario)), '负载场景未声明。');
  }
  if (manifest.world.seed !== null) {
    const seed = BigInt(manifest.world.seed);
    requireCondition(seed >= -(1n << 63n) && seed <= (1n << 63n) - 1n, '种子超出64位范围。');
  }
  return manifest;
}

/** @param {unknown} value */
export function testEnvironmentFingerprint(value) {
  return createHash('sha256').update(JSON.stringify(canonical(assertTestEnvironmentManifest(value)))).digest('hex');
}

/**
 * @param {unknown} value
 * @param {{purpose: 'functional' | 'performance', runRef: string, verification?: unknown, faultRefs?: string[]}} options
 * @returns {any}
 */
export function assertTestEnvironmentRunnable(value, options) {
  const manifest = assertTestEnvironmentManifest(value);
  requireCondition(options.purpose === 'functional' || options.purpose === 'performance', '测试用途无效。');
  requireCondition(manifest.mode === 'dedicated', '禁用清单不能启动实机测试。');
  requireCondition(manifest.authorization.status === 'authorized' && manifest.authorization.worldMutationAllowed, '专用世界操作尚未授权。');
  requireCondition([manifest.server.build, manifest.server.artifactSha256, manifest.server.configurationSha256, manifest.server.java.vendor, manifest.server.java.runtimeVersion, manifest.world.seed].every((item) => item !== null), '环境标识尚未核验。');
  requireCondition(/^21(?:[.+-]|$)/.test(manifest.server.java.runtimeVersion), 'Java运行时不符合21基准。');
  requireCondition(manifest.accounts.every((/** @type {any} */ account) => account.authorizationRef !== null && account.exclusiveLeaseRef !== null), '账号授权或独占租约缺失。');
  requireCondition(manifest.fixtures.every((/** @type {any} */ fixture) => fixture.initialState.sha256 !== null && fixture.reset.timeoutMs !== null && (fixture.reset.snapshot === null || fixture.reset.snapshot.sha256 !== null)), '夹具来源或复位条件缺失。');
  const selectedFaults = options.faultRefs ?? [];
  unique(selectedFaults, (fault) => fault, '选择的故障');
  requireCondition(selectedFaults.every((fault) => manifest.faults.some((/** @type {any} */ declared) => declared.faultRef === fault)), '选择的故障未声明。');
  requireCondition(selectedFaults.length === 0 || manifest.authorization.faultInjectionAllowed, '故障注入尚未授权。');
  requireCondition(validateVerification(options.verification) === true, '缺少有效的当次环境核验证据。');
  const verification = /** @type {any} */ (options.verification);
  requireCondition(verification.runRef === options.runRef && verification.environmentRef === manifest.environmentRef && verification.manifestSha256 === testEnvironmentFingerprint(manifest), '环境证据未绑定当前运行及清单。');
  timestamp(verification.verifiedAt);
  requireCondition(verification.approvalRef === manifest.authorization.approvalRef, '环境授权证据不匹配。');
  const server = verification.server;
  requireCondition(endpointKey(server.endpoint) === endpointKey(manifest.server.endpoint) && server.markerValue === manifest.environmentRef && server.artifactSha256 === manifest.server.artifactSha256 && server.configurationSha256 === manifest.server.configurationSha256 && server.javaRuntimeVersion === manifest.server.java.runtimeVersion, '服务端实际身份不匹配。');
  unique(verification.endpointResolutions, (entry) => endpointKey(entry.endpoint), '端点解析证据');
  const resolutions = new Map(verification.endpointResolutions.map((/** @type {any} */ entry) => [endpointKey(entry.endpoint), entry.addresses.map(addressKey)]));
  const targetAddresses = /** @type {string[] | undefined} */ (resolutions.get(endpointKey(manifest.server.endpoint)));
  requireCondition(Boolean(targetAddresses), '目标端点缺少实际地址核验。');
  if (isIP(manifest.server.endpoint.host)) requireCondition(Boolean(targetAddresses?.includes(addressKey(manifest.server.endpoint.host))), '目标IP与实际解析证据不一致。');
  for (const excluded of manifest.isolation.excludedEndpoints) {
    const addresses = /** @type {string[] | undefined} */ (resolutions.get(endpointKey(excluded)));
    requireCondition(Boolean(addresses), '排除端点缺少实际地址核验。');
    if (isIP(excluded.host)) requireCondition(Boolean(addresses?.includes(addressKey(excluded.host))), '排除IP与实际解析证据不一致。');
    if (excluded.port === manifest.server.endpoint.port) requireCondition(!addresses?.some((address) => targetAddresses?.includes(address)), '测试端点与排除端点解析到同一地址。');
  }
  const world = verification.world;
  requireCondition(world.worldRef === manifest.world.worldRef && world.markerValue === manifest.world.worldRef && world.seed === manifest.world.seed, '世界实际身份不匹配。');
  requireCondition(Object.entries(manifest.world.rules).every(([key, value]) => world.rules[key] === value), '世界实际规则不匹配。');
  unique(world.dimensions, (dimension) => dimension.name, '实际维度');
  const dimensions = new Map(world.dimensions.map((/** @type {any} */ dimension) => [dimension.name, dimension]));
  requireCondition(manifest.world.dimensions.every((/** @type {string} */ name) => dimensions.has(name)), '实际维度不完整。');
  for (const dimension of world.dimensions) requireCondition(dimension.minY <= dimension.maxY && dimension.minX <= dimension.maxX && dimension.minZ <= dimension.maxZ, '实际世界边界倒置。');
  unique(verification.accounts, (account) => account.accountRef, '账号证据');
  unique(verification.accounts, (account) => account.exclusiveLeaseRef, '账号证据租约');
  requireCondition(verification.accounts.length === manifest.accounts.length, '账号证据范围不匹配。');
  for (const account of manifest.accounts) requireCondition(verification.accounts.some((/** @type {any} */ actual) => actual.accountRef === account.accountRef && actual.username.toLowerCase() === account.username.toLowerCase() && actual.authorizationRef === account.authorizationRef && actual.exclusiveLeaseRef === account.exclusiveLeaseRef), '账号实际身份或租约不匹配。');
  unique(verification.fixtures, (fixture) => fixture.fixtureRef, '夹具证据');
  requireCondition(verification.fixtures.length === manifest.fixtures.length, '夹具证据范围不匹配。');
  for (const fixture of manifest.fixtures) {
    const dimension = /** @type {any} */ (dimensions.get(fixture.dimension));
    for (const axis of ['x', 'y', 'z']) {
      const suffix = axis.toUpperCase();
      requireCondition(fixture.region.min[axis] >= dimension['min' + suffix] && fixture.region.max[axis] <= dimension['max' + suffix], '夹具越出实际世界边界。');
    }
    requireCondition(verification.fixtures.some((/** @type {any} */ actual) => actual.fixtureRef === fixture.fixtureRef && actual.initialSha256 === fixture.initialState.sha256 && actual.resetProcedureRef === fixture.reset.procedureRef), '初态或复位实际证据不匹配。');
  }
  if (options.purpose === 'performance') {
    const measurement = manifest.measurement;
    requireCondition(measurement.enabled && [measurement.warmupMs, measurement.durationMs, measurement.repetitions, ...Object.values(measurement.limits)].every((item) => item !== null), '性能时长、负载或数值门槛缺失。');
    for (const budget of Object.values(measurement.latency)) {
      const limits = /** @type {any} */ (budget);
      requireCondition(limits.p50Ms !== null && limits.p95Ms !== null && limits.p99Ms !== null && limits.p50Ms <= limits.p95Ms && limits.p95Ms <= limits.p99Ms, '性能分位门槛缺失或倒置。');
    }
  }
  return manifest;
}

/**
 * @param {unknown} value
 * @param {unknown} environment
 * @param {{verification?: unknown}} options
 * @returns {any}
 */
export function assertTestRunEvidence(value, environment, options) {
  requireCondition(validateEvidence(value) === true, '运行证据不符合 Schema。');
  const record = /** @type {any} */ (value);
  const manifest = assertTestEnvironmentRunnable(environment, { purpose: 'functional', runRef: record.runRef, verification: options.verification });
  requireCondition(record.environmentRef === manifest.environmentRef && record.manifestSha256 === testEnvironmentFingerprint(manifest), '运行证据环境不匹配。');
  const fixture = manifest.fixtures.find((/** @type {any} */ item) => item.fixtureRef === record.fixtureRef);
  requireCondition(Boolean(fixture) && record.fixtureSha256 === fixture.initialState.sha256, '运行证据夹具不匹配。');
  const declaredAccounts = new Set(manifest.accounts.map((/** @type {any} */ account) => account.accountRef));
  requireCondition(record.accountRefs.every((/** @type {string} */ account) => declaredAccounts.has(account)), '运行证据账号越界。');
  const requestIntent = playerCatalog.tools.find((tool) => tool.name === record.request.tool)?.intents.find((intent) => intent.intent === record.request.intent);
  requireCondition(Boolean(requestIntent), '运行请求不在固定玩家目录。');
  const start = timestamp(record.startedAt);
  requireCondition(timestamp(/** @type {any} */ (options.verification).verifiedAt) <= start, '环境核验必须先于场景运行。');
  const finish = timestamp(record.finishedAt);
  requireCondition(start <= finish, '运行证据起止时间倒置。');
  const accepted = record.request.acceptedAt === null ? null : timestamp(record.request.acceptedAt);
  const sent = record.request.sentAt === null ? null : timestamp(record.request.sentAt);
  requireCondition([accepted, sent].every((time) => time === null || (time >= start && time <= finish)), '请求时间不在运行范围内。');
  requireCondition(sent === null || (accepted !== null && accepted <= sent), '发送不能先于接受。');
  unique(record.observations, (observation) => observation.observationRef, '观察引用');
  unique(record.observations, (observation) => String(observation.sequence), '当次观察序号');
  const observations = new Map(record.observations.map((/** @type {any} */ item) => [item.observationRef, item]));
  for (const observation of record.observations) {
    requireCondition(observation.fixtureRef === record.fixtureRef && record.accountRefs.includes(observation.accountRef), '观察串入其他夹具或账号。');
    const time = timestamp(observation.observedAt);
    requireCondition(time >= start && time <= finish, '观察时间不在运行范围内。');
  }
  unique(record.checks, (check) => check.assertionRef, '运行断言');
  for (const check of record.checks) {
    const definition = fixture.assertions.find((/** @type {any} */ assertion) => assertion.assertionRef === check.assertionRef);
    requireCondition(Boolean(definition) && definition.category === check.category, '运行断言与夹具定义不匹配。');
    requireCondition(check.observationRefs.every((/** @type {string} */ reference) => observations.has(reference)), '断言引用缺失观察。');
    requireCondition(check.observationRefs.every((/** @type {string} */ reference) => definition.allowedSources.includes(/** @type {any} */ (observations.get(reference)).source)), '断言观察来源与定义不匹配。');
    const samples = check.observationRefs.map((/** @type {string} */ reference) => /** @type {any} */ (observations.get(reference)));
    const passedEffect = check.category === 'effect' && check.outcome === 'passed';
    if (passedEffect) {
      requireCondition(accepted !== null, '通过的效果断言缺少请求接受时间。');
      if (definition.confirmation === 'stateDelta') {
        requireCondition(requestIntent?.execution !== 'directRead', '只读意图不能把状态变化归为写效果。');
        requireCondition(sent !== null, '写效果缺少实际发送时间。');
      } else {
        const confirmationStart = sent ?? accepted;
        requireCondition(samples.some((/** @type {any} */ observation) => confirmationStart !== null && timestamp(observation.observedAt) >= confirmationStart), '效果观察早于请求接受或实际发送。');
      }
    }
    if (check.outcome === 'passed' && definition.confirmation === 'stateDelta') {
      requireCondition(samples.length >= 2 && samples.some((/** @type {any} */ before) => samples.some((/** @type {any} */ after) => before.subjectRef === after.subjectRef && before.accountRef === after.accountRef && before.sequence < after.sequence && timestamp(before.observedAt) <= timestamp(after.observedAt) && before.snapshotSha256 !== after.snapshotSha256 && (!passedEffect || sent !== null && timestamp(before.observedAt) <= sent && timestamp(after.observedAt) >= sent))), '状态变化缺少同对象且跨越写入发送的前后确认。');
    }
    if (check.category === 'effect' && check.outcome === 'passed') requireCondition(check.observationRefs.every((/** @type {string} */ reference) => /** @type {any} */ (observations.get(reference)).source === 'serverState'), '实际效果不能由请求回执或预测确认。');
    if (check.category === 'cleanup' && check.outcome === 'passed') requireCondition(check.observationRefs.every((/** @type {string} */ reference) => /** @type {any} */ (observations.get(reference)).source === 'runtimeState'), '资源释放须有运行状态证据。');
  }
  requireCondition(record.reset.observationRefs.every((/** @type {string} */ reference) => observations.has(reference)), '复位引用缺失观察。');
  if (record.result === 'passed') {
    requireCondition(record.checks.every((/** @type {any} */ check) => check.outcome === 'passed') && fixture.requiredCheckCategories.every((/** @type {string} */ category) => record.checks.some((/** @type {any} */ check) => check.category === category)), '通过结论缺少必要通过断言。');
    requireCondition(record.reset.outcome === 'passed' && Object.values(record.cleanup).every((value) => value === true), '通过结论缺少复位或释放。');
    requireCondition(record.reset.observationRefs.every((/** @type {string} */ reference) => record.checks.some((/** @type {any} */ check) => check.category === 'reset' && check.observationRefs.includes(reference))), '复位证据没有对应初态断言。');
    const effectSamples = record.checks.filter((/** @type {any} */ check) => check.category === 'effect').flatMap((/** @type {any} */ check) => check.observationRefs.map((/** @type {string} */ reference) => /** @type {any} */ (observations.get(reference))));
    requireCondition(record.reset.observationRefs.every((/** @type {string} */ reference) => {
      const reset = /** @type {any} */ (observations.get(reference));
      return effectSamples.every((/** @type {any} */ effect) => reset.sequence > effect.sequence && timestamp(reset.observedAt) >= timestamp(effect.observedAt));
    }), '复位证据必须在实际效果之后产生。');
  }
  return record;
}
