/** @param {unknown} value */
export function message(value) { return value instanceof Error ? value.message : '请求未完成。'; }
export class ApiError extends Error {
  /** @param {number} status @param {string} code @param {string} text @param {boolean} unconfirmed */
  constructor(status, code, text, unconfirmed) { super(text); this.name = 'ApiError'; this.status = status; this.code = code; this.outcomeUnconfirmed = unconfirmed; }
}
/** @param {()=>void} [onUnauthorized] */
export function createApi(onUnauthorized = () => {}) {
  let csrf = '', closed = false;
  /** @type {Set<AbortController>} */ const active = new Set();
  /** @param {string} path @param {unknown} [body] @returns {Promise<any>} */
  async function request(path, body) {
    if (closed || !/^\/api\/[A-Za-z0-9_./%~-]+$/.test(path)) throw new ApiError(0, 'invalidRequest', '请求入口无效。', false);
    const write = body !== undefined, controller = new AbortController(); active.add(controller);
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const encoded = write ? JSON.stringify(body) : undefined;
      if (encoded && new TextEncoder().encode(encoded).length > 262144) throw new ApiError(0, 'invalidParameters', '请求超过大小上限。', false);
      const headers = new Headers({ accept: 'application/json' });
      if (write) { headers.set('content-type', 'application/json'); if (csrf) headers.set('x-craftbody-csrf', csrf); }
      const response = await fetch(path, { method: write ? 'POST' : 'GET', headers, credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', signal: controller.signal, body: encoded });
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new ApiError(response.status, 'invalidResponse', '服务响应格式无效，请查询原请求。', write);
      const reader = response.body?.getReader(); if (!reader) throw new ApiError(response.status, 'invalidResponse', '服务未返回响应。', write);
      /** @type {Uint8Array[]} */ const chunks = []; let size = 0;
      try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length;
        if (size > 1048576) { await reader.cancel(); throw new ApiError(response.status, 'invalidResponse', '服务响应超过上限。', write); } chunks.push(part.value); } }
      finally { reader.releaseLock(); }
      const bytes = new Uint8Array(size); let at = 0; for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
      let value; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
      catch { throw new ApiError(response.status, 'invalidResponse', '服务响应无法读取，请查询原请求。', write); }
      if (!response.ok || value?.ok !== true) {
        if (response.status === 401) { csrf = ''; onUnauthorized(); }
        const error = value?.result?.error ?? value?.error;
        throw new ApiError(response.status, typeof error?.code === 'string' ? error.code : 'requestFailed',
          typeof error?.message === 'string' ? error.message : '请求未完成。', value?.result?.outcome === 'unknown' || error?.outcomeUnconfirmed === true);
      }
      return value;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(0, 'connectionLost', write ? '响应未确认。请查询原请求，不要重新提交同一动作。' : '连接中断，请稍后刷新状态。', write);
    } finally { clearTimeout(timer); active.delete(controller); }
  }
  return Object.freeze({ get: (/** @type {string} */ path) => request(path), post: (/** @type {string} */ path, /** @type {unknown} */ body) => request(path, body),
    setCsrf: (/** @type {string} */ value) => { csrf = value; },
    close: () => { closed = true; csrf = ''; for (const controller of active) controller.abort(); active.clear(); } });
}
/** 游标只在同一页面和角色内续接，角色切换时重新取得快照。
 * @param {{origin:string,authorize:()=>Promise<string>,onSnapshot:(snapshot:any)=>void,onEvent:(event:any)=>void,onState?:(state:string)=>void,socketFactory?:(url:string,protocol:string)=>WebSocket,schedule?:(callback:()=>void,delay:number)=>unknown,cancel?:(handle:unknown)=>void}} options */
