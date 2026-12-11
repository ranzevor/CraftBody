import test from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from '../tools/lib/contracts.mjs';
import { assertTestEnvironmentManifest, assertTestEnvironmentRunnable, assertTestRunEvidence, testEnvironmentFingerprint } from '../tools/lib/test-environment-checks.mjs';

const example = await readJson(new URL('../config/test-environment.example.json', import.meta.url));

/** @returns {any} */
function functionalManifest() {
  const value = structuredClone(example);
  value.mode = 'dedicated';
  value.authorization = { status: 'authorized', approvalRef: 'unit-approval', worldMutationAllowed: true, faultInjectionAllowed: false };
  value.server.endpoint = { host: '127.0.0.1', port: 25566 };
  value.isolation.excludedEndpoints[0].port = 25566;
  value.server.build = 'unit-server-build';
  value.server.artifactSha256 = 'a'.repeat(64);
  value.server.configurationSha256 = 'b'.repeat(64);
  value.server.java = { major: 21, vendor: 'unit-vendor', runtimeVersion: '21.0.4+7' };
  value.world.seed = '1';
  value.accounts.forEach((/** @type {any} */ account, /** @type {number} */ index) => {
    account.authorizationRef = 'unit-account-authorization-' + index;
    account.exclusiveLeaseRef = 'unit-account-lease-' + index;
  });
  value.fixtures[0].initialState.sha256 = 'c'.repeat(64);
  value.fixtures[0].reset.timeoutMs = 10000;
  return value;
}

/** @param {any} manifest @returns {any} */
function verification(manifest) {
  return {
    schemaVersion: 1, kind: 'testEnvironmentVerification', runRef: 'unit-run', environmentRef: manifest.environmentRef,
    manifestSha256: testEnvironmentFingerprint(manifest), verifiedAt: '2026-10-10T00:00:00.000Z',
    source: 'liveDedicatedEnvironment', probeRef: 'unit-probe',
    server: { endpoint: manifest.server.endpoint, markerValue: manifest.environmentRef, gameVersion: '1.21.1', protocol: 767, artifactSha256: manifest.server.artifactSha256, configurationSha256: manifest.server.configurationSha256, javaRuntimeVersion: manifest.server.java.runtimeVersion },
    world: { worldRef: manifest.world.worldRef, markerValue: manifest.world.worldRef, seed: manifest.world.seed, rules: structuredClone(manifest.world.rules), dimensions: manifest.world.dimensions.map((/** @type {string} */ name) => ({ name, minY: -64, maxY: 319, minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 })) },
    accounts: manifest.accounts.map((/** @type {any} */ account) => ({ accountRef: account.accountRef, username: account.username, authorizationRef: account.authorizationRef, exclusiveLeaseRef: account.exclusiveLeaseRef })),
    fixtures: manifest.fixtures.map((/** @type {any} */ fixture) => ({ fixtureRef: fixture.fixtureRef, initialSha256: fixture.initialState.sha256, resetProcedureRef: fixture.reset.procedureRef, initialAssertions: 'passed', resetAssertions: 'passed' })),
    approvalRef: manifest.authorization.approvalRef,
    endpointResolutions: [{ endpoint: manifest.server.endpoint, addresses: ['127.0.0.1'] }, ...manifest.isolation.excludedEndpoints.map((/** @type {any} */ endpoint) => ({ endpoint, addresses: ['192.0.2.10'] }))]
  };
}

/** @param {any} manifest @param {any} evidence */
function runnable(manifest, evidence) {
  return assertTestEnvironmentRunnable(manifest, { purpose: 'functional', runRef: 'unit-run', verification: evidence });
}

