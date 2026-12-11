import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { playerToolSpecs } from '../src/application/playerTools.js';
import { playerResultText, managementResultText, operationText, operationChoices, argumentLabel, formArguments, nextPageArguments, stateLabel, intentLabel, toolLabel, slotLabel } from '../web/shared.js';

test('玩家呈现保留游戏事实与未知原因，省去机器字段和操作引用', () => {
  const text = playerResultText({ kind: 'result', outcome: 'achieved', data: {
    status: 'partial', player: { gameMode: 'survival', dimension: 'minecraft:overworld', position: null,
      positionConfirmed: false, positionReason: 'not_synced', dead: false },
    survival: { health: 17, food: 18, saturation: null, saturationReason: 'non_finite', flying: false, invulnerable: false },
    roleRef: 'hidden-role', epoch: 42, diagnostics: 'hidden-diagnostics'
  } });
  for (const fact of ['生存', '主世界', '位置已确认　否', '位置　尚未同步', '生命　17', '饱和度　服务器数值异常']) assert.ok(text.includes(fact), fact);
  for (const hidden of ['hidden-role', 'hidden-diagnostics', 'roleRef', 'epoch', 'not_synced', 'non_finite', '"kind"']) assert.ok(!text.includes(hidden), hidden);
  assert.ok(!text.includes('已完成'));
});

test('穿戴、箱体命中与关窗结果保留玩家需要的事实', () => {
  const render = (/** @type {any} */ data) => playerResultText({ kind: 'result', outcome: 'achieved', data });
  const gear = render({ equipmentSlot: 'head', item: 'minecraft:iron_helmet', fromSlot: 9, toSlot: 5, displacedToSlot: 11, movedCount: 1, changed: true, message: null });
  assert.match(gear, /装备位置　头盔/); assert.match(gear, /已移动数量　1/); assert.doesNotMatch(gear, /undefined/);
  const open = render({ position: {x:0,y:60,z:2}, hand:'main', hitPoint:{x:.5,y:60.7,z:2.0625}, block:'minecraft:trapped_chest', face:'north', sentToServer:true, windowRef:'window-a', reason:null });
  assert.match(open,/命中面　北面/); assert.match(open,/窗口引用　window-a/);
  const restored = render({closed:true,sentToServer:true,restoredCount:3,message:null});
  assert.match(restored,/已确认收回物品总数　3/);assert.doesNotMatch(restored,/光标物品/);
  const kept = render({closed:false,sentToServer:false,restoredCount:0,message:'背包空间不足。'});
  assert.match(kept,/窗口仍打开/);assert.match(kept,/已发关窗包　否/);assert.match(kept,/已确认收回物品总数　0/);
});


test('挖放表单区分前置状态及期望结果，Web 展示未确认的扣料', () => {
  const spec=/** @type {any} */ (playerToolSpecs.find(tool=>tool.name==='operate_block'));
  const branch=spec.inputSchema.oneOf.find((/** @type {any} */ b)=>b.properties.intent.const==='place');
  const values=formArguments(branch.properties,[['x','-1'],['y','64'],['z','3'],['item','dirt'],['face','up'],
    ['expectedState','air'],['desiredState','minecraft:dirt']]);
  assert.deepEqual(values,{x:-1,y:64,z:3,item:'dirt',face:'up',expectedState:'air',desiredState:'minecraft:dirt'});
  assert.equal(argumentLabel('desiredState',false),'放置后的方块状态');
  const common={position:{x:-1,y:64,z:3},beforeBlock:'minecraft:air',afterBlock:'minecraft:dirt',face:'up',hitPoint:{x:-.5,y:64,z:3.5},hand:'main',sentToServer:true,reason:null};
  const placed=operationText({state:'completed',outcome:'achieved',data:{...common,item:'dirt',placed:true,consumedCount:1}});
  for(const fact of ['操作前方块　空气','操作后方块　泥土','支撑面　顶面','命中位置　(-0.5, 64, 3.5)','已扣材料　1'])assert.ok(placed.includes(fact),fact);
  const waiting=operationText({state:'failed',outcome:'unknown',data:{...common,item:'dirt',placed:false,consumedCount:null}});
  assert.ok(waiting.includes('已扣材料　尚未确认'));assert.doesNotMatch(waiting,/已扣材料　0/);
});