export function createPlayerEventClient({ origin, authorize, onSnapshot, onEvent, onState = () => {},
  socketFactory = (url, protocol) => new WebSocket(url, protocol),
  schedule = (callback, delay) => setTimeout(callback, delay), cancel = handle => clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (handle)) }) {
  const url = new URL('/api/events', origin);
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('事件入口需要 HTTP 或 HTTPS 地址。');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  let closed = false, revision = 0, retries = 0, initialized = false;
  /** @type {string|null} */ let selected = null;
  /** @type {string|null} */ let cursor = null;
  /** @type {string|null} */ let roleRef = null;
  /** @type {WebSocket|null} */ let socket = null;
  /** @type {unknown} */ let retryTimer = null;
  /** @type {unknown} */ let openingTimer = null;
  /** @type {Set<string>} */ const received = new Set();
  /** @param {unknown} value */
  function validCursor(value) { return typeof value === 'string' && value.length > 0 && value.length <= 512; }
  function releaseSocket() {
    if (openingTimer !== null) { cancel(openingTimer); openingTimer = null; }
    const previous = socket; socket = null;
    if (previous) {
      previous.onopen = null; previous.onmessage = null; previous.onerror = null; previous.onclose = null;
      if (previous.readyState < 2) previous.close(1000, 'subscriptionClosed');
    }
  }
  function clearRetry() { if (retryTimer !== null) { cancel(retryTimer); retryTimer = null; } }
  /** @param {number} current @param {number} [delay] */
  function retry(current, delay) {
    if (closed || current !== revision || selected === null || retryTimer !== null) return;
    releaseSocket(); initialized = false; onState('recovering');
    const wait = delay ?? Math.min(1000 * 2 ** Math.min(retries++, 4), 15000);
    retryTimer = schedule(() => { retryTimer = null; void connect(); }, wait);
  }
  /** @param {any} snapshot @param {string} name */
  function acceptSnapshot(snapshot, name) {
    if (!snapshot || !Array.isArray(snapshot.roles) || snapshot.roles.length !== 1 || snapshot.roles[0]?.name !== name ||
        typeof snapshot.roles[0].roleRef !== 'string' || !snapshot.roles[0].roleRef || !Array.isArray(snapshot.operations) ||
        snapshot.operations.length !== 1 || snapshot.operations[0]?.roleRef !== snapshot.roles[0].roleRef ||
        !Array.isArray(snapshot.operations[0].operations) || snapshot.operations[0].operations.length > 100) throw new Error('事件快照无效。');
    return snapshot.roles[0].roleRef;
  }
  async function connect() {
    if (closed || selected === null) return;
    const name = selected, current = ++revision;
    releaseSocket(); onState('connecting');
    try {
      const csrfToken = await authorize();
      if (closed || current !== revision || selected !== name) return;
      if (typeof csrfToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(csrfToken)) throw new Error('事件会话无效。');
      const connection = socketFactory(url.href, 'craftbody.events.v1'); socket = connection; initialized = false;
      const active = () => !closed && current === revision && socket === connection && selected === name;
      openingTimer = schedule(() => { if (active()) retry(current); }, 10000);
      connection.onopen = () => {
        if (!active()) return;
        try { connection.send(JSON.stringify({ schemaVersion: 1, type: 'subscribe', csrfToken, botName: name, ...(cursor === null ? {} : { cursor }) })); }
        catch { retry(current); }
      };
      connection.onmessage = event => {
        if (!active()) return;
        try {
          if (typeof event.data !== 'string' || new TextEncoder().encode(event.data).length > 1048576) throw new Error('事件消息超过上限。');
          const message = JSON.parse(event.data);
          if (!message || message.schemaVersion !== 1) throw new Error('事件版本无效。');
          if (message.type === 'snapshot' || message.type === 'recovery') {
            if (initialized || !validCursor(message.cursor)) throw new Error('事件快照次序无效。');
            const nextRole = acceptSnapshot(message.snapshot, name); onSnapshot(message.snapshot);
            if (!active()) return;
            roleRef = nextRole; received.clear(); cursor = message.cursor; initialized = true;
          } else if (message.type === 'resumed') {
            if (initialized || cursor === null || roleRef === null || !validCursor(message.cursor)) throw new Error('事件续接无效。');
            cursor = message.cursor; initialized = true;
          } else if (message.type === 'event') {
            const entry = message.event;
            if (!initialized || !entry || !['ACTION_STARTED', 'ACTION_SETTLED', 'BOT_LIFECYCLE'].includes(entry.type) ||
                !validCursor(entry.cursor) || entry.data?.role?.name !== name || entry.data.role.roleRef !== roleRef) throw new Error('角色事件无效。');
            if (received.has(entry.cursor)) return;
            onEvent(entry); if (!active()) return;
            cursor = entry.cursor; received.add(entry.cursor);
            if (received.size > 128) received.delete(/** @type {string} */ (received.values().next().value));
          } else throw new Error('事件类型无效。');
          if (openingTimer !== null) { cancel(openingTimer); openingTimer = null; }
          retries = 0; onState(message.type === 'recovery' ? 'recovering' : 'live');
        } catch { cursor = null; roleRef = null; received.clear(); retry(current); }
      };
      connection.onerror = () => { if (active()) retry(current); };
      connection.onclose = event => {
        if (!active()) return;
        if (event.reason === 'snapshotRequired') { cursor = null; roleRef = null; retry(current, 0); }
        else retry(current);
      };
    } catch { retry(current); }
  }
  return Object.freeze({
    /** @param {string|null} name */
    select(name) {
      if (closed || name === selected) return;
      if (name !== null && (!name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name))) throw new TypeError('请选择有效角色。');
      revision++; clearRetry(); releaseSocket(); selected = name; cursor = null; roleRef = null; received.clear(); retries = 0;
      if (name === null) onState('idle'); else void connect();
    },
    close() {
      if (closed) return;
      closed = true; revision++; clearRetry(); releaseSocket(); selected = null; cursor = null; roleRef = null; received.clear(); onState('closed');
    }
  });
}
/** @template {Element} T @param {string} selector @returns {T} */
export function element(selector) { const value = document.querySelector(selector); if (!value) throw new Error('页面缺少必要控件。'); return /** @type {T} */ (value); }
/** @param {string} tag @param {string} [text] @param {string} [className] */
export function node(tag, text = '', className = '') { const value = document.createElement(tag); value.textContent = text; if (className) value.className = className; return value; }

const labels = /** @type {Record<string,string>} */ ({
  queued: '待执行', running: '执行中', interrupting: '中断中', interrupted: '已中断', completed: '已完成',
  succeeded: '已完成', failed: '失败', cancelled: '已取消', timedOut: '超时', timed_out: '超时',
  blocked: '暂不可用', unconfirmed: '未确认', uncertain: '未确认', connecting: '连接中', synchronizing: '同步中',
  waitingRespawn: '等待重生', ready: '就绪', disconnected: '已断开', closing: '关闭中', idle: '未连接',
  isolated: '已隔离', disposed: '已关闭', pending: '等待响应', observed: '已收到', unobserved: '尚未收到',
  resolved: '已识别', unresolved: '物品尚无法识别', empty: '空', unavailable: '暂不可用', partial: '部分完成',
  achieved: '已完成', unmet: '目标未达成', unknown: '结果未确认', not_applicable: '当前无需变更',
  survival: '生存', creative: '创造', adventure: '冒险', spectator: '旁观',
  common: '普通', uncommon: '罕见', rare: '稀有', epic: '史诗',
  add_value: '增加固定值', add_multiplied_base: '按基础值增加', add_multiplied_total: '按总值增加',
  any: '任意部位', mainhand: '主手', offhand: '副手', hand: '手持', head: '头部', chest: '胸部',
  legs: '腿部', feet: '脚部', armor: '盔甲', body: '身体',
  player: '玩家', manager: '管理', developer: '开发', viewer: '观看'
});
/** @param {string} value */
export function stateLabel(value) { return labels[value] ?? '未知状态'; }