/** @param {any} manifest @returns {any} */
function runEvidence(manifest) {
  const fixture = manifest.fixtures[0];
  const observation = (/** @type {string} */ reference, /** @type {string} */ source, /** @type {number} */ sequence, /** @type {string} */ digest) => ({
    observationRef: reference, fixtureRef: fixture.fixtureRef, accountRef: 'actor-a', subjectRef: source === 'runtimeState' ? 'actor-resources' : 'target-block',
    source, observedAt: sequence === 1 ? '2026-10-10T00:00:01.060Z' : sequence === 2 ? '2026-10-10T00:00:01.300Z' : '2026-10-10T00:00:01.900Z', sequence, snapshotSha256: digest.repeat(64)
  });
  return {
    schemaVersion: 1, kind: 'testRunEvidence', runRef: 'unit-run', environmentRef: manifest.environmentRef, manifestSha256: testEnvironmentFingerprint(manifest),
    sourceCommit: 'd'.repeat(40), fixtureRef: fixture.fixtureRef, fixtureSha256: fixture.initialState.sha256, accountRefs: ['actor-a', 'actor-b'],
    startedAt: '2026-10-10T00:00:01.000Z', finishedAt: '2026-10-10T00:00:02.000Z',
    request: { operationRef: 'unit-operation', tool: 'operate_block', intent: 'dig', parametersSha256: 'e'.repeat(64), acceptedAt: '2026-10-10T00:00:01.050Z', sentAt: '2026-10-10T00:00:01.075Z' },
    observations: [observation('before-effect', 'serverState', 1, 'a'), observation('after-effect', 'serverState', 2, 'b'), observation('after-reset', 'serverState', 3, 'a'), observation('released-resources', 'runtimeState', 4, 'c')],
    checks: fixture.assertions.map((/** @type {any} */ assertion) => ({ assertionRef: assertion.assertionRef, category: assertion.category, outcome: 'passed', observationRefs: assertion.category === 'effect' ? ['before-effect', 'after-effect'] : assertion.category === 'cleanup' ? ['released-resources'] : assertion.category === 'reset' ? ['after-reset'] : ['after-effect'] })),
    result: 'passed', reset: { outcome: 'passed', observationRefs: ['after-reset'] },
    cleanup: { controlsReleased: true, leasesReleased: true, subscriptionsBounded: true }
  };
}

test('禁用样例仅通过静态清单门禁，不能作为实机可用证据', () => {
  assert.equal(assertTestEnvironmentManifest(example), example);
  assert.throws(() => assertTestEnvironmentRunnable(example, { purpose: 'functional', runRef: 'unit-run' }), /禁用/);
  assert.equal(example.authorization.status, 'pending');
  assert.equal(example.server.artifactSha256, null);
  assert.equal(example.world.seed, null);
  assert.equal(example.measurement.enabled, false);
});

test('测试环境清单版本2显式选择策略，旧版本及旧证据引用拒绝', () => {
  assert.equal(example.schemaVersion, 2);
  assert.equal(example.evidence.schemaRef, 'urn:craftbody:test-environment:2#/$defs/RunEvidence');
  assert.equal(assertTestEnvironmentManifest(example), example);
  const previous = structuredClone(example);
  previous.schemaVersion = 1;
  assert.throws(() => assertTestEnvironmentManifest(previous), /Schema/);
  previous.evidence.schemaRef = 'urn:craftbody:test-environment:1#/$defs/RunEvidence';
  previous.safety = {
    movementWindowMs: 3000, minimumDisplacementBlocks: 1.5, liquidCost: 1000, maxInputDurationMs: 1000,
    exemptionPolicy: 'actualDigPlaceTransactionsOnly', replanningResetsWindow: false,
    cancelPolicy: 'settleOrIsolateBeforeRelease', effectConfirmation: 'serverState', repeatPolicy: 'deduplicateWrites'
  };
  assert.throws(() => assertTestEnvironmentManifest(previous), /Schema/);
  previous.schemaVersion = 2;
  previous.evidence.schemaRef = example.evidence.schemaRef;
  assert.throws(() => assertTestEnvironmentManifest(previous), /Schema/);
  const staleReference = structuredClone(example);
  staleReference.evidence.schemaRef = 'urn:craftbody:test-environment:1#/$defs/RunEvidence';
  assert.throws(() => assertTestEnvironmentManifest(staleReference), /Schema/);
  assert.equal(verification(example).schemaVersion, 1);
  assert.equal(runEvidence(example).schemaVersion, 1);
});