test('工作台表单保留精确的配方引用、整数组合和零超产，结果分开显示产出与入包', () => {
  const spec = /** @type {any} */ (playerToolSpecs.find(tool => tool.name === 'operate_workstation'));
  const branch = spec.inputSchema.oneOf.find((/** @type {any} */ row) => row.properties.intent.const === 'craft');
  const {properties,dependentRequired} = branch;
  const inputs = /** @type {[string,string][]} */ ([['item','minecraft:oak_planks'],['recipeId','minecraft:oak_planks'],['recipeRef','Case-Sensitive_ref'],
    ['windowRef','window-1'],['x','0'],['y','-60'],['z','7'],['craftBatches','2'],['minOutputCount','8'],['maxExtraOutput','0'],['timeoutMs','']]);
  assert.deepEqual(Object.keys(properties).filter(k=>k!=='intent'&&k!=='roleRef').sort(),inputs.map(([k])=>k).sort());
  assert.throws(()=>formArguments(properties,[['x','0']],dependentRequired),/目标 X.*目标 Y.*目标 Z/);
  assert.throws(()=>formArguments(properties,[['maxExtraOutput','0']],dependentRequired),/允许额外产出件数.*最少产出件数/);
  assert.deepEqual(formArguments(properties,inputs,dependentRequired),{item:'minecraft:oak_planks',recipeId:'minecraft:oak_planks',recipeRef:'Case-Sensitive_ref',
    windowRef:'window-1',x:0,y:-60,z:7,craftBatches:2,minOutputCount:8,maxExtraOutput:0});
  for (const [name] of inputs) assert.notEqual(argumentLabel(name,true),'操作条件',name);
  assert.equal(argumentLabel('item',true),'目标产物 ID'); assert.equal(argumentLabel('item',false),'物品名称');
  const data = {item:'minecraft:oak_planks',recipeId:'minecraft:oak_planks',recipeRef:'Case-Sensitive_ref',
    requestedBatches:2,completedBatches:1,craftedCount:4,storedCount:3,consumed:[{item:'minecraft:oak_log',count:1}],
    remainders:[{item:'minecraft:bucket',count:1}],workstation:{x:0,y:-60,z:7},windowRef:'window-1',windowClosed:false,reason:'noOutputSpace'};
  const text = operationText({state:'completed',outcome:'partial',data});
  for (const fact of ['配方 ID　minecraft:oak_planks','配方引用　Case-Sensitive_ref','请求批次　2','已完成批次　1','已合成件数　4','已存入背包　3',
    '已确认消耗　minecraft:oak_log × 1','已确认余料　minecraft:bucket × 1','工作台坐标　(0, -60, 7)','当前窗口引用　window-1','窗口已关闭　否','背包空间不足'])
    assert.ok(text.includes(fact),fact);
  const unknown = operationText({state:'failed',outcome:'unknown',data:{...data,consumed:[],remainders:[],workstation:null,windowClosed:null,windowRef:null,reason:'staleRecipeRef'}});
  assert.match(unknown,/已确认消耗　无/);assert.match(unknown,/窗口已关闭　未知/);assert.match(unknown,/配方引用已失效/);
  assert.doesNotMatch(unknown,/当前窗口引用|窗口仍打开|staleRecipeRef|undefined/);
  const closed = operationText({state:'completed',outcome:'achieved',data:{...data,windowRef:null,windowClosed:true,reason:null}});
  assert.match(closed,/窗口已关闭　是/);assert.doesNotMatch(closed,/当前窗口引用/);
});