const intents = /** @type {Record<string,string>} */ ({
  capabilities: '可用功能', roles: '角色', connection: '连接状态', player: '玩家状态', world: '世界', survival: '生存状态', death: '死亡信息', notifications: '通知',
  resolve: '识别目标', block: '方块', entity: '实体', blocks: '附近方块', entities: '附近实体', region: '区域', danger: '危险', interaction: '交互条件', redstone: '红石', workstation: '工作站', route_preview: '路线预览', build_preview: '建造预览', lighting_preview: '照明预览',
  inventory: '背包', equipment: '装备', item: '物品详情', window: '当前窗口', classify: '物品分类', items: '物品查询', recipes: '配方', materials: '材料', chat: '聊天', visible_text: '可见文本', document: '文档', list: '操作列表', status: '操作状态',
  connect: '连接', disconnect: '断开', respawn: '重生', cancel: '取消等待操作', interrupt: '中断操作', clear_pending: '清空等待操作', stop_motion: '停止移动', stop_behavior: '停止持续行为', release_item: '停止使用物品', update: '更新', replace: '替换', send: '发送',
  orient: '转向', jump: '跳跃', input: '方向控制', reach: '前往目标', follow: '跟随', flee: '逃离', patrol: '巡逻', portal: '穿过传送门', pearl: '末影珍珠传送',
  dig: '挖掘', place: '放置', interact: '交互', plant: '种植', harvest: '收获', treat: '处理方块', sleep: '睡觉', wake: '起床', spawn_point: '设置重生点', care: '照料', breed: '繁殖', tame: '驯服', display: '展示', mount: '骑乘', dismount: '下车',
  use: '使用', sustain: '持续使用', eat: '进食', defend: '防御', cast: '抛竿', reel: '收竿', equip: '装备物品', unequip: '卸下装备', hotbar: '选择快捷栏', drop: '丢弃', transfer: '转移', split: '拆分', swap: '交换', arrange: '排列', organize: '整理', restock: '补货',
  container: '容器', offers: '交易项目', content: '内容', open: '打开', close: '关闭', craft: '合成', smelt: '烧炼', collect: '取出成品', process: '加工', configure: '设置', execute: '执行交易', attack: '攻击', fight: '持续战斗', load: '装填', charge: '蓄力', release: '释放', projectile: '投射物',
  experience: '经验', gather: '采集', food: '食物', fish: '钓鱼', blueprint: '按蓝图建造', shelter: '搭建庇护所', fence: '建造围栏', illuminate: '照明', edit: '编辑', sign: '签署', duration: '等待时长', condition: '等待条件'
});
/** @param {string} value */
export function intentLabel(value) { return intents[value] ?? '操作'; }

const tools = /** @type {Record<string,string>} */ ({
  get_game_context: '能力、角色与游戏状态', observe_world: '世界观察与预览', inspect_inventory: '背包、装备与当前窗口', query_rules: '游戏规则', read_content: '游戏文本与文档', inspect_operations: '自身动作查询', control_session: '连接、离开与重生', control_operations: '动作取消与停止', set_notification_rules: '玩家通知规则', send_chat: '发送游戏消息', control_motion: '朝向、跳跃与方向控制', navigate: '目标移动与持续导航', operate_block: '方块与机关操作', interact_entity: '实体护理与交互', use_item: '使用物品', manage_inventory: '物品存取与排列', access_object: '访问与读取', operate_workstation: '合成、加工与设施配置', trade: '交易', combat: '攻击与武器', collect_resources: '资源、经验与食物获取', build: '结构与照明建设', write_content: '编辑游戏文档', wait_for: '游戏等待'
});
/** @param {string} value */
export function toolLabel(value) { return tools[value] ?? '玩家操作'; }

const argumentLabels = /** @type {Record<string,string>} */ ({
  query: '物品名称', item: '物品名称', limit: '每页数量', includeFinished: '包含已结束操作', operationRef: '操作', acknowledgeTerminal: '确认已读结果',
  durationMs: '等待或持续时长（毫秒）', timeoutMs: '最长期限（毫秒）', slot: '背包位置', hotbarIndex: '快捷栏位置', equipmentSlot: '装备位置',
  expectedState: '操作前方块状态', desiredState: '放置后的方块状态', face: '命中面',
  windowRef: '窗口引用', from: '来源槽位', to: '目标槽位', count: '数量', yaw: '偏航角（度）', pitch: '俯仰角（度）', x: '目标 X', y: '目标 Y', z: '目标 Z',
  forward: '前进', back: '后退', left: '左移', right: '右移', jump: '跳跃', sprint: '疾跑', sneak: '潜行',
  input: '原料 ID', fuel: '燃料 ID', itemCount: '物品件数', fuelCount: '燃料件数', workstation: '炉型', stage: '目标阶段', amountMode: '取回范围',
  recipeId: '配方 ID', recipeRef: '配方引用', craftBatches: '合成批次', minOutputCount: '最少产出件数', maxExtraOutput: '允许额外产出件数'
});
/** @param {string} name @param {boolean} crafting */
export function argumentLabel(name, crafting) { return crafting && name === 'item' ? '目标产物 ID' : argumentLabels[name] ?? '操作条件'; }

const blockWorkReasons = /** @type {Record<string,string>} */ ({
  survivalModeRequired:'当前角色需要可建造的生存模式。', windowInUse:'请先关闭当前窗口。', playerUnavailable:'角色状态尚未同步。',
  targetMismatch:'目标与要求的操作前状态不符。', targetChanged:'操作中的目标已变化。', targetOccupied:'目标格已有方块。',
  targetIsAir:'目标格已经是空气。', blockUnbreakable:'目标方块无法破坏。', digRulesUnavailable:'当前不能判定该方块的挖掘规则。',
  desiredStateMismatch:'当前材料或命中面无法产生期望的方块状态。', unsupportedMaterial:'当前还不能放置这种材料。',
  materialUnavailable:'背包中没有可用的指定材料。', materialChanged:'放置期间主手材料发生了其他变化。', handChanged:'主手的物品或槽位已变化。',
  equipmentUnavailable:'未能将指定材料备到主手。', equipmentChanged:'备料已经更换主手，请核对当前装备。', equipmentUnconfirmed:'选取主手材料的结果尚未确认，请查看当前装备。',
  occupiedByPlayer:'放置格与当前角色重叠。', occupiedByEntity:'放置格内有实体。',
  outOfReach:'目标超出触及距离。', occluded:'目标被遮挡。', unsupportedOutline:'该方块的轮廓尚未接入。', unavailableBlock:'目标所在区块尚未同步。',
  entityCoverageUnavailable:'实体占位尚未确认。', outsideBorder:'目标超出世界边界。', fallingSupportUnavailable:'重力方块下方缺少已确认的支撑。'
});
const blockFaces = /** @type {Record<string,string>} */ ({down:'底面',up:'顶面',north:'北面',south:'南面',west:'西面',east:'东面'});
/** @param {string} side */
export function blockFaceLabel(side) { return blockFaces[side] ?? side; }