test('严格字段拒绝原始凭据、版本漂移、非专用世界与无效运行策略', () => {
  for (const mutation of [
    /** @param {any} value */ (value) => { value.server.password = 'raw-credential'; },
    /** @param {any} value */ (value) => { value.server.controllerSecretRef = 'raw-credential'; },
    /** @param {any} value */ (value) => { value.accounts[0].credentialRef = 'file:../credential'; },
    /** @param {any} value */ (value) => { value.server.gameVersion = '1.21.2'; },
    /** @param {any} value */ (value) => { value.server.protocol = 768; },
    /** @param {any} value */ (value) => { value.server.java.major = 17; },
    /** @param {any} value */ (value) => { value.world.dedicated = false; },
    /** @param {any} value */ (value) => { value.world.disposable = false; },
    /** @param {any} value */ (value) => { value.safety.movementProgress.windowMs = 0; },
    /** @param {any} value */ (value) => { value.safety.movementProgress.minimumDisplacementBlocks = -1; },
    /** @param {any} value */ (value) => { value.safety.movementProgress.windowMs = Infinity; },
    /** @param {any} value */ (value) => { value.safety.maxInputDurationMs = 0; },
    /** @param {any} value */ (value) => { value.safety.maxInputDurationMs = 3600001; },
    /** @param {any} value */ (value) => { value.safety.navigationPolicy = 'constantWaterPenalty'; },
    /** @param {any} value */ (value) => { value.safety.pausePolicy = 'anyWorkFlag'; },
    /** @param {any} value */ (value) => { value.safety.cancelPolicy = 'releaseImmediately'; },
    /** @param {any} value */ (value) => { value.safety.effectConfirmation = 'requestSent'; },
    /** @param {any} value */ (value) => { value.evidence.retainSecrets = true; },
    /** @param {any} value */ (value) => { value.authorization.worldMutationAllowed = true; }
  ]) {
    const invalid = structuredClone(example); mutation(invalid);
    assert.throws(() => assertTestEnvironmentManifest(invalid));
  }
});

test('测试环境显式记录每组移动进度参数与输入期限', () => {
  const manifest = structuredClone(example);
  manifest.safety.movementProgress = { windowMs: 1500, minimumDisplacementBlocks: 0.75 };
  manifest.safety.maxInputDurationMs = 2000;
  assert.equal(assertTestEnvironmentManifest(manifest), manifest);
  assert.notEqual(testEnvironmentFingerprint(manifest), testEnvironmentFingerprint(example));
});

test('跨对象隔离拒绝日常世界账号端点、重复身份和未知引用', () => {
  for (const mutation of [
    /** @param {any} value */ (value) => { value.world.worldRef = value.isolation.excludedWorldRefs[0]; value.world.marker.value = value.world.worldRef; },
    /** @param {any} value */ (value) => { value.accounts[0].username = 'dailyplayer'; },
    /** @param {any} value */ (value) => { value.server.endpoint = value.isolation.excludedEndpoints[0]; },
    /** @param {any} value */ (value) => { value.accounts[1].accountRef = value.accounts[0].accountRef; },
    /** @param {any} value */ (value) => { value.accounts[1].username = value.accounts[0].username.toLowerCase(); },
    /** @param {any} value */ (value) => { value.accounts.forEach((/** @type {any} */ account) => { account.credentialRef = 'env:SAME_TEST_SECRET'; }); },
    /** @param {any} value */ (value) => { value.fixtures[0].worldRef = 'another-world'; },
    /** @param {any} value */ (value) => { value.fixtures[0].dimension = 'custom:unknown'; },
    /** @param {any} value */ (value) => { value.faults[0].accountRef = 'unknown-actor'; },
    /** @param {any} value */ (value) => { value.faults[0].recoveryFixtureRef = 'another-fixture'; },
    /** @param {any} value */ (value) => { value.measurement.loads[0].scenarioRefs = ['another-fixture']; },
    /** @param {any} value */ (value) => { value.measurement.loads[0].accountRefs = ['unknown-actor']; }
  ]) {
    const invalid = structuredClone(example); mutation(invalid);
    assert.throws(() => assertTestEnvironmentManifest(invalid));
  }
});

test('复位必须界定区域、来源、断言和隔离失败，不能靠伪作业绕过守卫', () => {
  for (const mutation of [
    /** @param {any} value */ (value) => { value.fixtures[0].region.min.x = 20; },
    /** @param {any} value */ (value) => { value.fixtures[0].region.max.y = 2048; },
    /** @param {any} value */ (value) => { value.fixtures[0].reset.requiresNoActiveActors = false; },
    /** @param {any} value */ (value) => { value.fixtures[0].reset.onFailure = 'continue'; },
    /** @param {any} value */ (value) => { value.fixtures[0].reset.strategy = 'restoreSnapshot'; },
    /** @param {any} value */ (value) => { value.fixtures[0].reset.postAssertionRefs = ['resources-released']; },
    /** @param {any} value */ (value) => { value.fixtures[0].reset.postAssertionRefs = ['unknown-assertion']; },
    /** @param {any} value */ (value) => { value.fixtures[0].assertions[1].allowedSources = ['runtimeState']; },
    /** @param {any} value */ (value) => { value.fixtures[0].assertions[1].confirmation = 'runtimeInvariant'; },
    /** @param {any} value */ (value) => { value.world.seed = '9223372036854775808'; }
  ]) {
    const invalid = structuredClone(example); mutation(invalid);
    assert.throws(() => assertTestEnvironmentManifest(invalid));
  }
});

