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
            if (!initialized || !entry || !['ACTION_STARTED', 'ACTION_SETTLED', 'BOT_LIFECYCLE', 'WORLD_NOTICE'].includes(entry.type) ||
                !validCursor(entry.cursor) || entry.data?.role?.name !== name || entry.data.role.roleRef !== roleRef) throw new Error('角色事件无效。');
            if(entry.type==='WORLD_NOTICE')noticeText(entry.data.notice);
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
  resolve: '识别目标', block: '方块', entity: '实体', blocks: '附近方块', entities: '附近实体', region: '地形与庇护', danger: '危险', interaction: '交互条件', redstone: '红石', workstation: '工作站', route_preview: '路线预览', build_preview: '建造预览', lighting_preview: '照明预览',
  inventory: '背包', equipment: '装备', item: '物品详情', window: '当前窗口', classify: '物品分类', items: '物品查询', recipes: '配方', materials: '材料', chat: '聊天', visible_text: '可见文本', document: '文档', list: '操作列表', status: '操作状态',
  connect: '连接', disconnect: '断开', respawn: '重生', cancel: '取消等待操作', interrupt: '中断操作', clear_pending: '清空等待操作', stop_motion: '停止移动', stop_behavior: '停止持续行为', release_item: '停止使用物品', update: '更新', replace: '替换', send: '发送',
  orient: '转向', jump: '跳跃', input: '方向控制', reach: '前往目标', follow: '跟随', flee: '逃离', patrol: '巡逻', portal: '穿过传送门', pearl: '末影珍珠传送',
  dig: '挖掘', place: '放置', interact: '交互', plant: '种植', harvest: '收获', treat: '处理方块', sleep: '睡觉', wake: '起床', spawn_point: '设置重生点或给重生锚充能', care: '照料', breed: '繁殖', tame: '驯服', display: '展示', mount: '骑乘', dismount: '下车',
  use: '使用', sustain: '持续使用', eat: '进食', defend: '举盾', cast: '抛竿', reel: '收竿', equip: '装备物品', unequip: '卸下装备', hotbar: '选择快捷栏', drop: '丢弃', transfer: '转移', split: '拆分', swap: '交换', arrange: '排列', organize: '整理', restock: '补货',
  container: '查看箱子', offers: '交易项目', content: '从箱中取得书页', open: '打开', close: '关闭', craft: '合成', smelt: '烧炼', collect: '取出成品', process: '加工', configure: '设置', execute: '执行交易', attack: '攻击', fight: '持续战斗', load: '给弩装箭', charge: '保留蓄力', release: '用原蓄力或预装弩发射', projectile: '准备武器并射击',
  experience: '经验', gather: '采集', food: '食物', fish: '钓鱼', blueprint: '按蓝图建造', shelter: '搭建庇护所', fence: '建造围栏', illuminate: '照明', edit: '编辑', sign: '签署', duration: '等待时长', condition: '等待条件'
});
const careActions=/** @type {Record<string,string>} */({
  care:'剪羊毛',equipment:'给猪装鞍',display:'放入展示框',interact:'调整宠物姿态',tame:'尝试驯服',breed:'繁殖牛羊'
});
const careSpecies=/** @type {Record<string,string>} */({
  villager:'村民',wandering_trader:'流浪商人',
  zombie:'僵尸',husk:'尸壳',drowned:'溺尸',skeleton:'骷髅',stray:'流浪者',wither_skeleton:'凋灵骷髅',
  creeper:'苦力怕',spider:'蜘蛛',cave_spider:'洞穴蜘蛛',
  cow:'牛',sheep:'羊',pig:'猪',item_frame:'普通展示框',glow_item_frame:'荧光展示框',wolf:'狼',cat:'猫',parrot:'鹦鹉'
});
const tamingSupplies=/** @type {Record<string,string>} */({wolf:'minecraft:bone',parrot:'minecraft:wheat_seeds'});
const careItems=/** @type {Record<string,string>} */({
  'minecraft:bone':'骨头','minecraft:wheat_seeds':'小麦种子',
  'minecraft:shears':'剪刀','minecraft:saddle':'鞍','minecraft:apple':'苹果','minecraft:stone':'石头','minecraft:dirt':'泥土',
  'minecraft:bread':'面包','minecraft:torch':'火把','minecraft:poppy':'虞美人','minecraft:wheat':'小麦','minecraft:carrot':'胡萝卜'
});
/** @param {string} value @param {string} [tool] */
export function intentLabel(value,tool) {
  if(tool==='access_object'&&value==='offers')return '查看商人报价';
  if(tool==='trade'&&value==='execute')return '按报价交易';
  if(tool==='combat'&&value==='attack')return '近战一次';
  if(tool==='combat'&&value==='fight')return '持续或限定近战';
  if(tool==='interact_entity'&&Object.hasOwn(careActions,value))return careActions[value];
  if(tool==='operate_workstation'&&value==='configure')return '配置自动合成器';
  if(tool==='operate_workstation'&&value==='process')return '加工（切石机）';
  if(tool==='write_content'&&value==='edit')return '编辑书页';
  if(tool==='write_content'&&value==='sign')return '签名成书';
  if(tool==='collect_resources'&&value==='food')return '获取食物';
  if(tool==='collect_resources'&&value==='gather')return '批量采集';
  if(tool==='collect_resources'&&value==='items')return '拾取掉落物';
  if(tool==='collect_resources'&&value==='experience')return '吸收经验球';
  return intents[value] ?? '操作';
}

const tools = /** @type {Record<string,string>} */ ({
  get_game_context: '能力、角色与游戏状态', observe_world: '世界观察与预览', inspect_inventory: '背包、装备与当前窗口', query_rules: '游戏规则', read_content: '游戏文本与文档', inspect_operations: '自身动作查询', control_session: '连接、离开与重生', control_operations: '动作取消与停止', set_notification_rules: '玩家通知规则', send_chat: '发送游戏消息', control_motion: '朝向、跳跃与方向控制', navigate: '目标移动与持续导航', operate_block: '方块与机关操作', interact_entity: '实体护理与交互', use_item: '使用物品', manage_inventory: '物品存取与排列', access_object: '访问与读取', operate_workstation: '合成、加工与设施配置', trade: '交易', combat: '攻击与武器', collect_resources: '资源、经验与食物获取', build: '结构与照明建设', write_content: '编辑游戏文档', wait_for: '游戏等待'
});
/** @param {string} value */
export function toolLabel(value) { return tools[value] ?? '玩家操作'; }

const argumentLabels = /** @type {Record<string,string>} */ ({
  goal:'操作目标',
  sources:'允许的食物来源',maxBatches:'最多制作批数',
  entrance:'入口朝向',width:'宽度（东西方向）',length:'长度（南北方向）',height:'高度（含屋顶）',protect:'保护格（世界坐标 JSON 数组）',
  blocks:'允许挖掘的方块 ID（用逗号分隔）',targetCount:'最终库存件数',maxBlocks:'本批最多挖掘格数',tool:'工具 ID',toolSlot:'工具来源槽',
  unit:'计数单位',likeSlot:'物品组件样本槽',strictQuantity:'要求精确数量',
  screen:'文字来源',page:'页码',text:'本页正文',title:'书名',source:'消息来源',lookbackMs:'回溯时长（毫秒）',
  query: '物品名称', item: '物品名称', limit: '每页数量', includeFinished: '包含已结束操作', operationRef: '操作', replaceOperationRef:'要替换的持续导航', acknowledgeTerminal: '确认已读结果',
  entityRefs:'实体引用（用逗号分隔）',route:'巡逻方向',laps:'巡逻圈数',
  offerRef:'报价引用',tradeExecutions:'交易次数',maxInputCount:'投入总件数上限',
  payment:'第一种支付物 ID',paymentCount:'每笔第一种支付件数',secondPayment:'第二种支付物 ID',secondPaymentCount:'每笔第二种支付件数',
  centerX:'中心 X',centerY:'中心高度 Y',centerZ:'中心 Z',
  weapon:'主手武器',ammunition:'弹药',ammoSlot:'箭的原槽位',targetDamage:'目标生命损失（点）',
  nearest:'最近的种类',range:'最大跟随范围（格）',holdMs:'连续保持时长（毫秒）',
  channel:'消息频道',message:'聊天内容',confirmEcho:'等待本人消息回显',
  durationMs: '等待或持续时长（毫秒）', timeoutMs: '最长期限（毫秒）', distance: '水平到达半径（格）', minHealth: '传送后最低生命值', slot: '背包位置', hotbarIndex: '快捷栏位置', equipmentSlot: '装备位置',
  hand: '使用哪只手', currentHand: '仅使用当前手持物品', launch:'按下发车按钮', targetFood: '目标饥饿值', allowWhenFull:'允许饥饿值已满时吃金苹果', components: '物品组件（JSON 对象）', layout: '目标槽位布局（JSON 数组）',
  stock:'物品和目标件数（JSON 数组）', playerSlots:'玩家区槽号（逗号分隔）', containerSlots:'容器槽号（逗号分隔）',
  watch:'关注类别', change:'变更方式', category:'实体分类', species:'种类 ID', name:'可见名称', entityRef:'实体引用',
  condition:'等待条件',threshold:'目标值',comparison:'比较方式',fromTick:'起始时刻（刻）',toTick:'结束时刻（刻）',raining:'是否降雨',
  minDistanceBetweenTorches:'火把最小间距（格）',minLight:'最低方块光',autoCraft:'允许制作火把',
  stationX:'工作台 X',stationY:'工作台 Y',stationZ:'工作台 Z',
  maxVerticalDiff:'上下范围（格）',faceFilter:'放置参考面',reachDistance:'到格心的距离上限（格）',
  requireReach:'仅看当前可触及的位置',requireVisibleReference:'要求能看见指定面',avoidHazards:'排除邻近危险',
  avoidEntities:'排除角色与可见实体占位',requireSafeSupport:'限定安全支撑',maxResults:'候选总数上限',
  shape:'范围形状', radius:'水平半径（格）', verticalRadius:'上下半径（格）', names:'方块 ID（用逗号分隔）', keyword:'方块 ID 关键词',
  ingredient:'原料 ID', operation:'机关操作', state:'目标状态', delay:'重复器延迟档位', mode:'比较器模式', intervalMs:'脉冲间隔（毫秒）',
  expectedState: '操作前方块状态', desiredState: '放置后的方块状态', face: '命中面', side:'告示牌面', fixedPosition:'固定站位',
  windowRef: '窗口引用', leaseMs:'窗口持有时间（毫秒）', from: '来源槽位', to: '目标槽位', count: '数量', yaw: '偏航角（度）', pitch: '俯仰角（度）', x: '目标 X', y: '目标 Y', z: '目标 Z',
  forward: '前进', back: '后退', left: '左移', right: '右移', jump: '跳跃', sprint: '疾跑', sneak: '潜行',
  input: '原料 ID', fuel: '燃料 ID', itemCount: '物品件数', fuelCount: '燃料件数', workstation: '炉型', stage: '目标阶段', amountMode: '取回范围',
  recipeId: '配方 ID', recipeRef: '配方引用', materials: '合成材料条件', craftBatches: '合成批次', minOutputCount: '最少产出件数', maxExtraOutput: '允许额外产出件数'
});
/** @param {string} name @param {boolean} crafting @param {boolean} [eating] */
export function argumentLabel(name, crafting, eating = false) {
  if (eating && name === 'count') return '进食份数';
  if (eating && name === 'item') return '食物 ID';
  return crafting && name === 'item' ? '目标产物 ID' : argumentLabels[name] ?? '操作条件';
}

const treatmentLabels=/** @type {Record<string,string>} */({
  till:'用锄头锄耕',path:'用锹修土径',fertilize:'用骨粉施肥',insert:'嵌入末影之眼',light:'点燃营火或蜡烛'
});
const treatmentReasons=/** @type {Record<string,string>} */({
  invalid:'处理条件无效。',not_ready:'角色尚未就绪。',changed:'角色或目标已变化，请重新查看。',
  wrong_target:'该方块不能按指定方式处理。',unknown:'目标状态尚未确认。',blocked_above:'目标上方被挡住了。',
  wrong_face:'该方块面不能用于本次处理。',mature:'作物已经成熟。',not_visible:'看不到目标方块。',
  out_of_reach:'目标超出触及距离。',approach_failed:'未能到达可交互位置。',stopped:'处理已停止。',
  item_unavailable:'没有符合处理条件的物品，请检查背包和指定槽位。',window_changed:'请检查当前窗口。',hand_changed:'手持物品已变化。',
  equipment_changed:'装备已变化，请核对当前手持物品。',equipment_unknown:'尚未确认装备状态。',
  not_sent:'未发送交互请求。',unconfirmed:'尚未确认处理结果。',no_change:'未观察到目标方块变化。',
  target_mismatch:'目标方块不符合指定的操作前状态。',cost_unconfirmed:'尚未确认物品消耗或耐久损耗。'
});
const handStates=/** @type {Record<string,string>} */({
  unchanged:'未更换',restored:'已恢复',changed:'已变化',unknown:'尚未确认'
});
const restGoals=/** @type {Record<string,string>} */({
  sleep:'入睡后返回',day:'睡到白天并离床',set:'设置个人重生点',charge:'给重生锚充能一次'
});
const pickupUnits=/** @type {Record<string,string>} */({
  fish:'鱼获件数',
  food:'食物净增件数',reserve:'食物库存件数',hunger:'饥饿值',gain:'净增件数',stock:'库存件数',items:'物品件数',stacks:'掉落物堆数',orbs:'经验球吸收次数',points:'新增经验点数',levels:'提升等级数'
});
const restReasons=/** @type {Record<string,string>} */({
  unknown:'目标状态尚未确认。',wrong_dimension:'当前维度不能这样使用目标。',wrong_target:'请选择符合操作目标的床或重生锚。',
  inconsistent_bed:'床头和床尾的状态不一致。',occupied:'床已被占用。',uncharged:'请先给重生锚充能。',
  fully_charged:'重生锚已充满。',not_found:'范围内没有找到可用目标。',not_visible:'看不到目标。',out_of_reach:'目标超出触及距离。',
  approach_failed:'未能到达可交互位置。',changed:'角色或目标状态已改变，请重新查看。',stopped:'操作已停止。',
  invalid:'操作条件无效。',not_ready:'角色尚未就绪。',window_changed:'请检查当前打开的窗口。',
  invalid_time:'当前时段不能入睡。',already_sleeping:'角色正在睡觉。',hand_changed:'手持物品已变化。',
  glowstone_required:'给重生锚充能需要萤石。',glowstone_held:'请先放下手中的萤石，以免给重生锚充能。',
  not_sent:'未发送交互请求。',unconfirmed:'尚未确认操作结果。',day_pending:'尚未确认天亮并离床。',
  woke_early:'角色在天亮前已离床。',no_charges:'重生锚没有剩余能量。',sleep_rejected:'服务器拒绝了入睡请求。',
  spawn_unconfirmed:'尚未收到设置个人重生点的完整确认。',charge_unconfirmed:'尚未收到充能操作的完整确认。',
  equipment_unknown:'尚未确认装备状态。',equipment_changed:'装备已变化，请核对当前手持物品。'
});
const blockWorkReasons = /** @type {Record<string,string>} */ ({
  unsupportedSeed:'请选择受支持的种植材料。',wrongSoil:'请在耕地上播种，地狱疣需要灵魂沙。',
  cropNotVisible:'看不到指定的作物格。',cropLightLow:'作物格的光照不足。',cropLightUnavailable:'尚未确认作物格的光照。',
  seedComponentsUnsupported:'种植材料带有自定义方块状态，请换用普通材料。',
  equipmentItemNotFound:'背包中没有指定材料。',ambiguousEquipment:'存在同名不同组件的材料，请先明确主手物品。',
  cropImmature:'这株作物还未成熟。',unsupportedCrop:'该方块不能按成熟作物收获。',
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
  crafting_table:'工作台',campfire:'营火',stonecutter:'切石机',smithing_table:'锻造台',
  brewing_stand:'酿造台',crafter:'合成器',anvil:'铁砧',grindstone:'砂轮',loom:'织布机',beacon:'信标',
  cartography_table:'制图台',enchanting_table:'附魔台',
  furnace:'熔炉',blast_furnace:'高炉',smoker:'烟熏炉',load:'装料',start:'开始烧炼',until_output:'等待产物就绪',all:'当前全部',
  loaded:'已装料',processing_started:'已开始烧炼',output_ready:'产物已就绪',output_collected:'成品已取回'
});
/** @param {string} value */
export function furnaceLabel(value) { return furnaceLabels[value.replace(/^minecraft:/,'')] ?? value; }
const gameConditions=/** @type {Record<string,string>} */({
  block_state:'可见方块状态',inventory_count:'库存数量',entity_visible:'实体可见',health:'生命值',food:'饥饿值',
  experience_level:'经验等级',day_time:'世界时刻',rain:'降雨状态',at_least:'至少',at_most:'至多',equal:'等于',
  met:'条件已满足',expired:'实体引用已失效',session_changed:'角色或维度已改变',interrupted:'等待已中断',timed_out:'等待已到期'
});
/** @param {string} value */
const conditionLabel=value=>gameConditions[value]??value;
const entityCategories=/** @type {Record<string,string>} */({
  player:'玩家',mob:'生物',vehicle:'载具',decoration:'装饰实体',item:'掉落物',experience:'经验球'
});
/** @param {string} value */
const entityCategory=value=>entityCategories[value]??value;
const shapes=/** @type {Record<string,string>} */({box:'方形区域',sphere:'球体',cylinder:'圆柱体'});
/** @param {string} value */
const shapeLabel=value=>shapes[value]??value;
const mechanismLabels=/** @type {Record<string,string>} */({
  set_state:'设置开关',toggle:'切换一次',set_delay:'设置重复器延迟',set_mode:'设置比较器模式',pulse:'发送脉冲',
  compare:'比较',subtract:'减法'
});
/** @param {string} name */
const mechanismLabel=name=>mechanismLabels[name]??name;