const furnaceLabels = /** @type {Record<string,string>} */ ({
  furnace:'熔炉',blast_furnace:'高炉',smoker:'烟熏炉',load:'装料',start:'开始烧炼',until_output:'等待产物就绪',all:'当前全部',
  loaded:'已装料',processing_started:'已开始烧炼',output_ready:'产物已就绪',output_collected:'成品已取回'
});
/** @param {string} value */
export function furnaceLabel(value) { return furnaceLabels[value.replace(/^minecraft:/,'')] ?? value; }

const gameNames = /** @type {Record<string,string>} */ ({
  'minecraft:crafting_table': '工作台', 'minecraft:chest': '箱子', 'minecraft:trapped_chest': '陷阱箱',
  'minecraft:air': '空气', 'minecraft:dirt': '泥土', 'minecraft:stone': '石头', 'minecraft:ender_pearl': '末影珍珠', 'minecraft:minecart': '矿车',
  'minecraft:overworld': '主世界', 'minecraft:the_nether': '下界', 'minecraft:the_end': '末地'
});
/** @param {string} value */
function gameName(value) { return gameNames[value] ?? value.replace(/^minecraft:/, '').replaceAll('_', ' '); }
const windowNames = /** @type {Record<string,string>} */ ({
  inventory: '玩家背包', generic_9x1: '1行容器', generic_9x2: '2行容器', generic_9x3: '3行容器',
  generic_9x4: '4行容器', generic_9x5: '5行容器', generic_9x6: '6行容器', generic_3x3: '方形容器',
  crafter_3x3: '合成器', anvil: '铁砧', beacon: '信标', blast_furnace: '高炉', brewing_stand: '酿造台',
  crafting: '工作台', enchantment: '附魔台', furnace: '熔炉', grindstone: '砂轮', hopper: '漏斗',
  lectern: '讲台', loom: '织布机', merchant: '交易', shulker_box: '潜影盒', smithing: '锻造台',
  smoker: '烟熏炉', cartography_table: '制图台', stonecutter: '切石机', horse: '坐骑物品栏'
});

const fields = /** @type {Record<string,string>} */ ({
  player: '玩家', survival: '生存', world: '世界', death: '死亡', inventory: '背包', equipment: '装备', connection: '连接',
  name: '名称', username: '游戏昵称', gameVersion: '游戏版本', gameMode: '游戏模式', dimension: '维度', dimensionType: '维度类型',
  position: '位置', x: 'X', y: 'Y', z: 'Z', yaw: '朝向', pitch: '俯仰', positionConfirmed: '位置已确认', dead: '已死亡',
  health: '生命', food: '饥饿', saturation: '饱和度', flying: '飞行中', invulnerable: '无敌', lastDeathLocation: '上次死亡位置',
  minY: '最低高度', height: '世界高度', loadedColumns: '已加载区块列', selectedHotbarSlot: '当前快捷栏', requestedHotbarSlot: '目标快捷栏', serverCorrectionSlot: '服务器指定快捷栏', externalWindowActive: '其他容器已打开', cursor: '鼠标持有',
  ready: '角色已就绪', acknowledged: '结果已确认', changed: '操作状态已改变', complete: '结果已全部显示', truncated: '还有后续结果', query: '搜索词', requested: '查询物品', total: '内置物品总数', custom_name: '自定义名称',
  main: '主手', off: '副手', head: '头盔', torso: '胸甲', legs: '护腿', feet: '靴子', count: '数量', maximumStackSize: '最大堆叠', repairCost: '修理费用',
  defaultMaxStackSize: '默认最大堆叠', defaultMaxDamage: '默认耐久', defaultRarity: '默认稀有度', craftingRemainder: '合成后剩余物品', defaultComponents: '默认属性', componentTypes: '属性类型',
  attribute_modifiers: '属性修饰', banner_patterns: '旗帜图案', bees: '蜜蜂', bucket_entity_data: '桶中生物', bundle_contents: '收纳袋内容', charged_projectiles: '已装填弹药', container: '容器内容', damage: '已损耗耐久', debug_stick_state: '调试棒状态', enchantment_glint_override: '附魔光效', enchantments: '附魔', fire_resistant: '耐火', fireworks: '烟花', jukebox_playable: '唱片', lore: '描述', map_color: '地图颜色', map_decorations: '地图装饰', max_damage: '最大耐久', max_stack_size: '最大堆叠', ominous_bottle_amplifier: '不祥之瓶等级', pot_decorations: '陶罐装饰', potion_contents: '药水', rarity: '稀有度', recipes: '已解锁配方', repair_cost: '修理费用', stored_enchantments: '储存附魔', suspicious_stew_effects: '迷之炖菜效果', tool: '工具', writable_book_content: '书本内容',
  modifiers: '修饰项', type: '属性', amount: '数值', operation: '计算方式', slot: '适用部位', nutrition: '恢复饥饿', can_always_eat: '饱食时可食用', eat_seconds: '进食秒数', using_converts_to: '使用后物品', effects: '效果', effect: '效果', id: '名称', duration: '持续时间', amplifier: '效果等级', ambient: '环境效果', show_particles: '显示粒子', show_icon: '显示图标', probability: '概率', flight_duration: '飞行时长', song: '曲目', rules: '采掘规则', blocks: '方块', speed: '速度', correct_for_drops: '可以获得掉落物', damage_per_block: '每个方块的耐久消耗', levels: '等级',
  sentToServer: '已发送到服务器', elapsedMs: '实际运行（毫秒）', ticksStepped: '物理步进帧数', startPosition: '起始位置', endPosition: '结束位置', displacement: '净位移', onGround: '着地状态', sprinting: '疾跑状态', sneaking: '潜行状态', pose: '身体姿态', inputReleased: '输入已释放', startY: '起始高度', peakY: '最高高度', endY: '结束高度', heightGain: '上升高度', tookOff: '已离地起跳', landed: '已落地', horizontalDisplacement: '水平位移', stopped: '已停止移动', stoppedDirectInput: '已释放直接输入', cancelledQueuedCount: '已取消排队移动数', interruptedOperation: '已请求中断的移动操作', durationMs: '持续时长（毫秒）'
});
/** @param {string} slot */
export function equipmentSlotLabel(slot) { return fields[slot] ?? slot; }

