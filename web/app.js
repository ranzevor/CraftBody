import { createApi, createPlayerEventClient, ApiError, element, message, node, stateLabel as label, intentLabel, toolLabel, slotLabel, equipmentSlotLabel, argumentLabel, furnaceLabel, blockFaceLabel, operationChoices, formArguments, nextPageArguments, playerResultText, managementResultText } from './shared.js';
let ended = false, busy = false, refreshPending = false, generation = 0, currentPanel = 'overview';
let operationPinned = false, operationRevision = 0, operationView = '';
let eventsLive = false, eventOperationsPending = false;
/** @type {string|null} */ let requestCursor = null;
const api = createApi(() => { stop(); location.replace('/'); });
const status = element('#status'), roleSelect = /** @type {HTMLSelectElement} */ (element('#role'));
const toolSelect = /** @type {HTMLSelectElement} */ (element('#tool')), intentSelect = /** @type {HTMLSelectElement} */ (element('#intent'));
/** @type {any[]} */ let roles = [];
/** @type {any[]} */ let specs = [];
/** @type {any[]} */ let capabilities = [];
/** @type {any[]} */ let knownOperations = [];
/** @type {any} */ let session = null;
/** @type {ReturnType<typeof import('./viewer.js').createViewerPanel>|null} */ let viewer = null;
/** @type {Map<string,HTMLInputElement|HTMLSelectElement>} */ const fields = new Map();
/** @type {ReturnType<typeof setInterval>|undefined} */ let interval;
/** @type {ReturnType<typeof setTimeout>|undefined} */ let eventRefreshTimer;
const events = createPlayerEventClient({ origin: location.origin,
  authorize: async () => {
    const current = await api.get('/api/session');
    session = current.session; api.setCsrf(session.csrfToken); return session.csrfToken;
  },
  onSnapshot: snapshot => {
    updateRole(snapshot.roles[0]); operationRevision++;
    if (!operationPinned) renderOperations(snapshot.operations[0], roleSelect.value);
    queueEventRefresh();
  },
  onEvent: event => {
    operationRevision++;
    if (event.type === 'BOT_LIFECYCLE') updateRole({ ...event.data.role, ...event.data.connection });
    if (event.type === 'ACTION_SETTLED') show('#operation-result', playerResultText({ kind: 'result', outcome: event.data.operation.outcome, data: { operation: event.data.operation } }));
    queueEventRefresh(event.type !== 'BOT_LIFECYCLE');
  },
  onState: state => {
    eventsLive = state === 'live';
    if (ended) return;
    const descriptions = /** @type {Record<string,string>} */ ({ connecting: '正在连接角色状态…', live: '角色状态与操作结果自动更新。', recovering: '状态连接中断，正在重新连接…', idle: '', closed: '' });
    element('#events-status').textContent = descriptions[state] ?? '';
  }
});
/** @param {string} selector @param {string} text */ function show(selector, text) { const target = element(selector); target.textContent = text; target.removeAttribute('hidden'); }
/** @param {unknown} error */ function report(error) { if (!ended) status.textContent = message(error); }
/** @param {any} value */
function updateRole(value) {
  const index = roles.findIndex(role => role.name === value.name);
  if (index < 0) return;
  const previous = roles[index], option = [...roleSelect.options].find(entry => entry.value === previous.roleRef);
  roles[index] = { ...previous, ...value };
  if (option) { option.value = roles[index].roleRef; option.textContent = value.name + ' · ' + label(roles[index].state); }
  if (previous.roleRef !== roles[index].roleRef) { generation++; operationRevision++; }
}
function selectEvents() { eventsLive = false; events.select(roles.find(role => role.roleRef === roleSelect.value)?.name ?? null); }
/** @param {boolean} [operations] */
function queueEventRefresh(operations = false) {
  eventOperationsPending ||= operations;
  if (eventRefreshTimer !== undefined || ended) return;
  eventRefreshTimer = setTimeout(() => {
    eventRefreshTimer = undefined;
    const reloadOperations = eventOperationsPending; eventOperationsPending = false;
    if (ended) return;
    if (reloadOperations && !operationPinned && roleSelect.value) void loadOperations(roleSelect.value, null).catch(report);
    void refresh().catch(report);
  }, 0);
}
/** @param {string} text @param {()=>void|Promise<void>} action */ function button(text, action) {
  const value = document.createElement('button'); value.type = 'button'; value.textContent = text;
  value.addEventListener('click', async () => { if (value.disabled || ended) return; value.disabled = true;
    try { await action(); } catch (error) { report(error); } finally { value.disabled = false; } }); return value;
}
/** @param {string} panel */ function selectPanel(panel) {
  currentPanel = panel;
  for (const tab of document.querySelectorAll('button[data-panel]')) {
    const chosen = /** @type {HTMLElement} */ (tab).dataset.panel === panel; tab.setAttribute('aria-pressed', String(chosen));
    element('#' + /** @type {HTMLElement} */ (tab).dataset.panel).toggleAttribute('hidden', !chosen);
  }
  if (panel === 'requests') void loadRequests(null).catch(report);
  if (panel === 'viewer' && viewer) void viewer.open(/** @type {HTMLSelectElement} */ (element('#viewer-role')).value);
  else viewer?.close();
}
for (const tab of document.querySelectorAll('button[data-panel]')) tab.addEventListener('click', () => selectPanel(/** @type {HTMLElement} */ (tab).dataset.panel ?? 'overview'));
/** @param {string} kind @param {string} name @param {unknown} args */
async function submit(kind, name, args) {
  const requestId = crypto.randomUUID();
  status.textContent = '正在提交请求…';
  try {
    const response = await api.post('/api/' + kind + '/call', { requestId, name, arguments: args });
    status.textContent = kind === 'player' && response.result.kind === 'accepted' ? '请求已受理，后续结果请查询操作。' : '请求结果已返回。';
    return { requestId, result: response.result };
  } catch (error) {
    status.textContent = message(error);
    if (error instanceof ApiError && error.outcomeUnconfirmed) status.textContent += ' 请在请求记录中查询原请求。';
    throw error;
  }
}
/** @param {any[]} bots */ function renderBots(bots) {
  const container = element('#bots'); container.replaceChildren();
  const table = node('table'), head = node('thead'), title = node('tr');
  for (const value of ['Bot', '连接', '游戏版本', '操作']) title.append(node('th', value)); head.append(title); table.append(head);
  const body = node('tbody');
  for (const bot of bots) {
    const row = node('tr'); row.append(node('td', bot.name), node('td', label(bot.state)), node('td', bot.gameVersion ?? '尚未同步'));
    const controls = node('td');
    for (const [name, text] of [['bot.connect', '连接'], ['bot.disconnect', '断开']]) controls.append(button(text, async () => {
      const result = await submit('management', name, { botName: bot.name }); show('#management-result', managementResultText(result.result)); await refresh();
    }));
    row.append(controls); body.append(row);
  }
  table.append(body); const scroller = node('div', '', 'table-scroll'); scroller.append(table); container.append(scroller);
}
/** @param {any} page @param {string} roleRef @param {string|null} [cursor] */
function renderOperations(page, roleRef, cursor = null) {
  const fingerprint = JSON.stringify({ page, roleRef, cursor });
  if (fingerprint === operationView) return;
  operationView = fingerprint;
  const operations = page.operations, container = element('#operations'); container.replaceChildren(); knownOperations = operations;
  const controls = node('div');
  controls.append(node('p', cursor ? '返回第一页查看进行中和最近的操作。' : '进行中的操作优先显示，状态自动刷新。', 'muted'));
  if (page.nextCursor) controls.append(button('下一页操作', () => loadOperations(roleRef, page.nextCursor)));
  if (cursor) controls.append(button('返回操作第一页', () => loadOperations(roleRef, null)));
  container.append(controls);
  if (!operations.length) container.append(node('p', '当前会话没有保留操作。', 'empty'));
  const choices = operationChoices(operations);
  for (const [index, operation] of operations.entries()) {
    const row = node('div'); row.append(node('p', choices[index].label));
    row.append(button('查询', async () => show('#operation-result', playerResultText((await api.get('/api/player/roles/' + encodeURIComponent(roleRef) + '/operation/' + encodeURIComponent(operation.ref))).result))));
    if (['queued', 'running'].includes(operation.state)) row.append(button(operation.state === 'queued' ? '取消' : '中断', async () => {
      await submit('player', 'control_operations', { intent: operation.state === 'queued' ? 'cancel' : 'interrupt', roleRef, operationRef: operation.ref }); await refresh();
    }));
    container.append(row);
  }
  const selected = fields.get('operationRef');
  if (selected instanceof HTMLSelectElement) populateOperations(selected, selected.required);
}
/** @param {HTMLSelectElement} select @param {boolean} required */
function populateOperations(select, required) {
  const previous = select.value; select.replaceChildren();
  const empty = document.createElement('option'); empty.value = ''; empty.textContent = required ? '请选择操作' : '当前执行中的操作'; select.append(empty);
  for (const choice of operationChoices(knownOperations)) {
    const option = document.createElement('option'); option.value = choice.value;
    option.textContent = choice.label; select.append(option);
  }
  if (knownOperations.some(operation => operation.ref === previous)) select.value = previous;
}
/** @param {string} roleRef @param {string|null} cursor */
async function loadOperations(roleRef, cursor) {
  const revision = generation, serial = ++operationRevision;
  const path = '/api/player/roles/' + encodeURIComponent(roleRef) + '/operations' + (cursor ? '/' + encodeURIComponent(cursor) : '');
  try {
    const response = await api.get(path);
    if (ended || revision !== generation || serial !== operationRevision || roleRef !== roleSelect.value) return;
    operationPinned = cursor !== null;
    renderOperations(response.result.data, roleRef, cursor);
  } catch (error) {
    if (!ended && revision === generation && serial === operationRevision && roleRef === roleSelect.value) throw error;
  }
}
async function refresh() {
  if (ended) return;
  if (busy) { refreshPending = true; return; }
  busy = true; const revision = generation, roleRef = roleSelect.value;
  try {
    /** @type {Promise<void>[]} */ const work = [];
    if (session.roles.includes('manager')) work.push(api.get('/api/management/bots').then(value => { if (revision === generation && !ended) renderBots(value.result.bots); }));
    if (session.roles.includes('player') && roleRef) {
      const base = '/api/player/roles/' + encodeURIComponent(roleRef);
      work.push(Promise.all([api.get(base + '/player'), api.get(base + '/survival')]).then(([player, survival]) => {
        if (revision !== generation || ended) return;
        show('#player-facts', playerResultText(player.result) + '\n\n' + playerResultText(survival.result));
        const summary = element('#player-summary'); summary.replaceChildren();
        const value = survival.result.data.survival;
        summary.append(node('p', '生命：' + (value?.health ?? '未知') + '　饥饿：' + (value?.food ?? '未知')));
        summary.append(node('p', '角色：' + (roles.find(role => role.roleRef === roleRef)?.name ?? '未知'), 'muted'));
      }));
      work.push(Promise.all([api.get(base + '/inventory'), api.get(base + '/equipment')]).then(([inventory, equipment]) => {
        if (revision === generation && !ended) show('#inventory-facts', playerResultText(inventory.result) + '\n\n' + playerResultText(equipment.result));
      }));
      if (!operationPinned && !eventsLive) {
        const serial = operationRevision;
        work.push(api.get(base + '/operations').then(value => {
          if (revision === generation && !ended && serial === operationRevision && !operationPinned) renderOperations(value.result.data, roleRef);
        }));
      }
      work.push(api.get(base + '/world').then(value => { if (revision === generation && !ended) show('#world-facts', playerResultText(value.result)); }));
    }
    const results = await Promise.allSettled(work); if (revision !== generation || ended) return;
    const failures = results.filter(/** @returns {result is PromiseRejectedResult} */ result => result.status === 'rejected');
    status.textContent = failures.length ? '部分状态暂不可用：' + message(failures[0].reason) : '状态已更新。';
  } finally {
    busy = false;
    if (refreshPending && !ended) { refreshPending = false; void refresh().catch(report); }
  }
}
function fillIntents() {
  element('#tool-pages').replaceChildren();
  const spec = specs.find(value => value.name === toolSelect.value); intentSelect.replaceChildren();
  for (const branch of spec?.inputSchema.oneOf ?? []) {
    const option = document.createElement('option'); option.value = branch.properties.intent.const;
    const capability = capabilities.find(value => value.name === spec.name)?.intents.find((/** @type {any} */ value) => value.intent === option.value);
    option.textContent = intentLabel(option.value) + (capability?.implementation === 'implemented' ? '' : ' · 暂不可用');
    intentSelect.append(option);
  }
  fillArguments();
}
function fillArguments() {
  const spec = specs.find(value => value.name === toolSelect.value), branch = spec?.inputSchema.oneOf.find((/** @type {any} */ value) => value.properties.intent.const === intentSelect.value);
  const container = element('#arguments'); container.replaceChildren(); fields.clear();
  const capability = capabilities.find(value => value.name === toolSelect.value)?.intents.find((/** @type {any} */ value) => value.intent === intentSelect.value);
  const workstation = toolSelect.value === 'operate_workstation';
  const help = workstation && intentSelect.value === 'craft' ? '填写产物 ID。可以使用已打开的工作台，或同时填写目标 X、Y、Z。允许额外产出件数需配合最少产出件数。' :
    workstation && intentSelect.value === 'smelt' ? '填写目标产物。可选择装料、确认开始烧炼，或等待本次产物就绪。' :
    workstation && intentSelect.value === 'collect' ? '取回炉内已有的目标产物。可填写件数，留空取回当前全部。' : '请选择角色并填写操作条件。';
  element('#intent-help').textContent = capability?.implementation === 'implemented' ? help : '此操作当前不可用。';
  /** @type {HTMLButtonElement} */ (element('#execute')).disabled = capability?.implementation !== 'implemented';
  for (const [name, rule] of Object.entries(/** @type {Record<string,any>} */ (branch?.properties ?? {}))) {
    if (name === 'intent' || name === 'roleRef' || name === 'cursor') continue;
    const wrapper = node('div'), input = rule.type === 'boolean' || name === 'operationRef' || name === 'slot' || name === 'hotbarIndex' || Array.isArray(rule.enum) || name === 'amountMode' ? document.createElement('select') : document.createElement('input'), title = document.createElement('label');
    input.id = 'argument-' + name; input.name = name; input.required = branch.required.includes(name);
    if (input instanceof HTMLInputElement) {
      input.type = rule.type === 'integer' || rule.type === 'number' ? 'number' : 'text';
      if (rule.type === 'integer' || rule.type === 'number') { input.step = rule.type === 'integer' ? '1' : 'any'; input.min = String(rule.minimum); input.max = String(rule.maximum); }
      else { if (rule.minLength) input.minLength = rule.minLength; if (rule.maxLength) input.maxLength = rule.maxLength; }
    } else if (name === 'operationRef') populateOperations(input, input.required);
    else if (name === 'equipmentSlot') {
      if (!input.required) input.add(new Option('按物品选择', ''));
      for (const slot of rule.enum) input.add(new Option(equipmentSlotLabel(slot), slot));
    } else if (name === 'face') {
      input.add(new Option('自动选择可见面', ''));
      for (const face of rule.enum) input.add(new Option(blockFaceLabel(face), face));
    } else if (name === 'stage' || name === 'workstation' || name === 'amountMode') {
      input.add(new Option('使用默认值', ''));
      for (const value of rule.enum ?? [rule.const]) input.add(new Option(furnaceLabel(value), value));
    } else if (name === 'slot' || name === 'hotbarIndex') {
      for (let slot = rule.minimum; slot <= rule.maximum; slot++) {
        const option = document.createElement('option'); option.value = String(slot); option.textContent = slotLabel(name === 'hotbarIndex' ? 36 + slot : slot); input.append(option);
      }
    } else {
      for (const [value, text] of [['', '使用默认值'], ['true', '是'], ['false', '否']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = text; input.append(option);
      }
    }
    title.htmlFor = input.id; title.textContent = argumentLabel(name, workstation) + (input.required ? ' *' : '（可选）'); wrapper.append(title, input); container.append(wrapper); fields.set(name, input);
  }
}
element('#tool-form').addEventListener('submit', async event => {
  event.preventDefault(); const execute = /** @type {HTMLButtonElement} */ (element('#execute')); if (execute.disabled || ended) return;
  try {
    const branch = specs.find(value => value.name === toolSelect.value).inputSchema.oneOf.find((/** @type {any} */ candidate) => candidate.properties.intent.const === intentSelect.value);
    /** @type {Record<string,unknown>} */ const args = { intent: intentSelect.value, ...formArguments(branch.properties, [...fields].map(([name, input]) => [name, input.value]), branch.dependentRequired) };
    if (roleSelect.value) args.roleRef = roleSelect.value;
    execute.disabled = true;
    try { await executeTool(toolSelect.value, args); }
    finally { fillArguments(); }
  } catch (error) { element('#tool-status').textContent = message(error); }
});
/** @param {string} name @param {Record<string,unknown>} args */
async function executeTool(name, args) {
  const revision = generation, response = await submit('player', name, args), result = response.result;
  if (ended || revision !== generation) return;
  show('#tool-result', playerResultText(result)); element('#tool-status').textContent = result.kind === 'accepted' ? '请求已受理，后续结果请查看操作状态。' :
    result.outcome === 'unknown' ? '结果未确认，请先查询已有操作。' : '结果已返回。';
  const pages = element('#tool-pages'); pages.replaceChildren();
  const next = nextPageArguments(args, result);
  if (next) pages.append(button('下一页', () => executeTool(name, next)));
  await refresh();
}
toolSelect.addEventListener('change', fillIntents); intentSelect.addEventListener('change', () => { element('#tool-pages').replaceChildren(); fillArguments(); });
roleSelect.addEventListener('change', () => {
  generation++; operationRevision++; operationPinned = false; operationView = ''; knownOperations = [];
  for (const selector of ['#operations', '#player-summary', '#player-facts', '#inventory-facts', '#world-facts', '#operation-result', '#tool-result', '#tool-pages']) element(selector).replaceChildren();
  fillArguments();
  selectEvents();
  void refresh().catch(report);
});
/** @param {string|null} after */ async function loadRequests(after) {
  const response = await api.get(after ? '/api/requests/after/' + encodeURIComponent(after) : '/api/requests');
  if (ended) return; requestCursor = response.nextCursor;
  const container = element('#request-list'); container.replaceChildren();
  for (const request of response.requests) {
    const row = node('p'); row.append(node('span', (request.state === 'completed' ? '响应已记录' : '等待响应') + (request.outcomeUnconfirmed ? ' · 结果未确认' : '') + ' '));
    row.append(button('查询原请求', async () => {
      const original = (await api.get('/api/requests/by-id/' + encodeURIComponent(request.requestId))).request;
      const body = original.response?.body;
      show('#request-result', body ? body.result ? body.result.kind ? playerResultText(body.result) : managementResultText(body.result) : body.error?.message ?? '结果已返回。' : '正在等待响应。');
    }));
    if (request.canAcknowledge) row.append(button('确认响应并释放记录', async () => {
      await api.post('/api/requests/by-id/' + encodeURIComponent(request.requestId) + '/acknowledge', {});
      status.textContent = '响应记录已释放。';
      await loadRequests(null);
    }));
    container.append(row);
  }
  if (!response.requests.length) container.append(node('p', '当前会话没有请求记录。', 'empty'));
  element('#next-requests').toggleAttribute('hidden', !requestCursor);
}
element('#next-requests').addEventListener('click', () => { if (requestCursor) void loadRequests(requestCursor).catch(report); });
element('#viewer-role').addEventListener('change', () => { if (currentPanel === 'viewer' && viewer) void viewer.open(/** @type {HTMLSelectElement} */ (element('#viewer-role')).value); });
element('#viewer-open').addEventListener('click', () => { if (viewer) void viewer.open(/** @type {HTMLSelectElement} */ (element('#viewer-role')).value); });
element('#viewer-close').addEventListener('click', () => viewer?.close());
element('#load-configuration').addEventListener('click', () => {
  if (!session?.roles.includes('developer')) return;
  void api.get('/api/management/configuration').then(value => show('#configuration-result', JSON.stringify(value.result, null, 2)), report);
});
element('#refresh').addEventListener('click', () => { void (currentPanel === 'requests' ? loadRequests(null) : refresh()).catch(report); });
element('#logout').addEventListener('click', async () => { try { await api.post('/api/session/logout', {}); stop(); location.replace('/'); } catch (error) { report(error); } });
function stop() { if (ended) return; ended = true; generation++; clearInterval(interval); clearTimeout(eventRefreshTimer); events.close(); viewer?.dispose(); api.close(); }
window.addEventListener('pagehide', stop, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
async function loadToolCatalog() {
  /** @type {any[]} */ const tools = [];
  const names = new Set(), cursors = new Set();
  let path = '/api/player/tools';
  for (let index = 0; index < 24; index++) {
    const page = await api.get(path);
    if (!Array.isArray(page.tools) || page.tools.length === 0 || tools.length + page.tools.length > 24) throw Error('工具目录不完整，请重新登录。');
    for (const tool of page.tools) {
      if (typeof tool.name !== 'string' || names.has(tool.name)) throw Error('工具目录包含重复或无效名称。');
      names.add(tool.name); tools.push(tool);
    }
    if (page.nextCursor === undefined) {
      if (tools.length !== 24) throw Error('工具目录不完整，请重新登录。');
      return tools;
    }
    if (typeof page.nextCursor !== 'string' || !/^[0-9a-f-]{36}$/.test(page.nextCursor) || cursors.has(page.nextCursor)) throw Error('工具目录分页无效，请重新登录。');
    cursors.add(page.nextCursor); path = '/api/player/tools/after/' + encodeURIComponent(page.nextCursor);
  }
  throw Error('工具目录分页超过上限。');
}
async function start() {
  const authorized = await api.get('/api/session'); if (ended) return;
  session = authorized.session; api.setCsrf(session.csrfToken); element('#identity').textContent = session.principal + ' · ' + session.roles.map(label).join(' / ');
  roleSelect.hidden = !session.roles.includes('player'); element('#role-label').toggleAttribute('hidden', roleSelect.hidden);
  for (const tab of document.querySelectorAll('button[data-panel]')) {
    const panel = /** @type {HTMLElement} */ (tab).dataset.panel;
    if (panel === 'tools' && !session.roles.includes('player') || panel === 'configuration' && !session.roles.includes('developer')) /** @type {HTMLElement} */ (tab).hidden = true;
  }
  element('#manager').toggleAttribute('hidden', !session.roles.includes('manager'));
  element('#player-state').toggleAttribute('hidden', !session.roles.includes('player'));
  element('#overview-empty').toggleAttribute('hidden', session.roles.includes('manager') || session.roles.includes('player'));
  if (session.roles.includes('viewer')) {
    const { createViewerPanel } = await import('./viewer.js');
    if (ended) return;
    const choice = /** @type {HTMLSelectElement} */ (element('#viewer-role'));
    for (const name of session.botNames) { const option = document.createElement('option'); option.value = name; option.textContent = name; choice.append(option); }
    viewer = createViewerPanel({ container: element('#viewer-canvas'), status: element('#viewer-status'),
      authorize: async () => (await api.get('/api/session')).session.csrfToken, onUnauthorized: () => { stop(); location.replace('/'); } });
    element('[data-panel="viewer"]').removeAttribute('hidden');
  }
  if (session.roles.includes('player')) {
    const [available, tools, description] = await Promise.all([api.get('/api/player/roles'), loadToolCatalog(), api.get('/api/player/capabilities')]);
    if (ended) return; roles = available.result.data.roles; specs = tools; capabilities = description.result.data.tools;
    for (const role of roles) { const option = document.createElement('option'); option.value = role.roleRef; option.textContent = role.name + ' · ' + label(role.state); roleSelect.append(option); }
    for (const spec of specs) { const option = document.createElement('option'); option.value = spec.name; option.textContent = toolLabel(spec.name); toolSelect.append(option); }
    element('#capability-summary').textContent = '选择功能后可查看具体操作；暂不可用的操作无法提交。';
    fillIntents();
  }
  await refresh(); if (ended) return;
  selectEvents();
  interval = setInterval(() => { if (!document.hidden && currentPanel === 'overview') void refresh().catch(report); }, 5000);
}
void start().catch(report);