const gameNames = /** @type {Record<string,string>} */ ({
  'minecraft:crafting_table': '工作台', 'minecraft:chest': '箱子', 'minecraft:trapped_chest': '陷阱箱',
  'minecraft:air': '空气', 'minecraft:dirt': '泥土', 'minecraft:stone': '石头', 'minecraft:ender_pearl': '末影珍珠', 'minecraft:minecart': '矿车', 'minecraft:boat':'普通船', 'minecraft:chest_boat':'运输船', 'minecraft:horse': '马', 'minecraft:donkey':'驴', 'minecraft:mule':'骡',
  'minecraft:skeleton_horse':'骷髅马','minecraft:zombie_horse':'僵尸马',
  'minecraft:chest_minecart':'运输矿车','minecraft:hopper_minecart':'漏斗矿车','minecraft:furnace_minecart':'动力矿车',
  'minecraft:tnt_minecart':'TNT 矿车','minecraft:spawner_minecart':'刷怪笼矿车','minecraft:command_block_minecart':'命令方块矿车',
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
  airSupply:'剩余氧气（刻）', experience:'经验', activeEffects:'当前状态效果',riding:'乘骑中',
  time:'世界时间', dayTick:'当天时刻（刻）',daylightCycle:'昼夜推进',weather:'天气',
  raining:'降雨中',rainLevel:'降雨强度',thunderLevel:'雷暴强度',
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
/** @param {any} notice */
export function noticeText(notice){
  if(!notice||!['blocks','mobs'].includes(notice.watch)||typeof notice.name!=='string'||
    !/^minecraft:[a-z0-9_]+$/u.test(notice.name)||!notice.position||typeof notice.dimension!=='string')
    throw new Error('这条游戏通知无法显示。');
  const {x,y,z}=notice.position;
  if(![x,y,z].every(Number.isFinite))throw new Error('通知中的位置无效。');
  return (notice.watch==='blocks'?'关注方块':'关注生物')+'　'+notice.name+'　'+notice.dimension+' ('+
    [x,y,z].map(n=>Math.round(n*100)/100).join(', ')+')';
}

/** @param {string} source */
function messageSource(source){
  return /** @type {Record<string,string>} */({player:'玩家聊天',system:'系统消息',profileless:'具名消息',
    action_bar:'动作栏',title:'标题',subtitle:'副标题'})[source]??'未知来源';
}
const launchNames=/** @type {Record<string,string>} */({
  'minecraft:bow':'弓','minecraft:crossbow':'弩','minecraft:trident':'三叉戟','minecraft:arrow':'普通箭'
});
const weaponMaterial=/** @type {Record<string,string>} */({wooden:'木',golden:'金',stone:'石',iron:'铁',diamond:'钻石',netherite:'下界合金'});
/** @param {string} item */
function weaponLabel(item){
  if(item==='empty_hand')return '空手';
  if(launchNames[item])return launchNames[item]+' '+item;
  const [material,tool]=item.replace(/^minecraft:/,'').split('_');
  return weaponMaterial[material]&&(tool==='sword'||tool==='axe')?
    weaponMaterial[material]+(tool==='sword'?'剑':'斧')+' '+item:item;
}
/** @param {string} name @param {{type?:string,enum?:readonly string[],const?:string,minimum?:number,maximum?:number}} rule
 * @param {boolean} required @param {boolean} [offerSource] @param {boolean} [entityCare] */
export function argumentOptions(name, rule, required, offerSource = false,entityCare=false) {
  if(name==='weapon'&&rule.enum?.includes('empty_hand'))return [{value:'',label:'自动选用武器或空手'},
    ...rule.enum.filter(value=>value==='empty_hand'||value.startsWith('minecraft:')).map(value=>({value,label:weaponLabel(value)}))];
  if((name==='weapon'||name==='ammunition')&&rule.enum?.some(id=>Object.hasOwn(launchNames,id)))
    return [{value:'',label:name==='ammunition'?'按武器选择普通箭':'按当前操作选择武器'},
      ...rule.enum.filter(id=>Object.hasOwn(launchNames,id)).map(value=>({value,label:weaponLabel(value)}))];
  if(name==='goal'&&rule.enum?.includes('launch'))return [
    {value:'',label:'按操作和目标判断'},{value:'launch',label:'确认发射'},{value:'hit',label:'确认命中指定生物'}];
  if(name==='hand'&&rule.const==='main')return [{value:'',label:'主手'}];
  if(name==='nearest'&&rule.enum?.includes('husk'))return [{value:'',label:'选择一种生物或填写实体引用'},
    ...rule.enum.map(value=>({value,label:careSpecies[value]??value}))];
  if(entityCare&&name==='nearest'&&rule.enum)return [{value:'',label:'自动选择最近目标'},
    ...rule.enum.map(value=>({value,label:careSpecies[value]??value}))];
  if(entityCare&&name==='operation'&&rule.enum)return [{value:'',label:'请选择目标姿态'},
    ...rule.enum.map(value=>({value,label:value==='sit'?'坐下':'站起'}))];
  if(entityCare&&name==='item'&&rule.enum)return [{value:'',label:required?'请选择展示物品':'按目标物种选择'},
    ...rule.enum.filter(value=>value.startsWith('minecraft:')).map(value=>({value,label:(careItems[value]??value)+' '+value}))];
  if(name==='sources'&&rule.type==='array')return [
    {value:'',label:'已有食物和掉落物（默认）'},{value:'inventory',label:'只用已有食物'},
    {value:'drops',label:'只取掉落物'},{value:'craft',label:'只用小麦制作面包'},
    {value:'inventory,craft',label:'已有食物和制作面包'},{value:'drops,craft',label:'先拾取，再制作面包'},
    {value:'inventory,drops,craft',label:'已有食物、掉落物和制作面包'}
  ];
  if(name==='item'&&rule.enum?.includes('minecraft:spyglass'))
    return [{value:'minecraft:spyglass',label:'普通望远镜 minecraft:spyglass'},
      ...rule.enum.includes('minecraft:shield')?[{value:'minecraft:shield',label:'盾牌 minecraft:shield'}]:[]];
  if(name==='item'&&rule.enum?.includes('minecraft:torch'))
    return [{value:'',label:'普通火把（默认）'},{value:'minecraft:torch',label:'普通火把 minecraft:torch'}];
  if(name==='autoCraft'&&rule.type==='boolean')
    return [{value:'',label:'是（默认）'},{value:'true',label:'是'},{value:'false',label:'只用背包里的火把'}];
  if(name==='entrance'&&rule.enum)return [{value:'',label:'北面（默认）'},...rule.enum.map(value=>({value,label:blockFaces[value]}))];
  if(name==='unit'&&rule.enum){
    const options=rule.enum.map(value=>({value,label:pickupUnits[value]}));
    if(!required)options.unshift({value:'',label:(rule.enum.includes('items')?pickupUnits.items:pickupUnits.orbs)+'（默认）'});
    return options;
  }
  if(name==='strictQuantity'&&rule.type==='boolean')return [{value:'',label:'否（默认）'},
    {value:'true',label:'是（无法保证，将提前停止）'},{value:'false',label:'否'}];
  if(name==='nearest'&&rule.enum?.includes('minecart'))return [{value:'',label:'普通船或普通矿车'},
   ...rule.enum.map(value=>({value,label:value==='minecart'?'普通矿车':value==='horse'?'已装鞍的普通马':value==='camel'?'已装鞍的成年骆驼':
      (value==='boat'||value==='chest_boat'?'':'已装鞍的')+(gameNames['minecraft:'+value]??value)}))];
  if(name==='operation'&&rule.enum?.includes('till')){
    const options=rule.enum.map(value=>({value,label:treatmentLabels[value]}));
    if(!required)options.unshift({value:'',label:'按物品 ID 判断'});
    return options;
  }
  if(name==='goal'&&rule.enum){
    const options=rule.enum.map(value=>({value,label:restGoals[value]}));
    if(!required)options.unshift({value:'',label:(rule.enum.includes('sleep')?restGoals.sleep:restGoals.set)+'（默认）'});
    return options;
  }
  if(name==='channel')return [{value:'public',label:'公共聊天'}];
  if(name==='watch')return [{value:'blocks',label:'方块'},{value:'mobs',label:'生物'}];
  if(name==='change')return [{value:'add',label:'增加关注'},{value:'remove',label:'移除关注'}];
  if(name==='screen')return [{value:'',label:'告示牌'},{value:'messages',label:'近期消息'},
    {value:'scoreboard',label:'记分板侧栏'},{value:'players',label:'玩家列表'},{value:'window',label:'窗口标题'}];
  if(name==='faceFilter'&&rule.enum)return [{value:'',label:'所有方向（默认）'},...rule.enum.map(value=>({
    value,label:value==='any'?'所有方向':value==='horizontal'?'水平侧面':blockFaceLabel(value)
  }))];
  if(name==='mode'&&rule.enum?.includes('water_only'))return [{value:'',label:'地面步行（默认）'},
    ...rule.enum.map(value=>({value,label:routeLabel(value)}))];
  if(name==='mode'&&rule.enum?.includes('topography'))return [{value:'',label:'地形与庇护（默认）'},
    {value:'topography',label:'只看地形'},{value:'shelter_analysis',label:'只看庇护条件'},{value:'full',label:'地形与庇护'}];
  if(name==='route'&&rule.enum)return [{value:'',label:'默认顺时针'},
    ...rule.enum.map(value=>({value,label:value==='clockwise'?'顺时针':'逆时针'}))];
  if(name==='side'&&rule.enum)return [{value:'',label:'自动选择可见面'},
    ...rule.enum.map(value=>({value,label:value==='front'?'正面':'背面'}))];
  if(name==='slot'&&(rule.maximum??0)>45)return null;
  const sourceSlot = (offerSource && name === 'from') || name === 'likeSlot' || name === 'toolSlot' || name==='ammoSlot';
  if ((name === 'slot' || name === 'hotbarIndex' || sourceSlot) && rule.minimum !== undefined && rule.maximum !== undefined) {
    const options = [];
    if (!required) options.push({ value: '', label: name==='likeSlot'?'不指定样本':'自动选择' });
    for (let slot = rule.minimum; slot <= rule.maximum; slot++) {
      const text = slotLabel(name === 'hotbarIndex' ? 36 + slot : slot);
      options.push({ value: String(slot), label: sourceSlot ? slot + ' · ' + text : text });
    }
    return options;
  }
  const values = rule.enum ?? (name === 'amountMode' && rule.const ? [rule.const] : null);
  if (values) {
    const label = name==='source'?messageSource:name === 'hand' || name === 'equipmentSlot' ? equipmentSlotLabel : name === 'face' ? blockFaceLabel :
      name==='condition'||name==='comparison'?conditionLabel:name==='category'?entityCategory:name==='shape'?shapeLabel:name==='operation'||name==='mode'?mechanismLabel:furnaceLabel;
    const options = values.map(value => ({ value, label: label(value) }));
    if (!required) options.unshift({ value: '', label: name === 'hand' ? '自动选择' : name === 'equipmentSlot' ? '按物品选择' :
      name === 'face' ? '自动选择可见面' : name === 'category' ? '全部分类' : name==='comparison'?'至少（默认）':'使用默认值' });
    return options;
  }
  if(name==='raining'&&rule.type==='boolean')return [{value:'',label:'选择降雨状态'},{value:'true',label:'正在降雨'},{value:'false',label:'没有降雨'}];
  if(name==='state'&&rule.type==='boolean')return [{value:'',label:'请选择开关状态'},{value:'true',label:'开启或供能'},{value:'false',label:'关闭或断电'}];
  return rule.type === 'boolean' ? [{ value: '', label: '使用默认值' }, { value: 'true', label: '是' }, { value: 'false', label: '否' }] : null;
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
const stationAccessReasons=/** @type {Record<string,string>} */({
  workstationRecoveryUnavailable:'背包没有足够空间收回光标上的整叠物品。',
  workstationChanged:'光标或归还槽已经改变，请核对工作站和背包。',
  approachFailed:'未能到达可交互位置。',targetChanged:'工作站已经改变，请重新观察。',
  windowChanged:'当前窗口已经变化。',stale:'工作站、角色或配方状态已变化，请重新查看。',
  notReady:'角色暂时无法访问工作站。',playerUnavailable:'角色位置尚未同步。',unavailableBlock:'工作站方块尚未同步。',
  entityCoverageUnavailable:'工作站附近的实体尚未同步。',interactionUnavailable:'工作站交互未确认。'
});
const furnaceReasons = /** @type {Record<string,string>} */ ({
  ...stationAccessReasons,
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
  ...stationAccessReasons,
  workstationUnavailable: '没有可使用的工作站，请靠近目标设施或指定其坐标。', workstationMismatch: '当前窗口与指定工作站不匹配。',
  staleWindow: '工作站窗口引用已失效，请重新查看当前窗口。', windowInUse: '请先处理当前打开的其他窗口。',
  craftingWindowUnavailable: '工作站窗口或槽位尚未同步。', craftingScopeChanged: '角色、工作站窗口或配方已改变，请重新查看。',
  spectatorCrafting: '旁观模式只能查看工作站。', playerModeUnavailable: '当前游戏模式尚未确认。', staleRecipeRef: '配方引用已失效或与配方 ID 不符，请用同一角色重新查询配方。',
  recipesUnavailable: '服务器配方尚未同步。', recipeUnavailable: '当前工作站没有符合条件的配方，请核对产物、原料和配方。', ambiguousRecipe: '现有条件无法区分匹配的配方，请核对原料和配方。',
  invalidQuantity: '请检查批次和目标数量。', overproduction: '整批产量超出请求范围，请调整批次或允许额外产出件数。',
  materialSampleUnavailable: '请在所选背包槽放入与指定材料一致的物品。', materialMismatch: '原料下标或物品与目标配方不符。',
  materialsUnavailable: '现有原料或工作站中的物品不满足配方要求。', materialsChanged: '制作前原料发生了变化。', sourceChanged: '原料槽位发生了变化。',
  cutInputOccupied: '切石机已有原料或产物预览，请先查看窗口并取回原料。',
  cutChoiceMismatch: '切石机的选项与目标配方不符，请核对原料和当前配方。',
  cutChoiceUnconfirmed: '切石选项尚未确认，请先查询原操作和当前窗口。',
  gridUnavailable: '合成格尚未完整同步。', gridChanged: '合成格内容发生了变化。', unsupportedCraftItem: '当前合成格中有尚不支持的物品。',
  cursorOccupied: '请先收好光标上的物品。', previewNotConfirmed: '服务器尚未确认产物预览，请先查询原操作和当前窗口。', recipeOutputMismatch: '产物预览与所选配方不符，请核对配方和窗口。',
  noOutputSpace: '背包空间不足以收好产物。', noRemainderSpace: '背包空间不足以收好合成余料。', remainderUnavailable: '原料的合成余料尚未确认。',
  remainderChanged: '合成余料已经改变，请核对工作台和背包后再收取。', outputCursorChanged: '光标上的产物发生了变化。', outputNotStored: '产物入包数量尚未确认。',
  unconfirmedClick: '物品操作的效果尚未确认，请先查询原操作和当前窗口。', serverChangedOutcome: '服务器修正了槽位结果，请检查背包与工作站。',
  workstationCleanupIncomplete: '工作站收尾尚未确认，请检查当前窗口。', craftingUnavailable: '未能完成制作。',
  outOfReach: '工作站超出当前触及距离。', occluded: '工作站被方块遮挡。', entityOccluded: '有实体挡住工作站。',
  targetChanged: '目标方块已改变。', unavailableBlock: '目标方块尚未同步。', unsupportedOutline: '还不能判断遮挡方块的轮廓。',
  entityCoverageUnavailable: '实体位置尚未确认，暂时无法判断视线。', secondaryUse: '请先松开潜行或腾空双手，再打开工作站。',
  outsideBorder: '工作站位于世界边界之外。', borderUnavailable: '世界边界尚未同步。', viewUnavailable: '角色朝向尚未确认。',
  unconfirmed: '打开工作站的结果尚未确认，请查询当前窗口。', cancelled: '制作已中断。', expired: '制作超过期限。'
});
/** @param {readonly {item:string,count:number}[]} entries */
function craftQuantities(entries) { return entries.length ? entries.map(row => row.item + ' × ' + row.count).join('、') : '无'; }

/** @param {number} slot */
function inventoryLocation(slot) { return '槽位 ' + slot + ' · ' + slotLabel(slot); }

const observationReasons=/** @type {Record<string,string>} */({
  out_of_reach:'看得到目标，但手还够不到。',face_unreachable:'指定面无法命中，可换用其他面。',truncated:'还有未检查的格子，请继续查看下一页。',
  not_loaded:'目标区块尚未加载。',not_visible:'从当前眼位看不到这一格。',not_synced:'角色或世界尚未同步。',
  out_of_bounds:'目标超出当前世界边界或高度。',out_of_range:'目标超出单格观察范围。',not_redstone:'该方块没有当前可辨识的红石状态。',
  unsupported:'暂时无法核对该方块的可见轮廓。',expired:'观察期间状态已变化，请重新查看。'
});
const entityReasons=/** @type {Record<string,string>} */({
  ...observationReasons,truncated:'还有实体待检查，请查看下一页。',unsupported:'部分实体的外形或名称暂时无法确认。',
  not_visible:'从当前眼位看不到这个实体。',expired:'实体引用已失效，请重新查看附近实体。',inconclusive:'暂时无法确认该实体，请稍后再查。'
});
/** @param {any} entity */
function entityText(entity){
  const vehicle=entity.category==='vehicle'?gameNames[entity.species]:null;
  return [entityCategory(entity.category),vehicle,entity.species,entity.name?'名称　'+entity.name:'',
    entity.item?'物品　'+entity.item:'','位置　'+gameValue(entity.position),'实体引用　'+entity.entityRef].filter(Boolean).join('　');
}
const redstoneReasons=/** @type {Record<string,string>} */({
  ...blockWorkReasons,
  invalidOperation:'操作参数不适用于此机关。',unsupportedTarget:'请检查机关类型和操作是否匹配。',
  survivalRequired:'请在生存模式操作机关。',handUnsupported:'该机关需要主手。',handOccupied:'请为原主手物品腾出一个空格。',
  handChanged:'手持物品或选择已变化，请核对装备。',secondaryUse:'请先结束手中物品的使用，或松开潜行。',
  columnChanged:'机关所在区块已变化。',viewUnavailable:'无法确认角色朝向。',rangeUnavailable:'触及距离尚未同步。',
  entityOccluded:'实体挡住了机关。',faceUnavailable:'指定的面无法命中。',borderUnavailable:'世界边界尚未同步。',
  noOutline:'没有可命中的轮廓。',buttonDurationFixed:'按钮使用固有脉宽，请留空保持时长。',buttonActive:'请等待按钮复位。',
  pulseRequiresLow:'请先确认机关未供能。',restoreUnavailable:'无法确认能够复位，已停止脉冲。',
  expired:'操作期限已到。',cancelled:'机关操作已中断。',stale:'角色或世界状态已变化。',
  notReady:'尚不具备交互条件。',notSent:'没有发出本次交互。',unconfirmed:'效果未确认，请查看原机关状态。'
});
/** @param {boolean|number|string|null} value */
function mechanismState(value) {
  if(value===null)return '未知';
  if(typeof value==='boolean')return value?'开启或供能':'关闭或断电';
  return typeof value==='number'?'第 '+value+' 档':mechanismLabel(value);
}
const productionInputs=/** @type {Record<string,string>} */({
  material:'原料',fuel:'燃料',template:'模板',base:'基底',addition:'添加物'
});
const needsStatus=/** @type {Record<string,string>} */({
  calculated:'已按整批产量计算',truncated:'已计算件数，部分原料的可选物品未完全列出',
  dynamic:'产物由实际输入决定',unsupported:'暂时无法按此配方计算材料',
  not_found:'当前服务器配方中没有这个 ID',unresolved:'当前配方未能解析',
  output_mismatch:'整批产量不满足件数或额外产量上限',overflow:'所需数量超出范围，请减少批次'
});
/** @typedef {{item:string,count:number}} MerchantStack */
/** @typedef {{offerRef:string,first:MerchantStack,second:MerchantStack|null,output:MerchantStack,remaining:number}} MerchantOffer */
/** @param {MerchantOffer} offer */
export function merchantOfferText(offer){
  /** @param {MerchantStack} stack */
  const show=stack=>stack.item+' × '+stack.count;
  return '投入 '+show(offer.first)+(offer.second?' 和 '+show(offer.second):'')+'　换取 '+show(offer.output)+
    '　剩余 '+offer.remaining+' 次'+(offer.remaining===0?'（不可用）':'');
}

/** @param {any} data */
function productionText(data){
  if(data.scope==='window_options'&&data.workstation==='merchant'){
    const lines=['商人普通报价　访问时的记录','商人引用　'+data.entityRef];
    if(!data.offers.length)lines.push('本次没有普通报价。');
    for(const [index,offer] of data.offers.entries()){
      lines.push('第 '+(index+1)+' 项　'+merchantOfferText(offer),'报价引用　'+offer.offerRef);
    }
    return lines.join('\n');
  }
  if(data.scope==='window_options'&&data.workstation==='crafter'){
    /** @param {any} item */
    const stack=item=>item?item.item+' × '+item.count+(item.hasComponentChanges?'（组件已更改）':''):'空';
    return ['自动合成器　访问时的设置',data.powered?'已供电':'未供电',
      ...data.grid.map((/** @type {any} */ item,/** @type {number} */ slot)=>
        '槽 '+slot+'　'+(data.disabledSlots.includes(slot)?'停用':stack(item))),
      '预览　'+stack(data.preview)].join('\n');
  }
  if(data.scope==='window_options'&&data.workstation==='beacon'){
    const labels=/** @type {Record<string,string>} */({speed:'速度',haste:'急迫',jump_boost:'跳跃提升',
      resistance:'抗性提升',strength:'力量',regeneration:'生命恢复'});
    const effect=(/** @type {string|null} */ value)=>value?labels[value.replace(/^minecraft:/,'')]??value:'未选择';
    return ['信标　访问时的设置','金字塔层数　'+data.levels,'主要效果　'+effect(data.primary),
      '次要效果　'+effect(data.secondary)].join('\n');
  }
  if(data.scope==='builtin_workstation'){
    const heat=data.heat==='fuel'?'需要燃料':data.heat==='lit'?'需要点燃':'无需加热';
    return [furnaceLabel(data.workstation)+' · '+data.gameVersion+' 固定规则',
      '投入　'+data.inputs.map((/** @type {string} */ role)=>productionInputs[role]).join('、'),
      '原料位　'+data.capacity+' 个',heat,'实际窗口选项尚未读取。'].join('\n');
  }
  const lines=['服务器配方　'+data.recipeId,needsStatus[data.status]];
  if(data.workstation)lines.push('工作站　'+furnaceLabel(data.workstation));
  if(data.craftBatches!==null)lines.push('批次数　'+data.craftBatches);
  if(data.output)lines.push('预计产物　'+data.output.item+' × '+data.output.count+
    (data.output.hasComponentChanges?'（组件有变化）':''));
  for(const row of data.materials??[]){
    const choice=row.ingredient;
    const suffix=choice.total>choice.items.length?'（共 '+choice.total+' 种）':'';
    lines.push((productionInputs[choice.role]??'原料')+'　'+choice.items.join(' 或 ')+suffix+'，共需 '+row.count+' 件');
  }
  if(data.materials===null)lines.push('所需原料尚未确定。');
  return lines.join('\n');
}
/** @param {any} data */
function recipeListText(data){
  const kinds=/** @type {Record<string,string>} */({shaped:'有形合成',shapeless:'无形合成',cooking:'烧炼',stonecutting:'切石',
    smithingTransform:'锻造升级',smithingTrim:'锻造纹饰',special:'特殊配方'});
  const roles=/** @type {Record<string,string>} */({template:'模板',base:'基底',addition:'添加物'});
  const lines=['服务器同步配方　'+data.gameVersion,'已匹配　'+data.matched+' 条'];
  if(data.unknownMatches)lines.push('无法判断是否符合条件　'+data.unknownMatches+' 条');
  if(data.unresolvedCount)lines.push('尚未解析　'+data.unresolvedCount+' 条');
  for(const recipe of data.recipes){
    lines.push('',recipe.recipeId+' · '+furnaceLabel(recipe.workstation)+' · '+kinds[recipe.kind]);
    if(recipe.grid)lines.push('最小网格　'+(recipe.grid==='unsupported'?'当前不支持':recipe.grid));
    if(recipe.width!==undefined)lines.push('图案　'+recipe.width+' × '+recipe.height);
    if(recipe.ingredients===null)lines.push(recipe.kind==='special'?'原料由特殊规则决定':'原料格数超过工作台容量，未列出原料');
    else for(const [index,entry] of recipe.ingredients.entries()){
      const name=recipe.kind==='stonecutting'?'切石原料（下标 0）':roles[entry.role]??'原料格 '+(index+1);
      const rest=entry.total>entry.items.length?'（共 '+entry.total+' 种）':'';
      lines.push(name+'　'+(entry.total?entry.items.join(' 或 ')+rest:'留空'));
    }
    if(recipe.result)lines.push('产物　'+recipe.result.item+' × '+recipe.result.count+(recipe.result.hasComponentChanges?'（组件有变化）':''));
    else lines.push('需根据实际输入确定产物');
    if(recipe.cookingTime!==undefined)lines.push('加工时间　'+recipe.cookingTime+' 游戏刻，经验　'+(recipe.experience??'未知'));
    if(recipe.recipeRef)lines.push('配方引用　'+recipe.recipeRef);
  }
  if(data.truncated)lines.push('还有后续配方');
  lines.push('当前窗口的可选项需另行查看。');
  return lines.join('\n');
}

const classificationReasons=/** @type {Record<string,string>} */({
  inventoryUnavailable:'库存尚未同步，请稍后重新查看。',inventoryBusy:'库存点击尚未确认，请先查看原操作，再重新分类。',
  externalWindowActive:'已打开外部窗口，请提供当前窗口引用或先关闭窗口。',
  windowChanged:'窗口已关闭或更换，请重新查看当前窗口。',unsupportedWindow:'请选择存储容器或先关闭当前窗口。',
  windowTooLarge:'窗口过大，请分页查看窗口槽位。',itemStackUnavailable:'部分物品尚未解析。',classificationLimit:'部分槽位的组件未能完成比较。'
});
/** @param {import('../src/contracts/inventory-classification.js').ClassificationData} data */
function classificationText(data){
  if(data.status==='unavailable')return classificationReasons[data.reason];
  const lines=[data.windowRef?'容器　'+data.windowRef:'背包、快捷栏和副手'];
  if(data.status==='partial')lines.push(classificationReasons[data.reason],'未确认槽位　'+data.unknownSlots.join('、'));
  if(!data.groups.length)lines.push(data.status==='partial'?'已确认的槽位中没有匹配物品。':'没有匹配物品。');
  for(const group of data.groups){
    const tags=[group.food&&'有食物组件',group.stackable&&'可堆叠',group.durable&&'有耐久度',group.container&&'容器'].filter(Boolean);
    lines.push(group.item+' × '+group.count+'　每栈上限 '+group.maxStackSize+(tags.length?'　'+tags.join('、'):''),
      group.stacks.map(stack=>'槽 '+stack.slot+' × '+stack.count).join('，')+
      (group.likeSlot===null?'　无可用排列样本':'　排列样本槽 '+group.likeSlot));
  }
  lines.push('已确认空槽　'+(data.emptySlots.join('、')||'无'));
  return lines.join('\n');
}

/** @param {string} mode */
function routeLabel(mode){
  return mode==='horse'?'骑普通马、驴、骡、骷髅马或僵尸马':mode==='camel'?'骑骆驼同向直行（最多 3 格）':mode==='boat'?'驾驶普通木船或运输船':mode==='rail'?'乘矿车到站':mode==='water'?'到达水中':mode==='water_only'?'全程保持水路':mode==='wade'?'允许涉水，终点在干地':'地面步行';
}
const walkingReasons=/** @type {Record<string,string>} */({
  not_synced:'角色或周围环境尚未同步。',expired:'预览期间环境已变化，请重新查看。',out_of_bounds:'目标超出了当前世界范围。',
  not_loaded:'所需区块尚未加载。',unsupported:'当前地形或姿态不支持步行。',unsafe_ground:'沿途缺少安全落脚点。',
  obstructed:'没有足够的通行空间。',budget_exhausted:'本次搜索未找到完整路线，请尝试较近的目标。'
});
const waterReasons=/** @type {Record<string,string>} */({
  ...walkingReasons,unsupported:'请检查水道、角色姿态和当前状态效果。',
  unsafe_ground:'请检查水深、流向、浅台位置和剩余空气。',obstructed:'水道受阻，请核对沿途净空。'
});
const railReasons=/** @type {Record<string,string>} */({
  ...walkingReasons,unsupported:'请先乘坐普通矿车，选择平直的断电动力轨作为终点。',
  not_synced:'原矿车或轨道尚未同步。',unsafe_ground:'请检查轨道连接、供电和制动站。',
  obstructed:'请检查占轨车辆和沿途净空。'
});
const horseReasons=/** @type {Record<string,string>} */({
  ...walkingReasons,unsupported:'请先独自骑上已驯服且装鞍的成年马科坐骑，或已装鞍且站稳的成年骆驼。',
  not_synced:'尚未确认原坐骑、坐高或移速，请稍后再试。',
  obstructed:'请检查同层整块地面、转弯空间和头顶净空。跨层时正对台沿，每级高一格，中间台面至少两格深。交替升降时可在平台停稳后转一至两次直角，每段直道至少跨过一级。经过一格高台或浅沟也要留出两格停步。绕行也计入 12 格路程。'
});
const boatReasons=/** @type {Record<string,string>} */({
  ...walkingReasons,unsupported:'请独自坐在普通木船首位或运输船上，选择 12 格内的静水目标。',
  unsafe_ground:'请检查航道是否为同层开阔静水，目标高度须为水源格的整数高度。',
  obstructed:'请检查船头方向、两侧绕行空间、静水航道和乘客上方净空。'
});

/** @param {any} value */
function restText(value){
  /** @param {boolean|number|null} fact */
  const confirmed=fact=>fact==null?'尚未确认':gameValue(fact);
  const anchor=value.chargesBefore!=null||value.goal==='charge';
  const lines=['操作目标　'+restGoals[value.goal],'目标位置　'+gameValue(value.position)];
  if(value.block)lines.push((anchor?'重生锚':'床')+'　'+value.block);
  if(value.approach)lines.push('接近目标',gameValue(value.approach));
  if(value.face)lines.push('命中面　'+blockFaceLabel(value.face));
  if(value.hitPoint)lines.push('命中位置　'+gameValue(value.hitPoint));
  lines.push('使用的手　'+(value.hand?equipmentSlotLabel(value.hand):'尚未确认'),'已发送交互　'+confirmed(value.sentToServer));
  if(!anchor&&(value.goal!=='set'||value.block||value.slept!=null)){
    lines.push('已入睡　'+confirmed(value.slept),'已到白天　'+confirmed(value.daylight),'已离床　'+confirmed(value.awake));
  }
  if(value.goal!=='charge')lines.push('已设置个人重生点　'+confirmed(value.spawnSet));
  if(anchor)lines.push('操作前充能次数　'+confirmed(value.chargesBefore),'操作后充能次数　'+confirmed(value.chargesAfter));
  if(value.goal==='charge')lines.push('已扣萤石数量　'+confirmed(value.consumedCount));
  if(value.reason)lines.push('原因　'+(restReasons[value.reason]??restReasons.unconfirmed));
  return lines.join('\n');
}
/** @param {any} value */
function pickupText(value){
  const unit=pickupUnits[value.unit],items=value.unit==='items'||value.unit==='stacks';
  if(value.unit==='fish'){
    const lines=['目标件数　'+value.requestedCount,'已发送鱼竿操作　'+gameValue(value.sentToServer)];
    if(value.item)lines.push('战利品 ID　'+value.item);
    lines.push('计入目标的件数　'+value.confirmedCount,'本次鱼获入包总件数　'+(value.storedCount??'尚未确认'),
      '还差件数　'+value.remainingCount,'超出目标件数　'+value.extraCount);
    if(value.message)lines.push(value.message);
    return lines.join('\n');
  }
  if(value.unit==='food'||value.unit==='reserve'||value.unit==='hunger'){
    const lines=['食物　'+value.item,'目标'+unit+'　'+value.requestedCount,'已向服务器发送动作　'+gameValue(value.sentToServer),
      '本次制作件数　'+(value.craftedCount??'尚未确认'),'本次入包件数　'+(value.storedCount??'尚未确认'),
      '最终库存件数　'+(value.finalCount??'尚未确认')];
    if(value.unit==='hunger')lines.push('确认吃完份数　'+value.confirmedCount,'实际消耗件数　'+(value.consumedCount??'尚未确认'),
      '获取前饥饿值　'+(value.foodBefore??'尚未确认'),'结束时饥饿值　'+(value.foodAfter??'尚未确认'));
    lines.push('目标缺口　'+(value.remainingCount??'尚未确认'),'超出目标　'+(value.extraCount??'尚未确认'));
    if(value.message)lines.push(value.message);
    return lines.join('\n');
  }
  if(value.unit==='gain'||value.unit==='stock'){
    const lines=[...(value.item?['物品　'+value.item]:[]),'目标'+unit+'　'+value.requestedCount,'已向服务器发送动作　'+gameValue(value.sentToServer),
      '已确认移除方块　'+value.confirmedCount,'本次入包件数　'+(value.storedCount??'尚未确认'),
      '最终库存件数　'+(value.finalCount??'尚未确认'),'还差件数　'+(value.remainingCount??'尚未确认'),
      '额外入包件数　'+(value.extraCount??'尚未确认')];
    if(value.message)lines.push(value.message);
    return lines.join('\n');
  }
  const lines=['目标'+unit+'　'+value.requestedCount,'已发送移动（走近目标）　'+gameValue(value.sentToServer),
    (items?'已确认拾取堆数':'已确认吸收次数')+'　'+value.confirmedCount,
    (items?'已入包件数':'已新增经验点数')+'　'+(value.storedCount??'尚未确认'),
    '超出目标的'+unit+'　'+(value.extraCount??'尚未确认')];
  lines.push('还差的'+unit+'　'+(value.remainingCount??'尚未确认'));
  if(!items&&value.confirmedCount){
    lines.push('吸收前等级　'+(value.levelBefore??'尚未确认'),'吸收后等级　'+(value.levelAfter??'尚未确认'),
      '吸收前本级经验点　'+(value.xpBefore??'尚未确认'),'吸收后本级经验点　'+(value.xpAfter??'尚未确认'),
      '已修复耐久值　'+(value.repairedCount??'尚未确认'));
  }
  if(value.message)lines.push(value.message);
  return lines.join('\n');
}
/** @param {any} value @param {string} [key] @returns {string} */
function gameValue(value, key = '') {
  if (value === null || value === undefined) return '未知';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value !== 'object') {
    if (typeof value !== 'string') return String(['selectedHotbarSlot', 'requestedHotbarSlot', 'serverCorrectionSlot'].includes(key) ? value + 1 : value);
    return key === 'componentTypes' ? fields[value.replace(/^minecraft:/, '')] ?? gameName(value) : labels[value] ?? gameName(value);
  }
  if (Array.isArray(value)) return value.length ? value.map(item => gameValue(item, key)).join('；') : '无';
  if(value.rules&&Array.isArray(value.rules.blocks)&&Array.isArray(value.rules.mobs)){
    const rows=['关注方块　'+(value.rules.blocks.join('、')||'无'),'关注生物　'+(value.rules.mobs.join('、')||'无')];
    if(typeof value.changed==='boolean')rows.unshift(value.changed?'已更新关注规则。':'关注规则未变化。');
    if(Array.isArray(value.recent)){
      rows.push(value.recent.length?'最近观察到的目标':'暂时没有匹配的通知。',...value.recent.map(noticeText));
      if(value.truncated)rows.push('更早的记录未完整保留。');
    }
    return rows.join('\n');
  }
  if(value.observation&&Object.hasOwn(value,'workstation')){
    const lines=[gameValue(value.observation)];
    if(!value.observation.reason)lines.push(value.workstation?'设施　'+furnaceLabel(value.workstation):'该位置没有识别到工作站。');
    if(value.lit!==null)lines.push('火焰　'+(value.lit?'已点燃':'未点燃'));
    if(value.bottleCount!==null)lines.push('已占用瓶位　'+value.bottleCount+' / 3');
    if(value.triggered!==null)lines.push('已触发　'+gameValue(value.triggered),'正在合成　'+gameValue(value.crafting));
    return lines.join('\n');
  }
  if(value.screen&&Array.isArray(value.lines)){
    const label=/** @type {Record<string,string>} */({players:'玩家列表',scoreboard:'记分板侧栏',messages:'近期消息',window:'窗口标题'});
    const status=/** @type {Record<string,string>} */({unavailable:'当前界面文字暂不可读。',
      not_displayed:'当前没有显示计分侧栏。',window_changed:'窗口已变更，请重新确认窗口引用。'});
    const rows=[label[value.screen]];
    if(value.status!=='observed')rows.push(status[value.status]??'当前无法读取。');
    else{
      if(!value.lines.length)rows.push(value.truncated?'可用记录中没有匹配的文字。':'当前范围内没有可显示文字。');
      for(const row of value.lines){
        const source=/** @type {Record<string,string>} */({heading:'标题',entry:'条目',footer:'页脚',caption:'窗口名称'});
        const info=source[row.source]??messageSource(row.source);
        const content=row.status==='filtered'?'已过滤':row.text??'正文暂不可读';
        const body=value.screen==='messages'&&row.detail?row.detail+'　'+content:content;
        rows.push(info+' · '+(row.ageMs===null?'接收时间未知':row.ageMs+' 毫秒前')+'\n'+body+
          (value.screen!=='messages'&&row.detail?'　'+row.detail:'')+(row.truncated?'…':''));
      }
      if(value.hasNext)rows.push('还有后续条目。');
      else if(value.truncated)rows.push('显示范围或文字已截断。');
    }
    return rows.join('\n');
  }
  if(Object.hasOwn(value,'placedCount')&&Object.hasOwn(value,'darkCount')){
    const lines=['范围内脚格　'+value.requestedCount,'实测表面　'+value.checkedCount,'光照达标　'+value.confirmedCount,
      '实测最低方块光　'+(value.blockLight??'尚未确认'),'剩余暗点　'+value.darkCount,'未核实位置　'+value.unknownCount,
      '本次已放置火把　'+value.placedCount,'制作火把　'+(value.craftedCount??'尚未确认'),
      '消耗火把　'+(value.consumedCount??'尚未确认'),'已发出放置请求　'+(value.sentToServer===null?'尚未确认':gameValue(value.sentToServer))];
    if(value.position)lines.push('待核对位置　'+gameValue(value.position));
    return [...lines,value.message].filter(Boolean).join('\n');
  }
  if(Object.hasOwn(value,'placedCount')){
    const lines=['结构目标格数　'+value.requestedCount,'已符合目标　'+value.confirmedCount,'本次确认放置　'+value.placedCount,
      '剩余待核对格数　'+value.remainingCount,'确认消耗件数　'+(value.consumedCount??'尚未确认'),
      '已发出放置请求　'+(value.sentToServer===null?'尚未确认':gameValue(value.sentToServer))];
    if(value.position)lines.push('待核对位置　'+gameValue(value.position),'目标材料　'+value.item);
    return [...lines,value.message].filter(Boolean).join('\n');
  }
  if(Object.hasOwn(value,'spawnSet')&&Object.hasOwn(value,'slept'))return restText(value);
  if(Object.hasOwn(value,'confirmedCount')&&Object.hasOwn(value,'extraCount')&&Object.hasOwn(pickupUnits,value.unit))return pickupText(value);
  if(Object.hasOwn(value,'mounted')){
    const lines=[];
    if(value.approach)lines.push('接近载具',gameValue(value.approach));
    if(value.entityRef)lines.push('实体引用　'+value.entityRef);
    lines.push('已发送乘坐动作　'+(value.sentToServer===null?'尚未确认':gameValue(value.sentToServer)),
      '已乘坐目标载具　'+(value.mounted===null?'尚未确认':gameValue(value.mounted)));
    if(value.message)lines.push(value.message);
    return lines.join('\n');
  }
  if(Object.hasOwn(value,'wasRiding')){
    return ['原先在乘坐中　'+(value.wasRiding===null?'尚未确认':gameValue(value.wasRiding)),
      '已发送下车动作　'+(value.sentToServer===null?'尚未确认':gameValue(value.sentToServer)),
      '已离开载具或坐骑　'+(value.dismounted===null?'尚未确认':gameValue(value.dismounted)),value.message].filter(Boolean).join('\n');
  }
  if(Object.hasOwn(value,'wasSleeping')){
    return ['原先在睡眠中　'+(value.wasSleeping===null?'尚未确认':gameValue(value.wasSleeping)),
      '已发送起床动作　'+(value.sentToServer===null?'尚未确认':gameValue(value.sentToServer)),
      '当前已醒　'+(value.awake===null?'尚未确认':gameValue(value.awake)),value.message].filter(Boolean).join('\n');
  }
  if(value.channel==='public'&&Object.hasOwn(value,'echo')){
    const echo=value.echo==='observed'?'已收到本人原文':value.echo==='unconfirmed'?'尚未确认':
      value.echo==='not_sent'?'未发送':'未请求确认';
    return ['频道　公共聊天','已发送　'+(value.sentToServer===null?'尚未确认':gameValue(value.sentToServer)),
      '回显　'+echo,value.message].filter(Boolean).join('\n');
  }
  if(Array.isArray(value.messages)&&typeof value.truncated==='boolean'){
    const lines=value.messages.map(/** @param {any} row */row=>{
      const body=row.status==='filtered'?'已过滤':row.text??'正文暂不可读';
      return [messageSource(row.source),row.ageMs+' 毫秒前',row.sender].filter(Boolean).join(' · ')+'\n'+body+(row.truncated?'…':'');
    });
    if(!lines.length)lines.push(value.truncated?'保留的记录中没有匹配的消息。':'所选时段内没有匹配的消息。');
    if(value.truncated)lines.push('消息记录未完整显示。');
    return lines.join('\n');
  }
  if(Object.hasOwn(value,'lines')&&Object.hasOwn(value,'side')&&value.position){
    const {x,y,z}=value.position;
    const label='告示牌　('+x+', '+y+', '+z+')';
    if(value.status!=='observed'){
      const message=value.status==='not_sign'?'这格没有告示牌。':value.status==='unavailable'?'牌面文字尚未完整同步或无法读取。':
        value.status==='not_visible'?'看不到所选牌面，请移到正对牌面的位置再试。':observationReasons[value.status];
      return label+'\n'+(message??'当前无法读取牌面。');
    }
    const rows=value.lines.map(/** @param {string} line @param {number} i */(line,i)=>(i+1)+'　'+(line||'（空行）'));
    return [label+' · '+(value.side==='front'?'正面':'背面'),...rows,...(value.truncated?['部分文字未完整显示。']:[])].join('\n');
  }
  if(Object.hasOwn(value,'pageCount')&&Object.hasOwn(value,'book')){
    const status=/** @type {Record<string,string>} */({
      empty:'这本书还没有书页。',empty_slot:'该槽位为空。',not_book:'该槽位没有书与笔或成书。',
      out_of_range:'槽号或页码超出范围。',window_changed:'请重新确认窗口引用和槽位。',unavailable:'书页内容暂不可读。'
    });
    return [(value.operationRef?'已访问的箱内':value.windowRef?'窗口':'背包')+'槽 '+value.slot,value.title?'书名　'+value.title:null,
      value.author?'作者　'+value.author:null,value.pageCount?'第 '+value.page+' 页，共 '+value.pageCount+' 页':null,
      value.status==='observed'?(value.text||'空白页'):status[value.status],value.truncated?'文字未完整显示。':null].filter(Boolean).join('\n');
  }
  if(Object.hasOwn(value,'conditionStatus')&&Object.hasOwn(value,'waitedMs')){
    const lines=[conditionLabel(value.condition)+'　'+conditionLabel(value.conditionStatus),'已等待　'+value.waitedMs+' 毫秒'];
    if(value.observed!==null)lines.push('确认读数　'+(typeof value.observed==='string'?value.observed:gameValue(value.observed)));
    return lines.join('\n');
  }
  if(key==='experience'&&Object.hasOwn(value,'totalReported')){
    return ['等级 '+value.level,'升级进度 '+Number((value.progress*100).toFixed(2))+'%',
      '服务器报告的总经验 '+value.totalReported].join('　');
  }
  if(key==='activeEffects'&&Object.hasOwn(value,'effect')){
    const duration=value.durationTicks===-1?'无限':value.durationTicks>0?'剩余 '+value.durationTicks+' 刻':'等待服务器更新';
    return value.effect+'　等级 '+(value.amplifier+1)+'　'+duration;
  }
  if(value.scope==='builtin_workstation'||value.scope==='window_options'||value.scope==='server_recipes'&&Object.hasOwn(value,'materials'))return productionText(value);
  if(value.scope==='server_recipes')return recipeListText(value);
  if(Object.hasOwn(value,'groups')&&Object.hasOwn(value,'unknownSlots'))return classificationText(value);
  if(Object.hasOwn(value,'route')&&value.target){
    const boat=value.mode==='boat';
    const lines=[(boat?'目标船底中心（水源格高度）　':value.mode==='horse'?'目标马蹄位置　':value.mode==='camel'?'目标骆驼蹄位　':value.mode==='rail'?'制动轨位置　':'目标脚位　')+gameValue(value.target),'水平到达半径　'+value.distance+' 格',routeLabel(value.mode)+'，不改动地形，无需材料。'];
    const reasons=boat?boatReasons:value.mode==='horse'||value.mode==='camel'?horseReasons:value.mode==='rail'?railReasons:
      value.mode==='walk'?walkingReasons:waterReasons;
    if(value.route===null)lines.push(reasons[value.reason]??'路线尚未确认。');
    else if(!value.route.length)lines.push('已在目标范围内。');
    else lines.push('预计经过 '+value.route.length+' 个路点',value.route.map((/** @type {any} */ point)=>gameValue(point)).join(' → '));
    return lines.join('\n');
  }
  if(Object.hasOwn(value,'arrived')&&Object.hasOwn(value,'sentToServer')){
    const ridden=typeof value.message==='string'?/^骑(马|驴|骡|骷髅马|僵尸马)行程 · /.exec(value.message):null;
    if(ridden)return ['已到达　'+gameValue(value.arrived),ridden[1]+'蹄位置　'+gameValue(value.position),
      '已发送骑行操作　'+gameValue(value.sentToServer),value.message].filter(Boolean).join('\n');
    if(typeof value.message==='string'&&value.message.startsWith('木船航行 · '))return ['已到达　'+gameValue(value.arrived),'船底位置　'+gameValue(value.position),
      '已发送驾驶操作　'+gameValue(value.sentToServer),value.message].filter(Boolean).join('\n');
    if(typeof value.message==='string'&&value.message.startsWith('矿车行程 · '))return ['已到站　'+gameValue(value.arrived),'矿车位置　'+gameValue(value.position),
      '已发送发车按钮操作　'+gameValue(value.sentToServer),value.message].filter(Boolean).join('\n');
    return ['已到达　'+gameValue(value.arrived),'最后脚位　'+gameValue(value.position),
      '已发送移动　'+gameValue(value.sentToServer),value.message].filter(Boolean).join('\n');
  }
  if(Array.isArray(value.threats)&&Object.hasOwn(value,'groundError')){
    const levels=/** @type {Record<string,string>} */({critical:'危急',high:'高',medium:'中',low:'低'});
    const lines=['当前危险程度　'+(levels[value.level]??'未知'),
      '生命　'+(value.health??'未知')+'　饥饿　'+(value.food??'未知'),
      '脚位　'+gameValue(value.center)+'　着地　'+gameValue(value.onGround),
      '脚部方块　'+(value.feetBlock??'未知'),'支撑方块　'+(value.supportBlock??'未知')];
    if(value.groundError)lines.push(observationReasons[value.groundError]);
    if(!value.complete)lines.push('附近生物尚未全部确认。');
    lines.push(value.radius+' 格内可见的潜在威胁　'+value.threats.length);
    for(const threat of value.threats){
      const p=threat.position,c=value.center;
      const distance=c?Math.hypot(c.x-p.x,c.y-p.y,c.z-p.z).toFixed(1)+' 格　':'';
      lines.push(distance+entityText(threat));
    }
    return lines.join('\n');
  }
  if(Array.isArray(value.columns)&&Number.isInteger(value.estimatedTorches)){
    const lines=['照明预览　中心 '+gameValue(value.center)+'，水平半径 '+value.radius+' 格',
      '维度　'+(value.dimension??'未知')];
    for(const column of value.columns){
      const name='('+column.x+', '+column.z+')';
      if(!column.surfaces.length)lines.push(name+(column.complete?'　无可站立表面':'　表面未确认'));
      for(const row of column.surfaces){
        const light=row.blockLight===null?'方块光未知':row.blockLight===0?'方块光 0（暗点）':'方块光 '+row.blockLight;
        const advice=row.selected?'建议放置火把':row.canPlace===false?'有实体占位':
          row.canPlace===null?'放置条件未确认':row.blockLight===0?'已有邻近候选':'';
        lines.push([name,'脚位 Y '+row.y,light,advice].filter(Boolean).join('　'));
      }
      if(!column.complete&&column.surfaces.length)lines.push(name+'　另有部分高度未确认');
    }
    if(value.reason)lines.push(observationReasons[value.reason]);
    if(value.dimension)lines.push('已选位置累计估算　'+value.estimatedTorches+' 支火把');
    if(value.nextCursor)lines.push('还有未查看的列。');
    else if(!value.complete)lines.push('仍有未知区域，估算只包含已确认的候选。');
    return lines.filter(Boolean).join('\n');
  }
  if(Array.isArray(value.columns)&&Array.isArray(value.candidates)){
    const lines=['中心　'+gameValue(value.center)+'　半径 '+value.radius+' 格','维度　'+(value.dimension??'未知')];
    for(const row of value.columns){
      const metrics=['('+row.x+', '+row.z+')','地面 Y '+(row.groundY??'未知'),'脚格方块光 '+(row.blockLight??'未知')];
      if(Object.hasOwn(row,'waterY'))metrics.push('可见水格 '+(row.waterY??(row.complete?'无':'未知')));
      if(Array.isArray(row.foundation)){
        metrics.push('顶板 Y '+(row.roofY??'未确认'));
        if(value.center&&Math.max(Math.abs(row.x-value.center.x),Math.abs(row.z-value.center.z))===value.radius)
          metrics.push('边界开口 '+gameValue(row.boundaryGap));
        metrics.push('地基自上而下 '+row.foundation.map((/** @type {boolean|null} */ v)=>v===null?'未知':v?'实心':'空缺').join('、'));
      }
      if(!row.complete)metrics.push('部分未确认');
      lines.push(metrics.join('　'));
    }
    for(const site of value.candidates)lines.push('5×5 平台候选脚位　'+gameValue(site));
    if(value.reason)lines.push(observationReasons[value.reason]);
    if(value.nextCursor)lines.push('还有未查看的列。');
    else if(!value.complete)lines.push('区域内仍有未确认的格子。');
    return lines.filter(Boolean).join('\n');
  }
  if(!value.resolution&&Array.isArray(value.candidates)&&Object.hasOwn(value,'nextCursor')){
    const lines=['单格放置候选　中心 '+gameValue(value.center),'维度　'+(value.dimension??'未知')];
    for(const row of value.candidates){
      lines.push('目标格 '+gameValue(row.position)+'　距离 '+row.distance.toFixed(2)+' 格　评分 '+row.score.toFixed(3));
      lines.push('参考方块 '+row.reference.block+'　'+gameValue(row.reference.position)+'　'+blockFaceLabel(row.reference.face));
    }
    if(!value.candidates.length)lines.push(value.complete?'本次范围内没有符合条件的位置。':'本页没有新的候选。');
    if(value.reason)lines.push(observationReasons[value.reason]);
    if(value.nextCursor)lines.push('还有未查看的位置。');
    else if(!value.complete&&!value.reason)lines.push('已达到候选数量上限。');
    return lines.filter(Boolean).join('\n');
  }
  if(value.resolution&&Array.isArray(value.candidates)){
    const title=value.resolution==='ambiguous'?'有多个匹配目标，请选择具体坐标或实体引用。':
      value.resolution==='resolved'?'已选定可见目标。':value.resolution==='not_found'?'范围内没有匹配目标。':'尚未确认目标。';
    const lines=[title,value.dimension&&'维度　'+value.dimension,
      value.center&&'中心　'+gameValue(value.center)+'，半径 '+value.radius+' 格'];
    for(const row of value.candidates)lines.push(row.entityRef?entityText(row):
      gameValue(row.position)+'　'+row.block+(row.face?'　'+blockFaceLabel(row.face):''));
    if(value.reason)lines.push(observationReasons[value.reason]??entityReasons[value.reason]);
    return lines.filter(Boolean).join('\n');
  }
  if(Object.hasOwn(value,'entity')&&Object.hasOwn(value,'dimension')&&Object.hasOwn(value,'status')){
    return [value.dimension&&'维度　'+value.dimension,value.entity?entityText(value.entity):entityReasons[value.status]].filter(Boolean).join('\n');
  }
  if(value.coverage?.strategy==='direct_line_of_sight'&&Array.isArray(value.entities)){
    const scope=shapeLabel(value.shape)+'　眼位 '+gameValue(value.center)+'，水平半径 '+value.radius+' 格，上下半径 '+value.verticalRadius+' 格';
    const lines=[scope,'维度　'+(value.dimension??'未知'),...value.entities.map(entityText)];
    if(!value.entities.length)lines.push(value.status==='not_found'?'范围内没有匹配的可见实体。':'本页没有新的匹配实体。');
    if(!value.coverage.complete)lines.push('范围内的实体尚未全部确认。');
    for(const reason of value.coverage.reasons)if(entityReasons[reason])lines.push(entityReasons[reason]);
    return lines.join('\n');
  }
  if(value.coverage?.strategy==='direct_line_of_sight'&&Array.isArray(value.blocks)){
    const scope=shapeLabel(value.shape)+'　中心 '+gameValue(value.center)+'，水平半径 '+value.radius+' 格，上下半径 '+value.verticalRadius+' 格';
    const lines=[scope,'维度　'+(value.dimension??'未知')];
    for(const row of value.blocks)lines.push(gameValue(row.position)+'　'+row.block+(row.face?'　'+blockFaceLabel(row.face):''));
    if(!value.blocks.length)lines.push(value.status==='not_found'?'已检查整个范围，没有匹配的方块。':'本页没有新的匹配方块。');
    if(!value.coverage.complete)lines.push('范围内仍有未确认的格子。');
    for(const reason of value.coverage.reasons)if(observationReasons[reason])lines.push(observationReasons[reason]);
    return lines.join('\n');
  }
  if(value.coverage?.strategy==='direct_line_of_sight'&&Object.hasOwn(value,'withinReach')){
    const lines=['交互位置　'+gameValue(value.position),value.dimension&&'维度　'+value.dimension];
    if(value.withinReach!==null)lines.push('在触及范围内　'+gameValue(value.withinReach));
    if(value.face)lines.push('可命中的面　'+blockFaceLabel(value.face));
    if(value.needsTurn!==null)lines.push('需要转向　'+gameValue(value.needsTurn));
    if(value.reason)lines.push(observationReasons[value.reason]);
    return lines.filter(Boolean).join('\n');
  }
  if(value.coverage?.strategy==='direct_line_of_sight'){
    const {x,y,z}=value.position;
    const lines=['观察位置　'+[x,y,z].join(', '),value.dimension&&'维度　'+value.dimension,
      value.block?'方块状态　'+value.block:'方块状态未知',value.face&&'可见面　'+blockFaceLabel(value.face),
      value.reason&&observationReasons[value.reason]];
    if(value.powered!=null)lines.push('供能状态　'+gameValue(value.powered));
    if(value.open!=null)lines.push('开合　'+(value.open?'打开':'关闭'));
    if(value.lit!=null)lines.push('亮灭　'+(value.lit?'亮':'灭'));
    if(value.power!=null)lines.push('信号强度　'+value.power);
    if(value.locked!=null)lines.push('锁定　'+gameValue(value.locked));
    if(value.delay!=null)lines.push('延迟　'+mechanismState(value.delay));
    if(value.mode!=null)lines.push('模式　'+mechanismState(value.mode));
    return lines.filter(Boolean).join('\n');
  }
  if(Object.hasOwn(value,'confirmedInteractions')&&Object.hasOwn(value,'completedPulses')){
    const {x,y,z}=value.position;
    const lines=[mechanismLabel(value.operation)+'　'+[x,y,z].join(', ')];
    if(value.block)lines.push('机关　'+value.block);
    if(value.face)lines.push('命中面　'+blockFaceLabel(value.face));
    lines.push('操作前　'+mechanismState(value.before),'操作后　'+mechanismState(value.after),
      '已发送交互　'+gameValue(value.sentToServer),'已确认交互　'+value.confirmedInteractions+' 次');
    if(value.operation==='pulse')lines.push('完整脉冲　'+value.completedPulses+' 次','机关已复位　'+gameValue(value.restored));
    if(value.handStatus&&value.handStatus!=='unchanged')lines.push('主手装备　'+
      (value.handStatus==='restored'?'已恢复':value.handStatus==='changed'?'未恢复':'恢复情况未知，请核对装备。'));
    if(value.reason)lines.push(redstoneReasons[value.reason]??'请核对当前机关状态。');
    return lines.join('\n');
  }
  if (key === 'customName') return itemText(value) || '名称文本尚无法显示';
  if (Object.hasOwn(value,'sentToServer')&&(Object.hasOwn(value,'access')&&Object.hasOwn(value,'hitPoint')||Array.isArray(value.items)&&value.items[0]?.plannedCount!==undefined||
      Object.hasOwn(value,'requestedSlots')&&Object.hasOwn(value,'matchedSlots'))) {
    const slotAccess=Object.hasOwn(value,'requestedSlots')&&value.access!==undefined;
    const station=value.block==='minecraft:beacon'?'信标':value.block==='minecraft:crafter'?'自动合成器':null;
    const subject=slotAccess?'目标窗口':station??(value.block===null?'目标':'箱子');
    const access=/** @type {Record<string,string>} */({
      not_sent:'未发送打开请求',occluded:subject+'被遮挡',out_of_reach:'当前位置够不到'+subject,
      unconfirmed:subject+'访问未确认',open:'窗口仍打开',closed:'已打开并关闭'+subject,changed:'窗口已变化'
    });
    const lines=[value.access?(subject+'访问　'+(access[value.access]??'尚未确认')):null,
      value.approach?('接近'+subject+'\n'+gameValue(value.approach)):null,
    ];
    if(Object.hasOwn(value,'access')&&Object.hasOwn(value,'hitPoint')){
      lines.unshift(subject+'位置　'+gameValue(value.position));
      lines.push((subject==='箱子'?'已发送开箱请求　':'已发送打开请求　')+gameValue(value.sentToServer));
      if(station||subject==='目标'){
        if(station&&value.reason===null)lines.push('在游戏规则的工作站中选择本次操作查看设置。');
        return lines.filter(Boolean).join('\n');
      }
      if(!Array.isArray(value.contents))lines.push(value.reason===null&&value.confirmation==='targetBlockEventAndMenu'?
        '在游戏文本与文档中选择本次操作查看书页。':'箱内物品尚未确认');
      else{
        let empty=0;
        for(const [index,stack] of value.contents.entries()){
          if(stack===null){empty++;continue;}
          if(stack==='unresolved'){lines.push('槽 '+index+'　物品尚未解析');continue;}
          lines.push('槽 '+index+'　'+stack.item+' × '+stack.count+
            (index===stack.likeSlot?'':'　与槽 '+stack.likeSlot+' 组件相同'));
        }
        lines.push('空槽　'+empty+' / '+value.contents.length);
      }
      return lines.filter(Boolean).join('\n');
    }
    if(Array.isArray(value.items)){
      for(const row of value.items){
        lines.push((row.index+1)+'　'+row.item+'　目标 '+row.requestedCount,
          '计划转移 '+(row.plannedCount??'未知')+'　已转移 '+(row.movedCount??'尚未确认')+
          '　缺货 '+(row.missingCount??'未知')+'　未达标 '+(row.remainingCount??'未知'));
      }
      lines.push('已发送库存点击　'+(value.sentToServer===null?'尚未确认':gameValue(value.sentToServer)),value.message);
      return lines.filter(Boolean).join('\n');
    }
    /** @param {number[]|null} slots */
    const numbers = slots => slots === null ? '尚未确认' : slots.length ? slots.join('、') : '无';
    const remaining = value.matchedSlots === null ? '需核对的槽位' : '未达标槽位';
    return [...lines,
      '目标槽位数　' + value.requestedSlots, '已达标槽位数　' + (value.matchedSlots ?? '尚未确认'),
      remaining + '　' + numbers(value.remainingSlots), '已变化槽位　' + numbers(value.changedSlots),
      (slotAccess?'已发送槽位调整　':'已发送排列请求　') + (value.sentToServer === null ? '尚未确认' : gameValue(value.sentToServer)),
      value.message].filter(Boolean).join('\n');
  }
  if(Object.hasOwn(value,'fromSlot')&&Object.hasOwn(value,'confirmedCount')&&!Object.hasOwn(value,'statsConfirmed')){
    return ['书籍原槽　'+slotLabel(value.fromSlot),
      '已发送保存请求　'+(value.sentToServer===null?'尚未确认':gameValue(value.sentToServer)),
      '确认书籍　'+(value.item==='minecraft:written_book'?'成书':value.item==='minecraft:writable_book'?'书与笔':'尚未确认'),
      '确认页数　'+(value.item===null?'尚未确认':value.confirmedCount),value.message].filter(Boolean).join('\n');
  }
  if(Object.hasOwn(value,'statsConfirmed')){
    const lines=['丢弃物品　'+value.item,'来源　'+inventoryLocation(value.fromSlot),
      '请求件数　'+(value.requestedCount??'原槽全部，数量未核实'),
      '已发送丢弃操作　'+gameValue(value.sentToServer),'已确认件数　'+value.confirmedCount,
      '累计丢弃　'+(value.droppedCount??'尚未确认')];
    if(value.sentToServer!==false)lines.push('最后一件库存扣减　'+(value.inventoryConfirmed?'已确认':'尚未确认'),
      '最后一件本人丢弃统计　'+(value.statsConfirmed?'已确认':'尚未确认'));
    return lines.join('\n');
  }
  if (Object.hasOwn(value, 'confirmedCount') && Object.hasOwn(value, 'foodConfirmed')) {
    const lines = [];
    const possibleUse = value.consumedCount === null || value.consumedCount > 0 || value.inventoryConfirmed || value.foodConfirmed;
    const last=value.sentToServer||possibleUse?'最后一份':'指定';
    if (value.item) lines.push(last+'食物 ID　' + value.item);
    if (value.hand) lines.push(last+'手持位置　' + equipmentSlotLabel(value.hand));
    lines.push('已发送进食请求　' + (value.sentToServer ? '是' : possibleUse ? '尚未确认' : '否'),
      '累计已确认进食份数　' + gameValue(value.confirmedCount), '累计消耗份数　' + (value.consumedCount ?? '尚未确认'),
      '进食前饥饿值　' + gameValue(value.foodBefore), '进食后饥饿值　' + gameValue(value.foodAfter));
    if (value.bowlCount!==undefined) lines.push('已确认归还空碗　'+value.bowlCount+' 个');
    if (value.effectsConfirmed!==undefined) lines.push('最后一份附加效果　'+(value.effectsConfirmed?'已确认':'尚未确认'));
    if (value.sentToServer || possibleUse) {
      lines.push('最后一份库存扣减　' + (value.inventoryConfirmed ? '已确认' : '尚未确认'),
        value.foodBefore===20&&value.effectsConfirmed!==undefined?'进食前饥饿值已满，本次单独核对库存扣减和附加效果。':
          '最后一份饥饿值变化　' + (value.foodConfirmed ? '已确认' : '尚未确认'));
    }
    if (value.message) lines.push(value.message);
    return lines.join('\n');
  }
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
    if(value.approach)lines.push('接近工作站',gameValue(value.approach));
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
    if(value.approach)lines.push('接近工作站',gameValue(value.approach));
    if (value.recipeId) lines.push('配方 ID　' + value.recipeId);
    if (value.recipeRef) lines.push('配方引用　' + value.recipeRef);
    lines.push('请求批次　' + gameValue(value.requestedBatches), '已完成批次　' + gameValue(value.completedBatches),
      '已制作件数　' + gameValue(value.craftedCount), '已存入背包　' + gameValue(value.storedCount),
      '已确认消耗　' + craftQuantities(value.consumed), '已确认余料　' + craftQuantities(value.remainders),
      '工作站坐标　' + gameValue(value.workstation), '窗口已关闭　' + gameValue(value.windowClosed));
    if (value.windowRef) lines.push('当前窗口引用　' + value.windowRef);
    if (value.reason) lines.push('原因　' + (craftReasons[value.reason] ?? value.reason));
    return lines.join('\n');
  }
  if (Object.hasOwn(value, 'closed') && Object.hasOwn(value, 'restoredCount')) {
    const state = value.closed === null ? '关闭状态未确认' : value.closed ? '窗口已关闭' : '窗口仍打开';
    return [state, '已发关窗包　' + gameValue(value.sentToServer), '已确认收回物品总数　' + value.restoredCount, value.message].filter(Boolean).join('\n');
  }
  /** @param {boolean|number|null} fact */
  const factText=fact=>fact==null?'尚未确认':gameValue(fact);
  if(Object.hasOwn(value,'attackCount')&&Object.hasOwn(value,'hitCount')){
    const ranged=value.started!=null||value.released!=null||value.item!=null;
    const lines=[ranged?'远程武器':'近战'];
    if(value.entityRef)lines.push('实体引用　'+value.entityRef);
    if(value.approach)lines.push('接近目标',gameValue(value.approach));
    if(value.weapon)lines.push('主手　'+weaponLabel(value.weapon));
    if(ranged){
      if(value.item)lines.push((value.item==='minecraft:trident'?'投掷物　':'弹药　')+weaponLabel(value.item));
      lines.push('已发送武器操作　'+factText(value.sentToServer),'本次启动使用　'+factText(value.started),
        '蓄力达标　'+factText(value.charged));
      if(value.weapon==='minecraft:crossbow')lines.push('弩中有箭　'+factText(value.loaded));
      lines.push('已发送出手次数　'+value.attackCount,'已确认发射　'+factText(value.released),
        '已消耗件数　'+factText(value.consumedCount));
      if(value.attackCount||value.released==null)lines.push('命中位置　'+(value.hitPoint?gameValue(value.hitPoint):'尚未确认'));
    }else lines.push('已发出攻击　'+factText(value.sentToServer),'已发送次数　'+value.attackCount);
    if(!ranged||value.entityRef)lines.push('已确认命中次数　'+value.hitCount,
      '目标生命净损失　'+factText(value.damage),'目标已死亡　'+factText(value.dead),'本人击败目标　'+factText(value.defeated));
    lines.push('耐久损耗　'+factText(value.durabilityUsed),'手持装备　'+handStates[value.handStatus]);
    if(value.message)lines.push(value.message);
    return lines.join('\n');
  }
  if(Object.hasOwn(value,'entityRef')&&Object.hasOwn(value,'changed')&&Object.hasOwn(value,'durabilityUsed')&&
     Object.hasOwn(value,'confirmedCount')){
    const merchant=typeof value.message==='string'&&value.message.startsWith('商人报价');
    const trade=typeof value.message==='string'&&value.message.startsWith('商人交易');
    if(merchant||trade){
      const lines=[];
      if(value.entityRef)lines.push('商人引用　'+value.entityRef);
      if(value.approach)lines.push('接近商人',gameValue(value.approach));
      lines.push((trade?'已发送交易请求　':'已发送报价请求　')+factText(value.sentToServer));
      if(trade)lines.push('交易产物　'+(value.item??'尚未确认'),'已确认成交次数　'+factText(value.confirmedCount),
        '已投入总件数　'+factText(value.consumedCount));
      else lines.push('已确认普通报价数　'+factText(value.confirmedCount));
      lines.push(value.message);
      return lines.join('\n');
    }
    // 自动驯服尚未选定目标时也可能没有物品，不能由空值推断已经使用空手。
    const pose=value.item===null&&(value.reason===null||value.sentToServer!==false||
      value.reason==='notOwner'||value.reason==='emptyHandRequired');
    // 展示框也允许放入小麦。繁殖回执另有投喂记录。
    const breeding=value.item==='minecraft:wheat'&&typeof value.message==='string'&&value.message.startsWith('已确认投喂 ');
    const action=breeding?'breed':pose?'interact':!value.item?null:Object.values(tamingSupplies).includes(value.item)?'tame':
      value.item==='minecraft:shears'?'care':value.item==='minecraft:saddle'?'equipment':'display';
    const lines=[action?'实体操作　'+careActions[action]:'实体交互'];
    if(value.entityRef)lines.push('实体引用　'+value.entityRef);
    if(value.approach)lines.push('接近目标',gameValue(value.approach));
    if(pose&&value.reason===null&&value.sentToServer===false)lines.push('姿态已符合要求，无需发送交互。');
    if(pose&&value.sentToServer!==false)lines.push('交互方式　空手');
    if(value.item)lines.push('使用物品　'+(careItems[value.item]??'物品')+' '+value.item);
    if(value.hand)lines.push((value.sentToServer===false?'指定的手　':'使用的手　')+equipmentSlotLabel(value.hand));
    lines.push('已发送实体交互　'+factText(value.sentToServer));
    if(breeding){
      if(!value.message.startsWith('已确认投喂 '+value.confirmedCount+' 次。'))lines.push('已确认投喂次数　'+factText(value.confirmedCount));
      lines.push('已消耗小麦件数　'+factText(value.consumedCount),'已观察到亲本附近新生的同种幼体　'+factText(value.changed));
    }else{
      lines.push('目标状态已变化　'+factText(value.changed),'已确认次数　'+factText(value.confirmedCount),
        '实际消耗件数　'+factText(value.consumedCount),'耐久损耗　'+factText(value.durabilityUsed));
    }
    lines.push('手持装备　'+handStates[value.handStatus]);
    if(value.message)lines.push(value.message);
    return lines.join('\n');
  }
  if(Object.hasOwn(value,'started')&&Object.hasOwn(value,'released')&&Object.hasOwn(value,'handStatus')){
    if(value.item==='minecraft:fishing_rod'){
      return ['使用的手　'+(value.hand?equipmentSlotLabel(value.hand):'尚未确认'),
        '已发送鱼竿操作　'+factText(value.sentToServer),'已确认抛竿　'+factText(value.started),
        '已确认收竿　'+factText(value.released),'已等待　'+value.waitedMs+' 毫秒',
        '手持装备　'+handStates[value.handStatus],value.message].filter(Boolean).join('\n');
    }
    return ['使用物品　'+(value.item??'尚未确认'),'使用的手　'+(value.hand?equipmentSlotLabel(value.hand):'尚未确认'),
      '已发送使用请求　'+factText(value.sentToServer),'服务器确认开始使用　'+factText(value.started),
      '服务器确认停止使用　'+factText(value.released),'已等待　'+value.waitedMs+' 毫秒',
      '手持装备　'+handStates[value.handStatus],value.message].filter(Boolean).join('\n');
  }
  if(Object.hasOwn(value,'durabilityUsed')&&Object.hasOwn(value,'mature')){
    const lines=['处理方式　'+treatmentLabels[value.operation],'目标位置　'+gameValue(value.position)];
    if(value.approach)lines.push('接近目标',gameValue(value.approach));
    if(value.face)lines.push('命中面　'+blockFaceLabel(value.face));
    if(value.hitPoint)lines.push('命中位置　'+gameValue(value.hitPoint));
    lines.push('使用物品　'+(value.item??'尚未确认'),'使用的手　'+(value.hand?equipmentSlotLabel(value.hand):'尚未确认'),
      '已发送交互　'+factText(value.sentToServer),'操作前方块　'+(value.beforeBlock??'尚未确认'),
      '操作后方块　'+(value.afterBlock??'尚未确认'),'方块已变化　'+factText(value.changed),
      '实际消耗件数　'+factText(value.consumedCount));
    if(value.operation==='fertilize')lines.push('作物已成熟　'+factText(value.mature));
    else if(value.operation!=='insert')lines.push('耐久损耗　'+factText(value.durabilityUsed),'工具已损坏　'+factText(value.broken));
    lines.push('手持装备　'+handStates[value.handStatus]);
    if(value.reason)lines.push('原因　'+(treatmentReasons[value.reason]??treatmentReasons.unconfirmed));
    return lines.join('\n');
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
    const lines = ['目标位置　' + gameValue(value.position)];
    if(value.approach)lines.push('接近目标',gameValue(value.approach));
    lines.push('已发交互包　'+gameValue(value.sentToServer));
    if (value.block) lines.push('方块　' + gameName(value.block));
    if (value.face) lines.push('命中面　' + blockFaceLabel(value.face));
    if (value.hitPoint) lines.push('命中位置　' + gameValue(value.hitPoint));
    if (value.windowRef) lines.push('窗口引用　' + value.windowRef);
    if (value.confirmation === 'targetBlockEventAndMenu') lines.push('已确认箱体事件和本角色的新菜单。');
    if (value.confirmation === 'ownMenuAtValidTarget') lines.push('已确认目标仍可命中和本角色的新菜单。');
    if (value.reason) {
      const reasons = /** @type {Record<string,string>} */ ({ unsupportedTarget:'请选择普通箱、陷阱箱、工作台或炉类。', unsupportedOutline:'该方块轮廓尚未接入。',
        approachFailed:'未能到达可交互位置。',targetChanged:'目标已改变，请重新观察。',stale:'原角色状态或动作期限已失效。',
        windowChanged:'移动时窗口已改变。',windowInUse:'请先查看当前窗口。',entityOccluded:'有实体挡住了目标。',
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
      const location = window.type === 'minecraft:inventory' ? inventoryLocation(slot.slot) : '窗口槽位 ' + slot.slot;
      lines.push(location + ' · ' + gameValue({ ...slot, slot: undefined }));
    }
    lines.push('鼠标持有　' + gameValue(window.cursor));
    if (window.hasMore) lines.push('还有后续槽位，请继续查询。');
    return lines.join('\n');
  }
  if (Object.hasOwn(value, 'item') && ['empty', 'unobserved', 'unresolved', 'resolved'].includes(value.status)) {
    if (value.reason === 'selectionUnknown') return '所选快捷栏尚未确认';
    const location = typeof value.slot === 'number' ? inventoryLocation(value.slot) + ' · ' : '';
    return location + (value.item ? gameValue(value.item, 'item') : stateLabel(value.status));
  }
  const lines = [];
  if (value.scope === 'builtin_defaults') lines.push('原版默认规则；服务器调整尚未同步。');
  if (value.status === 'unobserved') return '尚未收到游戏状态';
  if (value.status === 'unavailable') return value.reason === 'externalWindowActive' ? '请先关闭当前容器后查询' : '暂不可用';
  const customName = value.customName ? itemText(value.customName) : '';
  const itemId = key === 'item' && typeof value.id === 'string' && Number.isInteger(value.count) ? value.id : '';
  const baseName = value.displayName || value.names?.zh_cn || (itemId ? gameName(itemId) : '');
  const displayName = customName || baseName;
  if (displayName) lines.push('名称　' + displayName);
  if (customName && baseName && customName !== baseName) lines.push('物品类型　' + baseName);
  if (itemId) lines.push('物品 ID　' + itemId);
  if (value.names?.en_us) lines.push('英文名称　' + value.names.en_us);
  if (value.customNameStatus === 'unavailable') lines.push('自定义名称　尚无法读取');
  if (value.customNameStatus === 'absent') lines.push('自定义名称　未设置');
  for (const [field, item] of Object.entries(value)) {
    const name = field.replace(/^minecraft:/, '');
    if (field === 'id' && displayName || field === 'serverCorrectionSlot' && item === null) continue;
    if (field==='requested'&&value.scope==='builtin_defaults'){lines.push('查询物品　'+item);continue;}
    if (field === 'state') { lines.push('状态　' + stateLabel(/** @type {string} */ (item))); continue; }
    if (field === 'customName') { if (item && !customName) lines.push('自定义名称　' + gameValue(item, field)); continue; }
    if (field === 'slots') { lines.push(.../** @type {any[]} */(item).map(slot => gameValue(slot))); continue; }
    if (field === 'roles') { lines.push(.../** @type {any[]} */(item).map(role => gameValue(role))); continue; }
    if (field === 'operations') { lines.push(.../** @type {any[]} */(item).map(operationText)); continue; }
    if (field === 'items') { lines.push(.../** @type {any[]} */(item).map(entry => gameValue(entry))); continue; }
    if (field === 'item') { if (item) lines.push(gameValue(item, field)); else lines.push('未找到此物品'); continue; }
    if (field === 'tools') {
      for (const tool of /** @type {any[]} */ (item)) lines.push(toolLabel(tool.name) + '\n' + tool.intents.map((/** @type {any} */ intent) =>
        intentLabel(intent.intent,tool.name) + ' · ' + (intent.availability === 'ready' ? '可调用' : intent.availability === 'requires_session' ? '需先连接角色' : '暂不可用')).join('\n'));
      continue;
    }
    if ((field === 'operation' || field === 'targetOperation' || field === 'interruptedOperation') && typeof item === 'object') { if (item) lines.push(operationText(item)); continue; }
    if(field==='pose'&&typeof item==='number'){
      const poses=/** @type {Record<number,string>} */({0:'站立',1:'滑翔',2:'睡眠',3:'游泳',4:'旋转',5:'潜行',7:'死亡'});
      lines.push('身体姿态　'+(poses[item]??'其他'));continue;
    }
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
  const details = operation.data ? gameValue(operation.data) : '', error = operation.error?.message;
  const repeated = error && error === operation.data?.message && (details === error || details.endsWith('\n' + error));
  return [state, outcome === state ? '' : outcome, operation.message ?? '',
    repeated ? '' : error, details].filter(Boolean).join('\n');
}
/** @param {any[]} operations @param {boolean} [replacing] @param {string} [replaceableRef] */
export function operationChoices(operations,replacing=false,replaceableRef) {
  return operations.flatMap((operation,index)=>replacing&&(operation.state!=='running'||operation.ref!==replaceableRef)?[]:[{value:operation.ref,
    label:'第 '+(index+1)+' 项 · '+operationText(operation).replaceAll('\n',' · ')}]);
}
/** 角色切换、页面关闭或新的查询都会使旧详情失效，包括迟到的错误。
 * @param {{view:()=>{generation:number,roleRef:string}|null,
 * get:(path:string)=>Promise<{result:any}>,display:(result:any)=>void}} ports */
export function createOperationLookup({view,get,display}){
  let latest=0;
  /** @param {string} roleRef @param {string} ref */
  return async function lookup(roleRef,ref){
    const selected=view();
    if(!selected||selected.roleRef!==roleRef)return;
    const serial=++latest;
    function current(){
      const state=view();
      return latest===serial&&state!==null&&state.roleRef===roleRef&&state.generation===selected?.generation;
    }
    try{
      const response=await get('/api/player/roles/'+encodeURIComponent(roleRef)+'/operation/'+encodeURIComponent(ref));
      if(current())display(response.result);
    }catch(error){if(current())throw error;}
  };
}
/** @param {Record<string,unknown>} args @param {any} result */
export function nextPageArguments(args, result) {
  if(args.intent==='visible_text'&&args.screen===result.data?.screen&&result.data?.hasNext===true&&
    Number.isInteger(result.data.offset)&&Array.isArray(result.data.lines)&&result.data.lines.length)
    return {...args,offset:result.data.offset+result.data.lines.length};
  if(args.intent==='document'&&args.operationRef===undefined&&result.data?.hasNext===true&&Number.isInteger(result.data.page))
    return {...args,page:result.data.page+1};
  return typeof result.data?.nextCursor === 'string' ? { ...args, cursor: result.data.nextCursor } : null;
}
/** @param {string} text @param {any} rule */
function parseStock(text,rule){
  let rows;
  try{rows=JSON.parse(text);}catch{throw new Error('请用 JSON 数组列出物品和目标件数。');}
  if(!Array.isArray(rows)||rows.length<rule.minItems||rows.length>rule.maxItems)throw new Error('请列出 1 到 36 种物品。');
  const {item,count,likeSlot}=rule.items.properties;
  const ids=new Set(),pattern=new RegExp(item.pattern,'u');
  for(const [i,row] of rows.entries()){
    if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['item','count','likeSlot'].includes(key))||
      typeof row.item!=='string'||!pattern.test(row.item)||row.item.length>item.maxLength||
      !Number.isInteger(row.count)||row.count<count.minimum||row.count>count.maximum||
      Object.hasOwn(row,'likeSlot')&&(!Number.isInteger(row.likeSlot)||row.likeSlot<likeSlot.minimum||row.likeSlot>likeSlot.maximum))
      throw new Error('请核对第 '+(i+1)+' 项的物品 ID、目标件数和样本槽。');
    const id=row.item.replace(/^minecraft:/,'');
    if(ids.has(id))throw new Error('每个物品 ID 只填写一项。');
    ids.add(id);
  }
  return rows;
}

/** @param {string} text @param {any} rule */
function parseLayout(text, rule) {
  let layout;
  try { layout = JSON.parse(text); }
  catch { throw new Error('目标布局的 JSON 格式有误，请检查引号和括号。'); }
  if (!Array.isArray(layout) || layout.length < rule.minItems || layout.length > rule.maxItems) {
    throw new Error('请用 JSON 数组填写 ' + rule.minItems + ' 至 ' + rule.maxItems + ' 个目标槽位。');
  }
  const { slot, count, item } = rule.items.oneOf.find((/** @type {any} */ row) => row.properties.item).properties;
  const itemName = new RegExp(item.pattern), slots = new Set();
  for (const [index, target] of layout.entries()) {
    if (!target || !Number.isInteger(target.slot) || target.slot < slot.minimum || target.slot > slot.maximum) {
      throw new Error('目标布局第 ' + (index + 1) + ' 项的槽位编号无效。');
    }
    if (slots.has(target.slot)) throw new Error('目标布局中槽位 ' + target.slot + ' 重复。');
    slots.add(target.slot);
    if (target.count === 0) {
      if (Object.keys(target).length !== 2) throw new Error('目标为空的槽位只填写 slot 和 count，数量填 0。');
    } else if (!Number.isInteger(target.count) || target.count < count.minimum || target.count > count.maximum ||
        typeof target.item !== 'string' || target.item.length > item.maxLength || !itemName.test(target.item) ||
        Object.keys(target).some(key => !['slot','count','item','likeSlot'].includes(key))) {
      throw new Error('请核对槽位 ' + target.slot + ' 的字段、物品 ID 和数量。');
    }
  }
  if (layout.some(target => Object.hasOwn(target, 'likeSlot') && !slots.has(target.likeSlot))) {
    throw new Error('样本槽 likeSlot 必须在目标布局中。');
  }
  return layout;
}

/** 只还原本分支允许的字段。公共范围用于表单输入，具体对象间的互斥仍由对应分支限定。
 * @param {any} schema @param {any} branch @returns {Record<string,any>} */
export function worldFields(schema,branch){
  const fields={...branch.properties};
  for(const [key,rule] of Object.entries(schema.properties)){
    if(key!=='intent'&&Object.hasOwn(fields,key))fields[key]=rule;
  }
  if(fields.x&&fields.intent.const!=='route_preview')Object.assign(fields,schema.else.properties);
  const intent=fields.intent.const;
  if(fields.z?.$ref)fields.z=fields.x;
  if(fields.entityRef?.$ref)fields.entityRef=schema.properties.cursor;
  if(intent==='resolve'){
    const blocks=branch.oneOf[0].properties.radius;
    const entities=schema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='entities');
    fields.radius={type:'integer',minimum:Math.min(...blocks.enum),maximum:entities.properties.radius.maximum};
  }
  if(intent==='blocks'){
    const bounds={type:'integer',minimum:Math.min(...fields.radius.enum),maximum:Math.max(...fields.radius.enum)};
    fields.radius=fields.verticalRadius=bounds;
    const resolve=schema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='resolve');
    fields.names={...fields.names,items:resolve.properties.block};
  }
  return fields;
}