test('功能进入条件要求当次活跃证据、账号独占与已核验复位', () => {
  const manifest = functionalManifest();
  assert.equal(runnable(manifest, verification(manifest)), manifest);
  assert.throws(() => assertTestEnvironmentRunnable(manifest, { purpose: 'functional', runRef: 'unit-run' }), /证据/);
  for (const mutation of [
    /** @param {any} value */ (value) => { value.authorization.worldMutationAllowed = false; },
    /** @param {any} value */ (value) => { value.server.artifactSha256 = null; },
    /** @param {any} value */ (value) => { value.server.java.runtimeVersion = '17.0.1'; },
    /** @param {any} value */ (value) => { value.accounts[0].exclusiveLeaseRef = null; },
    /** @param {any} value */ (value) => { value.accounts[1].exclusiveLeaseRef = value.accounts[0].exclusiveLeaseRef; },
    /** @param {any} value */ (value) => { value.fixtures[0].initialState.sha256 = null; },
    /** @param {any} value */ (value) => { value.fixtures[0].reset.timeoutMs = null; }
  ]) {
    const invalid = structuredClone(manifest); mutation(invalid);
    assert.throws(() => runnable(invalid, verification(manifest)));
  }
  for (const mutation of [
    /** @param {any} value */ (value) => { value.source = 'cachedConfiguration'; },
    /** @param {any} value */ (value) => { value.runRef = 'previous-run'; },
    /** @param {any} value */ (value) => { value.manifestSha256 = 'f'.repeat(64); },
    /** @param {any} value */ (value) => { value.server.markerValue = 'ordinary-server'; },
    /** @param {any} value */ (value) => { value.server.artifactSha256 = 'f'.repeat(64); },
    /** @param {any} value */ (value) => { value.world.markerValue = 'ordinary-world'; },
    /** @param {any} value */ (value) => { value.world.dimensions[0].maxY = 63; },
    /** @param {any} value */ (value) => { value.accounts[1].exclusiveLeaseRef = value.accounts[0].exclusiveLeaseRef; },
    /** @param {any} value */ (value) => { value.fixtures[0].resetAssertions = 'failed'; },
    /** @param {any} value */ (value) => { value.endpointResolutions[1].addresses = ['127.0.0.1']; },
    /** @param {any} value */ (value) => { value.endpointResolutions.pop(); },
    /** @param {any} value */ (value) => { value.endpointResolutions[0].addresses = ['999.0.0.1']; }
  ]) {
    const invalid = verification(manifest); mutation(invalid);
    assert.throws(() => runnable(manifest, invalid));
  }
});

test('故障注入独立授权，声明故障不自动取得执行权', () => {
  const manifest = functionalManifest();
  assert.throws(() => assertTestEnvironmentRunnable(manifest, { purpose: 'functional', runRef: 'unit-run', verification: verification(manifest), faultRefs: ['disconnect-after-send'] }), /故障注入/);
  manifest.authorization.faultInjectionAllowed = true;
  assert.equal(assertTestEnvironmentRunnable(manifest, { purpose: 'functional', runRef: 'unit-run', verification: verification(manifest), faultRefs: ['disconnect-after-send'] }), manifest);
  assert.throws(() => assertTestEnvironmentRunnable(manifest, { purpose: 'functional', runRef: 'unit-run', verification: verification(manifest), faultRefs: ['undeclared-fault'] }), /未声明/);
});

test('功能与性能分别进入，未冻结时长和数值门槛不能出性能通过结论', () => {
  const manifest = functionalManifest();
  assert.equal(runnable(manifest, verification(manifest)), manifest);
  assert.throws(() => assertTestEnvironmentRunnable(manifest, { purpose: 'performance', runRef: 'unit-run', verification: verification(manifest) }), /性能/);
  manifest.measurement.enabled = true;
  manifest.measurement.warmupMs = 100;
  manifest.measurement.durationMs = 1000;
  manifest.measurement.repetitions = 2;
  Object.keys(manifest.measurement.limits).forEach((key) => { manifest.measurement.limits[key] = key.includes('Ratio') ? 0.5 : 1; });
  Object.values(manifest.measurement.latency).forEach((/** @type {any} */ budget) => { budget.p50Ms = 1; budget.p95Ms = 2; budget.p99Ms = 3; });
  assert.equal(assertTestEnvironmentRunnable(manifest, { purpose: 'performance', runRef: 'unit-run', verification: verification(manifest) }), manifest);
  manifest.measurement.latency.accepted.p95Ms = 4;
  assert.throws(() => assertTestEnvironmentRunnable(manifest, { purpose: 'performance', runRef: 'unit-run', verification: verification(manifest) }), /分位/);
});

