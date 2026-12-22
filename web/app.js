import { noticeText, createApi, createPlayerEventClient, createOperationLookup, ApiError, element, message, node, stateLabel as label, intentLabel, toolLabel, argumentLabel, argumentOptions, operationChoices, worldFields, formArguments, nextPageArguments, playerResultText, managementResultText, merchantOfferText } from './shared.js';
let ended = false, busy = false, refreshPending = false, generation = 0, currentPanel = 'overview';
let operationPinned = false, operationRevision = 0, operationView = '', toolRevision = 0;
let eventsLive = false, eventOperationsPending = false;
/** @type {string|null} */ let requestCursor = null;
const api = createApi(() => { stop(); location.replace('/'); });
const status = element('#status'), roleSelect = /** @type {HTMLSelectElement} */ (element('#role'));
const lookupOperation=createOperationLookup({
  view:()=>ended?null:{generation,roleRef:roleSelect.value},
  get:path=>api.get(path),display:result=>show('#operation-result',playerResultText(result))
});
const toolSelect = /** @type {HTMLSelectElement} */ (element('#tool')), intentSelect = /** @type {HTMLSelectElement} */ (element('#intent'));
/** @type {any[]} */ let roles = [];
/** @type {any[]} */ let specs = [];
/** @type {any[]} */ let capabilities = [];
/** @type {any[]} */ let knownOperations = [];
/** @type {string|undefined} */let replaceableRef;
/** @type {any} */ let session = null;
/** @type {ReturnType<typeof import('./viewer.js').createViewerPanel>|null} */ let viewer = null;
/** @type {Map<string,HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>} */ const fields = new Map();
/** @type {ReturnType<typeof setInterval>|undefined} */ let interval;
/** @type {ReturnType<typeof setTimeout>|undefined} */ let eventRefreshTimer;
const events = createPlayerEventClient({ origin: location.origin,
  authorize: async () => {
    const current = await api.get('/api/session');
    session = current.session; api.setCsrf(session.csrfToken); return session.csrfToken;
  },
  onSnapshot: snapshot => {
    clearNotice();
    updateRole(snapshot.roles[0]); operationRevision++;
    if (!operationPinned) renderOperations(snapshot.operations[0], roleSelect.value);
    queueEventRefresh();
  },
  onEvent: event => {
    if(event.type==='WORLD_NOTICE'){
      const banner=/** @type {HTMLElement} */(element('#game-notice'));
      banner.textContent=event.data.role.name+' · '+noticeText(event.data.notice);
      banner.hidden=false;
      return;
    }
    operationRevision++;
    if (event.type === 'BOT_LIFECYCLE'){
      if(!event.data.connection.ready)clearNotice();
      updateRole({ ...event.data.role, ...event.data.connection });
    }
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
  const selected=previous.roleRef===roleSelect.value;
  roles[index] = { ...previous, ...value };
  if (option) { option.value = roles[index].roleRef; option.textContent = value.name + ' · ' + label(roles[index].state); }
  if (selected&&previous.roleRef!==roles[index].roleRef)clearRoleView();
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
    const revision=generation;
    try { await action(); } catch (error) { if(revision===generation)report(error); } finally { value.disabled = false; } }); return value;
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
/** @param {string} kind @param {string} name @param {unknown} args @param {()=>boolean} [selected] */
async function submit(kind, name, args, selected) {
  const requestId = crypto.randomUUID(),revision=generation;
  const current=()=>!ended&&(kind!=='player'||generation===revision)&&(!selected||selected());
  const notice=selected?element('#tool-status'):status;
  notice.textContent = '正在提交请求…';
  try {
    const response = await api.post('/api/' + kind + '/call', { requestId, name, arguments: args });
    if(current())notice.textContent = kind === 'player' && response.result.kind === 'accepted' ? '请求已受理，后续结果请查询操作。' : '请求结果已返回。';
    return { requestId, result: response.result };
  } catch (error) {
    if(current()){
      notice.textContent = message(error);
      if (error instanceof ApiError && error.outcomeUnconfirmed) notice.textContent += ' 请在请求记录中查询原请求。';
    }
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
  replaceableRef=page.replaceableRef;
  const controls = node('div');
  controls.append(node('p', cursor ? '返回第一页查看进行中和最近的操作。' : '进行中的操作优先显示，状态自动刷新。', 'muted'));
  if (page.nextCursor) controls.append(button('下一页操作', () => loadOperations(roleRef, page.nextCursor)));
  if (cursor) controls.append(button('返回操作第一页', () => loadOperations(roleRef, null)));
  container.append(controls);
  if (!operations.length) container.append(node('p', '当前会话没有保留操作。', 'empty'));
  const choices = operationChoices(operations);
  for (const [index, operation] of operations.entries()) {
    const row = node('div'); row.append(node('p', choices[index].label));
    row.append(button('查询', () => lookupOperation(roleRef,operation.ref)));
    if (['queued', 'running'].includes(operation.state)) row.append(button(operation.state === 'queued' ? '取消' : '中断', async () => {
      if(roleRef!==roleSelect.value||ended)return;
      await submit('player', 'control_operations', { intent: operation.state === 'queued' ? 'cancel' : 'interrupt', roleRef, operationRef: operation.ref }); await refresh();
    }));
    container.append(row);
  }
  for(const name of ['operationRef','replaceOperationRef']){
    const selected=fields.get(name);
    if(selected instanceof HTMLSelectElement)populateOperations(selected,selected.required);
  }
}
/** @param {HTMLSelectElement} select @param {boolean} required */
function populateOperations(select, required) {
  const previous = select.value; select.replaceChildren();
  const replacing=select.name==='replaceOperationRef';
  const firing=toolSelect.value==='combat'&&intentSelect.value==='release';
  const empty = document.createElement('option'); empty.value = ''; empty.textContent = replacing?'不替换，正常排队':
    firing?'使用已装箭的弩':toolSelect.value==='read_content'?'按槽位读取':toolSelect.value==='query_rules'?'按工作站类型查看固定规则':required?'请选择操作':'当前执行中的操作'; select.append(empty);
  const available=operationChoices(knownOperations,replacing,replaceableRef);
  const releasing=toolSelect.value==='control_operations'&&intentSelect.value==='release_item';
  const choices=releasing||firing?available.filter((_,index)=>{
    const operation=knownOperations[index];
    return releasing&&operation.state==='running'||operation.state==='completed'&&operation.outcome==='achieved';
  }):available;
  for (const choice of choices) {
    const option = document.createElement('option'); option.value = choice.value;
    option.textContent = choice.label; select.append(option);
  }
  if (!previous) return;
  // 翻页与同角色的状态刷新不能把指定操作改成“当前执行中的操作”。切换角色会重建表单。
  if (!choices.some(choice => choice.value === previous)) {
    const pinned = document.createElement('option'); pinned.value = previous;
    pinned.textContent = replacing?'原选操作（未列在当前运行项中）':'已选操作（不在当前页）'; select.append(pinned);
  }
  select.value = previous;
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
  const spec = specs.find(value => value.name === toolSelect.value); intentSelect.replaceChildren();
  for (const branch of spec?.inputSchema.oneOf ?? []) {
    const option = document.createElement('option'); option.value = branch.properties.intent.const;
    const capability = capabilities.find(value => value.name === spec.name)?.intents.find((/** @type {any} */ value) => value.intent === option.value);
    option.textContent = intentLabel(option.value, spec.name) + (capability?.implementation === 'implemented' ? '' : ' · 暂不可用');
    intentSelect.append(option);
  }
  fillArguments();
}
function selectedBranch(){
  const schema=specs.find(tool=>tool.name===toolSelect.value)?.inputSchema;
  const branch=schema?.oneOf.find((/** @type {any} */ entry)=>entry.properties.intent.const===intentSelect.value);
  if(!branch)return branch;
  if(toolSelect.value==='observe_world')return {...branch,properties:worldFields(schema,branch)};
  if(!['operate_block','manage_inventory'].includes(toolSelect.value))return branch;
  const properties={...branch.properties};
  for(const [key,rule] of Object.entries(schema.properties)){
    if(key==='intent'||!Object.hasOwn(properties,key))continue;
    properties[key]=properties[key].const==='up'?{enum:['up']}:rule;
  }
  return {...branch,properties};
}

function clearToolResult(){
  toolRevision++;
  for(const id of ['#tool-result','#tool-status','#tool-pages'])element(id).replaceChildren();
}

/** @typedef {{item:string,count:number,likeSlot?:number}} GridItem */
/** @type {null|(()=>{grid?:(GridItem|null)[],disabledSlots?:number[]})} */
let readCrafterLayout=null;

/** 3×3 与菜单顺序一致。每个格子保留各自的输入，切换配置方式时重建九格。
 * @param {Element} container @param {Record<string,any>} properties @param {()=>void} changed */
function crafterSlots(container,properties,changed){
  const source=node('div'),title=document.createElement('label'),mode=document.createElement('select');
  title.textContent='配置方式';title.htmlFor=mode.id='crafter-mode';mode.name='crafterMode';
  mode.add(new Option('按格启停','slots'));
  if(properties.disabledSlots?.type==='array')mode.add(new Option('指定全部停用格','disabled'));
  if(properties.grid?.type==='array'){
    mode.add(new Option('九格布料','grid'));
    if(properties.disabledSlots?.type==='array')mode.add(new Option('布料并指定全部停用格','both'));
  }
  mode.value='slots';source.append(title,mode);
  const box=document.createElement('fieldset'),legend=document.createElement('legend');
  box.className='crafter-slots';legend.textContent='自动合成器槽位';
  const value=document.createElement('input');value.type='hidden';value.name='slots';
  const grid=node('div'),help=node('p','','muted'),editors=node('section');
  box.append(legend,value,grid,help,editors);container.append(source,box);
  fields.set('slots',value);

  function build(){
    const partial=mode.value==='slots',materials=mode.value==='grid'||mode.value==='both';
    const switches=mode.value==='disabled'||mode.value==='both';
    value.disabled=!partial;value.value='{}';
    grid.replaceChildren();editors.replaceChildren();
    grid.className=materials?'tabs':'';
    help.textContent=materials?'选择格子填写物品 ID 和目标数量。空格会清空。'+
      (switches?'未停用的格子会全部启用。':'有原料的格子会启用，其他格子的开关保持不变。'):
      partial?'保持的格子不会调整。':'只停用选中的空格。未选停用时，全部九格都会启用。';
    /** @type {HTMLSelectElement[]} */const toggles=[];
    /** @type {ReturnType<typeof crafterCell>[]} */const cells=[];
    /** @param {number} index */
    function select(index){
      cells.forEach((cell,i)=>{
        cell.editor.hidden=cell.editor.disabled=i!==index;
        cell.button.setAttribute('aria-pressed',String(i===index));
      });
    }
    for(let i=0;i<9;i++){
      if(materials){
        const cell=crafterCell(i,switches,properties.grid.items.properties,()=>select(i));
        grid.append(cell.button);editors.append(cell.editor);cells.push(cell);
      }else{
        const label=document.createElement('label'),choice=document.createElement('select');
        label.textContent='槽 '+i;
        if(partial)choice.add(new Option('保持',''));
        choice.add(new Option('启用','on'));choice.add(new Option('停用','off'));
        choice.value=partial?'':'on';toggles.push(choice);label.append(choice);grid.append(label);
        if(partial)choice.addEventListener('change',()=>{
          const entries=toggles.flatMap((entry,index)=>entry.value===''?[]:[[index,entry.value==='on']]);
          value.value=JSON.stringify(Object.fromEntries(entries));
        });
      }
    }
    select(0);
    readCrafterLayout=partial?null:()=>{
      const disabledSlots=materials?cells.flatMap((cell,i)=>cell.off()?[i]:[]):
        toggles.flatMap((toggle,i)=>toggle.value==='off'?[i]:[]);
      return {...(materials?{grid:cells.map(cell=>cell.read())}:{}),...(switches?{disabledSlots}:{})};
    };
  }
  mode.addEventListener('change',()=>{build();changed();});
  build();
}

/** @param {number} index @param {boolean} switches
 * @param {{item:{pattern:string,maxLength:number},count:{minimum:number,maximum:number},likeSlot:{minimum:number,maximum:number}}} rules
 * @param {()=>void} select */
function crafterCell(index,switches,rules,select){
  const button=document.createElement('button'),editor=document.createElement('fieldset');
  button.type='button';button.addEventListener('click',select);
  editor.append(node('legend','槽 '+index));
  /** @param {string} name @param {string} caption */
  function control(name,caption){
    const label=document.createElement('label'),input=document.createElement('input');
    input.name='crafter-'+name+'-'+index;label.textContent=caption;label.append(input);editor.append(label);
    return input;
  }
  const item=control('item','物品 ID（留空清空此格）');
  const itemId=new RegExp(rules.item.pattern,'u');
  item.maxLength=rules.item.maxLength;item.placeholder='例如 oak_planks';item.spellcheck=false;
  const count=control('count','目标数量（1 至 99）');
  count.type='number';count.min=String(rules.count.minimum);count.max=String(rules.count.maximum);count.step='1';
  const like=control('likeSlot','同组件样本槽（可选，合成器 0 至 8，背包 9 至 44）');
  like.type='number';like.min=String(rules.likeSlot.minimum);like.max=String(rules.likeSlot.maximum);like.step='1';
  const toggle=switches?control('off','停用此空格 '):null;
  if(toggle)toggle.type='checkbox';
  const off=()=>toggle?.checked===true;
  function update(){
    const filled=item.value!=='';
    if(toggle)toggle.disabled=filled;
    item.disabled=off();
    count.disabled=like.disabled=!filled;count.required=filled;
    if(!filled){count.value='1';like.value='';}
    const state=off()?'停用':filled?(count.value||'?')+' 件':'空';
    button.textContent='槽 '+index+' · '+state;
    button.title=filled?item.value+' × '+count.value:state;
    button.setAttribute('aria-label','槽 '+index+'，'+button.title);
  }
  item.addEventListener('input',update);count.addEventListener('input',update);
  toggle?.addEventListener('change',update);update();
  /** @returns {GridItem|null} */
  function read(){
    if(!item.value)return null;
    const id=item.value,n=Number(count.value),sample=Number(like.value);
    let error='';
    if(off())error='有目标原料的格子不能停用。';
    else if(id.length>item.maxLength||!itemId.test(id))error='请填写有效的物品 ID。';
    else if(!Number.isInteger(n)||n<rules.count.minimum||n>rules.count.maximum)error='目标数量应为 1 至 99 的整数。';
    else if(like.validity?.badInput||!Number.isInteger(sample)||sample<rules.likeSlot.minimum||sample>rules.likeSlot.maximum)
      error='样本槽应为 0 至 44 的整数。';
    if(error){select();throw new Error('槽 '+index+'，'+error);}
    return {item:id,count:n,...(like.value===''?{}:{likeSlot:sample})};
  }
  return {button,editor,off,read};
}

function fillArguments() {
  clearToolResult();
  const branch=selectedBranch();
  const container = element('#arguments'); container.replaceChildren(); fields.clear();readCrafterLayout=null;
  const capability = capabilities.find(value => value.name === toolSelect.value)?.intents.find((/** @type {any} */ value) => value.intent === intentSelect.value);
  const workstation = toolSelect.value === 'operate_workstation';
  const cutting = workstation && intentSelect.value === 'process';
  const configuring = workstation && intentSelect.value === 'configure';
  const reading=toolSelect.value==='read_content';
  const settingRules=toolSelect.value==='set_notification_rules';
  const eating = toolSelect.value === 'use_item' && intentSelect.value === 'eat';
  const defending=toolSelect.value==='use_item'&&intentSelect.value==='defend';
  const sustaining=defending||toolSelect.value==='use_item'&&intentSelect.value==='sustain';
  const fishing=toolSelect.value==='collect_resources'&&intentSelect.value==='fish';
  const casting=fishing||toolSelect.value==='use_item'&&intentSelect.value==='cast';
  const reeling=toolSelect.value==='use_item'&&intentSelect.value==='reel';
  const melee=toolSelect.value==='combat'&&['attack','fight'].includes(intentSelect.value);
  const ranged=toolSelect.value==='combat'&&['load','charge','release','projectile'].includes(intentSelect.value);
  const firing=ranged&&intentSelect.value==='release';
  const petPose=toolSelect.value==='interact_entity'&&intentSelect.value==='interact';
  const taming=toolSelect.value==='interact_entity'&&intentSelect.value==='tame';
  const breeding=toolSelect.value==='interact_entity'&&intentSelect.value==='breed';
  const merchant=toolSelect.value==='access_object'&&intentSelect.value==='offers';
  const trade=toolSelect.value==='trade'&&intentSelect.value==='execute';
  const parentLabels=/** @type {Record<string,string>} */({entityRef:'亲本一的实体引用',mateRef:'亲本二的实体引用'});
  const entityCare=petPose||taming||breeding||toolSelect.value==='interact_entity'&&['care','equipment','display'].includes(intentSelect.value);
  const careItem=intentSelect.value==='care'?'剪刀':intentSelect.value==='equipment'?'鞍':taming?'驯服物品':breeding?'小麦':'物品';
  const releasing=toolSelect.value==='control_operations'&&intentSelect.value==='release_item';
  const usingItem=toolSelect.value==='use_item'&&intentSelect.value==='use';
  const treating=usingItem||toolSelect.value==='operate_block'&&intentSelect.value==='treat';
  const stocking=toolSelect.value==='manage_inventory'&&['organize','restock'].includes(intentSelect.value);
  const dropping=toolSelect.value==='manage_inventory'&&intentSelect.value==='drop';
  const writing=toolSelect.value==='write_content';
  const building=toolSelect.value==='build',illuminating=building&&intentSelect.value==='illuminate';
  const supply=toolSelect.value==='collect_resources'&&intentSelect.value==='food';
  const gathering=toolSelect.value==='collect_resources'&&intentSelect.value==='gather';
  const pickup=toolSelect.value==='collect_resources'&&['items','experience'].includes(intentSelect.value);
  const arranging = toolSelect.value === 'manage_inventory' && intentSelect.value === 'arrange';
  const classifying = toolSelect.value === 'inspect_inventory' && intentSelect.value === 'classify';
  const condition = toolSelect.value === 'wait_for' && intentSelect.value === 'condition';
  const redstone = toolSelect.value === 'operate_block' && intentSelect.value === 'redstone';
  const rest=toolSelect.value==='operate_block'&&['sleep','spawn_point'].includes(intentSelect.value);
  const entities = toolSelect.value === 'observe_world' && intentSelect.value === 'entities';
  const scanning = entities || toolSelect.value === 'observe_world' && intentSelect.value === 'blocks';
  const walking = intentSelect.value === 'reach' || intentSelect.value === 'route_preview';
  const rules = toolSelect.value==='query_rules';
  const recipes = rules && intentSelect.value === 'recipes';
  const materials = rules && intentSelect.value === 'materials';
  const resolving=toolSelect.value==='observe_world'&&intentSelect.value==='resolve';
  const region=toolSelect.value==='observe_world'&&intentSelect.value==='region';
  const lighting=toolSelect.value==='observe_world'&&intentSelect.value==='lighting_preview';
  const help = toolSelect.value==='observe_world'&&intentSelect.value==='build_preview'?
    '查看单次放置的候选格与参考面。默认向外 8 格、上下各 8 格，核对 4.5 格内的触及和可见条件，排除危险与占位。默认最多 20 个候选，预览不会施工。':
    lighting?
    '从当前脚格向外查看半径 3 至 24 格的圆形区域，默认 8 格。火把间距默认 5 格。只在实测方块光为 0、支撑和占位均已核实的暗点估算火把用量，不放置或合成。':
    region?
    '中心留空时使用当前脚格，也可一起填写三个坐标。水平半径 4 至 24 格，默认 12 格，垂直查看上下各 14 格。每页最多 8 列。被遮挡的位置保持未知。':
    toolSelect.value==='observe_world'&&intentSelect.value==='danger'?
    '查看真实生命、饥饿、脚部方块、支撑和脚位 8 格内可见的潜在威胁。未确认的范围不能判为低危险。':
    resolving?
    '选实体时填写种类 ID，可按可见名称筛选，默认半径 8 格。选方块时填写 ID 和中心坐标，默认只查该格，半径最多 4 格。多个匹配时显示两个候选，可明确指定选最近的目标。':
    toolSelect.value==='navigate'&&intentSelect.value==='pearl'?
    '使用现有末影珍珠前往 2 至 50 格内的目标，Y 填整数脚位。按可能扣除 5 点生命检查保留值，确认沿途净空和落点地面后才使用。实际落点可能偏离目标。':
    toolSelect.value==='navigate'&&intentSelect.value==='portal'?
    '指定下界传送门内底格的 X、Y、Z，或留空查找脚位同层 4 格内的门。可选目标维度，原地通行时须已在门内。抵达以服务器同步的新维度和出口位置为准。':
    toolSelect.value==='navigate'&&intentSelect.value==='follow'?
    '填实体引用，或在“最近的种类”中填 cow 等实体 ID 并可按可见名称筛选。进入保持距离后继续跟随原目标。可指定连续保持时长，或用“停止持续行为”结束。':
    toolSelect.value==='navigate'&&intentSelect.value==='patrol'?
    '巡逻中心坐标全部留空时取当前脚位，也可以填写完整坐标。在指定半径内沿四个路标巡逻。先到西北角，返回西北角计一圈。圈数留空时持续到停止或期限结束。':
    toolSelect.value==='navigate'&&intentSelect.value==='flee'?
    '填 1 至 16 个实体引用或一种实体 ID，二选一。与每个目标都拉开指定距离后站稳。按种类选取时也会纳入新出现的同类。':
    toolSelect.value==='control_operations'&&intentSelect.value==='stop_behavior'?
    '选择正在跟随、逃离、巡逻或持续战斗的操作，留空只停止本角色正在运行的持续行为，不取消其他排队动作。':
    ranged&&intentSelect.value==='load'?'用主手给普通弩装一支普通箭。弩里已有普通箭时无需再装。指定箭槽时须与实际取箭顺序一致。':
    ranged&&intentSelect.value==='charge'?'默认用普通弓，可选三叉戟。蓄满后最多保留到操作期限，默认保留 15 秒。选择原操作出手，或用“停止使用物品”收回。':
    firing?'选择原来的弓或三叉戟蓄力操作，留空则使用已装箭的弩。请指定一种目标，默认确认发射。收弓请用“停止使用物品”。':
    ranged?'在 16 格内选择实体、最近的一种生物或目标点。实体默认要求命中，坐标只确认发射，指定表面时填整数方块坐标。默认用弓或弩，投掷三叉戟需明确选择。':
    melee?'指定实体引用或一种最近的生物。默认在 8 格内接近原目标，固定站位时只转向。剑可能横扫其他生物时不会出手。'+
      (intentSelect.value==='attack'?'只尝试一次攻击。':'次数和目标生命损失选填一项。都留空时以击败为目标，也可用“停止持续行为”结束。'):
    toolSelect.value==='send_chat'?'发送普通公共聊天消息，最多 256 个 UTF-16 码元。可等待服务端发回本人的原文。':
    merchant?'填写可见商人的实体引用，或在 1 至 16 格内寻找最近的村民或流浪商人，默认半径 8 格。固定站位时不会走近。访问完成后，选择本次操作查询普通报价。':
    trade?'选择原报价，或直接指定每笔所得和支付物。单项件数和交易次数默认各为 1。每笔条款须完全一致，投入上限按全部交易的两种支付物合计。':
    toolSelect.value==='access_object'&&intentSelect.value==='workstation'?
    '填写信标或自动合成器坐标。角色会按需接近，读取信标设置或合成器九格、开关与预览后关窗。随后在游戏规则的工作站中选择这次操作。':
    toolSelect.value==='access_object'&&intentSelect.value==='content'?
    '填写普通箱或陷阱箱坐标和箱内槽号，页码从 1 开始。角色取到书页后会关窗，可在游戏文本与文档中选这次操作查看正文。打开陷阱箱会触发红石。':
    toolSelect.value==='access_object'&&intentSelect.value==='container'?
    '填写普通箱或陷阱箱坐标。角色会按需接近、打开并读取箱子，随后关窗。不会移动箱内物品。打开陷阱箱会触发红石。':
    dropping?'填写背包或快捷栏的来源槽 9 至 44 和物品 ID。选择指定件数或该槽全部。每次只丢弃一件，库存和本人统计均确认后才继续。':
    supply?'填写普通食物 ID，选择本次净增件数、最终库存件数或目标饥饿值。三项留空时至少取得 1 件。仅填写目标饥饿值时会进食。默认允许已有食物及附近掉落，制作面包需要明确允许使用小麦。':
    illuminating?'以当前脚格或完整中心坐标检查圆形区域。默认水平半径 8 格、上下各 6 格、方块光至少 1、火把间距 5 格。上下半径填 0 只检查该层。允许制作时缺火把可在工作台制作，遮挡与未同步位置单独计数。':
    building&&intentSelect.value==='blueprint'?'填写原点，再用 JSON 数组列出目标方块。dx、dy、dz 是相对原点的格数。角色自行选择放置顺序，不会挖除原有方块。保护格使用世界坐标。':
    building&&intentSelect.value==='shelter'?'从西北下角开始搭建实心墙与屋顶，保留两格高的入口。宽和长为 3 至 6 格，高为 3 至 5 格，默认 3 格。下方需要完整的地基。':
    building&&intentSelect.value==='fence'?'从西北下角开始，沿矩形边界围一圈木栅栏。请准备连续的地基，宽和长为 3 至 6 格。角色会检查每一段连接。':
    gathering?'填写目标物品和允许挖掘的方块 ID。默认净增 1 件，可改填最终库存。默认以脚下为中心搜索 4 格，指定坐标后默认只采这一格。每批最多挖掘 32 格，挖除和入包分别确认。工具用后会尝试归还，自动拾取可能超量。':
    pickup?(intentSelect.value==='items'?
      '默认至少拾取 1 件物品，也可按掉落物堆数计算。可用物品 ID 筛选，也可选择槽 9 至 45 中的物品作为组件样本。':
      '默认至少吸收一次经验球，也可按新增经验点数或提升的等级数计算。用于修复装备的经验不计入新增经验点。')+
      '以起始脚位为中心寻找可见目标，半径 1 至 16 格，默认 8 格。可指定实体引用。固定站位时不会走近目标。自动拾取可能超量，要求精确数量时会在行动前停止。':
    stocking ? (intentSelect.value==='organize'?'把清单中超出目标保留量的物品存入容器，目标为 0 时存入全部。':'从容器补足清单里的目标数量，已有物品超过目标时不退回。')+
    '填写已打开的窗口引用或箱子坐标。玩家区和容器区都用窗口槽号，不填时使用整区。单箱从 27 起是玩家区，双箱从 54 起是玩家区。可用 likeSlot 区分组件。' :
    arranging ? '列出参与排列的所有槽位，保持每种物品总量不变。示例将槽 9 的两个面包移到空槽 36。同名物品的组件不同时，用 likeSlot 指定排列前的样本槽。自身背包和快捷栏使用槽 9 至 44。已打开容器时，填写窗口引用。也可填写箱子的 X、Y、Z 坐标，角色会接近、排列后关窗。箱内和背包都用窗口槽号，单箱从槽 27 起是背包，双箱从槽 54 起是背包。' :
    settingRules ? (intentSelect.value==='replace'?
      '只替换选中类别。输入方块或生物 ID，用逗号分隔。输入 [] 清空这一类，另一类保留。':
      '选择关注类别和增加或移除操作。输入一个或多个 ID，用逗号分隔。每类最多保留 64 个。') :
    toolSelect.value==='get_game_context'&&intentSelect.value==='notifications' ?
      '查看当前角色的关注规则和最近 16 条可见记录。切换世界后保留规则，清空旧记录。' :
    reading&&intentSelect.value==='visible_text' ? '填写告示牌的方块坐标，或选择近期消息、记分板、玩家列表、当前窗口标题。读取不会移动或打开窗口。' :
    writing&&intentSelect.value==='edit' ? '填写书与笔所在的背包槽号（9 至 45）和完整的单页正文。默认第 1 页。可改写已有页或紧接末页追加一页，空正文会保存空白页。' :
    writing&&intentSelect.value==='sign' ? '先读完书与笔，再填写原槽号和书名。签名以当前角色为作者，成书后不能再改写。' :
    reading&&intentSelect.value==='document' ? '选取已取得书页的访问操作，或按槽号和页码读取背包或当前窗口的书籍。窗口槽位需填窗口引用。' :
    reading&&intentSelect.value==='chat' ? '从当前连接最近收到的消息中筛选，按接收顺序显示。可指定来源、回溯时长和最多条数。' :
    classifying ? '按物品 ID 和有效组件分组。默认查看背包、快捷栏和副手。查看已打开的容器时，请填写当前窗口引用。排列时可用同一窗口内的样本槽区分同名物品。' :
    eating ? '从背包、快捷栏或副手选择已有食物。填写进食份数或目标饥饿值，两项都留空时吃一份。汤类和金苹果需指定食物 ID。汤类核对归还的空碗，金苹果另核对新增效果。允许饥饿值已满时进食只适用于点名的一份金苹果，不填写饥饿目标。' :
    casting ? '填写水面方块的 X、Y、Z，或全部留空自动选择水平距离 3 至 8 格的静水。可指定鱼竿来源槽（9 至 45），或只用手持鱼竿。'+
      (fishing?'角色会抛竿、等待咬钩并收竿。只统计已入包的目标战利品，默认 1 件。抛竿上限默认等于目标件数。':
        '抛竿后保留浮漂。需要收回时请选择“收竿”。'):
    reeling ? '收回当前角色的浮漂。可指定主手或副手，留空时沿用抛竿的手。请查看背包确认鱼获。':
    defending ? '使用已有盾牌举盾，默认持续 1000 毫秒。可以指定手、来源槽或仅用当前手持。提前结束可选“停止使用物品”。':
    sustaining ? '支持普通望远镜和盾牌。可指定来源槽，或只用已拿在手里的物品。持续时长须短于操作期限，留空时持续到选择“停止使用物品”或期限届满。' :
    condition ? '选择要等到的游戏状态。数值默认要求至少达到目标值。时刻按一天中的 0 至 23999 刻填写，结束值小于起始值时，区间跨过 0 刻。' :
    entities ? '从角色眼位观察附近可见实体。可按分类、种类 ID 和可见名称精确筛选。长方体和圆柱体还需填写上下半径。' :
    toolSelect.value === 'observe_world' && intentSelect.value === 'entity' ? '填写附近实体结果中的引用，重新确认当前角色能否看见同一实体。' :
    scanning ? '以目标格为中心观察附近方块。球体上下半径与水平半径相同，其他形状请填写上下半径。方块 ID 和关键词只能选填一项。' :
    toolSelect.value === 'observe_world' && intentSelect.value === 'interaction' ? '检查角色从当前眼位能否触及目标和指定面，查看是否需要转向。查询不会实际交互。' :
    walking ? '水平到达半径默认为 0.2 格。步行填写目标脚位，高度以半格为单位。到达水中可从岸上经浅台入水，两片深水之间也可经浅台步行。全程水路须从水中出发。逆流时从挡块前的浅台到达同层静水，可沿水道连续转直角弯。丁字口两侧等高汇流或两条直支流的水源到交点相差一格时，选择目标一侧的静水浅台，可在支流水源再转一个直角。深槽只允许表层有缓流。下潜须在静水中，保持普通重力且无缓降。水底目标还需要足够时长的水下呼吸或潮涌能量。乘矿车须先上车，填写末端断电制动轨的坐标。' +
      '驾驶普通木船或运输船须独自坐在首位，沿同层静水直航、转向或折返，最多 12 格。直航遇到整块或占道实体时可尝试绕行。直航途中可沿原船速尝试一次改道，预计停点被占时停止推进。转向时须给船头和两舷留出空间。X、Z 填目标船底中心，Y 填水源格的整数高度。' +
      '骑普通马、驴、骡、骷髅马或僵尸马时填写终点蹄位。沿 X 或 Z 轴正对台沿，可交替升降。可在中间平台停稳后转一至两次直角，每段直道至少跨过一级。每级高一格，中间台面或沟底至少留两格停步。可沿泥土、草方块、石头和木板等普通整块表面行进。含绕行在内最多 12 格。骆驼目前仅支持已对准方向的同高直线，长度最多 3 格。' +
      (intentSelect.value === 'reach' ? '仅乘矿车时可选按下发车按钮。前往目标时会按当前环境重新寻路。' : '路线预览不会移动角色、驾驶木船或按下按钮。') :
    releasing ? '可停止进食、望远镜、举盾或蓄力。按原蓄力操作收弓或收回三叉戟时只切换快捷栏，不发射。请核对原操作和使用的手。' :
    toolSelect.value === 'observe_world' && intentSelect.value === 'block' ? '填写方块坐标。角色从当前眼位观察，不会移动或转头。被遮挡或尚未加载时会说明原因。' :
    toolSelect.value === 'observe_world' && intentSelect.value === 'workstation' ? '按坐标观察可见的工作站。炉火、瓶位和合成器状态来自方块外观，不会打开窗口。' :
    toolSelect.value === 'observe_world' && intentSelect.value === 'redstone' ? '查看指定坐标的可见红石状态。开关、开合、亮灭和信号强度分别显示。' :
    toolSelect.value==='access_object'&&intentSelect.value==='open' ? '指定箱子、工作台或炉的坐标。可固定站位。窗口从开窗确认起默认保留 30 秒，到期自动关闭。' :
    treating?'填写目标方块的 X、Y、Z。'+(usingItem?'选择处理方式，或只填物品 ID 让角色判断用途。':'选择处理方式，可指定物品 ID。')+
      '可锄耕、修土径、施肥、在末地传送门框嵌眼，或点燃营火和蜡烛。可指定手和来源槽（9 至 45）。选择固定站位后不会走近目标。':
    rest?(intentSelect.value==='sleep'?
      '默认在确认入睡后返回。选择睡到白天时，还要等到天亮并确认离床。可用“起床”提前离床。':
      '默认用床或已充能的重生锚设置个人重生点。选择充能时，用一块萤石给重生锚充能一次。')+
      '填写完整的 X、Y、Z，或在 1 至 16 格内自动寻找可见目标，默认半径 8 格。选择固定站位后不会走近目标。':
    breeding?'给两头成年牛或两只成年羊各喂一份小麦，尝试繁殖一次。填写两个不同的实体引用，或都留空自动选择最近的同种亲本。'+
      '搜索半径 1 至 16 格，默认 8 格。可指定小麦来源槽或仅用当前手持。固定站位时不会走近目标。投喂次数和幼体出现情况分别确认。':
    entityCare?(petPose?'用空手让当前角色驯服的狼、猫或鹦鹉坐下或站起。姿态已符合时不会发送交互。':
      taming?'只尝试驯服一次。成年狼用骨头，成年鹦鹉用小麦种子，物品留空时按物种选择。投喂后即使未驯服，也会消耗一件。':
      intentSelect.value==='care'?'用剪刀为一只羊剪毛。':intentSelect.value==='equipment'?'给一只猪装鞍，消耗一个鞍。':
      '选择一件物品放入空的普通或荧光展示框。')+
      '填写可见实体的引用来锁定目标，或按种类寻找最近目标，半径 1 至 16 格，默认 8 格。固定站位时不会走近目标。'+
      (petPose?'选择仅用当前空手时不会切换手持物品。':'可指定来源槽，或仅用当前手持。'):
     toolSelect.value==='interact_entity'&&intentSelect.value==='mount' ? '填写可见坐骑或载具的实体引用，或按种类在 1 至 16 格内寻找，默认 8 格。矿车中只有普通矿车可以乘坐。未指定种类时只找普通船和普通矿车。运输船只有一个座位，请指定运输船或填写实体引用。骑乘前腾空主手，选择已驯服、已装鞍的成年普通马、驴、骡、骷髅马或僵尸马，或空载的成年骆驼。固定站位时不会走近目标。' :
    toolSelect.value==='interact_entity'&&intentSelect.value==='dismount' ? '直接离开当前载具或坐骑，无需指定实体。未乘坐时不会发送动作。' :
    toolSelect.value==='operate_block'&&intentSelect.value==='wake' ? '直接让所选角色起床，无需填写床位。已醒时不会重复发送。' :
    toolSelect.value==='operate_block'&&intentSelect.value==='plant' ? '填写作物将出现的空格坐标和材料 ID，例如 wheat_seeds。主手从下方支撑的顶面种一株。' :
    toolSelect.value==='operate_block'&&intentSelect.value==='harvest' ? '填写成熟作物的坐标，可指定收获前的方块状态。只挖收这一株，所得请另查背包。' :
    toolSelect.value==='operate_block'&&intentSelect.value==='interact' ? '指定箱子、工作台或炉的坐标。看得见但够不到时，角色会步行到可交互位置。选择固定站位后只在原地转向和交互。' :
    materials ? '按服务器配方 ID 计算原料和整批产量。可填批次数或最少产量。按最少产量计算时，默认不允许多产。' :
    rules && intentSelect.value==='workstation' ? '选择工作站类型查看固定规则，或选择已完成的访问操作查看当时的信标设置、自动合成器布局或商人报价。查询不打开窗口。选择报价后，需在交易表单中另行提交。' :
    recipes ? '查询当前角色从服务器同步的配方。可按产物、原料、工作站或配方 ID 筛选。工作台合成和切石机加工可复用同一角色的对应配方引用。' :
    redstone ? '选择目标机关和操作。角色用主手交互。脉冲从未供能状态开始，按钮使用固有脉宽，拉杆的保持时间和脉冲间隔以毫秒计。' :
    workstation && intentSelect.value === 'craft' ? '填写产物 ID。可以使用已打开的工作台，或同时填写目标 X、Y、Z。允许额外产出件数需配合最少产出件数。材料条件使用配方中的原料下标（从 0 开始），按物品 ID 或背包样本槽 9 至 44 筛选。' :
    configuring ? '填写合成器坐标，按九格位置调整开关或布料。只调整开关时，已有物品的槽位不能停用。选择固定站位时角色留在原地。' :
    cutting ? '填写切石机的目标产物 ID，可指定配方 ID 或同一角色的切石配方引用。每批消耗 1 件原料，默认加工 1 批。按最少产出件数加工时，若整批会多产，请填写允许额外产出件数。原料下标只能为 0，可用物品 ID 或背包样本槽 9 至 44 限定原料。' :
    workstation && intentSelect.value === 'smelt' ? '填写目标产物。可选择装料、确认开始烧炼，或等待本次产物就绪。' :
    workstation && intentSelect.value === 'collect' ? '取回炉内已有的目标产物。可填写件数，留空取回当前全部。' : '请选择角色并填写操作条件。';
  const stationHelp=workstation&&!configuring?' 未指定窗口时，可填写 X、Y、Z 接近可见的指定设施。选择固定站位可禁止移动。':'';
  const replacing=toolSelect.value==='navigate'?'如需停止正在运行的跟随、逃离或巡逻再排入新导航，请选择要替换的操作。留空时正常排队。':'';
  element('#intent-help').textContent = capability?.implementation === 'implemented' ? help+stationHelp+replacing : '此操作当前不可用。';
  /** @type {HTMLButtonElement} */ (element('#execute')).disabled = capability?.implementation !== 'implemented';
  for (const [name, rule] of Object.entries(/** @type {Record<string,any>} */ (branch?.properties ?? {}))) {
    if (name === 'intent' || name === 'roleRef' || name === 'cursor') continue;
    if(configuring&&['grid','disabledSlots'].includes(name))continue;
    if(configuring&&name==='slots'){
      crafterSlots(container,branch.properties,()=>{
        clearToolResult();
        /** @type {HTMLButtonElement} */(element('#execute')).disabled=capability?.implementation!=='implemented';
      });
      continue;
    }
    const required = branch.required?.includes(name)??false;
    const options=dropping&&name==='amountMode'?[{value:'',label:'指定件数'},{value:'all',label:'原槽全部'}]:
      argumentOptions(name,rule,required,eating||treating||sustaining||casting||ranged||entityCare||intentSelect.value==='pearl',entityCare||merchant||trade);
    if((merchant||trade)&&name==='nearest'&&options?.[0]?.value==='')options[0].label='村民或流浪商人';
    if(ranged&&options?.[0]?.value===''){
      if(name==='face')options[0].label='瞄准目标点或生物';
      if(name==='nearest')options[0].label='指定实体引用或坐标';
      if(name==='goal')options[0].label=firing?'确认发射（默认）':'生物确认命中，坐标确认发射';
      if(name==='weapon')options[0].label=firing?'沿用原蓄力或使用预装弩':
        intentSelect.value==='charge'?'普通弓（默认）':intentSelect.value==='load'?'普通弩（默认）':'自动选择弓或弩';
    }
    if(releasing&&name==='hand'&&options?.[0]?.value==='')options[0].label='不限定哪只手';
    if(reeling&&name==='hand'&&options?.[0]?.value==='')options[0].label='沿用抛竿的手';
    if(breeding&&name==='nearest'&&options?.[0]?.value==='')options[0].label='自动选择同种亲本';
    const wrapper = node('div'), title = document.createElement('label');
    const pageText=writing&&name==='text';
    const cells=building&&(name==='blocks'||name==='protect');
    const input = (pageText||cells||arranging && name === 'layout'||stocking&&name==='stock'||workstation&&name==='materials') ? document.createElement('textarea') :
      options || name === 'operationRef' || name==='replaceOperationRef' ? document.createElement('select') : document.createElement('input');
    input.id = 'argument-' + name; input.name = name; input.required = required;
    if (input instanceof HTMLTextAreaElement) {
      input.rows = pageText?10:6;
      if(pageText){input.required=false;input.maxLength=rule.maxLength;}
      input.spellcheck = false;
      input.setAttribute('aria-describedby', 'intent-help');
      input.placeholder = cells?(name==='blocks'?'[{"dx":0,"dy":0,"dz":0,"block":"oak_planks"}]':'[{"x":8,"y":17,"z":10}]'):pageText?'完整的一页，可换行。留空将保存空白页。':
        name==='materials'?(cutting?'{"0":{"item":"stone","likeSlot":9}}':'{"0":{"item":"wheat","likeSlot":9}}'):stocking?'[\n  {"item":"bread","count":8}\n]':'[\n  {"slot":9,"count":0},\n  {"slot":36,"item":"bread","count":2,"likeSlot":9}\n]';
    } else if (input instanceof HTMLInputElement) {
      input.type = rule.type === 'integer' || rule.type === 'number' ? 'number' : 'text';
      if (rule.type === 'integer' || rule.type === 'number') { input.step = rule.type === 'integer' ? '1' : String(rule.multipleOf??'any'); input.min = String(rule.minimum); input.max = String(rule.maximum); }
      else { if (rule.minLength) input.minLength = rule.minLength; if (rule.maxLength) input.maxLength = rule.maxLength; }
      if (stocking&&name==='playerSlots') input.placeholder='例如 27, 28, 29';
      if (stocking&&name==='containerSlots') input.placeholder='例如 0, 1, 2';
      if(ranged&&name==='radius')input.placeholder='默认 16 格';
      if(ranged&&name==='leaseMs')input.placeholder='默认 15000 毫秒，受总期限限制';
      if ((rest||pickup||melee||entityCare||merchant||trade)&&name==='radius') input.placeholder='默认 8 格';
      if ((merchant||trade)&&name==='entityRef')input.placeholder='留空查找最近商人';
      if (trade&&name==='offerRef')input.placeholder='从商人报价中选择或粘贴引用';
      if(trade&&['outputCount','paymentCount','secondPaymentCount'].includes(name))input.placeholder='每笔默认 1 件';
      if(trade&&name==='item')input.placeholder='例如 emerald';
      if(trade&&name==='payment')input.placeholder='例如 wheat';
      if (trade&&name==='tradeExecutions')input.placeholder='默认 1 次，最多 64 次';
      if (trade&&name==='maxInputCount')input.placeholder='两种投入合计，最多 8192 件';
      if (breeding&&(name==='entityRef'||name==='mateRef'))input.placeholder='两项留空自动配对';
      else if (melee&&name==='entityRef')input.placeholder='填写引用或另选最近的种类';
      else if (entityCare&&name==='entityRef')input.placeholder='留空查找最近目标';
      if (supply&&name==='maxBatches') input.placeholder='默认 32';
      if (supply&&name==='radius') input.placeholder='默认 8 格';
      if (building&&name==='item') input.placeholder=illuminating?'普通火把':intentSelect.value==='fence'?'例如 oak_fence':'例如 oak_planks';
      if (illuminating&&name==='radius') input.placeholder='默认 8 格';
      if (illuminating&&name==='verticalRadius') input.placeholder='默认 6 格';
      if (illuminating&&name==='minLight') input.placeholder='默认 1';
      if (illuminating&&name==='minDistanceBetweenTorches') input.placeholder='默认 5 格';
      if (illuminating&&name==='maxBatches') input.placeholder='默认 32';
      if (building&&name==='maxBlocks') input.placeholder=illuminating?'默认 128 支':'默认按全部目标施工';
      if (gathering&&name==='blocks') input.placeholder='例如 dirt, grass_block';
      if (gathering&&name==='item') input.placeholder='例如 dirt';
      if (gathering&&name==='tool') input.placeholder='例如 iron_shovel';
      if (gathering&&name==='radius') input.placeholder='0 至 4 格';
      if (gathering&&name==='maxBlocks') input.placeholder='默认 32';
      if (pickup&&name==='count') input.placeholder='默认 1';
      if (casting&&['x','y','z'].includes(name))input.placeholder='三项留空自动选点';
      if (fishing&&name==='item')input.placeholder='例如 cod 或 minecraft:cod';
      if (fishing&&name==='count')input.placeholder='默认 1 件';
      if (fishing&&name==='maxCasts')input.placeholder='默认等于目标件数';
      if (cutting&&name==='item') input.placeholder='例如 stone_slab';
      if (cutting&&name==='maxExtraOutput') input.placeholder='默认 0 件';
      if (treating&&name==='item') input.placeholder='例如 iron_hoe、bone_meal、ender_eye 或 flint_and_steel';
      if (name==='entityRefs') input.placeholder='多个引用用逗号分隔';
      if ((entities||resolving||intentSelect.value==='flee') && name === 'species') input.placeholder = '例如 cow 或 minecraft:cow';
      if (settingRules && name==='names') input.placeholder='例如 chest, minecraft:barrel 或 cow, minecraft:sheep';
      if (scanning && name === 'names') input.placeholder = '例如 stone, minecraft:dirt';
      if ((eating || supply || classifying || pickup) && name === 'item') input.placeholder = '例如 bread';
      if (eating && name === 'components') input.placeholder = '{"minecraft:food":{"nutrition":5,"saturation":6}}';
      if (sustaining && name === 'durationMs') input.placeholder = defending?'默认 1000 毫秒':'留空持续到主动停止或到期';
    } else if (name === 'operationRef'||name==='replaceOperationRef') populateOperations(input, input.required);
    else if (options) {
      for (const option of options) input.add(new Option(option.label, option.value));
    }
    const caption = toolSelect.value==='navigate'&&name==='dimension'?'目标维度':rules&&name==='operationRef'?'访问设施或商人的操作':
      (merchant||trade)&&name==='entityRef'?'商人实体引用':(merchant||trade)&&name==='nearest'?'商人种类':
      trade&&name==='item'?'每笔所得物品 ID':trade&&name==='outputCount'?'每笔所得件数':
      (cutting||configuring)&&name==='workstation'?'工作站':cutting&&name==='craftBatches'?'加工批次':cutting&&name==='materials'?'切石原料条件':
      toolSelect.value==='access_object'&&name==='workstation'?'设施类型':reading&&name==='operationRef'?'取得书页的操作':
      intentSelect.value==='content'&&name==='slot'?'箱内书籍槽号':illuminating&&name==='item'?'允许的光源':illuminating&&name==='maxBlocks'?'本次最多布设火把数':
      illuminating&&['x','y','z'].includes(name)?'照明中心 '+name.toUpperCase():
      building&&name==='blocks'?'目标方块（JSON 数组）':
      building&&name==='maxBlocks'?'本次最多放置格数':building&&name==='item'?'建筑材料 ID':
      building&&['x','y','z'].includes(name)?'起点 '+name.toUpperCase():walking&&name==='mode'?'到达方式':region&&name==='mode'?'分析内容':resolving&&name==='block'?'方块 ID':resolving&&name==='nearest'?'选择最近目标':
      sustaining&&name==='item'?'使用物品':sustaining&&name==='durationMs'?'持续时长（毫秒）':
      petPose&&name==='operation'?'目标姿态':petPose&&name==='currentHand'?'仅用当前空手':
      breeding&&Object.hasOwn(parentLabels,name)?parentLabels[name]:
      melee&&name==='count'?'攻击次数上限':melee&&name==='radius'?'搜索与追击半径（格）':
      firing&&name==='operationRef'?'原蓄力操作':ranged&&name==='leaseMs'?'蓄满后保留时间（毫秒）':
      ranged&&name==='radius'?'搜索与射击半径（格）':ranged&&name==='face'?'目标方块表面':
      (melee||ranged)&&name==='from'?'武器来源槽':breeding&&name==='nearest'?'亲本种类':
      entityCare&&name==='nearest'?'最近目标种类':entityCare&&name==='item'?(taming?'驯服物品':'展示物品'):
      entityCare&&name==='from'?careItem+'来源槽':entityCare&&name==='currentHand'?'仅使用手中的'+careItem:
      casting&&['x','y','z'].includes(name)?'水面方块 '+name.toUpperCase():
      casting&&name==='currentHand'?'仅使用手持鱼竿':casting&&name==='from'?'鱼竿来源槽':
      fishing&&name==='item'?'目标战利品 ID':fishing&&name==='count'?'目标件数':fishing&&name==='maxCasts'?'最多抛竿次数':
      releasing&&name==='operationRef'?'原操作':releasing&&name==='hand'?'正在使用的手':
      treating&&name==='operation'?'处理方式':treating&&name==='item'?'处理物品 ID':treating&&name==='from'?'来源槽号':
      rest&&name==='radius'?'自动寻找半径（格）':
      supply&&name==='count'?'本次净增件数':supply&&name==='item'?'食物 ID':supply&&name==='radius'?'掉落物搜索半径（格）':
      supply&&['x','y','z'].includes(name)?'工作台 '+name.toUpperCase():gathering&&name==='count'?'本次净增件数':gathering&&name==='radius'?'球形采集半径（格）':gathering&&name==='item'?'目标物品 ID':
      pickup&&name==='radius'?'搜索半径（格）':pickup&&name==='count'?'目标数量':pickup&&name==='item'?'物品 ID':
      resolving&&name==='radius'?'球形半径（格）':
      intentSelect.value==='pearl'&&name==='distance'?'落点允许偏差（格）':
      intentSelect.value==='follow'&&name==='distance'?'保持距离（格）':
      intentSelect.value==='flee'&&name==='distance'?'逃离距离（格）':
      intentSelect.value==='flee'&&name==='range'?'选取范围（格）':
      intentSelect.value==='patrol'&&name==='radius'?'巡逻半径（格）':
      dropping&&name==='amountMode'?'丢弃范围':dropping&&name==='count'?'丢弃件数':
      dropping&&name==='item'?'物品 ID':intentSelect.value==='plant'&&name==='item'?'种植材料 ID':settingRules&&name==='names'?'关注的 ID（用逗号分隔）':(reading||writing)&&name==='slot'?'书所在槽号':reading&&name==='limit'?'最多条数':classifying && name === 'item' ? '物品 ID' : rules && name === 'workstation' ? '工作站' : redstone && name === 'durationMs' ? '拉杆保持时长（毫秒）' :
      redstone && name === 'count' ? '脉冲次数' : argumentLabel(name, workstation || recipes || materials, eating);
    title.htmlFor = input.id; title.textContent = caption + (pageText?'（可留空）':input.required ? ' *' : '（可选）');
    wrapper.append(title, input); container.append(wrapper); fields.set(name, input);
  }
  if(entityCare||merchant||trade){
    const refs=[fields.get('entityRef'),fields.get('mateRef')],filters=[fields.get('nearest'),fields.get('radius')];
    const source=trade?fields.get('offerRef'):undefined;
    const terms=trade?['payment','paymentCount','secondPayment','secondPaymentCount','item','outputCount'].map(k=>fields.get(k)):[];
    function selectEntity(){
      if(source){
        const priced=!!source.value,goal=[...terms,...refs,...filters].some(field=>!!field?.value);
        source.required=priced;
        source.disabled=!priced&&goal;
        for(const field of [...terms,...refs,...filters])if(field)field.disabled=priced;
        if(priced)return;
      }
      const exact=refs.some(field=>!!field?.value),search=filters.some(field=>!!field?.value);
      for(const field of refs)if(field){
        field.disabled=!exact&&search;
        if(breeding){
          field.required=exact;
          const label=field.labels?.[0];
          if(label)label.textContent=parentLabels[field.name]+(exact?' *':'（可选）');
        }
      }
      for(const field of filters)if(field)field.disabled=exact;
    }
    for(const field of [...refs,...filters,...terms,source])for(const event of ['input','change'])field?.addEventListener(event,selectEntity);
    selectEntity();
  }
  if(ranged){
    const weapon=fields.get('weapon'),current=fields.get('currentHand'),previous=fields.get('operationRef');
    const axes=['x','y','z'];
    function resolveInputs(){
      const chosen=!!previous?.value,entity=!!fields.get('entityRef')?.value,nearest=!!fields.get('nearest')?.value;
      const point=axes.some(k=>!!fields.get(k)?.value)||!!fields.get('face')?.value;
      /** @param {string} key @param {boolean} off */
      function disable(key,off){
        const field=fields.get(key);
        if(field)field.disabled=off;
      }
      disable('currentHand',chosen);disable('from',chosen||current?.value==='true');
      for(const key of ['ammoSlot','ammunition'])disable(key,weapon?.value==='minecraft:trident');
      disable('entityRef',nearest||point);disable('nearest',entity||point);
      for(const key of [...axes,'face'])disable(key,entity||nearest);
    }
    for(const key of ['weapon','currentHand','operationRef','entityRef','nearest','face',...axes])
      for(const event of ['change','input'])fields.get(key)?.addEventListener(event,resolveInputs);
    resolveInputs();
  }
  if(melee){
    /** @param {string} a @param {string} b */
    function chooseOne(a,b){
      const left=fields.get(a),right=fields.get(b);
      if(!left||!right)return;
      for(const event of ['input','change']){
        left.addEventListener(event,()=>{right.disabled=!!left.value;});
        right.addEventListener(event,()=>{left.disabled=!!right.value;});
      }
    }
    chooseOne('entityRef','nearest');chooseOne('count','targetDamage');
  }
  if(sustaining||casting||melee||entityCare&&!petPose){
    const current=fields.get('currentHand'),source=fields.get('from');
    function selectSource(){
      if(!source)return;
      source.disabled=current?.value==='true'||melee&&fields.get('weapon')?.value==='empty_hand';
      if(source.disabled)source.value='';
    }
    if(melee)fields.get('weapon')?.addEventListener('change',selectSource);
    current?.addEventListener('change',selectSource);selectSource();
  }
  if(rest){
    const radius=fields.get('radius'),axes=['x','y','z'];
    function selectTarget(){
      if(!radius)return;
      const specified=axes.some(name=>!!fields.get(name)?.value);
      radius.disabled=specified&&!radius.value;
      for(const name of axes){
        const input=fields.get(name);
        if(!input)continue;
        input.disabled=!specified&&!!radius.value;
        input.required=specified;
        const label=input.labels?.[0];
        if(label)label.textContent=argumentLabel(name,false)+(specified?' *':'（可选）');
      }
    }
    for(const name of [...axes,'radius'])fields.get(name)?.addEventListener('input',selectTarget);
    selectTarget();
  }
  if(dropping){
    const mode=fields.get('amountMode'),count=fields.get('count');
    function quantity(){
      if(!count)return;
      count.disabled=mode?.value==='all';
      count.required=!count.disabled;
      const label=count.labels?.[0];
      if(label)label.textContent=count.required?'丢弃件数 *':'丢弃件数（原槽全部）';
    }
    mode?.addEventListener('change',quantity);quantity();
  }
  if(reading&&intentSelect.value==='document'||rules&&intentSelect.value==='workstation'){
    const source=fields.get('operationRef'),original=reading?['slot','page','windowRef']:['workstation'];
    function chooseSource(){
      for(const name of original){
        const input=fields.get(name);
        if(!input)continue;
        input.disabled=!!source?.value;
        if(input.parentElement)input.parentElement.hidden=input.disabled;
        input.required=(name==='slot'||name==='workstation')&&!input.disabled;
        const label=input.labels?.[0];
        if(label&&input.required)label.textContent=reading?'书所在槽号 *':'工作站 *';
      }
    }
    function changeSource(){
      clearToolResult();
      /** @type {HTMLButtonElement} */(element('#execute')).disabled=capability?.implementation!=='implemented';
      chooseSource();
    }
    source?.addEventListener('change',changeSource);
    for(const name of original)fields.get(name)?.addEventListener('input',changeSource);
    chooseSource();
  }
  if(reading&&intentSelect.value==='visible_text'){
    const screen=fields.get('screen');
    function chooseSource(){
      const view=screen?.value??'';
      const required=view?view==='window'?['windowRef']:[]:['x','y','z'];
      const allowed=view==='messages'?['source','lookbackMs','limit']:view==='window'?[]:view?['limit','offset']:['side'];
      for(const [name,input] of fields){
        if(name==='screen')continue;
        input.disabled=!allowed.includes(name)&&!required.includes(name);
        if(input.parentElement)input.parentElement.hidden=input.disabled;
        input.required=required.includes(name);
        const label=input.labels?.[0];
        const title=name==='limit'?'最多条数':name==='offset'?'起始条目（从 0 开始）':argumentLabel(name,false);
        if(label)label.textContent=title+(input.required?' *':'（可选）');
      }
      element('#intent-help').textContent=!view?'填写告示牌的方块坐标，默认读当前可见的一面。指定正面或背面时，角色须已在对应的一侧。':
        view==='window'?'填写已打开窗口的引用。读取不会打开窗口或转移物品。':
        view==='messages'?'可指定消息来源、回溯时长和最多条数。按接收顺序显示。':
        '读取本角色已经收到的'+(view==='players'?'玩家列表。':'记分板侧栏。')+'起始条目从 0 开始，下一页按当前内容继续。';
    }
    screen?.addEventListener('change',chooseSource);
    chooseSource();
  }
  if (scanning) {
    const shape=fields.get('shape'),vertical=fields.get('verticalRadius');
    function updateHeight(){
      if(!vertical?.parentElement)return;
      const visible=shape?.value!=='sphere';
      vertical.parentElement.hidden=!visible;
      vertical.disabled=!visible;
      vertical.required=visible;
      const label=vertical.labels?.[0];
      if(label)label.textContent=argumentLabel('verticalRadius',false)+' *';
    }
    shape?.addEventListener('change',updateHeight);
    updateHeight();
  }
  if(condition){
    const selection=fields.get('condition');
    function showCondition(){
      const variant=branch.oneOf.find((/** @type {any} */ row)=>row.properties.condition.const===selection?.value);
      for(const [name,input] of fields){
        if(!input.parentElement||name==='condition'||name==='timeoutMs')continue;
        const show=!!variant&&Object.hasOwn(variant.properties,name);
        input.parentElement.hidden=!show;input.disabled=!show;
        input.required=show&&variant.required.includes(name);
        const label=input.labels?.[0];
        const title=name==='expectedState'?'目标方块状态':name==='item'?'物品 ID':argumentLabel(name,false);
        if(label)label.textContent=title+(input.required?' *':'（可选）');
        if(show&&name==='threshold'&&input instanceof HTMLInputElement){
          const rule=variant.properties.threshold;
          input.step=rule.type==='integer'?'1':'any';
          input.max=String(rule.maximum??branch.properties.threshold.maximum);
        }
      }
    }
    selection?.addEventListener('change',showCondition);
    showCondition();
  }
  if (redstone) {
    const operation=fields.get('operation'), count=fields.get('count');
    function updateFields(){
      const pulse=operation?.value==='pulse';
      for(const [name,action] of Object.entries({state:'set_state',delay:'set_delay',mode:'set_mode',count:'pulse',durationMs:'pulse',intervalMs:'pulse'})){
        const input=fields.get(name);
        if(!input?.parentElement)continue;
        const show=operation?.value===action&&(name!=='intervalMs'||Number(count?.value)>1);
        input.parentElement.hidden=!show;
        input.disabled=!show;
        input.required=show&&!pulse;
        const label=input.labels?.[0];
        if(label&&show&&!pulse)label.textContent=argumentLabel(name,false)+' *';
      }
    }
    operation?.addEventListener('change',updateFields);
    count?.addEventListener('input',updateFields);
    updateFields();
  }
}
element('#tool-form').addEventListener('submit', async event => {
  event.preventDefault(); const execute = /** @type {HTMLButtonElement} */ (element('#execute')); if (execute.disabled || ended) return;
  try {
    const branch=selectedBranch();
    /** @type {Record<string,unknown>} */ const args = { intent: intentSelect.value, ...formArguments(branch.properties, [...fields].filter(([, input])=>!input.disabled).map(([name, input]) => [name, input.value]), branch.dependentRequired) };
    if(readCrafterLayout)Object.assign(args,readCrafterLayout());
    if (roleSelect.value) args.roleRef = roleSelect.value;
    await executeTool(toolSelect.value, args);
  } catch (error) { if(!ended)element('#tool-status').textContent = message(error); }
});
/** 只切换表单。报价或访问操作的选择本身不发出请求。
 * @param {string} name @param {string} intent */
function merchantForm(name,intent){
  toolSelect.value=name;
  fillIntents();
  if(intentSelect.value!==intent){intentSelect.value=intent;fillArguments();}
}

/** @param {string} name @param {Record<string,unknown>} args @param {any} result @param {()=>boolean} current */
function merchantActions(name,args,result,current){
  const area=element('#tool-pages'),ref=result.operation?.ref;
  if(name==='access_object'&&args.intent==='offers'&&ref&&(result.kind==='accepted'||result.outcome==='achieved')){
    area.append(button('选择本次商人访问',()=>{
      if(!current())return;
      merchantForm('query_rules','workstation');
      const source=fields.get('operationRef');
      if(!(source instanceof HTMLSelectElement))return;
      source.value=ref;
      if(source.value!==ref){source.add(new Option('本次商人访问',ref));source.value=ref;}
      source.dispatchEvent(new Event('change'));
      element('#tool-status').textContent='已选择本次访问。操作完成后，请提交查询查看报价。';
    }));
    return;
  }
  const data=result.data;
  if(name!=='query_rules'||args.intent!=='workstation'||data?.scope!=='window_options'||data.workstation!=='merchant'||
    !args.operationRef||data.operationRef!==args.operationRef)return;
  for(const [index,offer] of data.offers.entries()){
    const choose=button('选择第 '+(index+1)+' 项',()=>{
      if(!current()||offer.remaining<=0)return;
      merchantForm('trade','execute');
      const source=fields.get('offerRef');
      if(!source)return;
      source.value=offer.offerRef;
      source.dispatchEvent(new Event('input'));
      show('#tool-result',merchantOfferText(offer));
      element('#tool-status').textContent='报价已选，尚未提交交易。请核对交易次数和投入上限。';
      const selected=toolRevision;
      source.addEventListener('input',()=>{if(selected===toolRevision)clearToolResult();},{once:true});
    });
    choose.disabled=offer.remaining<=0;
    area.append(choose);
  }
}

/** @param {string} name @param {Record<string,unknown>} args */
async function executeTool(name, args) {
  const role=generation,revision=++toolRevision;
  const current=()=>!ended&&role===generation&&revision===toolRevision;
  const execute=/** @type {HTMLButtonElement} */(element('#execute'));
  execute.disabled=true;
  show('#tool-result','');
  element('#tool-status').textContent='';
  element('#tool-pages').replaceChildren();
  try{
    const {result}=await submit('player',name,args,current);
    if(!current())return;
    if(name==='set_notification_rules'&&result.data?.changed)clearNotice();
    show('#tool-result',playerResultText(result));
    element('#tool-status').textContent=result.kind==='accepted'?'请求已受理，后续结果请查看操作状态。':
      result.outcome==='unknown'?'结果未确认，请先查询已有操作。':'结果已返回。';
    if(name==='control_operations'&&args.intent==='release_item'&&typeof result.data?.changed==='boolean'){
      element('#tool-status').textContent=result.data.changed?'停止请求已受理，请查询原操作确认是否停止。':
        '未发起停止，请核对当前角色、原操作和使用的手。';
    }
    merchantActions(name,args,result,current);
    const next=nextPageArguments(args,result);
    if(next)element('#tool-pages').append(button('下一页',async()=>{if(current())await executeTool(name,next);}));
    await refresh();
  }catch(error){
    if(current())element('#tool-status').textContent=message(error)+(error instanceof ApiError&&error.outcomeUnconfirmed?' 请在请求记录中查询原请求。':'');
  }finally{
    if(current())execute.disabled=false;
  }
}
toolSelect.addEventListener('change',fillIntents);
intentSelect.addEventListener('change',fillArguments);
function clearNotice(){
  const banner=/** @type {HTMLElement} */(element('#game-notice'));
  banner.textContent='';banner.hidden=true;
}
function clearRoleView(){
  clearNotice();
  generation++; operationRevision++; operationPinned = false; operationView = ''; knownOperations = []; replaceableRef=undefined;
  for (const selector of ['#operations', '#player-summary', '#player-facts', '#inventory-facts', '#world-facts', '#operation-result']) element(selector).replaceChildren();
  fillArguments();
}
roleSelect.addEventListener('change', () => {
  clearRoleView();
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
