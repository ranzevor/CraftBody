import { snapshotBoundedJson } from '../contracts/bounded-json.js';
/** @typedef {import('../contracts/player-application.js').OwnedPlayerBot & { inspect?: () => { failureDiagnostic?: import('../contracts/connection-diagnostics.js').ConnectionFailureDiagnostic | null } }} Bot */
export class ManagementOperationError extends Error {
  /** @param {string} code @param {string} message @param {boolean} [uncertain] */
  constructor(code, message, uncertain = false) { super(message); this.name = 'ManagementOperationError'; this.code = code; this.uncertain = uncertain; }
}
const botName = Object.freeze({ type: 'string', minLength: 1, maxLength: 64 });
const definitions = Object.freeze([
  { name: 'bots.list', role: 'manager', execution: 'directRead', summary: '列出获授权Bot的连接状态。', properties: {}, required: [] },
  { name: 'bot.status', role: 'manager', execution: 'directRead', summary: '查询指定Bot连接状态。', properties: { botName }, required: ['botName'] },
  { name: 'bot.connect', role: 'manager', execution: 'lifecycle', summary: '请求连接指定Bot。', properties: { botName }, required: ['botName'] },
  { name: 'bot.disconnect', role: 'manager', execution: 'lifecycle', summary: '请求关闭指定Bot连接和动作。', properties: { botName }, required: ['botName'] },
  { name: 'queue.status', role: 'manager', execution: 'directRead', summary: '查询指定Bot的队列计数。', properties: { botName }, required: ['botName'] },
  { name: 'configuration.read', role: 'developer', execution: 'directRead', summary: '查询脱敏配置和获授权Bot。', properties: {}, required: [] },
  { name: 'diagnostics.read', role: 'developer', execution: 'directRead', summary: '查询指定Bot会话代次和队列计数。', properties: { botName }, required: ['botName'] }
]);
export const managementOperationSpecs = /** @type {readonly any[]} */ (snapshotBoundedJson(definitions.map(entry => ({
  name: entry.name, role: entry.role, execution: entry.execution, summary: entry.summary,
  inputSchema: { type: 'object', properties: entry.properties, required: entry.required, additionalProperties: false }
}))));
/** @param {any} configuration */
export function projectManagementConfiguration(configuration) {
  if (typeof configuration?.viewer?.enabled !== 'boolean') throw new TypeError('Viewer 配置必须明确启用状态。');
  return /** @type {any} */ (snapshotBoundedJson({
    schemaVersion: configuration.schemaVersion, minecraft: configuration.minecraft, scheduler: configuration.scheduler,
    control: configuration.control, workers: configuration.workers, viewer: configuration.viewer, events: configuration.events,
    storage: { retentionDays: configuration.storage.retentionDays, maxBytes: configuration.storage.maxBytes,
      pageSize: configuration.storage.pageSize, maxQueryDays: configuration.storage.maxQueryDays,
      maxScanEntries: configuration.storage.maxScanEntries, maxPendingWrites: configuration.storage.maxPendingWrites },
    logging: { level: configuration.logging.level },
    web: { enabled: configuration.web.enabled, host: configuration.web.host, port: configuration.web.port,
      auth: { mode: configuration.web.auth.mode, sessionTtlMs: configuration.web.auth.sessionTtlMs, idleTimeoutMs: configuration.web.auth.idleTimeoutMs },
      viewerEnabled: configuration.web.enabled && configuration.viewer.enabled }
  }));
}
/** @param {string} name @param {unknown} input */
export function parseManagementOperation(name, input) {
    const definition = managementOperationSpecs.find(spec => spec.name === name);
    if (!definition) throw new ManagementOperationError('unknownOperation', '没有此管理操作。');
    let args;
    try { args = /** @type {Record<string,unknown>} */ (snapshotBoundedJson(input)); }
    catch { throw new ManagementOperationError('invalidParameters', '管理参数必须是限额内的普通JSON对象。'); }
    if (!args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(key => !Object.hasOwn(definition.inputSchema.properties, key)) ||
        definition.inputSchema.required.some((/** @type {string} */ key) => !Object.hasOwn(args, key)) ||
        Object.hasOwn(args, 'botName') && (typeof args.botName !== 'string' || args.botName.length < 1 || args.botName.length > 64)) throw new ManagementOperationError('invalidParameters', '管理参数字段或范围无效。');
    const selected = typeof args.botName === 'string' ? args.botName : null;
    return { definition, args, selected };
}
/** @param {{name:string,username:string}} bot @param {import('../contracts/kernel.js').SessionSnapshot} state */
export function projectManagementBot(bot, state) {
  return { name: bot.name, username: bot.username, state: state.state, isolated: state.isolated,
    gameVersion: state.gameVersion, dimension: state.dimensionRef, ready: state.state === 'ready' && !state.isolated };
}
/** @param {readonly {status:string}[]} entries */
export function projectManagementQueue(entries) {
  /** @type {Record<string,number>} */ const values = { queued: 0, running: 0, settling: 0, succeeded: 0, failed: 0, cancelled: 0, timedOut: 0, isolated: 0, uncertain: 0 };
  for (const item of entries) if (Object.hasOwn(values, item.status)) values[item.status]++;
  return { retained: entries.length, ...values };
}