/** @param {number} slot */
export function slotLabel(slot) {
  if (slot === 0) return '合成结果';
  if (slot <= 4) return '合成格 ' + slot;
  if (slot <= 8) return ['头盔', '胸甲', '护腿', '靴子'][slot - 5];
  if (slot <= 35) return '背包第 ' + (Math.floor((slot - 9) / 9) + 1) + ' 行第 ' + ((slot - 9) % 9 + 1) + ' 格';
  if (slot <= 44) return '快捷栏 ' + (slot - 35);
  return '副手';
}
/** @param {any} text @returns {string} */
function itemText(text) {
  if (!text) return '';
  const content = text.content ?? {};
  let value = content.text ?? '';
  if (content.type === 'translatable') {
    value = '翻译名称尚未展开';
    if (content.fallback !== null && content.fallback !== undefined) value += '，备选文字“' + content.fallback + '”';
    const args = (content.arguments ?? []).map((/** @type {any} */ item) => item.content ? itemText(item) : gameValue(item.value));
    if (args.length) value += '，参数 ' + args.join('、');
  }
  if (content.type === 'keybind') value = '按键名称尚未展开';
  if (content.type === 'score') value = '计分名称尚未展开';
  if (content.type === 'selector') value = '实体名称尚未展开';
  if (content.type === 'nbt') value = '游戏数据名称尚未展开';
  if (content.separator) value += '，分隔文字“' + itemText(content.separator) + '”';
  return value + (text.siblings ?? []).map(itemText).join('');
}
const furnaceReasons = /** @type {Record<string,string>} */ ({
  exactOutputUnavailable:'现有成品堆无法按请求件数取出。',noOutputSpace:'背包空间不足。',staleWindow:'炉体窗口引用已失效。',
  workstationUnavailable:'当前位置没有可使用的目标炉。',workstationMismatch:'当前窗口与指定炉体不匹配。',windowInUse:'请先处理已打开的其他窗口。',
  recipeUnavailable:'服务器配方中没有符合条件的烧炼配方。',recipesUnavailable:'服务器配方尚未同步。',ambiguousRecipe:'当前原料可能匹配多份烧炼配方。',
  noOutput:'炉内还没有成品。',outputMismatch:'结果槽中是另一种物品。',outputInsufficient:'现有成品数量不足。',
  outputUnavailable:'目标成品尚不可取。',inputUnavailable:'背包中没有足量的匹配原料。',fuelUnavailable:'可用燃料不足。',
  invalidFuel:'指定物品不能在该炉中作为燃料。',fuelRulesUnavailable:'服务器燃料规则尚未同步。',
  furnaceOutputBlocked:'结果槽容不下本次产物。',furnaceInputOccupied:'原料槽中已有其他物品。',furnaceFuelOccupied:'燃料槽无法接收所选燃料。',
  inputCapacity:'原料槽剩余空间不足。',targetCapacityInsufficient:'炉格剩余空间不足。',materialUnavailable:'可装入的物品不足。',
  furnacePropertiesUnavailable:'炉子的火力或进度尚未同步。',furnaceInventoryUnavailable:'炉内槽位尚未同步。',furnaceWindowUnavailable:'炉体窗口尚不可用。',
  spectatorFurnace:'旁观模式不能操作炉内物品。',furnaceScopeChanged:'炉体、角色或配方已经改变。',furnaceContentsChanged:'加工中的原料或产物已改变。',
  furnaceOutputChanged:'取回前结果槽已改变。',furnaceClickUnconfirmed:'炉格点击的效果尚未确认。',cursorOccupied:'请先收好光标上的物品。',
  furnaceStageUnconfirmed:'所请求的烧炼阶段尚未确认，请查看原操作与炉内物品。',furnaceBaselineUnavailable:'投料时的炉内状态尚未确认。',
  furnaceEffectUnconfirmed:'加工或取物的效果尚未确认，请检查炉子与背包。',workstationCleanupIncomplete:'请查看炉体窗口和光标，确认收尾状态。',
  outOfReach:'炉体超出触及距离。',occluded:'炉体被遮挡。',unconfirmed:'操作效果尚未确认。'
});
const craftReasons = /** @type {Record<string,string>} */ ({
  workstationUnavailable: '没有可使用的工作台，请靠近工作台或指定其坐标。', workstationMismatch: '当前窗口与指定工作台坐标不匹配。',
  staleWindow: '工作台窗口引用已失效，请重新查看当前窗口。', windowInUse: '请先处理当前打开的其他窗口。',
  craftingWindowUnavailable: '工作台窗口或槽位尚未同步。', craftingScopeChanged: '角色、工作台窗口或配方已改变，请重新查看。',
  spectatorCrafting: '旁观模式只能查看工作台。', playerModeUnavailable: '当前游戏模式尚未确认。', staleRecipeRef: '配方引用已失效或与配方 ID 不符。',
  recipesUnavailable: '服务器配方尚未同步。', recipeUnavailable: '当前配方中没有符合条件的有形或无形合成。', ambiguousRecipe: '当前网格和产物无法区分匹配的配方。',
  invalidQuantity: '请检查批次和目标数量。', overproduction: '整批产量超出请求范围，请调整批次或允许额外产出件数。',
  materialsUnavailable: '现有材料或合成格不满足配方要求。', materialsChanged: '合成前材料发生了变化。', sourceChanged: '原料槽位发生了变化。',
  gridUnavailable: '合成格尚未完整同步。', gridChanged: '合成格内容发生了变化。', unsupportedCraftItem: '当前合成格中有尚不支持的物品。',
  cursorOccupied: '请先收好光标上的物品。', previewNotConfirmed: '服务器尚未确认匹配的结果槽。', recipeOutputMismatch: '结果槽物品与所选配方不符。',
  noOutputSpace: '背包空间不足以收好产物。', noRemainderSpace: '背包空间不足以收好合成余料。', remainderUnavailable: '原料的合成余料尚未确认。',
  remainderChanged: '合成余料发生了变化。', outputCursorChanged: '光标上的产物发生了变化。', outputNotStored: '产物入包数量尚未确认。',
  unconfirmedClick: '槽位点击的效果尚未确认。', serverChangedOutcome: '服务器修正了槽位结果，请检查背包与工作台。',
  workstationCleanupIncomplete: '工作台收尾尚未确认，请检查当前窗口。', craftingUnavailable: '工作台合成未能完成。',
  outOfReach: '工作台超出当前触及距离。', occluded: '工作台被方块遮挡。', entityOccluded: '有实体挡住工作台。',
  targetChanged: '目标方块已改变。', unavailableBlock: '目标方块尚未同步。', unsupportedOutline: '还不能判断遮挡方块的轮廓。',
  entityCoverageUnavailable: '实体位置尚未确认，暂时无法判断视线。', secondaryUse: '请先松开潜行或腾空双手，再打开工作台。',
  outsideBorder: '工作台位于世界边界之外。', borderUnavailable: '世界边界尚未同步。', viewUnavailable: '角色朝向尚未确认。',
  unconfirmed: '打开工作台的结果尚未确认，请查询当前窗口。', cancelled: '合成已中断。', expired: '合成超过期限。'
});
/** @param {readonly {item:string,count:number}[]} entries */
function craftQuantities(entries) { return entries.length ? entries.map(row => row.item + ' × ' + row.count).join('、') : '无'; }

