import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { merchantResult } from '../src/contracts/merchant.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { getPlayerToolSpecs } from '../src/application/playerTools.js';

class Control extends EventTarget {
  value='';textContent='';disabled=false;required=false;
  /** @type {Control[]} */ children=[];
  /** @param {Control[]} values */
  append(...values){
    for(const child of values){
      if(this instanceof Choice&&!this.children.length)this.value=child.value;
      this.children.push(child);
    }
  }
  replaceChildren(){this.children=[];this.value='';this.textContent='';}
  toggleAttribute(){}
  setAttribute(){}
  removeAttribute(){}
}
class Choice extends Control {
  /** @param {Control} child */
  add(child){this.append(child);}
}
class ChoiceOption extends Control {
  constructor(text='',value=text){super();this.textContent=text;this.value=value;}
}
class Input extends Control {}
class Area extends Control {}

// 只提供表单实际需要的控件。目录、页面事件绑定、参数读取、API 往返和结果渲染使用正式入口。
test('同角色切换工具、切回原意图和迟到翻页都不清空当前输入或覆盖新结果',async t=>{
  const page=new EventTarget();
  /** @type {Map<string,Control>} */const controls=new Map();
  /** @param {string} selector */
  function element(selector){
    if(!controls.has(selector))controls.set(selector,['#role','#tool','#intent'].includes(selector)?new Choice():new Control());
    return /** @type {Control} */(controls.get(selector));
  }
  const ui={Option:ChoiceOption,location:{origin:'http://127.0.0.1'},window:page,HTMLInputElement:Input,HTMLSelectElement:Choice,HTMLTextAreaElement:Area,
    document:{querySelector:element,querySelectorAll:()=>[],createElement(/** @type {string} */ tag){
      return tag==='select'?new Choice():tag==='input'?new Input():tag==='textarea'?new Area():new Control();
    }}};
  for(const [key,value] of Object.entries(ui)){
    const original=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(original)Object.defineProperty(globalThis,key,original);else Reflect.deleteProperty(globalThis,key);});
  }
  const catalog=getPlayerToolSpecs().map(tool=>({name:tool.name,intents:tool.inputSchema.oneOf.map(
    (/** @type {any} */ branch)=>({intent:branch.properties.intent.const,implementation:'implemented'}))}));
  /** @type {{args:any,resolve:(response:Response)=>void}[]} */const replies=[];
  t.mock.method(globalThis,'fetch',async(/** @type {string} */ path,/** @type {RequestInit} */ options)=>{
    if(path==='/api/session')return Response.json({ok:true,session:{principal:'player',roles:['player'],csrfToken:'local'}});
    if(path==='/api/player/tools')return Response.json({ok:true,tools:getPlayerToolSpecs()});
    if(path==='/api/player/roles')return Response.json({ok:true,result:{data:{roles:[]}}});
    if(path==='/api/player/capabilities')return Response.json({ok:true,result:{data:{tools:catalog}}});
    if(path.startsWith('/api/player/roles/')){
      const first=path==='/api/player/roles/role-a/operations';
      const operations=first?[{ref:'running-a',state:'running'},{ref:'queued-a',state:'queued'}]:[{ref:'other',state:'completed'}];
      return Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
        operations,nextCursor:first?'page-two':null,complete:!first}}});
    }
    assert.equal(path,'/api/player/call');
    return new Promise(resolve=>replies.push({args:JSON.parse(String(options.body)).arguments,resolve}));
  });
  try{
    await import('../web/app.js');
    await turn();
    const tool=element('#tool'),intent=element('#intent'),run=element('#execute'),result=element('#tool-result');
    /** @param {string} name @param {string} action */
    function select(name,action){
      tool.value=name;tool.dispatchEvent(new Event('change'));
      intent.value=action;intent.dispatchEvent(new Event('change'));
    }
    /** @param {string} name */
    function field(name){
      const value=element('#arguments').children.find(row=>Reflect.get(row.children[1],'name')===name)?.children[1];
      assert.ok(value,name);return value;
    }
    function submit(){element('#tool-form').dispatchEvent(new Event('submit',{cancelable:true}));}
    /** @param {number} index @param {string} text @param {string} [cursor] */
    async function finish(index,text,cursor){
      replies[index].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',
        data:{message:text,...(cursor?{nextCursor:cursor}:{})}}}));
      await turn();
    }
    assert.equal(tool.children.length,24,element('#status').textContent);
    select('inspect_inventory','classify');submit();
    assert.equal(run.disabled,true);
    select('manage_inventory','arrange');
    const layout=field('layout');layout.value='[{"slot":9,"count":0}]';
    await finish(0,'迟到分类');
    assert.equal(field('layout'),layout);
    assert.equal(field('layout').value,'[{"slot":9,"count":0}]');
    assert.equal(result.textContent,'');
    select('inspect_inventory','classify');submit();
    intent.value='item';intent.dispatchEvent(new Event('change'));
    intent.value='classify';intent.dispatchEvent(new Event('change'));
    field('item').value='apple';submit();
    assert.equal(replies[2].args.item,'apple');
    field('item').value='bread';
    await finish(2,'新查询');
    await finish(1,'旧查询');
    assert.match(result.textContent,/新查询/);
    assert.equal(field('item').value,'bread');
    select('query_rules','items');submit();
    await finish(3,'第一页','next');
    element('#tool-pages').children[0].dispatchEvent(new Event('click'));
    assert.equal(replies[4].args.cursor,'next');
    select('inspect_inventory','classify');submit();
    replies[4].resolve(Response.json({ok:false,error:{message:'旧翻页错误'}},{status:400}));
    await turn();
    assert.equal(run.disabled,true);
    assert.doesNotMatch(element('#status').textContent,/旧翻页错误/);
    await finish(5,'当前查询');
    assert.match(result.textContent,/当前查询/);
    assert.equal(run.disabled,false);
    assert.equal(replies.length,6);
    select('access_object','open');
    assert.match(element('#intent-help').textContent,/默认保留 30 秒/);
    field('x').value='8';field('y').value='17';field('z').value='10';
    field('leaseMs').value='5000';
    field('fixedPosition').value='true';
    submit();
    assert.equal(replies[6].args.leaseMs,5000);
    assert.equal(replies[6].args.fixedPosition,true);
    assert.equal(replies[6].args.z,10);
    await finish(6,'窗口已打开');
    select('read_content','document');
    assert.ok(field('slot') instanceof HTMLInputElement);
    field('slot').value='27';field('windowRef').value='book-chest';field('page').value='2';
    submit();
    assert.equal(replies[7].args.slot,27);assert.equal(replies[7].args.page,2);
    assert.equal(replies[7].args.windowRef,'book-chest');
    replies[7].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      status:'observed',slot:27,book:'minecraft:written_book',title:'标题',author:'作者',windowRef:'book-chest',
      page:2,pageCount:3,hasNext:true,text:'第二页正文',truncated:false}}}));
    await turn();assert.match(result.textContent,/第二页正文/);
    element('#tool-pages').children[0].dispatchEvent(new Event('click'));
    assert.equal(replies[8].args.page,3);
    assert.equal(replies[8].args.windowRef,'book-chest');
    await finish(8,'末页');
    select('read_content','chat');
    field('source').value='action_bar';field('limit').value='2';field('lookbackMs').value='3000';
    submit();
    assert.equal(replies[9].args.source,'action_bar');assert.equal(replies[9].args.limit,2);
    replies[9].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{truncated:false,
      messages:[{source:'action_bar',ageMs:34,status:'observed',sender:null,text:'已到家',truncated:false}]}}}));
    await turn();assert.match(result.textContent,/动作栏/);assert.match(result.textContent,/已到家/);
    select('read_content','visible_text');
    assert.match(element('#intent-help').textContent,/告示牌/);
    field('x').value='8';field('y').value='17';field('z').value='10';field('side').value='back';
    submit();
    assert.equal(replies[10].args.side,'back');assert.equal(replies[10].args.y,17);
    replies[10].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      status:'observed',position:{x:8,y:17,z:10},dimension:'minecraft:overworld',block:'minecraft:oak_sign',
      side:'back',lines:['小屋','','花园',''],truncated:false}}}));
    await turn();assert.match(result.textContent,/背面/);assert.match(result.textContent,/小屋/);
    assert.match(result.textContent,/空行/);assert.match(result.textContent,/花园/);
    field('x').value='10';
    submit();
    assert.doesNotMatch(result.textContent,/小屋/);
    replies[11].resolve(Response.json({ok:false,error:{message:'未同步'}}));
    await turn();assert.doesNotMatch(result.textContent,/小屋/);
    assert.equal(run.disabled,false);
    select('set_notification_rules','replace');
    assert.match(element('#intent-help').textContent,/清空这一类/);
    field('watch').value='mobs';field('names').value='cow, sheep';
    submit();
    assert.deepEqual(replies[12].args.names,['cow','sheep']);
    const rules={blocks:[],mobs:['minecraft:cow','minecraft:sheep']};
    replies[12].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{rules,changed:true}}}));
    await turn();assert.match(result.textContent,/关注生物/);assert.match(result.textContent,/minecraft:sheep/);
    field('names').value='[]';submit();
    assert.deepEqual(replies[13].args.names,[]);
    await finish(13,'已清空');
    select('set_notification_rules','update');
    field('watch').value='blocks';field('change').value='add';field('names').value='stone， dirt';submit();
    assert.deepEqual(replies[14].args.names,['stone','dirt']);assert.equal(replies[14].args.change,'add');
    await finish(14,'已增加');
    select('get_game_context','notifications');submit();
    const notice={watch:'blocks',name:'minecraft:dirt',position:{x:8,y:17,z:10},dimension:'minecraft:overworld'};
    replies[15].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      rules:{blocks:['minecraft:dirt'],mobs:[]},recent:[notice],truncated:false}}}));
    await turn();assert.match(result.textContent,/最近观察/);assert.match(result.textContent,/8, 17, 10/);
    select('manage_inventory','restock');
    assert.match(element('#intent-help').textContent,/补足/);
    assert.ok(field('stock') instanceof HTMLTextAreaElement);
    field('stock').value='[{"item":"bread","count":5}]';field('windowRef').value='menu';
    field('playerSlots').value='27,28';field('containerSlots').value='0';submit();
    assert.deepEqual(replies[16].args.playerSlots,[27,28]);assert.deepEqual(replies[16].args.containerSlots,[0]);
    assert.deepEqual(replies[16].args.stock,[{item:'bread',count:5}]);await finish(16,'补货已受理');
    select('manage_inventory','organize');
    field('stock').value='[{"item":"stone","count":0}]';
    field('x').value='8';field('y').value='17';field('z').value='10';submit();
    assert.equal(replies[17].args.x,8);assert.equal(replies[17].args.stock[0].count,0);
    await finish(17,'整理已受理');
    select('read_content','visible_text');
    field('screen').value='scoreboard';field('screen').dispatchEvent(new Event('change'));
    assert.equal(field('x').disabled,true);assert.equal(field('limit').disabled,false);
    field('limit').value='1';submit();
    assert.equal(replies[18].args.screen,'scoreboard');assert.equal(replies[18].args.x,undefined);
    replies[18].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      screen:'scoreboard',offset:0,windowRef:null,status:'observed',lines:[
        {source:'heading',detail:null,text:'收集进度',status:'observed',ageMs:30,truncated:false}
      ],hasNext:true,truncated:true}}}));
    await turn();assert.match(result.textContent,/收集进度/);
    element('#tool-pages').children[0].dispatchEvent(new Event('click'));
    assert.equal(replies[19].args.offset,1);assert.equal(replies[19].args.screen,'scoreboard');
    await finish(19,'下一条');
    field('screen').value='window';field('screen').dispatchEvent(new Event('change'));
    assert.equal(field('windowRef').disabled,false);assert.equal(field('windowRef').required,true);
    field('windowRef').value='w';submit();
    assert.deepEqual(replies[20].args.windowRef,'w');assert.equal(replies[20].args.limit,undefined);
    await finish(20,'窗口标题');
    select('observe_world','workstation');
    assert.match(element('#intent-help').textContent,/工作站/);
    for(const [axis,n] of [['x','-8'],['y','17'],['z','10']]){
      assert.equal(field(axis).required,true);
      assert.equal(Reflect.get(field(axis),'step'),'1');
      assert.equal(Reflect.get(field(axis),'min'),axis==='y'?'-2048':'-30000000');
      field(axis).value=n;
    }
    submit();
    const {x,y,z}=replies[21].args;
    assert.deepEqual([x,y,z],[-8,17,10]);assert.equal(replies[21].args.intent,'workstation');
    replies[21].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      observation:{position:{x,y,z},dimension:'minecraft:overworld',face:'north',reason:null,
        block:'minecraft:furnace[facing=north,lit=false]',coverage:{complete:true,strategy:'direct_line_of_sight'}},
      workstation:'furnace',lit:false,bottleCount:null,triggered:null,crafting:null}}}));
    await turn();assert.match(result.textContent,/设施　熔炉/);assert.match(result.textContent,/火焰　未点燃/);
    for(const query of ['redstone','interaction','block']){
      select('observe_world',query);
      assert.equal(Reflect.get(field('x'),'step'),'1');
      assert.equal(Reflect.get(field('z'),'max'),'29999999');
    }
    select('operate_block','plant');
    assert.match(element('#intent-help').textContent,/种一株/);
    assert.equal(field('item').required,true);
    field('x').value='8';field('y').value='17';field('z').value='10';
    field('item').value='wheat_seeds';field('face').value='up';field('desiredState').value='wheat[age=0]';submit();
    assert.deepEqual([replies[22].args.x,replies[22].args.y,replies[22].args.z,replies[22].args.item,
      replies[22].args.face,replies[22].args.desiredState],[8,17,10,'wheat_seeds','up','wheat[age=0]']);
    await finish(22,'已播种');
    select('operate_block','harvest');
    assert.match(element('#intent-help').textContent,/成熟作物/);
    field('x').value='8';field('y').value='17';field('z').value='10';field('expectedState').value='wheat[age=7]';submit();
    assert.equal(replies[23].args.expectedState,'wheat[age=7]');assert.equal(replies[23].args.item,undefined);
    assert.equal(replies[23].args.desiredState,undefined);await finish(23,'已挖收');
    select('manage_inventory','drop');
    assert.match(element('#intent-help').textContent,/每次只丢弃一件/);
    assert.equal(field('from').required,true);assert.equal(field('count').required,true);
    assert.equal(Reflect.get(field('from'),'min'),'9');assert.equal(Reflect.get(field('from'),'max'),'44');
    field('from').value='36';field('count').value='2';field('item').value='stone';submit();
    assert.deepEqual([replies[24].args.from,replies[24].args.count,replies[24].args.item],[36,2,'stone']);
    assert.equal(replies[24].args.amountMode,undefined);await finish(24,'已指定两件');
    field('amountMode').value='all';field('amountMode').dispatchEvent(new Event('change'));
    assert.equal(field('count').disabled,true);assert.equal(field('count').required,false);submit();
    assert.equal(replies[25].args.count,undefined);assert.equal(replies[25].args.amountMode,'all');await finish(25,'已指定整槽');
    field('amountMode').value='';field('amountMode').dispatchEvent(new Event('change'));
    assert.equal(field('count').disabled,false);assert.equal(field('count').required,true);
    select('access_object','container');
    assert.match(element('#intent-help').textContent,/陷阱箱会触发红石/);
    for(const [key,n] of [['x','8'],['y','17'],['z','10']]){
      assert.equal(field(key).required,true);field(key).value=n;
    }
    submit();assert.equal(replies[26].args.intent,'container');
    assert.deepEqual([replies[26].args.x,replies[26].args.y,replies[26].args.z],[8,17,10]);
    assert.equal(replies[26].args.leaseMs,undefined);await finish(26,'已受理开箱');
    select('send_chat','send');assert.match(element('#intent-help').textContent,/公共聊天/);
    assert.ok(field('message').required);assert.equal(Reflect.get(field('message'),'maxLength'),256);
    field('message').value='  小麦 🌾  ';field('confirmEcho').value='true';field('channel').value='public';submit();
    assert.equal(replies[27].args.message,'  小麦 🌾  ');assert.equal(replies[27].args.confirmEcho,true);
    assert.equal(replies[27].args.channel,'public');
    replies[27].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',
      data:{channel:'public',sentToServer:true,echo:'observed',reason:null,message:null}}}));
    await turn();assert.match(result.textContent,/已收到本人原文/);
    select('navigate','follow');
    assert.match(element('#intent-help').textContent,/实体引用/);
    field('nearest').value='cow';field('holdMs').value='2500';field('range').value='16';field('distance').value='3';
    submit();
    assert.equal(replies[28].args.intent,'follow');assert.equal(replies[28].args.nearest,'cow');
    assert.equal(replies[28].args.entityRef,undefined);assert.equal(replies[28].args.holdMs,2500);
    assert.equal(replies[28].args.distance,3);assert.equal(replies[28].args.range,16);
    await finish(28,'跟随已受理');
    select('control_operations','stop_behavior');
    assert.match(element('#intent-help').textContent,/本角色/);
    assert.equal(field('operationRef').required,false);submit();
    assert.equal(replies[29].args.intent,'stop_behavior');await finish(29,'停止已受理');
    select('navigate','patrol');
    assert.match(element('#intent-help').textContent,/西北角/);
    assert.equal(Reflect.get(field('centerY'),'step'),'0.5');
    field('centerX').value='8.5';field('centerY').value='17';field('centerZ').value='0';field('radius').value='3';
    field('route').value='counterclockwise';field('laps').value='2';submit();
    assert.equal(replies[30].args.intent,'patrol');assert.equal(replies[30].args.route,'counterclockwise');
    assert.equal(replies[30].args.centerX,8.5);assert.equal(replies[30].args.centerY,17);assert.equal(replies[30].args.centerZ,0);
    assert.equal(replies[30].args.radius,3);assert.equal(replies[30].args.laps,2);await finish(30,'巡逻已受理');
    select('navigate','flee');
    assert.match(element('#intent-help').textContent,/二选一/);
    field('entityRefs').value='cow-1， cow-2';field('range').value='8';field('distance').value='5.5';submit();
    assert.equal(replies[31].args.intent,'flee');assert.deepEqual(replies[31].args.entityRefs,['cow-1','cow-2']);
    assert.equal(replies[31].args.range,8);assert.equal(replies[31].args.distance,5.5);
    assert.equal(replies[31].args.species,undefined);await finish(31,'逃离已受理');
    const role=element('#role');role.value='role-a';role.dispatchEvent(new Event('change'));await turn();
    select('control_operations','stop_behavior');
    const selected=field('operationRef');
    assert.ok(selected.children.some(item=>item.value==='queued-a'));selected.value='queued-a';
    const next=element('#operations').children[0].children.find(child=>child.textContent==='下一页操作');
    assert.ok(next);next.dispatchEvent(new Event('click'));await turn();
    assert.ok(selected.children.some(item=>item.value==='other'));
    assert.equal(selected.value,'queued-a');
    assert.ok(selected.children.some(item=>item.value==='queued-a'));
    submit();assert.equal(replies[32].args.operationRef,'queued-a');assert.equal(replies[32].args.roleRef,'role-a');
    await finish(32,'目标没有运行');
    role.value='role-b';role.dispatchEvent(new Event('change'));await turn();
    assert.notEqual(field('operationRef'),selected);
    assert.equal(field('operationRef').value,'');
    assert.ok(!field('operationRef').children.some(item=>item.value==='queued-a'));
    select('observe_world','resolve');
    assert.match(element('#intent-help').textContent,/候选/);
    field('x').value='8';field('y').value='17';field('z').value='10';
    field('block').value='stone';field('radius').value='2';field('nearest').value='true';submit();
    assert.equal(replies[33].args.x,8);assert.equal(replies[33].args.block,'stone');
    assert.equal(replies[33].args.nearest,true);assert.equal(replies[33].args.radius,2);
    const position={x:8,y:17,z:10};
    replies[33].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      resolution:'resolved',center:position,dimension:'minecraft:overworld',radius:2,reason:null,
      candidates:[{position,block:'minecraft:stone',face:'north'}]}}}));
    await turn();assert.match(result.textContent,/已选定/);assert.match(result.textContent,/minecraft:stone/);
    select('observe_world','resolve');
    field('species').value='cow';field('name').value='Moss';submit();
    assert.equal(replies[34].args.species,'cow');assert.equal(replies[34].args.name,'Moss');
    assert.equal(replies[34].args.block,undefined);
    const cow={species:'minecraft:cow',category:'mob',position,name:'Moss',item:null};
    replies[34].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      resolution:'ambiguous',center:position,dimension:'minecraft:overworld',radius:8,reason:null,
      candidates:[{...cow,entityRef:'cow-1'},{...cow,entityRef:'cow-2'}]}}}));
    await turn();assert.match(result.textContent,/多个匹配/);assert.match(result.textContent,/cow-1/);assert.match(result.textContent,/cow-2/);
    select('observe_world','danger');
    assert.match(element('#intent-help').textContent,/支撑/);submit();
    assert.equal(replies[35].args.intent,'danger');
    replies[35].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      level:null,health:null,food:0,center:position,radius:8,complete:false,feetBlock:'minecraft:air',supportBlock:null,
      onGround:null,groundError:'not_synced',threats:[{...cow,species:'minecraft:creeper',entityRef:'creeper-1',
        position:{...position,x:10},name:null}]}}}));
    await turn();assert.match(result.textContent,/危险程度　未知/);assert.match(result.textContent,/饥饿　0/);
    assert.match(result.textContent,/尚未全部确认/);assert.match(result.textContent,/2\.0 格/);assert.match(result.textContent,/creeper-1/);
    select('observe_world','route_preview');
    assert.equal(Reflect.get(field('y'),'step'),'0.5');
    select('access_object','content');
    field('x').value='8';field('y').value='17';field('z').value='10';field('slot').value='0';field('page').value='2';submit();
    assert.equal(replies[36].args.slot,0);assert.equal(replies[36].args.page,2);
    await finish(36,'取得第二页');
    select('read_content','document');
    const choosePage=field('operationRef'),slotInput=field('slot'),panel=element('#tool-pages');
    assert.ok(slotInput.required);slotInput.value='9';submit();
    const slotDocument={status:'observed',slot:9,book:'minecraft:writable_book',windowRef:null,
      page:1,pageCount:3,hasNext:true,text:'背包旧页',truncated:false};
    replies[37].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:slotDocument}}));
    await turn();assert.match(result.textContent,/背包旧页/);
    const stale=panel.children[0];assert.ok(stale);
    choosePage.value='other';choosePage.dispatchEvent(new Event('change'));
    assert.equal(slotInput.disabled,true);assert.equal(slotInput.required,false);
    assert.equal(result.textContent,'');assert.equal(panel.children.length,0);
    stale.dispatchEvent(new Event('click'));await turn();assert.equal(replies.length,38);
    choosePage.value='';choosePage.dispatchEvent(new Event('change'));submit();assert.ok(run.disabled);
    assert.equal(replies[38].args.slot,9);
    choosePage.value='other';choosePage.dispatchEvent(new Event('change'));
    assert.equal(run.disabled,false);submit();assert.equal(replies[39].args.operationRef,'other');
    assert.equal(replies[39].args.slot,undefined);assert.equal(replies[39].args.page,undefined);
    replies[39].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{...slotDocument,
      operationRef:'other',slot:0,page:2,text:'箱内正文'}}}));
    await turn();assert.match(result.textContent,/箱内正文/);assert.equal(panel.children.length,0);
    replies[38].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:slotDocument}}));
    await turn();assert.match(result.textContent,/箱内正文/);assert.doesNotMatch(result.textContent,/背包旧页/);
    assert.equal(panel.children.length,0);assert.equal(run.disabled,false);
    select('access_object','workstation');
    assert.match(element('#intent-help').textContent,/信标/);
    field('x').value='8';field('y').value='17';field('z').value='10';field('workstation').value='beacon';submit();
    assert.equal(replies[40].args.workstation,'beacon');await finish(40,'已访问信标');
    select('query_rules','workstation');
    const station=field('workstation'),source=field('operationRef');
    assert.ok(station.required);station.value='smoker';
    source.value='other';source.dispatchEvent(new Event('change'));
    assert.ok(station.disabled);assert.equal(station.required,false);
    submit();assert.equal(replies[41].args.operationRef,'other');assert.equal(replies[41].args.workstation,undefined);
    replies[41].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      scope:'window_options',workstation:'beacon',operationRef:'other',levels:4,
      primary:'minecraft:resistance',secondary:'minecraft:regeneration'}}}));
    await turn();assert.match(result.textContent,/抗性提升/);assert.match(result.textContent,/生命恢复/);
    source.value='';source.dispatchEvent(new Event('change'));
    assert.ok(station.required);assert.equal(station.disabled,false);assert.equal(result.textContent,'');
    submit();assert.equal(replies[42].args.operationRef,undefined);assert.equal(replies[42].args.workstation,'smoker');
    await finish(42,'烟熏炉');
    select('query_rules','recipes');
    assert.match(element('#intent-help').textContent,/同一角色/);
    field('workstation').value='stonecutter';field('ingredient').value='stone';submit();
    assert.equal(replies[43].args.workstation,'stonecutter');
    const recipeRef='Cut-Case_A',recipeId='minecraft:stone_slab_from_stone_stonecutting';
    replies[43].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      scope:'server_recipes',gameVersion:'1.21.1',matched:1,unresolvedCount:0,unknownMatches:0,truncated:false,nextCursor:null,
      recipes:[{recipeRef,recipeId,type:'minecraft:stonecutting',kind:'stonecutting',workstation:'stonecutter',
        ingredients:[{items:['minecraft:stone'],total:1}],result:{item:'minecraft:stone_slab',count:2,hasComponentChanges:false}}]}}}));
    await turn();
    for(const text of ['切石机','切石原料（下标 0）　minecraft:stone','产物　minecraft:stone_slab × 2','配方引用　'+recipeRef])
      assert.ok(result.textContent.includes(text),text);
    select('operate_workstation','process');
    assert.match(element('#intent-help').textContent,/每批消耗 1 件原料.*允许额外产出件数/);
    assert.ok(field('workstation') instanceof Choice);assert.ok(field('materials') instanceof Area);
    assert.equal(Reflect.get(field('materials'),'placeholder'),'{"0":{"item":"stone","likeSlot":9}}');
    const labels=element('#arguments').children.map(row=>row.children[0].textContent).join('、');
    assert.match(labels,/目标产物 ID/);assert.match(labels,/加工批次/);assert.match(labels,/切石原料条件/);
    assert.doesNotMatch(labels,/炉型|合成材料|按钮|点击/);
    field('workstation').value='stonecutter';field('item').value='stone_slab';field('recipeRef').value=recipeRef;
    field('minOutputCount').value='3';field('maxExtraOutput').value='1';
    field('materials').value='{"1":{"item":"stone"}}';submit();
    assert.equal(replies.length,44);assert.match(element('#tool-status').textContent,/下标只能为 0/);
    field('materials').value='{"0":{"item":"stone","likeSlot":9}}';submit();
    assert.deepEqual(replies[44].args,{intent:'process',roleRef:'role-b',workstation:'stonecutter',item:'stone_slab',recipeRef,
      minOutputCount:3,maxExtraOutput:1,materials:{0:{item:'stone',likeSlot:9}}});
    replies[44].resolve(Response.json({ok:true,result:{kind:'accepted',operation:{ref:'cut-1',state:'queued'}}}));
    await turn();assert.match(element('#tool-status').textContent,/请求已受理.*操作状态/);
    assert.doesNotMatch(result.textContent,/已制作件数|已存入背包/);
    select('operate_workstation','craft');
    assert.match(Reflect.get(field('materials'),'placeholder'),/wheat/);
    assert.equal(field('recipeRef').value,'');
    select('operate_workstation','configure');
    assert.match(element('#intent-help').textContent,/九格/);
    field('x').value='8';field('y').value='17';field('z').value='10';
    const grid=element('#arguments').children.find(row=>row.children[1]===field('slots'))?.children[2];
    assert.ok(grid);assert.equal(grid.children.length,9);
    submit();assert.equal(replies.length,45);assert.match(element('#tool-status').textContent,/选择.*槽位/);
    const change=(/** @type {number} */ index,/** @type {string} */ value)=>{
      const toggle=grid.children[index].children[0];assert.ok(toggle instanceof Choice);
      toggle.value=value;toggle.dispatchEvent(new Event('change'));
    };
    change(0,'off');change(4,'off');change(0,'');change(8,'on');submit();
    assert.deepEqual(replies[45].args,{intent:'configure',roleRef:'role-b',x:8,y:17,z:10,slots:{4:false,8:true}});
    replies[45].resolve(Response.json({ok:true,result:{kind:'accepted',operation:{ref:'toggle-1',state:'queued'}}}));
    await turn();assert.match(element('#tool-status').textContent,/请求已受理/);
    select('operate_workstation','craft');select('operate_workstation','configure');
    assert.equal(field('slots').value,'{}');
    select('access_object','workstation');assert.match(element('#intent-help').textContent,/合成器/);
    field('workstation').value='crafter';field('x').value='8';field('y').value='17';field('z').value='10';submit();
    assert.equal(replies[46].args.workstation,'crafter');assert.equal(replies[46].args.slots,undefined);
    await finish(46,'已读取合成器');
    select('query_rules','workstation');field('operationRef').value='other';
    field('operationRef').dispatchEvent(new Event('change'));submit();
    assert.equal(replies[47].args.workstation,undefined);assert.equal(replies[47].args.operationRef,'other');
    replies[47].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{
      scope:'window_options',workstation:'crafter',operationRef:'other',disabledSlots:[1],powered:false,
      grid:[{item:'minecraft:oak_log',count:2,hasComponentChanges:true},...Array(8).fill(null)],
      preview:{item:'minecraft:oak_planks',count:4,hasComponentChanges:false}}}}));
    await turn();assert.match(result.textContent,/合成器/);assert.match(result.textContent,/oak_log.*2.*组件/);
    assert.match(result.textContent,/1.*停用/);assert.match(result.textContent,/预览.*oak_planks.*4/);
    assert.doesNotMatch(result.textContent,/入包|信标/);

    select('operate_workstation','configure');
    field('x').value='8';field('y').value='17';field('z').value='10';
    const mode=field('crafterMode'),config=element('#arguments');
    const base={intent:'configure',roleRef:'role-b',x:8,y:17,z:10};
    /** @param {string} name */
    function setMode(name){mode.value=name;mode.dispatchEvent(new Event('change'));}
    /** @param {string} part @param {number} slot */
    function cell(part,slot){
      const name='crafter-'+part+'-'+slot;
      const queue=[config];
      for(const row of queue){
        if(Reflect.get(row,'name')===name)return row;
        queue.push(...row.children);
      }
      throw new Error('未找到 '+name);
    }
    /** @param {string} part @param {number} slot @param {string} value */
    function enter(part,slot,value){
      const input=cell(part,slot);
      input.value=value;input.dispatchEvent(new Event('input'));
    }
    /** @param {number} slot @param {boolean} enabled */
    function disableSlot(slot,enabled){
      const input=cell('off',slot);
      Reflect.set(input,'checked',enabled);input.dispatchEvent(new Event('change'));
    }
    const matrix=config.children.find(row=>row.children[1]===field('slots'))?.children[2];
    assert.ok(matrix);
    setMode('disabled');assert.equal(field('slots').disabled,true);
    submit();assert.deepEqual(replies[48].args,{...base,disabledSlots:[]});
    await finish(48,'全部启用');
    for(const i of [8,1]){
      const entry=matrix.children[i].children[0];
      entry.value='off';entry.dispatchEvent(new Event('change'));
    }
    submit();assert.deepEqual(replies[49].args,{...base,disabledSlots:[1,8]});
    await finish(49,'只停用两格');
    setMode('grid');assert.equal(matrix.children.length,9);
    assert.equal(cell('count',0).disabled,true);
    enter('item',0,'bad id');submit();
    assert.equal(replies.length,50);assert.match(element('#tool-status').textContent,/槽 0.*物品 ID/);
    enter('item',0,'minecraft:stone');enter('count',0,'100');submit();
    assert.equal(replies.length,50);assert.match(element('#tool-status').textContent,/槽 0.*99/);
    enter('count',0,'99');enter('likeSlot',0,'45');submit();
    assert.equal(replies.length,50);assert.match(element('#tool-status').textContent,/槽 0.*44/);
    enter('likeSlot',0,'0');matrix.children[8].dispatchEvent(new Event('click'));
    assert.equal(cell('item',0).value,'minecraft:stone');
    enter('item',8,'oak_log');enter('likeSlot',8,'44');
    field('workstation').value='crafter';field('fixedPosition').value='true';field('timeoutMs').value='3000';
    submit();
    assert.deepEqual(replies[50].args,{...base,workstation:'crafter',fixedPosition:true,timeoutMs:3000,
      grid:[{item:'minecraft:stone',count:99,likeSlot:0},...Array(7).fill(null),{item:'oak_log',count:1,likeSlot:44}]});
    await finish(50,'目标布局');
    setMode('both');assert.equal(cell('item',0).value,'');assert.equal(cell('likeSlot',8).value,'');
    disableSlot(0,true);assert.equal(cell('item',0).disabled,true);
    matrix.children[4].dispatchEvent(new Event('click'));
    enter('item',4,'oak_planks');assert.equal(cell('off',4).disabled,true);
    disableSlot(4,true);submit();
    assert.equal(replies.length,51);assert.match(element('#tool-status').textContent,/槽 4.*不能停用/);
    disableSlot(4,false);enter('count',4,'2');
    enter('likeSlot',4,'11');enter('item',4,'');
    assert.equal(cell('off',4).disabled,false);assert.equal(cell('likeSlot',4).value,'');
    enter('item',4,'oak_planks');
    field('workstation').value='';field('fixedPosition').value='';field('timeoutMs').value='';
    submit();assert.deepEqual(replies[51].args,{...base,disabledSlots:[0],
      grid:[null,null,null,null,{item:'oak_planks',count:1},null,null,null,null]});
    await finish(51,'禁用并布料');
    setMode('slots');assert.equal(field('slots').disabled,false);assert.equal(field('slots').value,'{}');
    const single=matrix.children[7].children[0];single.value='off';single.dispatchEvent(new Event('change'));
    submit();assert.deepEqual(replies[52].args,{...base,slots:{7:false}});
    await finish(52,'局部调整');
    select('navigate','portal');
    assert.match(element('#intent-help').textContent,/下界传送门/);
    field('x').value='8';field('y').value='17';field('z').value='11';
    field('dimension').value='minecraft:the_nether';field('fixedPosition').value='true';submit();
    assert.deepEqual(replies[53].args,{intent:'portal',roleRef:'role-b',x:8,y:17,z:11,dimension:'minecraft:the_nether',fixedPosition:true});
    await finish(53,'原地过门');
    role.value='role-a';role.dispatchEvent(new Event('change'));await turn();
    select('use_item','sustain');
    assert.match(element('#intent-help').textContent,/普通望远镜.*停止使用物品/);
    const spyglass=field('item'),fromSlot=field('from'),current=field('currentHand'),duration=field('durationMs');
    assert.equal(spyglass.required,true);assert.equal(spyglass.value,'minecraft:spyglass');
    assert.deepEqual(fromSlot.children.map(option=>option.value),['',...Array.from({length:37},(_,i)=>String(i+9))]);
    const use={intent:'sustain',roleRef:'role-a',item:'minecraft:spyglass'};
    spyglass.value='bread';submit();
    assert.equal(replies.length,54);assert.match(element('#tool-status').textContent,/普通望远镜/);
    spyglass.value=use.item;fromSlot.value='8';submit();
    assert.equal(replies.length,54);assert.match(element('#tool-status').textContent,/来源槽 9 至 45/);
    fromSlot.value='45';current.value='true';submit();
    assert.equal(replies.length,54);assert.match(element('#tool-status').textContent,/不能指定来源槽/);
    current.dispatchEvent(new Event('change'));
    assert.equal(fromSlot.disabled,true);assert.equal(fromSlot.value,'');
    field('hand').value='off';submit();
    assert.deepEqual(replies[54].args,{...use,currentHand:true,hand:'off'});
    const active={ref:'running-a',state:'running'};
    replies[54].resolve(Response.json({ok:true,result:{kind:'accepted',operation:active}}));
    await turn();assert.match(result.textContent,/请求已受理/);assert.doesNotMatch(result.textContent,/已发送|服务器确认/);
    current.value='false';current.dispatchEvent(new Event('change'));
    assert.equal(fromSlot.disabled,false);fromSlot.value='45';field('hand').value='main';
    for(const ms of ['0','120000','1.5']){
      duration.value=ms;submit();assert.equal(replies.length,55);assert.match(element('#tool-status').textContent,/持续时长/);
    }
    duration.value='500';field('timeoutMs').value='500';submit();
    assert.equal(replies.length,55);assert.match(element('#tool-status').textContent,/短于操作期限/);
    field('timeoutMs').value='3000';submit();
    assert.deepEqual(replies[55].args,{...use,currentHand:false,from:45,hand:'main',durationMs:500,timeoutMs:3000});
    replies[55].resolve(Response.json({ok:true,result:{kind:'accepted',operation:{ref:'queued-a',state:'queued'}}}));
    await turn();
    select('control_operations','release_item');
    assert.match(element('#intent-help').textContent,/进食.*望远镜/);
    const original=field('operationRef');
    assert.deepEqual(original.children.map(option=>option.value),['','running-a']);
    assert.equal(field('hand').children[0].textContent,'不限定哪只手');
    field('hand').value='head';submit();
    assert.equal(replies.length,56);assert.match(element('#tool-status').textContent,/主手或副手/);
    original.value='running-a';field('hand').value='off';submit();
    assert.deepEqual(replies[56].args,{intent:'release_item',roleRef:'role-a',operationRef:'running-a',hand:'off'});
    replies[56].resolve(Response.json({ok:true,result:{kind:'accepted',data:{changed:true,targetOperation:active}}}));
    await turn();assert.match(element('#tool-status').textContent,/停止请求已受理.*原操作/);
    assert.doesNotMatch(result.textContent,/服务器确认停止使用/);
    select('inspect_operations','status');field('operationRef').value='running-a';submit();
    const facts={item:use.item,hand:'off',sentToServer:true,started:true,released:null,waitedMs:380,
      handStatus:'unknown',reason:'unconfirmed',message:'尚未确认使用状态，请查询原操作和手持物品。'};
    replies[57].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{acknowledged:false,
      operation:{ref:'running-a',state:'interrupted',outcome:'unknown',data:facts}}}}));
    await turn();
    for(const fact of ['使用物品　minecraft:spyglass','使用的手　副手','已发送使用请求　是','服务器确认开始使用　是',
      '服务器确认停止使用　尚未确认','已等待　380 毫秒','手持装备　尚未确认',facts.message])
      assert.ok(result.textContent.includes(fact),fact);
    assert.doesNotMatch(result.textContent,/running-a|unconfirmed|服务器确认停止使用　否/);
    field('operationRef').value='queued-a';submit();
    replies[58].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{acknowledged:false,
      operation:{ref:'queued-a',state:'completed',outcome:'achieved',data:{...facts,hand:'main',released:true,
        waitedMs:500,handStatus:'restored',reason:null,message:null}}}}}));
    await turn();assert.match(result.textContent,/服务器确认停止使用　是/);assert.match(result.textContent,/手持装备　已恢复/);
    select('control_operations','release_item');field('operationRef').value='running-a';field('hand').value='main';
    role.value='role-b';role.dispatchEvent(new Event('change'));await turn();
    assert.equal(field('operationRef').value,'');assert.equal(field('hand').value,'');
    submit();assert.deepEqual(replies[59].args,{intent:'release_item',roleRef:'role-b'});
    replies[59].resolve(Response.json({ok:true,result:{kind:'result',outcome:'not_applicable',data:{changed:false,targetOperation:null}}}));
    await turn();assert.match(element('#tool-status').textContent,/未发起停止/);
    select('navigate','pearl');
    assert.match(element('#intent-help').textContent,/末影珍珠.*生命/);
    field('x').value='8.5';field('y').value='17';field('z').value='13.5';field('distance').value='1.8';
    field('hand').value='off';field('from').value='45';field('minHealth').value='6';submit();
    assert.deepEqual(replies[60].args,{intent:'pearl',roleRef:'role-b',x:8.5,y:17,z:13.5,distance:1.8,
      hand:'off',from:45,minHealth:6});
    await finish(60,'末影珍珠传送');
    select('use_item','defend');
    assert.match(element('#intent-help').textContent,/盾牌.*1000/);
    field('hand').value='off';field('from').value='45';field('timeoutMs').value='1000';
    submit();assert.equal(replies.length,61);assert.match(element('#tool-status').textContent,/短于操作期限/);
    field('durationMs').value='320';submit();
    assert.deepEqual(replies[61].args,{intent:'defend',roleRef:'role-b',from:45,hand:'off',timeoutMs:1000,durationMs:320});
    await finish(61,'举盾');
    select('use_item','sustain');
    field('item').value='minecraft:shield';field('currentHand').value='true';
    field('currentHand').dispatchEvent(new Event('change'));assert.ok(field('from').disabled);
    submit();assert.deepEqual(replies[62].args,{intent:'sustain',roleRef:'role-b',item:'minecraft:shield',currentHand:true});
    await finish(62,'持续举盾');
    select('use_item','cast');
    assert.match(element('#intent-help').textContent,/水面方块.*3 至 8 格.*收竿/);
    assert.deepEqual(field('from').children.map(option=>option.value),['',...Array.from({length:37},(_,i)=>String(i+9))]);
    field('x').value='8';submit();
    assert.equal(replies.length,63);assert.match(element('#tool-status').textContent,/完整填写水面方块坐标/);
    field('y').value='16.5';field('z').value='13';submit();
    assert.equal(replies.length,63);assert.match(element('#tool-status').textContent,/整数/);
    field('y').value='16';field('from').value='45';field('currentHand').value='true';
    field('currentHand').dispatchEvent(new Event('change'));
    assert.equal(field('from').value,'');assert.ok(field('from').disabled);
    field('hand').value='off';field('timeoutMs').value='3000';submit();
    assert.deepEqual(replies[63].args,{intent:'cast',roleRef:'role-b',hand:'off',currentHand:true,x:8,y:16,z:13,timeoutMs:3000});
    replies[63].resolve(Response.json({ok:true,result:{kind:'accepted',operation:{ref:'line',state:'running'}}}));
    await turn();assert.match(result.textContent,/请求已受理/);assert.doesNotMatch(result.textContent,/已确认抛竿/);
    select('use_item','reel');
    assert.match(element('#intent-help').textContent,/收回.*浮漂/);
    assert.deepEqual(element('#arguments').children.map(row=>Reflect.get(row.children[1],'name')).sort(),['hand','timeoutMs']);
    field('hand').value='off';field('timeoutMs').value='5000';submit();
    assert.deepEqual(replies[64].args,{intent:'reel',roleRef:'role-b',hand:'off',timeoutMs:5000});
    const rod={item:'minecraft:fishing_rod',hand:'off',sentToServer:true,started:true,released:null,
      handStatus:'unknown',waitedMs:310,reason:'unconfirmed',message:'鱼竿操作尚未确认，请查看原操作和现场。'};
    replies[64].resolve(Response.json({ok:true,result:{kind:'result',outcome:'unknown',data:rod}}));
    await turn();
    for(const text of ['使用的手　副手','已确认抛竿　是','已确认收竿　尚未确认','手持装备　尚未确认',rod.message])
      assert.ok(result.textContent.includes(text),text);
    assert.doesNotMatch(result.textContent,/停止使用|已确认收竿　否|unconfirmed/);
    select('collect_resources','fish');
    assert.match(element('#intent-help').textContent,/咬钩.*默认 1 件.*上限默认等于目标件数/);
    submit();assert.deepEqual(replies[65].args,{intent:'fish',roleRef:'role-b'});
    await finish(65,'自动选择钓点');
    field('item').value='bad name';submit();
    assert.equal(replies.length,66);assert.match(element('#tool-status').textContent,/战利品 ID/);
    field('item').value='cod';
    for(const name of ['count','maxCasts']){
      for(const invalid of ['0','65','1.5']){
        field(name).value=invalid;submit();assert.equal(replies.length,66);
        assert.match(element('#tool-status').textContent,/1 至 64/);
      }
      field(name).value='';
    }
    field('count').value='3';field('maxCasts').value='2';field('hand').value='main';field('from').value='9';
    field('x').value='8';field('y').value='16';field('z').value='13';field('timeoutMs').value='120000';submit();
    assert.deepEqual(replies[66].args,{intent:'fish',roleRef:'role-b',item:'cod',count:3,maxCasts:2,
      x:8,y:16,z:13,hand:'main',from:9,timeoutMs:120000});
    const catchData={unit:'fish',item:'minecraft:cod',sentToServer:true,requestedCount:3,confirmedCount:1,storedCount:2,
      remainingCount:2,extraCount:0,finalCount:null,message:'已确认抛竿 2 次、咬钩 2 次、收竿 2 次。已到达抛竿次数上限，请核对已有鱼获。'};
    replies[66].resolve(Response.json({ok:true,result:{kind:'result',outcome:'partial',data:catchData}}));
    await turn();
    for(const text of ['战利品 ID　minecraft:cod','计入目标的件数　1','本次鱼获入包总件数　2','还差件数　2',catchData.message])
      assert.ok(result.textContent.includes(text),text);
    assert.doesNotMatch(result.textContent,/经验|确认移除方块|最终库存/);
    select('inspect_operations','status');field('operationRef').value='other';submit();
    const uncertainCatch={...catchData,storedCount:null,message:'已确认抛竿 2 次、咬钩 2 次、收竿 2 次。收竿后未确认本次鱼获入包，请核对背包。'};
    replies[67].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{acknowledged:false,
      operation:{ref:'other',state:'failed',outcome:'unknown',data:uncertainCatch}}}}));
    await turn();
    assert.match(result.textContent,/计入目标的件数　1/);
    assert.match(result.textContent,/本次鱼获入包总件数　尚未确认/);
    assert.ok(result.textContent.includes(uncertainCatch.message));
    select('interact_entity','care');
    assert.match(element('#intent-help').textContent,/剪刀.*剪毛.*默认 8 格/);
    assert.deepEqual(field('nearest').children.map(option=>option.value),['','sheep']);
    assert.ok(!element('#arguments').children.some(row=>Reflect.get(row.children[1],'name')==='item'));
    for(const [name,value] of [['nearest','pig'],['radius','0'],['radius','17'],['from','8'],['from','46'],
      ['hand','both'],['fixedPosition','1'],['timeoutMs','1'],['timeoutMs','120001'],['entityRef','x'.repeat(65)]]){
      field(name).value=value;submit();assert.equal(replies.length,68,name);field(name).value='';
    }
    field('nearest').value='sheep';field('radius').value='16';field('entityRef').value='sheep-a';
    submit();assert.equal(replies.length,68);assert.match(element('#tool-status').textContent,/实体引用/);
    field('entityRef').value='';field('nearest').dispatchEvent(new Event('change'));
    assert.equal(field('entityRef').disabled,true);
    field('hand').value='main';field('from').value='9';field('currentHand').value='true';
    submit();assert.equal(replies.length,68);assert.match(element('#tool-status').textContent,/来源槽/);
    field('currentHand').value='false';field('fixedPosition').value='false';field('timeoutMs').value='6000';submit();
    assert.deepEqual(replies[68].args,{intent:'care',roleRef:'role-b',nearest:'sheep',radius:16,
      from:9,hand:'main',currentHand:false,fixedPosition:false,timeoutMs:6000});
    const sheared={entityRef:'sheep-a',item:'minecraft:shears',hand:'main',sentToServer:true,changed:true,
      confirmedCount:1,consumedCount:0,durabilityUsed:1,handStatus:'restored',reason:null,message:null,
      approach:{arrived:true,position:{x:8.5,y:17,z:8.5},sentToServer:true,message:null}};
    replies[68].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:sheared}}));
    await turn();
    for(const text of ['剪羊毛','实体引用　sheep-a','接近目标','已到达　是','剪刀 minecraft:shears',
      '已发送实体交互　是','目标状态已变化　是','已确认次数　1','实际消耗件数　0','耐久损耗　1','手持装备　已恢复'])
      assert.ok(result.textContent.includes(text),text);

    select('interact_entity','equipment');
    assert.match(element('#intent-help').textContent,/猪.*装鞍/);
    assert.deepEqual(field('nearest').children.map(option=>option.value),['','pig']);
    field('entityRef').value='pig-a';field('entityRef').dispatchEvent(new Event('input'));
    assert.ok(field('radius').disabled&&field('nearest').disabled);
    field('from').value='45';field('currentHand').value='true';field('currentHand').dispatchEvent(new Event('change'));
    assert.ok(field('from').disabled);assert.equal(field('from').value,'');
    field('hand').value='off';field('fixedPosition').value='true';submit();
    assert.deepEqual(replies[69].args,{intent:'equipment',roleRef:'role-b',entityRef:'pig-a',currentHand:true,
      hand:'off',fixedPosition:true});
    const saddled={...sheared,entityRef:'pig-a',item:'minecraft:saddle',hand:'off',approach:null,
      consumedCount:1,durabilityUsed:0,handStatus:'unchanged'};
    replies[69].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:saddled}}));await turn();
    for(const text of ['给猪装鞍','使用的手　副手','实际消耗件数　1','耐久损耗　0'])assert.ok(result.textContent.includes(text),text);
    assert.doesNotMatch(result.textContent,/接近目标|已乘坐/);

    select('interact_entity','display');
    assert.match(element('#intent-help').textContent,/空的普通或荧光展示框/);
    assert.deepEqual(field('nearest').children.map(option=>option.value),['','item_frame','glow_item_frame']);
    assert.equal(field('item').required,true);
    assert.deepEqual(field('item').children.map(option=>option.value),['',...['apple','stone','dirt','bread','torch','poppy','wheat','carrot']
      .map(name=>'minecraft:'+name)]);
    for(const item of ['','minecraft:saddle']){
      field('item').value=item;submit();assert.equal(replies.length,70);assert.match(element('#tool-status').textContent,/展示框/);
    }
    field('nearest').value='glow_item_frame';field('item').value='minecraft:torch';submit();
    assert.deepEqual(replies[70].args,{intent:'display',roleRef:'role-b',nearest:'glow_item_frame',item:'minecraft:torch'});
    replies[70].resolve(Response.json({ok:true,result:{kind:'accepted',operation:{ref:'frame-use',state:'running'}}}));await turn();
    assert.match(result.textContent,/请求已受理/);assert.doesNotMatch(result.textContent,/已确认次数|实际消耗/);
    select('inspect_operations','status');field('operationRef').value='frame-use';submit();
    const displayFacts={...saddled,entityRef:'frame-a',item:'minecraft:torch',confirmedCount:0,consumedCount:null,
      durabilityUsed:null,handStatus:'unknown',reason:'unconfirmed',message:'实体或物品变化尚未确认，请核对原操作、实体和背包。'};
    replies[71].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{acknowledged:false,
      operation:{ref:'frame-use',state:'failed',outcome:'unknown',data:displayFacts}}}}));await turn();
    for(const text of ['放入展示框','火把 minecraft:torch','目标状态已变化　是','已确认次数　0','实际消耗件数　尚未确认',
      '耐久损耗　尚未确认','手持装备　尚未确认',displayFacts.message])assert.ok(result.textContent.includes(text),text);
    assert.doesNotMatch(result.textContent,/实际消耗件数　0|unconfirmed/);

    select('interact_entity','interact');
    assert.match(element('#intent-help').textContent,/空手.*当前角色.*坐下或站起.*不会发送交互/);
    assert.ok(!element('#arguments').children.some(row=>['item','from'].includes(Reflect.get(row.children[1],'name'))));
    assert.deepEqual(field('nearest').children.map(option=>option.value),['','wolf','cat','parrot']);
    assert.equal(field('operation').required,true);
    assert.deepEqual(field('operation').children.map(option=>option.textContent),['请选择目标姿态','坐下','站起']);
    for(const op of ['','toggle']){
      field('operation').value=op;submit();assert.equal(replies.length,72);assert.match(element('#tool-status').textContent,/坐下或站起/);
    }
    field('operation').value='sit';field('nearest').value='cat';field('currentHand').value='true';submit();
    assert.deepEqual(replies[72].args,{intent:'interact',roleRef:'role-b',operation:'sit',nearest:'cat',currentHand:true});
    const sitting={entityRef:'cat-a',item:null,hand:null,sentToServer:false,changed:false,confirmedCount:0,consumedCount:0,
      durabilityUsed:0,handStatus:'unchanged',approach:null,reason:null,message:'目标已坐下。'};
    replies[72].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:sitting}}));await turn();
    for(const text of ['调整宠物姿态','目标已坐下。','姿态已符合要求','已发送实体交互　否','目标状态已变化　否','已确认次数　0'])
      assert.ok(result.textContent.includes(text),text);
    assert.doesNotMatch(result.textContent,/放入展示框|使用物品|已发送实体交互　是/);
    select('interact_entity','interact');
    field('operation').value='stand';field('entityRef').value='cat-a';field('hand').value='off';
    field('fixedPosition').value='true';field('timeoutMs').value='4000';submit();
    assert.deepEqual(replies[73].args,{intent:'interact',roleRef:'role-b',operation:'stand',entityRef:'cat-a',
      hand:'off',fixedPosition:true,timeoutMs:4000});
    replies[73].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',
      data:{...sitting,hand:'off',sentToServer:true,changed:true,confirmedCount:1,message:'目标已站起。'}}}));
    await turn();assert.match(result.textContent,/交互方式　空手/);assert.match(result.textContent,/目标已站起/);
    assert.doesNotMatch(result.textContent,/无需发送交互/);

    select('interact_entity','tame');
    assert.match(element('#intent-help').textContent,/一次.*成年狼.*骨头.*成年鹦鹉.*小麦种子/);
    assert.deepEqual(field('nearest').children.map(option=>option.value),['','wolf','parrot']);
    assert.equal(field('item').required,false);
    assert.deepEqual(field('item').children.map(option=>option.value),['','minecraft:bone','minecraft:wheat_seeds']);
    for(const [species,item] of [['wolf','minecraft:wheat_seeds'],['parrot','minecraft:bone'],['cat',''],['','minecraft:apple']]){
      field('nearest').value=species;field('item').value=item;submit();assert.equal(replies.length,74,species+item);
    }
    field('nearest').value='wolf';field('item').value='';field('from').value='36';field('currentHand').value='true';
    submit();assert.equal(replies.length,74);assert.match(element('#tool-status').textContent,/来源槽/);
    field('currentHand').dispatchEvent(new Event('change'));assert.ok(field('from').disabled);
    submit();assert.deepEqual(replies[74].args,{intent:'tame',roleRef:'role-b',nearest:'wolf',currentHand:true});
    const untamed={...saddled,entityRef:'wolf-a',item:'minecraft:bone',changed:false,confirmedCount:0,
      reason:'untamed',message:'本次已消耗一件物品，尚未驯服目标。'};
    replies[74].resolve(Response.json({ok:true,result:{kind:'result',outcome:'partial',data:untamed}}));await turn();
    for(const text of ['尝试驯服','骨头 minecraft:bone','已发送实体交互　是','目标状态已变化　否',
      '已确认次数　0','实际消耗件数　1',untamed.message])assert.ok(result.textContent.includes(text),text);
    assert.doesNotMatch(result.textContent,/实际消耗件数　0|放入展示框/);
    select('interact_entity','tame');
    field('entityRef').value='parrot-a';field('item').value='minecraft:wheat_seeds';
    field('from').value='45';field('hand').value='off';submit();
    assert.deepEqual(replies[75].args,{intent:'tame',roleRef:'role-b',entityRef:'parrot-a',item:'minecraft:wheat_seeds',from:45,hand:'off'});
    replies[75].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',
      data:{...saddled,entityRef:'parrot-a',item:'minecraft:wheat_seeds'}}}));await turn();
    assert.match(result.textContent,/小麦种子 minecraft:wheat_seeds/);assert.match(result.textContent,/已确认次数　1/);

    select('interact_entity','tame');submit();
    assert.deepEqual(replies[76].args,{intent:'tame',roleRef:'role-b'});
    replies[76].resolve(Response.json({ok:true,result:{kind:'result',outcome:'unmet',
      data:{...sitting,entityRef:null,reason:'notFound',message:'没有找到指定范围内的可见目标。'}}}));await turn();
    assert.match(result.textContent,/没有找到指定范围内的可见目标/);
    assert.doesNotMatch(result.textContent,/调整宠物姿态|空手|放入展示框|姿态已符合/);

    select('interact_entity','breed');
    assert.match(element('#intent-help').textContent,/成年牛.*成年羊.*小麦.*最近的同种亲本/);
    assert.ok(!element('#arguments').children.some(row=>Reflect.get(row.children[1],'name')==='item'));
    assert.deepEqual(field('nearest').children.map(option=>option.value).sort(),['','cow','sheep']);
    const firstParent=field('entityRef'),secondParent=field('mateRef');
    for(const [first,second] of [['cow-a',''],['','cow-b'],['cow-a','cow-a'],['cow-a','b'.repeat(65)]]){
      firstParent.value=first;secondParent.value=second;submit();
      assert.equal(replies.length,77);assert.match(element('#tool-status').textContent,/亲本/);
    }
    firstParent.value='cow-a';secondParent.value='cow-b';
    for(const [name,value] of [['nearest','cow'],['radius','8']]){
      field(name).value=value;submit();assert.equal(replies.length,77);field(name).value='';
    }
    firstParent.value='';secondParent.dispatchEvent(new Event('input'));
    assert.ok(firstParent.required&&!firstParent.disabled);
    assert.ok(field('nearest').disabled&&field('radius').disabled);
    firstParent.value='cow-a';field('hand').value='main';field('from').value='9';
    field('fixedPosition').value='true';field('timeoutMs').value='12000';submit();
    assert.deepEqual(replies[77].args,{intent:'breed',roleRef:'role-b',entityRef:'cow-a',mateRef:'cow-b',
      hand:'main',from:9,fixedPosition:true,timeoutMs:12000});
    const fed={...sheared,entityRef:'cow-a',item:'minecraft:wheat',changed:null,confirmedCount:2,consumedCount:2,
      durabilityUsed:0,approach:null,reason:'waiting',message:'已确认投喂 2 次。尚未确认同种幼体出生。'};
    replies[77].resolve(Response.json({ok:true,result:{kind:'result',outcome:'unknown',data:fed}}));await turn();
    for(const text of ['繁殖牛羊','小麦 minecraft:wheat','已消耗小麦件数　2','已观察到亲本附近新生的同种幼体　尚未确认',fed.message])
      assert.ok(result.textContent.includes(text),text);
    assert.doesNotMatch(result.textContent,/放入展示框|已确认次数　2|目标状态已变化|同种幼体　是|同种幼体　否/);

    select('interact_entity','breed');
    for(const [name,value] of [['nearest','pig'],['radius','17']]){
      field(name).value=value;submit();assert.equal(replies.length,78);field(name).value='';
    }
    field('nearest').value='sheep';field('nearest').dispatchEvent(new Event('change'));
    assert.ok(field('entityRef').disabled&&field('mateRef').disabled);
    field('radius').value='16';field('from').value='45';field('currentHand').value='true';
    submit();assert.equal(replies.length,78);assert.match(element('#tool-status').textContent,/来源槽/);
    field('currentHand').dispatchEvent(new Event('change'));assert.ok(field('from').disabled);
    submit();assert.deepEqual(replies[78].args,{intent:'breed',roleRef:'role-b',nearest:'sheep',radius:16,currentHand:true});
    const born={...fed,entityRef:'sheep-a',changed:true,handStatus:'unchanged',reason:null,
      message:'已确认投喂 2 次。已观察到这对亲本附近新生的同种幼体。'};
    replies[78].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:born}}));await turn();
    assert.match(result.textContent,/已观察到亲本附近新生的同种幼体　是/);
    assert.ok(result.textContent.includes(born.message));
    select('interact_entity','breed');submit();
    assert.deepEqual(replies[79].args,{intent:'breed',roleRef:'role-b'});
    replies[79].resolve(Response.json({ok:true,result:{kind:'accepted',operation:{ref:'pair',state:'running'}}}));await turn();
    select('inspect_operations','status');field('operationRef').value='pair';submit();
    const unclearFeed={...fed,confirmedCount:1,consumedCount:null,changed:null,handStatus:'unknown',
      reason:'unconfirmed',message:'已确认投喂 1 次。投喂效果尚未确认，请检查背包与亲本。'};
    replies[80].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:{acknowledged:false,
      operation:{ref:'pair',state:'failed',outcome:'unknown',data:unclearFeed}}}}));await turn();
    assert.ok(result.textContent.includes(unclearFeed.message));
    assert.match(result.textContent,/已消耗小麦件数　尚未确认/);
    assert.match(result.textContent,/已观察到亲本附近新生的同种幼体　尚未确认/);
    select('interact_entity','display');field('item').value='minecraft:wheat';submit();
    assert.deepEqual(replies[81].args,{intent:'display',roleRef:'role-b',item:'minecraft:wheat'});
    replies[81].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',
      data:{...saddled,item:'minecraft:wheat',entityRef:'frame-b'}}}));await turn();
    assert.match(result.textContent,/放入展示框/);assert.doesNotMatch(result.textContent,/繁殖|投喂|幼体/);

    select('access_object','offers');
    assert.match(element('#intent-help').textContent,/村民.*流浪商人.*报价/);
    assert.deepEqual(field('nearest').children.map(option=>option.value).sort(),['','villager','wandering_trader']);
    for(const [name,value] of [['nearest','cow'],['radius','0'],['radius','17'],['entityRef','m'.repeat(65)]]){
      field(name).value=value;submit();assert.equal(replies.length,82,name);field(name).value='';
    }
    field('entityRef').value='merchant-a';field('radius').value='4';submit();assert.equal(replies.length,82);
    field('radius').value='';field('entityRef').dispatchEvent(new Event('input'));
    assert.ok(field('radius').disabled&&field('nearest').disabled);
    field('fixedPosition').value='true';field('timeoutMs').value='3000';submit();
    assert.deepEqual(replies[82].args,{intent:'offers',roleRef:'role-b',entityRef:'merchant-a',fixedPosition:true,timeoutMs:3000});
    replies[82].resolve(Response.json({ok:true,result:{kind:'accepted',operation:{ref:'merchant-visit',state:'running'}}}));
    await turn();
    const merchantPages=element('#tool-pages');
    merchantPages.children[0].dispatchEvent(new Event('click'));await turn();
    assert.equal(replies.length,83);assert.equal(tool.value,'query_rules');assert.equal(intent.value,'workstation');
    assert.ok(field('workstation').disabled);assert.equal(field('operationRef').value,'merchant-visit');
    submit();
    const queryMerchant={intent:'workstation',roleRef:'role-b',operationRef:'merchant-visit'};
    assert.deepEqual(replies[83].args,queryMerchant);
    const quote={offerRef:'last-price',first:{item:'minecraft:emerald',count:3},
      second:{item:'minecraft:book',count:1},output:{item:'minecraft:saddle',count:1},remaining:4};
    const pageOne={scope:'window_options',workstation:'merchant',operationRef:'merchant-visit',entityRef:'merchant-a',
      offers:Array.from({length:12},(_,i)=>({...quote,offerRef:'price-'+i,second:i?quote.second:null,remaining:i?4:0})),
      nextCursor:'more-prices'};
    replies[83].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',data:pageOne}}));await turn();
    assert.match(result.textContent,/商人普通报价.*访问时/);
    assert.match(result.textContent,/emerald × 3.*book × 1.*saddle × 1.*剩余 4 次/);
    assert.match(result.textContent,/剩余 0 次（不可用）/);assert.doesNotMatch(result.textContent,/自动合成器|信标/);
    const [soldOut,oldPrice]=merchantPages.children;
    assert.ok(soldOut.disabled);soldOut.dispatchEvent(new Event('click'));await turn();
    assert.equal(tool.value,'query_rules');assert.equal(replies.length,84);
    const nextPrice=merchantPages.children.find(control=>control.textContent==='下一页');assert.ok(nextPrice);
    nextPrice.dispatchEvent(new Event('click'));
    assert.deepEqual(replies[84].args,{...queryMerchant,cursor:'more-prices'});
    replies[84].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',
      data:{...pageOne,offers:[quote],nextCursor:null}}}));await turn();
    oldPrice.dispatchEvent(new Event('click'));await turn();assert.equal(tool.value,'query_rules');
    assert.equal(merchantPages.children.length,1);
    merchantPages.children[0].dispatchEvent(new Event('click'));await turn();
    assert.equal(tool.value,'trade');assert.equal(intent.value,'execute');assert.equal(replies.length,85);
    assert.equal(field('offerRef').value,'last-price');assert.equal(field('offerRef').required,true);
    assert.match(element('#tool-status').textContent,/尚未提交交易/);
    assert.match(result.textContent,/emerald × 3.*book × 1.*saddle × 1/);
    for(const [name,value] of [['offerRef',''],['offerRef','q'.repeat(65)],['tradeExecutions','0'],['tradeExecutions','65'],
      ['tradeExecutions','1.5'],['maxInputCount','0'],['maxInputCount','8193'],['timeoutMs','1']]){
      const input=field(name),saved=input.value;input.value=value;submit();
      assert.equal(replies.length,85,name);input.value=saved;
    }
    field('tradeExecutions').value='2';field('maxInputCount').value='8';field('fixedPosition').value='true';
    field('timeoutMs').value='6000';submit();
    assert.deepEqual(replies[85].args,{intent:'execute',roleRef:'role-b',offerRef:'last-price',
      tradeExecutions:2,maxInputCount:8,fixedPosition:true,timeoutMs:6000});
    /** @param {import('../src/contracts/entity-care.js').EntityData} data @param {string|null} [reason] */
    function merchantReply(data,reason=null){
      const {outcome,data:facts}=merchantResult(data,reason);
      return validatePlayerResult(data.item?'trade':'access_object',{kind:'result',outcome,data:facts,
        operation:{ref:'shop',state:reason?'failed':'completed'},...(reason?{
          error:{code:'EFFECT_UNCONFIRMED',message:'请核对库存。',retry:'inspect_first'}}:{})},data.item?'execute':'offers');
    }
    const traded=/** @type {import('../src/contracts/entity-care.js').EntityData} */({...saddled,hand:null,handStatus:'unchanged',
      entityRef:'merchant-a',confirmedCount:2,consumedCount:8});
    replies[85].resolve(Response.json({ok:true,result:merchantReply(traded)}));await turn();
    for(const text of ['商人交易','交易产物　minecraft:saddle','已确认成交次数　2','已投入总件数　8'])
      assert.ok(result.textContent.includes(text),text);
    assert.doesNotMatch(result.textContent,/给猪装鞍|放入展示框|耐久损耗/);

    select('access_object','offers');field('nearest').value='wandering_trader';field('radius').value='16';submit();
    assert.deepEqual(replies[86].args,{intent:'offers',roleRef:'role-b',nearest:'wandering_trader',radius:16});
    const prices=/** @type {import('../src/contracts/entity-care.js').EntityData} */(
      {...sitting,hand:'main',entityRef:'trader-b',sentToServer:true,changed:true,confirmedCount:3});
    replies[86].resolve(Response.json({ok:true,result:merchantReply(prices)}));await turn();
    assert.match(result.textContent,/已确认普通报价数　3/);assert.doesNotMatch(result.textContent,/宠物|空手|姿态/);
    select('trade','execute');field('offerRef').value='manual-offer';submit();
    assert.deepEqual(replies[87].args,{intent:'execute',offerRef:'manual-offer',roleRef:'role-b'});
    const uncertainTrade={...traded,changed:null,confirmedCount:0,consumedCount:null};
    replies[87].resolve(Response.json({ok:true,result:merchantReply(uncertainTrade,'unconfirmed')}));await turn();
    assert.match(result.textContent,/已确认成交次数　0/);assert.match(result.textContent,/已投入总件数　尚未确认/);
    assert.doesNotMatch(result.textContent,/宠物|空手|已投入总件数　0/);

    select('query_rules','workstation');field('operationRef').value='other';field('operationRef').dispatchEvent(new Event('change'));submit();
    replies[88].resolve(Response.json({ok:true,result:{kind:'result',outcome:'achieved',
      data:{...pageOne,operationRef:'other',offers:[quote],nextCursor:null}}}));await turn();
    const previousMerchant=merchantPages.children[0];assert.ok(previousMerchant);
    role.value='role-a';role.dispatchEvent(new Event('change'));await turn();
    previousMerchant.dispatchEvent(new Event('click'));await turn();
    assert.equal(replies.length,89);assert.equal(tool.value,'query_rules');assert.equal(field('operationRef').value,'');

    select('operate_block','treat');
    assert.match(element('#intent-help').textContent,/嵌眼/);
    field('operation').value='insert';field('x').value='8';field('y').value='17';field('z').value='10';
    field('item').value='flint_and_steel';submit();assert.equal(replies.length,89);
    field('item').value='ender_eye';submit();
    assert.equal(replies[89].args.operation,'insert');assert.equal(replies[89].args.item,'ender_eye');
    await finish(89,'已嵌眼');
    select('use_item','use');
    field('x').value='8';field('y').value='17';field('z').value='10';field('item').value='flint_and_steel';
    submit();assert.equal(replies[90].args.operation,undefined);assert.equal(replies[90].args.item,'flint_and_steel');
    await finish(90,'已点燃');

    select('trade','execute');field('item').value='bread';field('item').dispatchEvent(new Event('input'));
    assert.equal(field('offerRef').disabled,true);
    submit();assert.equal(replies.length,91);
    field('payment').value='emerald';field('paymentCount').value='4';field('outputCount').value='4';
    field('secondPaymentCount').value='2';submit();assert.equal(replies.length,91);
    field('secondPayment').value='missing';submit();assert.equal(replies.length,91);
    field('secondPayment').value='apple';field('entityRef').value='farmer';
    field('entityRef').dispatchEvent(new Event('input'));assert.equal(field('nearest').disabled,true);
    submit();assert.deepEqual(replies[91].args,{intent:'execute',roleRef:'role-a',item:'bread',outputCount:4,payment:'emerald',
      paymentCount:4,secondPayment:'apple',secondPaymentCount:2,entityRef:'farmer'});
    await finish(91,'已按条款交易');

    for(const [tool,intent,mode] of [['observe_world','route_preview','water_only'],['navigate','reach','water'],
      ['navigate','reach','wade']]){
      /** @type {number} */const index=replies.length;
      select(tool,intent);
      assert.match(element('#intent-help').textContent,/全程水路/);
      assert.ok(field('mode').children.some(option=>option.value===mode));
      field('x').value='8.5';field('y').value='17';field('z').value='10.5';field('mode').value=mode;submit();
      assert.deepEqual(replies[index].args,{intent,roleRef:'role-a',x:8.5,y:17,z:10.5,mode});
      await finish(index,'已核对脚位');
    }
    select('use_item','eat');
    /** @type {number} */const fullIndex=replies.length;
    assert.match(element('#intent-help').textContent,/饥饿值已满/);
    field('allowWhenFull').value='true';
    field('item').value='bread';submit();assert.equal(replies.length,fullIndex);
    field('item').value='golden_apple';field('count').value='2';submit();assert.equal(replies.length,fullIndex);
    field('count').value='1';submit();
    assert.deepEqual(replies[fullIndex].args,{intent:'eat',roleRef:'role-a',item:'golden_apple',count:1,allowWhenFull:true});
    await finish(fullIndex,'已食用金苹果');
    select('navigate','reach');
    const departure=Number(replies.length);
    field('x').value='13.5';field('y').value='17';field('z').value='10.5';
    field('launch').value='true';field('mode').value='water';submit();
    assert.equal(replies.length,departure);
    field('mode').value='boat';submit();assert.equal(replies.length,departure);
    field('launch').value='false';submit();assert.equal(replies.length,departure);
    field('launch').value='true';
    field('mode').value='rail';submit();
    assert.deepEqual(replies[departure].args,{intent:'reach',mode:'rail',x:13.5,y:17,z:10.5,roleRef:'role-a',launch:true});
    await finish(departure,'已到站');
    for(const [tool,intent] of [['observe_world','route_preview'],['navigate','reach']]){
      /** @type {number} */const index=replies.length;
      select(tool,intent);
      assert.match(element('#intent-help').textContent,/普通木船.*首位.*12 格.*船底中心.*水源格/);
      assert.ok(field('mode').children.some(option=>option.value==='boat'));
      field('mode').value='boat';field('x').value='8.5';field('y').value='17';
      field('z').value='10.5';field('distance').value='0.3';
      if(intent==='reach')field('timeoutMs').value='15000';
      submit();
      assert.deepEqual(replies[index].args,{intent,roleRef:'role-a',mode:'boat',x:8.5,y:17,z:10.5,distance:0.3,
        ...(intent==='reach'?{timeoutMs:15000}:{})});
      await finish(index,'已核对木船航线');
    }
  }finally{
    page.dispatchEvent(new Event('pagehide'));
    for(const reply of replies)reply.resolve(Response.json({ok:false}));
    await turn();
  }
});