test('炉类表单保留指定数量，结果分别呈现装料、烧炼和取回', () => {
  const spec=/** @type {any} */(playerToolSpecs.find(tool=>tool.name==='operate_workstation'));
  const branch=(/** @type {string} */ intent)=>spec.inputSchema.oneOf.find((/** @type {any} */ b)=>b.properties.intent.const===intent);
  const smelt=branch('smelt'),collect=branch('collect');
  assert.deepEqual(formArguments(smelt.properties,[['item','iron_ingot'],['workstation','blast_furnace'],['stage','until_output'],['itemCount','2']]),
    {item:'iron_ingot',workstation:'blast_furnace',stage:'until_output',itemCount:2});
  assert.throws(()=>formArguments(collect.properties,[['amountMode','all'],['itemCount','3']]),/取回全部/);
  const base={item:'minecraft:iron_ingot',workstationType:'minecraft:blast_furnace',workstation:{x:0,y:60,z:1},windowClosed:false,windowRef:'f1',reason:null};
  const first=operationText({state:'completed',outcome:'achieved',data:{...base,requestedStage:'load',stage:'loaded',input:'minecraft:raw_iron',
    fuel:null,recipeId:null,loadedInput:2,loadedFuel:0,outputCount:0}});
  for (const fact of ['炉型　高炉','已确认阶段　已装料','已装入原料　2','已装入燃料　0','结果槽目标产物件数　0']) assert.ok(first.includes(fact),fact);
  assert.doesNotMatch(first,/已开始烧炼/);
  const second=operationText({state:'failed',outcome:'partial',data:{...base,stage:null,requestedCount:2,takenCount:2,storedCount:1}});
  for (const fact of ['已从炉中取出　2','已存入背包　1','已确认阶段　尚未确认']) assert.ok(second.includes(fact),fact);
});

test('快捷栏显示玩家可见的 1 至 9 格，保留服务器纠正及未知选择', () => {
  const data = { requestedHotbarSlot: 8, selectedHotbarSlot: 2, serverCorrectionSlot: 2, sentToServer: true };
  const corrected = playerResultText({ kind: 'result', outcome: 'unmet', data });
  for (const fact of ['目标快捷栏　9', '当前快捷栏　3', '服务器指定快捷栏　3']) assert.ok(corrected.includes(fact), fact);
  const uncertain = playerResultText({ kind: 'result', outcome: 'unknown', data: { ...data, selectedHotbarSlot: null, serverCorrectionSlot: null } });
  assert.match(uncertain, /当前快捷栏　未知/);
  assert.doesNotMatch(uncertain, /服务器指定快捷栏/);
  const main = playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'partial', equipment: { main: { slot: null, status: 'unobserved', item: null, reason: 'selectionUnknown' } } } });
  assert.match(main, /主手　所选快捷栏尚未确认/);
  assert.deepEqual(formArguments({ hotbarIndex: { type: 'integer' } }, [['hotbarIndex', '8']]), { hotbarIndex: 8 });
});

test('操作受理、目标失败和未知结果分别展示，查询仍保留等待事实', () => {
  assert.match(playerResultText({ kind: 'accepted', operation: { ref: 'hidden-operation', state: 'queued' } }), /请求已受理\n待执行/);
  const failed = operationText({ ref: 'hidden-operation', state: 'failed', outcome: 'unknown', error: {
    code: 'EFFECT_UNCONFIRMED', retry: 'inspect_first', message: '请查询原操作后核对游戏状态。'
  } });
  assert.match(failed, /失败\n结果未确认\n请查询原操作后核对游戏状态。/);
  for (const hidden of ['hidden-operation', 'EFFECT_UNCONFIRMED', 'inspect_first']) assert.ok(!failed.includes(hidden));
  const completed = playerResultText({ kind: 'result', outcome: 'achieved', operation: { ref: 'hidden', state: 'completed', outcome: 'achieved' }, data: { waitedMs: 1500 } });
  assert.equal(completed, '已完成\n已等待　1.5 秒');
});

test('背包区分空格、未知格与未识别物品，并保留物品属性', () => {
  const text = playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'observed', inventory: {
    selectedHotbarSlot: 0, externalWindowActive: false, slots: [
      { slot: 9, status: 'empty', item: null }, { slot: 10, status: 'unobserved', item: null },
      { slot: 11, status: 'unresolved', item: null, reason: 'itemStackUnavailable' },
      { slot: 36, status: 'resolved', item: { id: 'minecraft:stone', count: 8, maximumStackSize: 64, repairCost: 0,
        componentTypes: ['minecraft:max_stack_size'], customNameStatus: 'observed',
        customName: { content: { type: 'text', text: '建筑石料' }, siblings: [] } } }
    ], cursor: { status: 'empty', item: null }
  } } });
  for (const fact of ['当前快捷栏　1', '背包第 1 行第 1 格 · 空', '背包第 1 行第 2 格 · 尚未收到',
    '背包第 1 行第 3 格 · 物品尚无法识别', '快捷栏 1', '石头', '数量　8', '最大堆叠　64', '建筑石料', '鼠标持有　空']) assert.ok(text.includes(fact), fact);
  assert.ok(!text.includes('itemStackUnavailable'));
});