/** @param {any} value @param {string} [key] @returns {string} */
function gameValue(value, key = '') {
  if (value === null || value === undefined) return '未知';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value !== 'object') {
    if (typeof value !== 'string') return String(['selectedHotbarSlot', 'requestedHotbarSlot', 'serverCorrectionSlot'].includes(key) ? value + 1 : value);
    return key === 'componentTypes' ? fields[value.replace(/^minecraft:/, '')] ?? gameName(value) : labels[value] ?? gameName(value);
  }
  if (Array.isArray(value)) return value.length ? value.map(item => gameValue(item, key)).join('；') : '无';
  if (key === 'customName') return itemText(value) || '名称文本尚无法显示';
  if (Object.hasOwn(value, 'equipmentSlot') && Object.hasOwn(value, 'movedCount')) {
    const lines = [];
    if (value.equipmentSlot) lines.push('装备位置　' + equipmentSlotLabel(value.equipmentSlot));
    if (value.item) lines.push('物品　' + gameName(value.item));
    if (value.fromSlot != null) lines.push('来源　' + slotLabel(value.fromSlot));
    if (value.toSlot != null) lines.push('目标　' + slotLabel(value.toSlot));
    if (value.displacedToSlot != null) lines.push('原装备存入　' + slotLabel(value.displacedToSlot));
    lines.push('已移动数量　' + gameValue(value.movedCount));
    if (value.message) lines.push(value.message);
    return lines.join('\n');
  }
  if (Object.hasOwn(value, 'workstationType') && Object.hasOwn(value, 'stage')) {
    const lines=['目标产物　'+value.item,'炉型　'+(value.workstationType ? furnaceLabel(value.workstationType) : '未知')];
    if (value.requestedStage) {
      lines.push('目标阶段　'+furnaceLabel(value.requestedStage));
      if (value.recipeId) lines.push('配方 ID　'+value.recipeId);
      if (value.input) lines.push('原料　'+value.input);
      if (value.fuel) lines.push('燃料　'+value.fuel);
      lines.push('已装入原料　'+gameValue(value.loadedInput),'已装入燃料　'+gameValue(value.loadedFuel),'结果槽目标产物件数　'+gameValue(value.outputCount));
    } else {
      lines.push('请求取回　'+gameValue(value.requestedCount),'已从炉中取出　'+gameValue(value.takenCount),'已存入背包　'+gameValue(value.storedCount));
    }
    lines.push('已确认阶段　'+(value.stage ? furnaceLabel(value.stage) : '尚未确认'),'炉体坐标　'+gameValue(value.workstation),
      '窗口已关闭　'+gameValue(value.windowClosed));
    if (value.windowRef) lines.push('当前窗口引用　'+value.windowRef);
    if (value.reason) lines.push('原因　'+(furnaceReasons[value.reason] ?? value.reason));
    return lines.join('\n');
  }
  if (Object.hasOwn(value, 'requestedBatches') && Object.hasOwn(value, 'storedCount')) {
    const lines = ['目标产物　' + value.item];
    if (value.recipeId) lines.push('配方 ID　' + value.recipeId);
    if (value.recipeRef) lines.push('配方引用　' + value.recipeRef);
    lines.push('请求批次　' + gameValue(value.requestedBatches), '已完成批次　' + gameValue(value.completedBatches),
      '已合成件数　' + gameValue(value.craftedCount), '已存入背包　' + gameValue(value.storedCount),
      '已确认消耗　' + craftQuantities(value.consumed), '已确认余料　' + craftQuantities(value.remainders),
      '工作台坐标　' + gameValue(value.workstation), '窗口已关闭　' + gameValue(value.windowClosed));
    if (value.windowRef) lines.push('当前窗口引用　' + value.windowRef);
    if (value.reason) lines.push('原因　' + (craftReasons[value.reason] ?? value.reason));
    return lines.join('\n');
  }
  if (Object.hasOwn(value, 'closed') && Object.hasOwn(value, 'restoredCount')) {
    const state = value.closed === null ? '关闭状态未确认' : value.closed ? '窗口已关闭' : '窗口仍打开';
    return [state, '已发关窗包　' + gameValue(value.sentToServer), '已确认收回物品总数　' + value.restoredCount, value.message].filter(Boolean).join('\n');
  }
  if (Object.hasOwn(value, 'dug') || Object.hasOwn(value, 'placed')) {
    const placing = Object.hasOwn(value, 'placed');
    const lines = ['目标位置　' + gameValue(value.position), '操作前方块　' + gameValue(value.beforeBlock),
      '操作后方块　' + gameValue(value.afterBlock), '已发送　' + gameValue(value.sentToServer)];
    if (value.face) lines.push((placing ? '支撑面　' : '命中面　') + blockFaceLabel(value.face));
    if (value.hitPoint) lines.push('命中位置　' + gameValue(value.hitPoint));
    if (placing) lines.push('放置材料　' + gameValue(value.item), '已确认放置　' + gameValue(value.placed),
      '已扣材料　' + (value.consumedCount === null ? '尚未确认' : value.consumedCount));
    else lines.push('已确认挖除　' + gameValue(value.dug));
    if (value.reason) lines.push('原因　' + (blockWorkReasons[value.reason] ?? value.reason));
    return lines.join('\n');
  }
  if (Object.hasOwn(value, 'hitPoint') && Object.hasOwn(value, 'hand')) {
    const lines = ['目标位置　' + gameValue(value.position), '已发交互包　' + gameValue(value.sentToServer)];
    if (value.block) lines.push('方块　' + gameName(value.block));
    if (value.face) lines.push('命中面　' + blockFaceLabel(value.face));
    if (value.hitPoint) lines.push('命中位置　' + gameValue(value.hitPoint));
    if (value.windowRef) lines.push('窗口引用　' + value.windowRef);
    if (value.confirmation === 'targetBlockEventAndMenu') lines.push('已确认箱体事件和本角色的新菜单。');
    if (value.confirmation === 'ownMenuAtValidTarget') lines.push('已确认目标仍可命中和本角色的新菜单。');
    if (value.reason) {
      const reasons = /** @type {Record<string,string>} */ ({ unsupportedTarget:'当前支持普通箱、陷阱箱和工作台。', unsupportedOutline:'该方块轮廓尚未接入。',
        outOfReach:'目标超出触及距离。', occluded:'目标被遮挡。', unavailableBlock:'目标方块尚未同步。' });
      lines.push(reasons[value.reason] ?? '未确认交互结果，请查看当前窗口与目标。');
    }
    return lines.join('\n');
  }
  if (Object.hasOwn(value, 'fromSlot') && Object.hasOwn(value, 'toSlot') && Object.hasOwn(value, 'swapped')) {
    return ['来源槽位　' + value.fromSlot, '目标槽位　' + value.toSlot, '原来源数量　' + value.fromCount, '原目标数量　' + value.toCount,
      '交换状态　' + (value.swapped === null ? '尚未确认' : value.swapped ? '已交换' : '尚未交换'), value.message ?? ''].filter(Boolean).join('\n');
  }
  if (Object.hasOwn(value, 'fromSlot') && Object.hasOwn(value, 'toSlot') && Object.hasOwn(value, 'movedCount')) {
    return ['来源槽位　' + value.fromSlot, '目标槽位　' + value.toSlot, '请求转移　' + value.requestedCount,
      '已转移　' + value.movedCount, '剩余　' + (value.remainingCount === null ? '尚未确认' : value.remainingCount), value.message ?? ''].filter(Boolean).join('\n');
  }
  if (Object.hasOwn(value, 'x') && Object.hasOwn(value, 'y') && Object.hasOwn(value, 'z') && typeof value.x === 'number') {
    return Object.hasOwn(value, 'yaw') ? `(${value.x}, ${value.y}, ${value.z}) 朝向 (${value.yaw}, ${value.pitch})` : `(${value.x}, ${value.y}, ${value.z})`;
  }
  if (Object.hasOwn(value, 'window')) {
    const window = value.window;
    if (window === null) return value.status === 'closed' ? '当前没有打开的窗口。' : '当前窗口尚未同步。';
    const name = windowNames[window.type.replace(/^minecraft:/, '')] ?? '容器窗口';
    const title = window.title ? itemText(window.title) : window.titleStatus === 'unavailable' ? '标题尚无法显示' : '';
    const lines = ['当前窗口　' + name, ...(title ? ['标题　' + title] : []), '槽位总数　' + window.slotCount, '本页起始槽位　' + window.offset];
    if (value.status === 'partial') lines.push('部分槽位尚未同步。');
    if (window.windowRef) lines.push('窗口引用　' + window.windowRef);
    for (const slot of window.slots) {
      const location = window.type === 'minecraft:inventory' ? slotLabel(slot.slot) : '窗口槽位 ' + slot.slot;
      lines.push(location + ' · ' + gameValue({ ...slot, slot: undefined }));
    }
    lines.push('鼠标持有　' + gameValue(window.cursor));
    if (window.hasMore) lines.push('还有后续槽位，请继续查询。');
    return lines.join('\n');
  }
  if (Object.hasOwn(value, 'item') && ['empty', 'unobserved', 'unresolved', 'resolved'].includes(value.status)) {
    if (value.reason === 'selectionUnknown') return '所选快捷栏尚未确认';
    const location = typeof value.slot === 'number' ? slotLabel(value.slot) + ' · ' : '';
    return location + (value.item ? gameValue(value.item) : stateLabel(value.status));
  }
  const lines = [];
  if (value.scope === 'builtin_defaults') lines.push('原版默认规则；服务器调整尚未同步。');
  if (value.status === 'unobserved') return '尚未收到游戏状态';
  if (value.status === 'unavailable') return value.reason === 'externalWindowActive' ? '请先关闭当前容器后查询' : '暂不可用';
  const customName = value.customName ? itemText(value.customName) : '';
  const baseName = value.displayName || value.names?.zh_cn || (customName && typeof value.id === 'string' ? gameName(value.id) : '');
  const displayName = customName || baseName;
  if (displayName) lines.push('名称　' + displayName);
  if (customName && baseName && customName !== baseName) lines.push('物品类型　' + baseName);
  if (value.names?.en_us) lines.push('英文名称　' + value.names.en_us);
  if (value.customNameStatus === 'unavailable') lines.push('自定义名称　尚无法读取');
  if (value.customNameStatus === 'absent') lines.push('自定义名称　未设置');
  for (const [field, item] of Object.entries(value)) {
    const name = field.replace(/^minecraft:/, '');
    if (field === 'id' && displayName || field === 'serverCorrectionSlot' && item === null) continue;
    if (field === 'state') { lines.push('状态　' + stateLabel(/** @type {string} */ (item))); continue; }
    if (field === 'customName') { if (item && !customName) lines.push('自定义名称　' + gameValue(item, field)); continue; }
    if (field === 'slots') { lines.push(.../** @type {any[]} */(item).map(slot => gameValue(slot))); continue; }
    if (field === 'roles') { lines.push(.../** @type {any[]} */(item).map(role => gameValue(role))); continue; }
    if (field === 'operations') { lines.push(.../** @type {any[]} */(item).map(operationText)); continue; }
    if (field === 'items') { lines.push(.../** @type {any[]} */(item).map(entry => gameValue(entry))); continue; }
    if (field === 'item') { if (item) lines.push(gameValue(item)); else lines.push('未找到此物品'); continue; }
    if (field === 'tools') {
      for (const tool of /** @type {any[]} */ (item)) lines.push(toolLabel(tool.name) + '\n' + tool.intents.map((/** @type {any} */ intent) =>
        intentLabel(intent.intent) + ' · ' + (intent.availability === 'ready' ? '可调用' : intent.availability === 'requires_session' ? '需先连接角色' : '暂不可用')).join('\n'));
      continue;
    }
    if ((field === 'operation' || field === 'targetOperation' || field === 'interruptedOperation') && typeof item === 'object') { if (item) lines.push(operationText(item)); continue; }
    if (field === 'waitedMs') { lines.push('已等待　' + Number(item) / 1000 + ' 秒'); continue; }
    if (field === 'requestedCount') { lines.push('已请求取消　' + item + ' 项等待操作'); continue; }
    if (field === 'matched') { lines.push('匹配物品　' + item + ' 种'); continue; }
    if (field === 'match') {
      const matches = /** @type {Record<string,string>} */ ({ all: '全部物品', exact: '精确匹配', suggestions: '相近名称', not_found: '未找到匹配物品' });
      lines.push(matches[String(item)] ?? ''); continue;
    }
    if (field === 'positionReason' || field === 'healthReason' || field === 'foodReason' || field === 'saturationReason') {
      const subject = fields[field.replace('Reason', '')];
      lines.push(subject + '　' + (item === 'non_finite' ? '服务器数值异常' : '尚未同步')); continue;
    }
    if (fields[name]) lines.push((field === 'minecraft:food' ? '食物' : fields[name]) + '　' + (name === 'fire_resistant' ? '是' : gameValue(item, field)));
  }
  if (typeof value.message === 'string' && value.message && !lines.includes(value.message)) lines.push(value.message);
  return lines.join('\n') || '无';
}
/** @param {any} operation */
export function operationText(operation) {
  const state = stateLabel(operation.state), outcome = operation.outcome ? stateLabel(operation.outcome) : '';
  return [state, outcome === state ? '' : outcome, operation.message ?? '',
    operation.error?.message ?? '', operation.data ? gameValue(operation.data) : ''].filter(Boolean).join('\n');
}
/** @param {any[]} operations */
export function operationChoices(operations) {
  return operations.map((operation, index) => ({ value: operation.ref,
    label: '第 ' + (index + 1) + ' 项 · ' + operationText(operation).replaceAll('\n', ' · ') }));
}
/** @param {Record<string,unknown>} args @param {any} result */
export function nextPageArguments(args, result) {
  return typeof result.data?.nextCursor === 'string' ? { ...args, cursor: result.data.nextCursor } : null;
}
/** @param {Record<string,{type?:string}>} properties @param {[string,string][]} values @param {Record<string,readonly string[]>} [dependentRequired] */
export function formArguments(properties, values, dependentRequired = {}) {
  /** @type {Record<string,unknown>} */ const result = {};
  for (const [name, value] of values) {
    if (value === '') continue;
    const type = properties[name]?.type;
    result[name] = type === 'integer' || type === 'number' ? Number(value) : type === 'boolean' ? value === 'true' : value;
  }
  for (const [name, required] of Object.entries(dependentRequired)) {
    if (!Object.hasOwn(result, name)) continue;
    const missing = required.filter(field => !Object.hasOwn(result, field));
    if (missing.length) throw new Error('填写“' + argumentLabel(name, false) + '”时也需填写' + missing.map(field => '“' + argumentLabel(field, false) + '”').join('、') + '。');
  }
  if (result.amountMode === 'all' && result.itemCount !== undefined) throw new Error('取回全部与指定取回件数不能同时使用。');
  return result;
}
/** @param {any} result */
export function playerResultText(result) {
  let state = result.kind === 'accepted' ? '请求已受理' : result.kind === 'rejected' ? '请求未完成' :
    result.outcome === 'achieved' && !result.operation ? '查询结果' : stateLabel(result.outcome);
  if (result.operation && (state === stateLabel(result.operation.state) || state === stateLabel(result.operation.outcome))) state = '';
  return [state, result.error?.message ?? '', result.operation ? operationText(result.operation) : '', result.data ? gameValue(result.data) : ''].filter(Boolean).join('\n');
}
/** @param {any} result */
export function managementResultText(result) {
  return [result.accepted === undefined ? '' : result.accepted ? '请求已受理' : '当前无需变更',
    result.bot ? gameValue(result.bot) : '', result.error?.message ?? ''].filter(Boolean).join('\n') || '结果已返回';
}