/** @param {Record<string,{type?:string,maxItems?:number,items?:unknown,enum?:readonly string[],const?:string,minimum?:number,maximum?:number,pattern?:string,maxLength?:number}>} properties @param {[string,string][]} values @param {Record<string,readonly string[]>} [dependentRequired] */
export function formArguments(properties, values, dependentRequired = {}) {
  /** @type {Record<string,unknown>} */ const result = {};
  const intent=properties.intent?.const,casting=intent==='cast'||intent==='fish',rod=casting||intent==='reel';
  const ranged=!!properties.weapon&&['load','charge','release','projectile'].includes(intent??'');
  const entityCare=!!properties.nearest&&Object.hasOwn(careActions,intent??'');
  const merchant=intent==='offers',trade=intent==='execute'&&!!properties.offerRef;
  const cutting=properties.intent?.const==='process'&&properties.materials?.type==='object';
  for (const [name, value] of values) {
    if (name==='stock'&&properties[name]?.type==='array'){
      result.stock=parseStock(value,properties[name]);continue;
    }
    if (name === 'layout' && properties[name]?.type === 'array') {
      result[name] = parseLayout(value, properties[name]);
      continue;
    }
    if(name==='text'&&properties.intent?.const==='edit'&&properties.text?.type==='string'){
      result.text=value;continue;
    }
    if(properties.intent?.const==='configure'&&name==='slots'&&properties.slots?.type==='object'){
      let slots;
      try{slots=JSON.parse(value);}catch{throw new Error('请选择要调整的合成器槽位。');}
      if(!slots||typeof slots!=='object'||Array.isArray(slots)||!Object.keys(slots).length||
         Object.entries(slots).some(([key,enabled])=>!/^[0-8]$/.test(key)||typeof enabled!=='boolean'))
        throw new Error('请至少选择一个合成器槽位，并指定启用或停用。');
      result.slots=slots;continue;
    }
    if (value === '') continue;
    const type = properties[name]?.type;
    if(name==='currentHand'&&value!=='true'&&value!=='false')throw new Error('请选择是否仅使用当前手持物品。');
    if(ranged){
      const rule=properties[name];
      if(!rule||rule.enum&&!rule.enum.includes(value)||rule.const!==undefined&&rule.const!==value)
        throw new Error('请选择当前武器操作允许的参数。');
      if((type==='integer'||type==='number')&&(!Number.isFinite(Number(value))||type==='integer'&&!Number.isInteger(Number(value))||
        Number(value)<(rule.minimum??-Infinity)||Number(value)>(rule.maximum??Infinity)))
        throw new Error('请检查“'+argumentLabel(name,false)+'”的范围和精度。');
    }
    if((entityCare||merchant||trade||ranged)&&name==='fixedPosition'&&value!=='true'&&value!=='false')throw new Error('请选择是否固定站位。');
    if(properties.intent?.const==='configure'&&name==='workstation'&&value!=='crafter')
      throw new Error('配置时请选择自动合成器。');
    if(cutting&&name==='workstation'&&value!=='stonecutter')throw new Error('加工时工作站只能选择切石机。');
    if(name==='sources'&&type==='array'){
      const sources=value.split(',');
      if(sources.some(s=>!['inventory','drops','craft'].includes(s))||sources.length!==new Set(sources).size)
        throw new Error('请选择不重复的食物来源。');
      result.sources=sources;continue;
    }
    if(name==='materials'&&type==='object'){
      let materials;
      try{materials=JSON.parse(value);}catch{throw new Error('请用 JSON 对象按配方下标填写原料条件。');}
      if(!materials||typeof materials!=='object'||Array.isArray(materials)||!Object.keys(materials).length)
        throw new Error('请列出原料条件，或留空。');
      for(const [key,entry] of Object.entries(materials)){
        if(cutting&&key!=='0')throw new Error('切石机只有一种原料，下标只能为 0。');
        if(!/^[0-8]$/.test(key)||!entry||typeof entry!=='object'||Array.isArray(entry)||
          !Object.keys(entry).length||Object.keys(entry).some(k=>k!=='item'&&k!=='likeSlot')||
          Object.hasOwn(entry,'item')&&(typeof entry.item!=='string'||entry.item.length>200||!/^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$/.test(entry.item))||
          Object.hasOwn(entry,'likeSlot')&&(!Number.isInteger(entry.likeSlot)||entry.likeSlot<9||entry.likeSlot>44))
          throw new Error(cutting?'请在切石原料下标 0 指定物品 ID 或样本槽 9 至 44。':'请按原料下标 0 至 8 指定物品 ID 或样本槽 9 至 44。');
      }
      result.materials=materials;continue;
    }
    if((name==='playerSlots'||name==='containerSlots')&&type==='array'){
      const rule=properties[name],item=/** @type {{minimum?:number,maximum?:number}|undefined} */(rule.items);
      if(rule.maxItems===undefined||item?.minimum!==0||item.maximum!==89)throw new Error('未取得完整的槽位范围。');
      const slots=value.split(/[,，]/u).map(part=>part.trim()).map(s=>/^\d+$/u.test(s)?Number(s):NaN);
      if(slots.length>rule.maxItems||new Set(slots).size!==slots.length||
        slots.some(n=>!Number.isInteger(n)||n<0||n>89))
        throw new Error('请用逗号分隔本窗口内不重复的槽号。');
      result[name]=slots;continue;
    }
    if(name==='entityRefs'&&type==='array'){
      const refs=value.split(/[,，]/u).map(part=>part.trim());
      if(refs.some(ref=>!ref)||refs.length>(properties[name].maxItems??0)||new Set(refs).size!==refs.length)
        throw new Error('请用逗号分隔 1 至 16 个不重复的实体引用。');
      result[name]=refs;
      continue;
    }
    if(properties.protect&&type==='array'&&(name==='blocks'||name==='protect')){
      let cells;
      try{cells=JSON.parse(value);}catch{throw new Error('请用 JSON 数组填写方块位置。');}
      const target=name==='blocks',coords=target?['dx','dy','dz']:['x','y','z'],seen=new Set();
      if(!Array.isArray(cells)||!cells.length||cells.length>(properties[name].maxItems??0))
        throw new Error('请填写 1 至 128 个位置。');
      for(const row of cells){
        if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==(target?4:3)||
           coords.some(k=>!Number.isSafeInteger(row[k])||target&&Math.abs(row[k])>15)||
           target&&(typeof row.block!=='string'||!row.block.length))
          throw new Error(target?'每格需填写 dx、dy、dz 和 block，三个偏移均为 -15 至 15 的整数。':'保护格需要整数坐标 x、y、z。');
        const key=coords.map(k=>row[k]).join(',');
        if(seen.has(key))throw new Error('同一列表不能重复指定同一格。');
        seen.add(key);
      }
      result[name]=cells;continue;
    }
    if ((name === 'names'||name==='blocks') && type === 'array') {
      if(properties.watch&&value.trim()==='[]'){
        if(properties.change)throw new Error('增减关注时至少填写一个 ID。');
        result[name]=[];continue;
      }
      const names=value.split(/[,，]/).map(part=>part.trim());
      if(names.some(part=>!part))throw new Error(properties.watch?'请用逗号分隔关注的 ID，不能包含空项。':'请用逗号分隔方块 ID，不能包含空项。');
      if(name==='blocks'){
        const ids=names.map(id=>id.includes(':')?id:'minecraft:'+id);
        if(names.length>(properties[name].maxItems??16)||new Set(ids).size!==ids.length)
          throw new Error('请填写 1 至 16 个不重复的允许方块 ID。');
      }
      result[name]=names;
      continue;
    }
    if (name === 'components' && type === 'object') {
      let components;
      try { components = JSON.parse(value); }
      catch { throw new Error('物品组件的 JSON 格式有误，请检查引号和括号。'); }
      if (!components || typeof components !== 'object' || Array.isArray(components) || !Object.keys(components).length) {
        throw new Error('请用非空 JSON 对象指定物品组件，或留空自动选择。');
      }
      result[name] = components;
      continue;
    }
    result[name] = type === 'integer' || type === 'number' ? Number(value) : type === 'boolean' ? value === 'true' : value;
  }
  if(casting){
    const coordinates=['x','y','z'].filter(name=>Object.hasOwn(result,name));
    if(coordinates.length!==0&&coordinates.length!==3)throw new Error('请完整填写水面方块坐标，或全部留空自动选点。');
  }
  if(intent==='breed'){
    const {entityRef,mateRef}=result;
    if((entityRef===undefined)!==(mateRef===undefined))throw new Error('请填写两只亲本的实体引用，或都留空自动配对。');
    if(mateRef!==undefined){
      if(entityRef===mateRef)throw new Error('两只亲本的实体引用必须不同。');
      if(typeof mateRef!=='string'||[...mateRef].length>(properties.mateRef.maxLength??64))
        throw new Error('请填写有效的第二只亲本实体引用。');
    }
  }
  for (const [name, required] of Object.entries(dependentRequired)) {
    if (!Object.hasOwn(result, name)) continue;
    const missing = required.filter(field => !Object.hasOwn(result, field));
    if (missing.length) throw new Error('填写“' + argumentLabel(name, false) + '”时也需填写' + missing.map(field => '“' + argumentLabel(field, false) + '”').join('、') + '。');
  }
  if((entityCare||rod||intent==='sustain'||intent==='defend'||intent==='release_item')&&
     result.hand!==undefined&&result.hand!=='main'&&result.hand!=='off')throw new Error('请选择主手或副手。');
  if(trade){
    if(result.offerRef!==undefined){
      if(typeof result.offerRef!=='string'||!result.offerRef||[...result.offerRef].length>(properties.offerRef.maxLength??64))
        throw new Error('请填写有效的报价引用。');
      if(['entityRef','nearest','radius','item','payment','outputCount','paymentCount','secondPayment','secondPaymentCount']
        .some(key=>result[key]!==undefined))throw new Error('使用原报价引用时请留空商人选择和交易条款。');
    }else{
      if(!result.item||!result.payment||result.secondPaymentCount!==undefined&&!result.secondPayment)
        throw new Error('请选择原报价或填写每笔所得和支付物。');
      const allowed=new RegExp(properties.item.pattern??'^$','u');
      const items=[result.item,result.payment,result.secondPayment].filter(Boolean).map(value=>String(value));
      const goods=items.map(id=>id.replace(/^minecraft:/,''));
      if(items.some(id=>!allowed.test(id))||goods.length!==new Set(goods).size)
        throw new Error('请填写互不相同的普通物品 ID。');
    }
  }
  if(ranged){
    const {entityRef,nearest,from,currentHand,ammoSlot,ammunition,operationRef,x,y,z,face,goal}=result;
    const weapon=String(result.weapon??'').replace(/^minecraft:/,'');
    if(from!==undefined&&currentHand)throw new Error('仅用当前主手时请留空武器来源槽。');
    if(from!==undefined&&from===ammoSlot)throw new Error('武器和箭不能来自同一槽。');
    if(weapon==='trident'&&(ammoSlot!==undefined||ammunition))throw new Error('三叉戟不需要弹药，请留空箭槽和弹药。');
    if(intent==='release'){
      if(operationRef&&(from!==undefined||currentHand!==undefined||weapon==='crossbow'))
        throw new Error('有蓄力操作时请沿用原主手和原武器。');
      if(!operationRef&&weapon&&weapon!=='crossbow')throw new Error('请为弓或三叉戟指定原蓄力操作。');
    }
    if(intent==='release'||intent==='projectile'){
      if([entityRef,nearest,x].filter(v=>v!==undefined).length!==1||
        [y,z].some(v=>(v===undefined)!==(x===undefined)))throw new Error('请指定实体引用、最近的一种生物或完整的目标坐标。');
      if(typeof entityRef==='string'&&[...entityRef].length>(properties.entityRef.maxLength??64))
        throw new Error('请填写有效的可见实体引用。');
      if(face&&![x,y,z].every(Number.isInteger))throw new Error('指定表面时请填入方块的整数坐标。');
      if(goal==='hit'&&x!==undefined)throw new Error('请为命中目标指定生物。');
    }
  }
  if(intent==='attack'||intent==='fight'){
    const {entityRef,nearest,from,currentHand,weapon,count,targetDamage}=result;
    if((entityRef===undefined)===(nearest===undefined))throw new Error('请填写实体引用或选择最近的一种生物。');
    if(entityRef!==undefined&&(typeof entityRef!=='string'||[...entityRef].length>(properties.entityRef.maxLength??64)))
      throw new Error('请填写有效的可见实体引用。');
    if(nearest!==undefined&&(typeof nearest!=='string'||!properties.nearest.enum?.includes(nearest)))
      throw new Error('请选择允许的目标种类。');
    if(from!==undefined&&(currentHand||weapon==='empty_hand'))throw new Error('已指定空手或当前手持时，请留空来源槽。');
    if(count!==undefined&&targetDamage!==undefined)throw new Error('攻击次数和目标生命损失只能填写一项。');
  }
  if(entityCare||merchant||trade){
    const {entityRef,nearest,radius,item}=result;
    if(entityRef!==undefined&&(nearest!==undefined||radius!==undefined))
      throw new Error('已指定实体引用时，请留空最近目标种类和搜索半径。');
    if(entityRef!==undefined&&(typeof entityRef!=='string'||[...entityRef].length>(properties.entityRef.maxLength??64)))
      throw new Error('请填写有效的可见实体引用。');
    if(nearest!==undefined&&(typeof nearest!=='string'||!properties.nearest.enum?.includes(nearest)))
      throw new Error('请选择本次操作允许的实体种类。');
    if(intent==='interact'&&(typeof result.operation!=='string'||!properties.operation.enum?.includes(result.operation)))
      throw new Error('请选择让宠物坐下或站起。');
    if(intent==='tame'&&item!==undefined){
      if(typeof item!=='string'||!properties.item.enum?.includes(item))throw new Error('请选择骨头或小麦种子，或留空按目标物种选择。');
      const id=item.includes(':')?item:'minecraft:'+item;
      if(typeof nearest==='string'&&tamingSupplies[nearest]!==id)throw new Error('狼使用骨头，鹦鹉使用小麦种子。');
    }
    if(intent==='display'&&(typeof item!=='string'||!properties.item.enum?.includes(item)))
      throw new Error('请选择一件可放入展示框的物品。');
  }
  if(rod||entityCare||merchant||trade){
    if(result.currentHand===true&&result.from!==undefined)throw new Error(rod?'仅使用手持鱼竿时不能指定来源槽。':'仅使用当前手持物品时不能指定来源槽。');
    for(const [name,value] of Object.entries(result)){
      const rule=properties[name];
      if(!rule)throw new Error('请核对本次操作可用的参数。');
      if(rule.type==='integer'&&rule.minimum!==undefined&&rule.maximum!==undefined&&
         (typeof value!=='number'||!Number.isInteger(value)||value<rule.minimum||value>rule.maximum)){
        const label=name==='count'?'目标件数':name==='maxCasts'?'抛竿次数上限':argumentLabel(name,false);
        throw new Error(label+'应为 '+rule.minimum+' 至 '+rule.maximum+' 的整数。');
      }
    }
    if(rod&&result.item!==undefined&&(typeof result.item!=='string'||result.item.length>(properties.item.maxLength??200)||
       properties.item.pattern&&!new RegExp(properties.item.pattern).test(result.item)))throw new Error('请填写有效的战利品 ID，例如 cod。');
  }
  if(properties.intent?.const==='sustain'||properties.intent?.const==='defend'){
    const {item,from,currentHand,timeoutMs}=result;
    const defending=properties.intent.const==='defend';
    const durationMs=result.durationMs??(defending?1000:undefined);
    if(!defending&&(typeof item!=='string'||!properties.item.enum?.includes(item)))throw new Error('请选择普通望远镜或盾牌。');
    if(from!==undefined){
      if(currentHand===true)throw new Error('仅使用当前手持物品时不能指定来源槽。');
      if(typeof from!=='number'||!Number.isInteger(from)||from<9||from>45)throw new Error('请选择来源槽 9 至 45。');
    }
    if(durationMs!==undefined){
      if(typeof durationMs!=='number'||!Number.isInteger(durationMs)||durationMs<1||durationMs>119999)
        throw new Error('持续时长应为 1 至 119999 毫秒的整数。');
      if(typeof timeoutMs==='number'&&durationMs>=timeoutMs)throw new Error('持续时长须短于操作期限。');
    }
  }
  if(properties.autoCraft&&result.autoCraft===false&&(result.stationX!==undefined||result.maxBatches!==undefined))
    throw new Error('指定工作台或制作批数时需要允许制作火把。');
  if(properties.sources&&properties.targetFood){
    const sources=Array.isArray(result.sources)?result.sources:['inventory','drops'];
    if([result.targetFood,result.targetCount,result.count].filter(n=>n!==undefined).length>1)
      throw new Error('净增、最终库存和目标饥饿值只填一项。');
    if(!sources.includes('drops')&&(result.entityRef!==undefined||result.radius!==undefined))
      throw new Error('指定实体或搜索范围时需要允许拾取掉落物。');
    if(!sources.includes('craft')&&(result.x!==undefined||result.maxBatches!==undefined))
      throw new Error('指定工作台或制作批数时需要允许制作面包。');
    if(sources.includes('craft')&&!['bread','minecraft:bread'].includes(String(result.item)))
      throw new Error('制作来源只支持普通面包，请填写 bread。');
    if(sources.length===1&&sources[0]==='inventory'&&result.targetFood===undefined&&result.targetCount===undefined)
      throw new Error('只用已有食物时，请填写最终库存或目标饥饿值。');
  }
  if(properties.blocks&&properties.targetCount){
    if(result.count!==undefined&&result.targetCount!==undefined)throw new Error('本次净增件数和最终库存件数只能填写一项。');
    if(!result.blocks)throw new Error('请填写允许挖掘的方块 ID。');
  }
  if(!ranged&&properties.goal&&properties.radius&&result.x!==undefined&&result.radius!==undefined)
    throw new Error('指定目标坐标时请留空自动寻找半径。');
  if(properties.operation?.enum?.includes('till')){
    if(!result.operation&&properties.intent?.const==='treat')throw new Error('请选择处理方式。');
    if(!result.operation&&!result.item)throw new Error('请选择处理方式或填写物品 ID。');
    if(typeof result.item==='string'){
      const item=result.item.replace(/^minecraft:/,'');
      const tool=/^(?:wooden|stone|iron|golden|diamond|netherite)_(hoe|shovel)$/.exec(item);
      const inferred=item==='ender_eye'?'insert':item==='flint_and_steel'?'light':
        item==='bone_meal'?'fertilize':tool?.[1]==='hoe'?'till':tool?'path':null;
      if(!inferred)throw new Error('请填写锄头、锹、骨粉、末影之眼或打火石的物品 ID。');
      if(result.operation&&result.operation!==inferred)throw new Error('物品与处理方式不一致。');
    }
  }
  if(result.stock){
    if((result.windowRef===undefined)===(result.x===undefined))
      throw new Error('请填写箱子坐标，或填写当前窗口引用。两种方式只能选一种。');
    if(Array.isArray(result.playerSlots)&&Array.isArray(result.containerSlots)){
      const bag=new Set(result.playerSlots);
      if(result.containerSlots.some(n=>bag.has(n)))throw new Error('玩家区和容器区不能选择同一槽。');
    }
  }
  if(properties.amountMode&&properties.count&&(result.count===undefined)===(result.amountMode===undefined))
    throw new Error('丢弃时请填写件数或明确选择原槽全部，两者只能选一项。');
  if (result.amountMode === 'all' && result.itemCount !== undefined) throw new Error('取回全部与指定取回件数不能同时使用。');
  if(result.launch!==undefined&&result.mode!=='rail')throw new Error('发车按钮只适用于乘矿车到站。');
  if(result.allowWhenFull===true&&(!['golden_apple','enchanted_golden_apple'].includes(String(result.item).replace(/^minecraft:/,''))||
    (result.count??1)!==1||result.targetFood!==undefined))
    throw new Error('允许饥饿值已满时进食须指定一种金苹果，只能吃一份且不设饥饿目标。');
  if (result.count !== undefined && result.targetFood !== undefined) throw new Error('进食份数和目标饥饿值只能填写一项。');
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