test('背包采用中文名称投影，自定义名优先并保留物品类型', () => {
  const item = { id: 'minecraft:diamond_sword', displayName: '钻石剑', count: 1, customNameStatus: 'absent' };
  const render = (/** @type {object} */ value) => playerResultText({ kind: 'result', outcome: 'achieved', data: { item: value } });
  assert.match(render(item), /名称　钻石剑/);
  assert.ok(!render(item).includes('diamond sword'));
  const renamed = render({ ...item, customNameStatus: 'observed', customName: { content: { type: 'text', text: '战备佩剑' }, siblings: [] } });
  assert.match(renamed, /名称　战备佩剑\n物品类型　钻石剑/);
  assert.equal((renamed.match(/战备佩剑/g) ?? []).length, 1);
});

test('转移结果独立展示数量及未知余量，清空队列保留原有语义', () => {
  const data = { fromSlot: 36, toSlot: 37, requestedCount: 8, movedCount: 3, remainingCount: 5, message: '目标格容量不足，剩余物品已放回来源格。' };
  const text = playerResultText({ kind: 'result', outcome: 'partial', data });
  for (const fact of ['来源槽位　36', '目标槽位　37', '请求转移　8', '已转移　3', '剩余　5', data.message]) assert.ok(text.includes(fact), fact);
  assert.ok(!text.includes('请求取消')); assert.ok(!text.includes('快捷栏'));
  const unknown = operationText({ state: 'failed', outcome: 'unknown', data: { ...data, remainingCount: null, message: '请先查询库存。' } });
  assert.match(unknown, /剩余　尚未确认/); assert.match(unknown, /请先查询库存/);
  assert.match(playerResultText({ kind: 'accepted', data: { requestedCount: 2 } }), /已请求取消　2 项等待操作/);
});

test('当前窗口呈现标题、分页槽位与鼠标物品，不把容器槽位误作装备', () => {
  const item = { id: 'minecraft:apple', displayName: '苹果', count: 2, customNameStatus: 'absent' };
  const window = { type: 'minecraft:generic_9x3', titleStatus: 'observed', title: { content: { type: 'text', text: '材料箱' }, siblings: [] },
    slotCount: 63, offset: 36, hasMore: true, slots: [{ slot: 36, status: 'resolved', item }], cursor: { status: 'empty', item: null } };
  const text = playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'partial', window } });
  for (const fact of ['当前窗口　3行容器', '标题　材料箱', '槽位总数　63', '部分槽位尚未同步', '窗口槽位 36', '苹果', '数量　2', '鼠标持有　空', '后续槽位']) assert.ok(text.includes(fact), fact);
  assert.ok(!text.includes('快捷栏 1')); assert.ok(!text.includes('generic_9x3'));
  const player = playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'observed', window: { ...window, type: 'minecraft:inventory', title: null, titleStatus: 'absent', slotCount: 46, hasMore: false } } });
  assert.match(player, /快捷栏 1/);
  assert.match(playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'closed', window: null } }), /没有打开的窗口/);
  assert.match(playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'unobserved', window: null } }), /窗口尚未同步/);
});

test('交换结果独立呈现原数量与实际交换状态，保留未知和下一步',()=>{
  const data={fromSlot:36,toSlot:37,fromCount:8,toCount:2,swapped:true,message:null};
  const text=playerResultText({kind:'result',outcome:'achieved',data});
  for(const fact of ['来源槽位　36','目标槽位　37','原来源数量　8','原目标数量　2','交换状态　已交换'])assert.ok(text.includes(fact),fact);
  assert.ok(!text.includes('请求取消'));assert.ok(!text.includes('请求转移'));assert.ok(!text.includes('快捷栏'));
  assert.match(operationText({state:'failed',outcome:'unknown',data:{...data,swapped:null,message:'请先查询库存。'}}),/交换状态　尚未确认\n请先查询库存/);
  assert.match(playerResultText({kind:'result',outcome:'unmet',data:{...data,swapped:false}}),/交换状态　尚未交换/);
});