test('运行证据绑定源码、清单、夹具、账号及真实前后状态', () => {
  const manifest = functionalManifest();
  const proof = verification(manifest);
  const record = runEvidence(manifest);
  assert.equal(assertTestRunEvidence(record, manifest, { verification: proof }), record);
  for (const mutation of [
    /** @param {any} value */ (value) => { value.manifestSha256 = 'f'.repeat(64); },
    /** @param {any} value */ (value) => { value.fixtureSha256 = 'f'.repeat(64); },
    /** @param {any} value */ (value) => { value.sourceCommit = 'unknown'; },
    /** @param {any} value */ (value) => { value.request.tool = 'create_bot'; },
    /** @param {any} value */ (value) => { value.request.intent = 'arbitrary'; },
    /** @param {any} value */ (value) => { value.request.sentAt = '2026-10-10T00:00:01.025Z'; },
    /** @param {any} value */ (value) => { value.observations[0].source = 'requestReceipt'; },
    /** @param {any} value */ (value) => { value.observations[0].source = 'prediction'; },
    /** @param {any} value */ (value) => { value.observations[0].accountRef = 'unknown-actor'; },
    /** @param {any} value */ (value) => { value.observations[0].fixtureRef = 'another-fixture'; },
    /** @param {any} value */ (value) => { value.observations[1].snapshotSha256 = value.observations[0].snapshotSha256; },
    /** @param {any} value */ (value) => { value.observations[1].subjectRef = 'other-block'; },
    /** @param {any} value */ (value) => { value.observations[1].sequence = 1; },
    /** @param {any} value */ (value) => { value.checks[1].observationRefs = ['after-effect']; },
    /** @param {any} value */ (value) => { value.checks[1].observationRefs = ['missing-observation']; },
    /** @param {any} value */ (value) => { value.checks[1].category = 'safety'; },
    /** @param {any} value */ (value) => { value.finishedAt = '2026-10-10T00:00:00.500Z'; },
    /** @param {any} value */ (value) => { value.finishedAt = '2026-02-30T00:00:02.000Z'; }
  ]) {
    const invalid = structuredClone(record); mutation(invalid);
    assert.throws(() => assertTestRunEvidence(invalid, manifest, { verification: proof }));
  }
});

test('通过结论不能覆盖未知、缺失类别、复位失败或遗留控制', () => {
  const manifest = functionalManifest();
  const record = runEvidence(manifest);
  for (const mutation of [
    /** @param {any} value */ (value) => { value.checks[1].outcome = 'unknown'; },
    /** @param {any} value */ (value) => { value.checks[4].observationRefs = ['after-effect']; value.reset.observationRefs = ['after-effect']; },
    /** @param {any} value */ (value) => { value.checks.pop(); },
    /** @param {any} value */ (value) => { value.reset.outcome = 'notRun'; },
    /** @param {any} value */ (value) => { value.reset.observationRefs = ['released-resources']; },
    /** @param {any} value */ (value) => { value.cleanup.controlsReleased = false; },
    /** @param {any} value */ (value) => { value.cleanup.leasesReleased = false; },
    /** @param {any} value */ (value) => { value.cleanup.subscriptionsBounded = false; },
    /** @param {any} value */ (value) => { value.checks[5].observationRefs = ['after-effect']; }
  ]) {
    const invalid = structuredClone(record); mutation(invalid);
    assert.throws(() => assertTestRunEvidence(invalid, manifest, { verification: verification(manifest) }));
  }
});

test('清单指纹绑定语义且不随对象键序变化，旧证据不能覆盖新配置', () => {
  const manifest = functionalManifest();
  const reordered = Object.fromEntries(Object.entries(manifest).reverse());
  assert.equal(testEnvironmentFingerprint(manifest), testEnvironmentFingerprint(reordered));
  const previous = verification(manifest);
  manifest.fixtures[0].region.max.x += 1;
  assert.throws(() => runnable(manifest, previous), /绑定/);
});