/** 主进程创建；仅接收实际Bot和已验证配置，管理目录独立于玩家MCP。
 * @param {{bots:readonly Bot[],authorization:ReturnType<typeof import('./webAuthorization.js').createWebAuthorization>,configuration:any}} options */
export function createManagementApplication({ bots, authorization, configuration }) {
  const known = new Map(bots.map(bot => [bot.name, bot]));
  if (known.size !== bots.length) throw new TypeError('管理Bot名称重复。');
  const stable = projectManagementConfiguration(configuration);
  /** @param {Bot} bot */
  function status(bot) { return projectManagementBot(bot, bot.session.inspect()); }
  /** @param {Bot} bot */
  function counts(bot) { return projectManagementQueue(bot.queue.list()); }
  /** @param {object} identity */
  function listSpecs(identity) {
    const roles = authorization.describe(identity).roles;
    return managementOperationSpecs.filter(spec => roles.includes(spec.role));
  }
  /** @param {object} identity @param {string} name @param {unknown} input */
  function call(identity, name, input) {
    const { definition, args, selected } = parseManagementOperation(name, input);
    authorization.requireRole(identity, definition.role, selected);
    const scope = authorization.describe(identity), bot = selected === null ? null : known.get(selected);
    if (selected !== null && !bot) throw new ManagementOperationError('botUnavailable', '指定Bot当前不可用。');
    let result;
    switch (name) {
      case 'bots.list': result = { bots: scope.botNames.map(botName => known.get(botName)).filter(/** @returns {bot is Bot} */ (bot) => bot !== undefined).map(status) }; break;
      case 'bot.status': result = status(/** @type {Bot} */ (bot)); break;
      case 'queue.status': result = { name: selected, queue: counts(/** @type {Bot} */ (bot)) }; break;
      case 'bot.connect': case 'bot.disconnect': {
        const target = /** @type {Bot} */ (bot);
        authorization.requireRole(identity, 'manager', target.name);
        const response = name === 'bot.connect' ? target.session.connect() : target.session.disconnect();
        result = { accepted: response.status === 'accepted', bot: status(target) }; break;
      }
      case 'configuration.read': result = { configuration: stable,
        bots: scope.botNames.map(botName => known.get(botName)).filter(/** @returns {bot is Bot} */ (bot) => bot !== undefined).map(bot => ({ name: bot.name, username: bot.username })) }; break;
      case 'diagnostics.read': {
        const target = /** @type {Bot} */ (bot), state = target.session.inspect();
        result = { name: selected, session: { state: state.state, isolated: state.isolated, epoch: state.epoch,
          dimensionEpoch: state.dimensionEpoch, executionGeneration: state.executionGeneration }, queue: counts(target),
          connectionFailure: target.inspect?.().failureDiagnostic ?? null }; break;
      }
      default: throw new ManagementOperationError('unknownOperation', '没有此管理操作。');
    }
    const response = snapshotBoundedJson(result);
    authorization.requireRole(identity, definition.role, selected);
    return response;
  }
  return Object.freeze({ listSpecs, call });
}