test('规则保留中文物品、默认属性和实际效果，能力列表使用玩家语言', () => {
  const rules = playerResultText({ kind: 'result', outcome: 'achieved', data: { scope: 'builtin_defaults', status: 'known', requested: 'minecraft:apple',
    item: { id: 'minecraft:apple', names: { zh_cn: '苹果', en_us: 'Apple' }, defaultMaxStackSize: 64,
      defaultComponents: { 'minecraft:food': { nutrition: 4, saturation: 2.4, effects: [] }, 'minecraft:rarity': 'common' } },
    nextCursor: 'hidden-cursor', serverOverrides: 'unobserved' } });
  for (const fact of ['原版默认规则；服务器调整尚未同步', '苹果', '默认最大堆叠　64', '恢复饥饿　4', '饱和度　2.4', '稀有度　普通']) assert.ok(rules.includes(fact), fact);
  assert.ok(!rules.includes('hidden-cursor'));
  const capabilities = playerResultText({ kind: 'result', outcome: 'achieved', data: { tools: [
    { name: 'wait_for', intents: [{ intent: 'duration', implementation: 'implemented', gameVerification: 'unverified', availability: 'requires_session' }] }
  ] } });
  assert.match(capabilities, /游戏等待\n等待时长 · 需先连接角色/);
  assert.ok(!capabilities.includes('unverified'));
  const callable = playerResultText({ kind: 'result', outcome: 'achieved', data: { tools: [
    { name: 'get_game_context', intents: [{ intent: 'connection', implementation: 'implemented', gameVerification: 'unverified', availability: 'ready' }] }
  ] } });
  assert.match(callable, /连接状态 · 可调用/); assert.ok(!callable.includes('连接状态 · 可用'));
});

test('全部目录使用中文操作名称，管理结果不转储内部会话', async () => {
  const catalog = JSON.parse(await readFile(new URL('../src/contracts/player-tool-catalog.json', import.meta.url), 'utf8'));
  for (const tool of catalog.tools) {
    assert.notEqual(toolLabel(tool.name), '玩家操作', tool.name);
    for (const intent of tool.intents) assert.notEqual(intentLabel(intent.intent), '操作', intent.intent);
  }
  for (const state of ['idle', 'connecting', 'synchronizing', 'waitingRespawn', 'ready', 'closing', 'isolated', 'disposed']) assert.notEqual(stateLabel(state), state);
  assert.equal(slotLabel(45), '副手');
  const management = managementResultText({ accepted: true, bot: { name: 'A', state: 'connecting', epoch: 4, dimensionEpoch: 2 } });
  assert.match(management, /请求已受理\n名称　A\n状态　连接中/);
  assert.ok(!management.includes('epoch'));
});

test('同状态操作按列表位置区分，选择值保留对应原引用', () => {
  const choices = operationChoices([
    { ref: 'first-hidden-ref', state: 'queued' }, { ref: 'second-hidden-ref', state: 'queued' },
    { ref: 'completed-hidden-ref', state: 'completed', outcome: 'achieved', data: { waitedMs: 2000 } }
  ]);
  assert.deepEqual(choices.map(choice => choice.value), ['first-hidden-ref', 'second-hidden-ref', 'completed-hidden-ref']);
  assert.equal(choices[0].label, '第 1 项 · 待执行'); assert.equal(choices[1].label, '第 2 项 · 待执行');
  assert.match(choices[2].label, /已等待　2 秒/);
  assert.ok(choices.every(choice => !choice.label.includes('hidden-ref')));
  assert.deepEqual(formArguments({ operationRef: { type: 'string' }, acknowledgeTerminal: { type: 'boolean' }, slot: { type: 'integer' } },
    [['operationRef', choices[1].value], ['acknowledgeTerminal', 'false'], ['slot', '0']]),
  { operationRef: 'second-hidden-ref', acknowledgeTerminal: false, slot: 0 });
});

test('物品与操作分页保留原筛选条件，只在后续请求传递游标', () => {
  for (const args of [
    { intent: 'items', query: '石', limit: 2 },
    { intent: 'list', roleRef: 'hidden-role', includeFinished: false, limit: 3 }
  ]) {
    const next = nextPageArguments(args, { data: { nextCursor: 'next-hidden-cursor' } });
    assert.deepEqual(next, { ...args, cursor: 'next-hidden-cursor' });
    assert.ok(!Object.hasOwn(args, 'cursor'));
    assert.equal(nextPageArguments(args, { data: { nextCursor: null } }), null);
  }
});