test('凭据别名、控制器共享引用与IPv6同地址不能绕过对象隔离', () => {
  const paths = structuredClone(example);
  const aliases = process.platform === 'win32' ? ['file:C:/private/test-credential', 'file:c:/PRIVATE/test-credential'] : ['file:/private/subdirectory/../test-credential', 'file:/private/test-credential'];
  paths.accounts[0].credentialRef = aliases[0];
  paths.accounts[1].credentialRef = aliases[1];
  assert.throws(() => assertTestEnvironmentManifest(paths));
  const controller = structuredClone(example);
  controller.accounts[0].credentialRef = controller.server.controllerSecretRef;
  assert.throws(() => assertTestEnvironmentManifest(controller), /凭据/);
  if (process.platform === 'win32') {
    const environment = structuredClone(example);
    environment.accounts[0].credentialRef = 'env:UNIT_ACCOUNT_SECRET';
    environment.accounts[1].credentialRef = 'env:unit_account_secret';
    assert.throws(() => assertTestEnvironmentManifest(environment), /凭据/);
  }
  const manifest = functionalManifest();
  const sameIpv6 = verification(manifest);
  sameIpv6.endpointResolutions[1].addresses = ['0:0:0:0:0:0:0:1'];
  assert.throws(() => runnable(manifest, sameIpv6), /同一地址/);
  const changedLiteral = verification(manifest);
  changedLiteral.endpointResolutions[0].addresses = ['192.0.2.11'];
  assert.throws(() => runnable(manifest, changedLiteral), /目标IP/);
});

test('当次环境核验必须包含已生效世界规则，制品及配置摘要不能替代', () => {
  const manifest = functionalManifest();
  assert.equal(runnable(manifest, verification(manifest)), manifest);
  const missing = verification(manifest);
  delete missing.world.rules;
  assert.throws(() => runnable(manifest, missing), /核验证据/);
  for (const mutation of [
    /** @param {any} value */ (value) => { value.world.rules.difficulty = 'hard'; },
    /** @param {any} value */ (value) => { value.world.rules.doDaylightCycle = !value.world.rules.doDaylightCycle; },
    /** @param {any} value */ (value) => { value.world.rules.mobGriefing = !value.world.rules.mobGriefing; },
    /** @param {any} value */ (value) => { value.world.rules.pvp = !value.world.rules.pvp; }
  ]) {
    const invalid = verification(manifest);
    mutation(invalid);
    assert.equal(invalid.server.configurationSha256, manifest.server.configurationSha256);
    assert.throws(() => runnable(manifest, invalid), /实际规则/);
  }
});

test('写效果须有接受和发送记录，前后状态必须跨越发送时点', () => {
  const manifest = functionalManifest();
  const record = runEvidence(manifest);
  const proof = verification(manifest);
  assert.equal(assertTestRunEvidence(record, manifest, { verification: proof }), record);
  for (const mutation of [
    /** @param {any} value */ (value) => { value.request.acceptedAt = null; value.request.sentAt = null; },
    /** @param {any} value */ (value) => { value.request.sentAt = null; },
    /** @param {any} value */ (value) => { value.request.sentAt = '2026-10-10T00:00:01.301Z'; },
    /** @param {any} value */ (value) => { value.observations[1].observedAt = '2026-10-10T00:00:01.070Z'; },
    /** @param {any} value */ (value) => { value.observations[0].observedAt = '2026-10-10T00:00:01.080Z'; }
  ]) {
    const invalid = structuredClone(record);
    mutation(invalid);
    assert.throws(() => assertTestRunEvidence(invalid, manifest, { verification: proof }));
  }
  const sameMillisecond = structuredClone(record);
  sameMillisecond.request.sentAt = sameMillisecond.observations[1].observedAt;
  assert.equal(assertTestRunEvidence(sameMillisecond, manifest, { verification: proof }), sameMillisecond);
});

test('纯读取可确认服务端状态而无需发送游戏包，不能声称产生写效果', () => {
  const manifest = functionalManifest();
  manifest.fixtures[0].assertions[1].confirmation = 'stateMatch';
  const record = runEvidence(manifest);
  record.request.tool = 'get_game_context';
  record.request.intent = 'world';
  record.request.sentAt = null;
  assert.equal(assertTestRunEvidence(record, manifest, { verification: verification(manifest) }), record);
  const writeClaim = functionalManifest();
  const invalid = runEvidence(writeClaim);
  invalid.request.tool = 'get_game_context';
  invalid.request.intent = 'world';
  invalid.request.sentAt = null;
  assert.throws(() => assertTestRunEvidence(invalid, writeClaim, { verification: verification(writeClaim) }), /只读/);
});