test('结果确认、实际改变和分页完整性均保留业务反馈', () => {
  const text = playerResultText({ kind: 'result', outcome: 'achieved', data: {
    operation: { ref: 'hidden', state: 'completed', outcome: 'achieved', data: { waitedMs: 10 } },
    acknowledged: true, changed: false, complete: false, truncated: true
  } });
  for (const fact of ['结果已确认　是', '操作状态已改变　否', '结果已全部显示　否', '还有后续结果　是']) assert.ok(text.includes(fact), fact);
});

test('动态名称保留具体未展开状态和已知文字，机器表达式留在API', () => {
  const cases = [
    [{ type: 'translatable', key: 'item.minecraft.stone', fallback: '石料 %s', arguments: [{ type: 'string', value: '一号' }] }, ['翻译名称尚未展开', '石料 %s', '一号']],
    [{ type: 'keybind', key: 'key.jump' }, ['按键名称尚未展开']],
    [{ type: 'score', name: 'Alex', objective: 'points' }, ['计分名称尚未展开']],
    [{ type: 'selector', selector: '@p', separator: { content: { type: 'text', text: '与' }, siblings: [] } }, ['实体名称尚未展开', '分隔文字“与”']],
    [{ type: 'nbt', path: 'Inventory[0].id', interpret: true, source: { type: 'entity', entity: '@s' }, separator: null }, ['游戏数据名称尚未展开']],
    [{ type: 'nbt', path: 'name', interpret: false, source: { type: 'block', block: '1 2 3' }, separator: null }, ['游戏数据名称尚未展开']],
    [{ type: 'nbt', path: 'name', interpret: false, source: { type: 'storage', storage: 'example:names' }, separator: null }, ['游戏数据名称尚未展开']]
  ];
  for (const [content, expected] of cases) {
    const text = playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'resolved', slot: 9,
      item: { id: 'minecraft:stone', count: 1, customNameStatus: 'observed', customName: { content, siblings: [] } } } });
    for (const fact of /** @type {string[]} */ (expected)) assert.ok(text.includes(fact), fact);
    assert.ok(!text.includes('名称文本尚无法显示'));
    for (const hidden of ['item.minecraft.stone', 'key.jump', 'Inventory[0].id', '@p', '@s', 'example:names', 'points']) assert.ok(!text.includes(hidden), hidden);
  }
});

test('全部内置默认组件均有业务名称，嵌套食物与工具属性未被省略', async () => {
  const source = JSON.parse(await readFile(new URL('../var/item-rules/1.21.1/items-1.21.1.json', import.meta.url), 'utf8'));
  const samples = new Map();
  for (const item of source.items) for (const [name, value] of Object.entries(item.components)) if (!samples.has(name)) samples.set(name, value);
  const names = ['属性修饰', '旗帜图案', '蜜蜂', '桶中生物', '收纳袋内容', '已装填弹药', '容器内容', '已损耗耐久', '调试棒状态', '附魔光效', '附魔', '耐火', '烟花', '食物', '唱片', '描述', '地图颜色', '地图装饰', '最大耐久', '最大堆叠', '不祥之瓶等级', '陶罐装饰', '药水', '稀有度', '已解锁配方', '修理费用', '储存附魔', '迷之炖菜效果', '工具', '书本内容'];
  const text = playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'known', item: { defaultComponents: Object.fromEntries(samples) } } });
  assert.equal(samples.size, names.length);
  for (const name of names) assert.ok(text.includes(name), name);
  const nested = playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'known', item: { defaultComponents: {
    'minecraft:food': { nutrition: 4, saturation: 2.4, can_always_eat: false, eat_seconds: 1.6, using_converts_to: { id: 'minecraft:bowl' }, effects: [{ effect: { id: 'minecraft:poison', duration: 80, amplifier: 1, ambient: false, show_particles: true, show_icon: false }, probability: 0.5 }] },
    'minecraft:tool': { rules: [{ blocks: ['minecraft:stone'], speed: 8, correct_for_drops: true }], damage_per_block: 2 },
    'minecraft:attribute_modifiers': { modifiers: [{ type: 'minecraft:generic.attack_damage', id: 'minecraft:base_attack_damage', amount: 6, operation: 'add_value', slot: 'mainhand' }] }
  } } } });
  for (const fact of ['进食秒数　1.6', '持续时间　80', '效果等级　1', '显示粒子　是', '概率　0.5', '速度　8', '可以获得掉落物　是', '每个方块的耐久消耗　2', '数值　6', '增加固定值', '主手']) assert.ok(nested.includes(fact), fact);
});
