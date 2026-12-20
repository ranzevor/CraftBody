import test from 'node:test';
import assert from 'node:assert/strict';
import { createMinecraftDomain } from '../src/adapters/minecraft/minecraftDomain.js';
import { createMessageHistory, messagePacketNames } from '../src/adapters/minecraft/messageHistory.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { synchronizedRegistryIds } from '../src/adapters/minecraft/configurationRegistry.js';
import { createBotSession } from '../src/sessions/botSession.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { historyAgeMs, historyCapacity, matchesHistory } from '../src/contracts/player-content.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} Packet */
/** @typedef {import('../src/contracts/player-content.js').ChatRequest} Request */
/** @typedef {ReturnType<typeof createMinecraftDomain>} Domain */
/** @typedef {ReturnType<typeof createProtocolLifecycle>} Lifecycle */
/** @param {string} value */
const text=value=>({type:'string',value});
/** @param {Record<string,unknown>} value */
const compound=value=>({type:'compound',value});
const type={chatType:0};
/** @param {string[]} parameters @param {string} [translationKey] */
function decoration(parameters,translationKey='chat.type.text'){
  return compound({translation_key:text(translationKey),parameters:{type:'list',value:{type:'string',value:parameters}}});
}
/** @param {string} message @param {Record<string,unknown>} [options] */
function player(message,options={}){
  return {senderUuid:offlinePlayerUuid('Speaker'),index:0,signature:undefined,plainMessage:message,
    timestamp:1700000000000n,salt:27n,previousMessages:[],unsignedChatContent:undefined,filterType:0,
    filterTypeMask:undefined,type,networkName:text('发言人'),networkTargetName:undefined,...options};
}

/** 所有消息通过固定版本边界编解码和当前生命周期的真实接收回调。
 * @param {import('node:test').TestContext} t @param {string} [username] */
async function fixture(t,username='ChatOne'){
  const clock=new FakeClock();
  const otherHistory=createMessageHistory(clock);
  let checkReplay=false;
  /** @type {null|(()=>void)} */let replay=null;
  const boundaries=new Map(/** @type {const} */(['login','configuration','play']).map(state=>
    [state,createPacketBoundary({state,direction:'toClient',data:minecraftProtocolData})]));
  /** @type {{domain:Domain,lifecycle:Lifecycle,started?:Promise<void>}[]} */const connections=[];
  const session=createBotSession({clock,sessionRef:username,connectionKey:username,connectTimeoutMs:4*historyAgeMs,cleanupTimeoutMs:100,
    driver:{createConnection(options){
      const {context,sessionPort}=options,scope=sessionPort.read();assert.ok(scope);
      const domain=createMinecraftDomain({context,sessionEpoch:scope.epoch,sessionPort,clock,createPlayer:createPlayerEntity});
      const lifecycle=createProtocolLifecycle({signal:context.signal,clock,isCurrent:()=>sessionPort.read()!==null,username,
        endpoint:{host:'127.0.0.1',port:25565},setCompressionThreshold:()=>true,getChunkRate:()=>1,
        clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,
          enableTextFiltering:false,enableServerListing:true},
        sendPacket:(_packet,allowed)=>{assert.equal(allowed(),true);},onError(){},
        onConfiguration(event){assert.ok(sessionPort.beginConfiguration(event));domain.beginConfiguration(event);},
        onPacket(packet,stamp){
          const result=domain.reduce(packet,stamp);
          if(checkReplay&&messagePacketNames.includes(packet.data.name)){
            const sequence=domain.inspect().sequence;
            replay=()=>otherHistory.receive(packet,stamp,sequence);
            assert.throws(replay);
          }
          return result;
        }});
      const connection=/** @type {typeof connections[number]} */({domain,lifecycle});
      connections.push(connection);
      return {start:()=>{connection.started=lifecycle.start();return connection.started;},
        close:deadline=>{lifecycle.close();domain.close(deadline);}};
    }}});
  t.after(async()=>{
    await session.dispose();
    for(const boundary of boundaries.values())boundary.dispose();
    assert.equal(clock.pendingCount,0);
  });
  assert.equal(session.connect().status,'accepted');
  const connection=connections[0];assert.ok(connection);
  await connection.started;
  const {domain,lifecycle}=connection;
  /** @param {string} name @param {Record<string,unknown>} params @param {'login'|'configuration'|'play'} [state] */
  async function receive(name,params,state='play'){
    const boundary=boundaries.get(state);assert.ok(boundary);
    const packet=/** @type {Packet} */(boundary.decode(boundary.encode({name,params})));
    await lifecycle.receive(packet);
  }
  await receive('success',{username,uuid:offlinePlayerUuid(username),properties:[],strictErrorHandling:false},'login');
  /** @param {string[]} [noticeParameters] @param {string[]} [fonts]
   * @param {{translationKey:string,parameters:string[]}[]} [templates] */
  async function configure(noticeParameters=['content'],fonts=[],templates=[]){
    for(const id of synchronizedRegistryIds){
      const value=id==='minecraft:dimension_type'?{min_y:{type:'int',value:-64},height:{type:'int',value:384},logical_height:{type:'int',value:384}}:{};
      const full=decoration(['sender','content']);
      const entries=id==='minecraft:chat_type'?[
        {key:'minecraft:chat',value:compound({chat:full,narration:full})},
        {key:'craftbody:notice',value:compound({chat:decoration(noticeParameters),narration:full})},
        {key:'craftbody:sender',value:compound({chat:decoration(['sender']),narration:full})},
        {key:'craftbody:target',value:compound({chat:decoration(['target']),narration:full})},
        {key:'craftbody:muted',value:compound({chat:compound({...full.value,style:compound({obfuscated:{type:'byte',value:1}})}),narration:full})},
        ...fonts.map((font,index)=>({key:'craftbody:font_'+index,value:compound({
          chat:compound({...full.value,style:compound({font:text(font)})}),narration:full})})),
        ...templates.map(({translationKey,parameters},index)=>({key:'craftbody:template_'+index,
          value:compound({chat:decoration(parameters,translationKey),narration:full})}))
      ]:[{key:'minecraft:entry',value:compound(value)}];
      await receive('registry_data',{id,entries},'configuration');
    }
    await receive('finish_configuration',{},'configuration');
    await receive('login',{entityId:7,isHardcore:false,worldNames:['minecraft:overworld'],maxPlayers:20,viewDistance:8,
      simulationDistance:8,reducedDebugInfo:false,enableRespawnScreen:true,doLimitedCrafting:false,enforcesSecureChat:false,
      worldState:{dimension:0,name:'minecraft:overworld',hashedSeed:0n,gamemode:'survival',previousGamemode:-1,
        isDebug:false,isFlat:false,death:undefined,portalCooldown:0}});
  }
  await configure();
  /** @param {Request} [input] */
  function read(input={}){
    const result=domain.readMessages(input);
    assert.equal(matchesHistory(input,result),true);
    return result;
  }
  /** @param {import('../src/contracts/player-content.js').ScreenRequest} query */
  const panel=query=>domain.readScreen(query,username);
  /** @param {number} mask @param {number} [listed] @param {unknown} [displayName] @param {string} [name] */
  function profile(mask,listed,displayName,name='Guest'){
    return receive('player_info',{action:{_value:mask,add_player:!!(mask&1),initialize_chat:false,
      update_game_mode:!!(mask&4),update_listed:!!(mask&8),update_latency:false,update_display_name:!!(mask&32)},
      data:[{uuid:guest,player:mask&1?{name,properties:[{name:'skin',value:'NeverExpose',signature:undefined}]}:undefined,
        chatSession:undefined,gamemode:mask&4?0:undefined,listed,latency:undefined,displayName}]});
  }
  return {panel,read,receive,profile,clock,session,configure,domain,checkReplay(){checkReplay=true;},afterReceive(){
    assert.ok(replay);assert.throws(replay);assert.deepEqual(otherHistory.read({}),{messages:[],truncated:false});
  }};
}

const guest='00000000-0000-0000-0000-00000000000a';
const blue={team:'blue',mode:0,name:text('蓝队'),friendlyFire:0,nameTagVisibility:'always',
  collisionRule:'always',formatting:9,prefix:text('【蓝】'),suffix:text('!'),players:['Guest']};
const board={name:'board',action:0,displayText:text('分数'),type:0,number_format:undefined,styling:undefined};
const points={itemName:'Guest',scoreName:'board',value:7,display_name:undefined,number_format:undefined,styling:undefined};

test('计分板只取已展示的目标，隐藏的分数、覆盖的数字和失效目标不能进入文字结果',async t=>{
  const f=await fixture(t);
  const read=()=>f.panel({screen:'scoreboard'});
  const objective={name:'board',action:0,displayText:text('分数'),type:0,number_format:undefined,styling:undefined};
  await f.receive('scoreboard_objective',objective);
  const score={itemName:'first',scoreName:'board',value:7,display_name:text('名称'),number_format:undefined,styling:undefined};
  await f.receive('scoreboard_score',score);
  assert.equal(read().status,'not_displayed');
  await f.receive('scoreboard_display_objective',{position:1,name:'board'});
  await f.receive('scoreboard_score',{...score,itemName:'#hidden',value:9000,display_name:text('隐藏内容')});
  await f.receive('scoreboard_score',{...score,itemName:'second',value:3,number_format:0,display_name:undefined});
  await f.receive('scoreboard_score',{...score,itemName:'third',value:2,number_format:2,display_name:text(''),styling:text('固定')});
  await f.receive('scoreboard_score',{...score,itemName:'last',value:1,number_format:1,display_name:text('末'),
    styling:compound({obfuscated:{type:'byte',value:1}})});
  const result=read();
  assert.deepEqual(result.lines.map(row=>[row.text,row.detail]),[['分数',null],['名称','7'],['second',''],['','固定'],[null,null]]);
  assert.doesNotMatch(JSON.stringify(result),/hidden|隐藏内容|first|third/);
  await f.receive('scoreboard_objective',{...objective,action:2,number_format:2,styling:text('统一')});
  assert.deepEqual(read().lines.map(row=>row.detail),[null,'统一','','固定',null]);
  await f.receive('reset_score',{entity_name:'first',objective_name:'board'});
  await f.receive('reset_score',{entity_name:'second',objective_name:undefined});
  assert.equal(read().lines.length,3);
  await f.receive('scoreboard_display_objective',{position:1,name:''});
  assert.equal(read().status,'not_displayed');
  await f.receive('scoreboard_display_objective',{position:1,name:'board'});
  await f.receive('scoreboard_objective',{name:'board',action:1,displayText:undefined,type:undefined,
    number_format:undefined,styling:undefined});
  assert.equal(read().status,'not_displayed');
  await f.receive('scoreboard_objective',objective);
  await f.receive('scoreboard_display_objective',{position:1,name:'board'});
  assert.equal(read().lines.length,1);
});

test('玩家列表按明确列出标志更新，自定义显示与队伍文字覆盖名称，离表和撤队独立',async t=>{
  const f=await fixture(t);
  const {profile}=f;
  const read=()=>f.panel({screen:'players'});
  await profile(5);
  assert.deepEqual(read().lines,[]);
  await f.receive('playerlist_header',{header:text('题头'),footer:text('结尾')});
  await profile(8,0);
  assert.deepEqual(read().lines.map(row=>row.source),['heading','footer']);
  await profile(8,1);
  await f.receive('teams',blue);
  assert.deepEqual(read().lines.map(row=>row.text),['题头','【蓝】Guest!','结尾']);
  await profile(32,undefined,text('访客'));
  assert.equal(read().lines[1].text,'访客');
  assert.doesNotMatch(JSON.stringify(read()),/Guest|NeverExpose|uuid|chatSession/);
  await profile(32,undefined,compound({text:text('不可见'),obfuscated:{type:'byte',value:1}}));
  assert.equal(read().lines[1].text,null);
  await profile(32);
  assert.equal(read().lines[1].text,'【蓝】Guest!');
  await f.receive('teams',{team:'blue',mode:1,name:undefined,friendlyFire:undefined,nameTagVisibility:undefined,
    collisionRule:undefined,formatting:undefined,prefix:undefined,suffix:undefined,players:undefined});
  assert.equal(read().lines[1].text,'Guest');
  await f.receive('player_remove',{players:[guest]});
  assert.deepEqual(read().lines.map(row=>row.text),['题头','结尾']);
  await profile(8,1);
  assert.equal(read().lines.length,2);
});

test('非默认字体的名单、固定计分和消息不泄露编码文本，默认字体仍可读',async t=>{
  const f=await fixture(t);
  const hidden=compound({text:text('不可辨认的字形'),font:text('custom:icons')});
  const normal=compound({text:text('可读'),font:text('minecraft:default')});
  await f.profile(41,1,hidden);
  await f.receive('scoreboard_objective',board);
  await f.receive('scoreboard_display_objective',{position:1,name:'board'});
  await f.receive('scoreboard_score',{...points,number_format:2,styling:hidden});
  await f.receive('system_chat',{content:compound({text:text('前文'),extra:{type:'list',value:{type:'compound',value:[hidden.value]}}}),isActionBar:false});
  for(const screen of /** @type {const} */(['players','scoreboard','messages'])){
    const result=f.panel({screen});
    assert.equal(result.lines.at(-1)?.status,'unavailable');
    assert.doesNotMatch(JSON.stringify(result),/不可辨认|前文|Guest/);
  }
  await f.profile(32,undefined,normal);
  await f.receive('scoreboard_score',{...points,number_format:2,styling:normal});
  await f.receive('system_chat',{content:normal,isActionBar:false});
  assert.equal(f.panel({screen:'players'}).lines[0].text,'可读');
  assert.equal(f.panel({screen:'scoreboard'}).lines[1].detail,'可读');
  assert.equal(f.panel({screen:'messages'}).lines.at(-1)?.text,'可读');
});

test('界面行的接收时间只取参与显示的文字和计分格式',async t=>{
  const f=await fixture(t);
  const person=()=>f.panel({screen:'players'}).lines[0];
  const score=()=>f.panel({screen:'scoreboard'}).lines[1];
  await f.profile(9,1);
  await f.receive('scoreboard_objective',board);
  await f.receive('scoreboard_display_objective',{position:1,name:'board'});
  await f.receive('scoreboard_score',points);
  f.clock.advanceTo(10);
  await f.profile(32,undefined,text('自定义名'));
  f.clock.advanceTo(20);
  await f.receive('teams',blue);
  f.clock.advanceTo(30);
  await f.profile(12,1);
  await f.receive('scoreboard_objective',{...board,action:2,displayText:text('更新榜题')});
  assert.deepEqual([person().text,person().ageMs],['自定义名',20]);
  assert.deepEqual([score().text,score().ageMs],['【蓝】Guest!',10]);
  await f.profile(32);
  assert.deepEqual([person().text,person().ageMs],['【蓝】Guest!',10]);
  await f.receive('scoreboard_objective',{...board,action:2,number_format:2,styling:text('统一')});
  assert.deepEqual([score().detail,score().ageMs],['统一',0]);
  f.clock.advanceTo(40);
  await f.receive('scoreboard_score',{...points,number_format:2,styling:text('单项')});
  f.clock.advanceTo(50);
  await f.receive('scoreboard_objective',{...board,action:2,number_format:2,styling:text('新统一')});
  assert.deepEqual([score().detail,score().ageMs],['单项',10]);
});

test('计分项范围和名册互不污染，撤下或替换失效来源后可以继续读取',async t=>{
  const f=await fixture(t);
  const list=()=>f.panel({screen:'players'}),read=()=>f.panel({screen:'scoreboard'});
  await f.profile(9,1);
  await f.receive('scoreboard_objective',board);
  await f.receive('scoreboard_display_objective',{position:1,name:'board'});
  await f.receive('scoreboard_score',points);
  await f.receive('scoreboard_score',{...points,itemName:'#'+'x'.repeat(128),display_name:text('隐藏')});
  assert.deepEqual(read().lines.map(row=>row.text),['分数','Guest']);
  assert.equal(list().lines[0].text,'Guest');
  await f.receive('scoreboard_score',{...points,itemName:'x'.repeat(129)});
  assert.equal(read().status,'unavailable');
  assert.equal(list().lines[0].text,'Guest');
  await f.receive('scoreboard_objective',{...board,action:2});
  assert.equal(read().status,'unavailable');
  await f.receive('scoreboard_objective',{name:'board',action:1});
  assert.equal(read().status,'not_displayed');
  await f.receive('scoreboard_objective',board);
  await f.receive('scoreboard_display_objective',{position:1,name:'board'});
  await f.receive('scoreboard_score',{...points,itemName:'x'.repeat(128)});
  assert.equal(read().lines[1].text,'x'.repeat(128));
  await f.profile(9,1,undefined,'x'.repeat(17));
  assert.equal(list().status,'unavailable');assert.equal(read().lines[1].detail,'7');
  await f.profile(9,1,undefined,'x'.repeat(16));
  assert.equal(list().lines[0].text,'x'.repeat(16));
});

test('超过队伍前缀上限时不跨缺口拼接玩家名和后缀',async t=>{
  const f=await fixture(t);
  await f.profile(9,1);
  await f.receive('teams',{...blue,prefix:text('甲'.repeat(600))});
  const clipped=f.panel({screen:'players'});
  assert.equal(clipped.lines[0].text,'甲'.repeat(128));
  assert.ok(clipped.lines[0].truncated&&clipped.truncated);
  await f.receive('teams',{...blue,mode:2,players:undefined,prefix:text('甲'.repeat(128))});
  const complete=f.panel({screen:'players'});
  assert.equal(complete.lines[0].text,'甲'.repeat(128)+'Guest!');
  assert.equal(complete.truncated,false);
});

test('彩色侧栏仅取当前角色队伍，界面内容分批读取，切换配置清除旧显示',async t=>{
  const f=await fixture(t);
  const read=()=>f.panel({screen:'scoreboard'});
  for(const [position,name] of /** @type {const} */([[1,'shared'],[12,'blue']])){
    await f.receive('scoreboard_objective',{name,action:0,displayText:text(name),type:0,number_format:undefined,styling:undefined});
    await f.receive('scoreboard_display_objective',{position,name});
  }
  assert.equal(read().lines[0].text,'shared');
  await f.receive('teams',{team:'t',mode:0,name:text('队伍'),friendlyFire:0,nameTagVisibility:'always',
    collisionRule:'always',formatting:9,prefix:text(''),suffix:text(''),players:['ChatOne']});
  assert.equal(read().lines[0].text,'blue');
  for(let i=0;i<18;i++){
    await f.receive('scoreboard_score',{itemName:'P'+i,scoreName:'blue',value:i,display_name:undefined,number_format:undefined,styling:undefined});
  }
  assert.equal(read().lines.length,16);assert.equal(read().truncated,true);
  const head=f.panel({screen:'scoreboard',limit:1});
  assert.equal(head.hasNext,true);assert.equal(head.lines[0].text,'blue');
  const last=f.panel({screen:'scoreboard',offset:15});
  assert.equal(last.hasNext,false);assert.equal(last.lines[0].text,'P3');
  await f.receive('system_chat',{content:text('消息'),isActionBar:true});
  assert.equal(f.panel({screen:'messages',source:'action_bar'}).lines[0].text,'消息');
  await f.receive('start_configuration',{});
  await f.configure();
  assert.equal(read().status,'not_displayed');
  assert.deepEqual(f.panel({screen:'messages'}).lines,[]);
});
test('1.21.1 玩家、无档案和系统消息归入各自的显示来源，正文不展开交互样式',async t=>{
  const f=await fixture(t);
  await f.receive('player_chat',player('普通发言'));
  await f.receive('player_chat',player('原串不显示',{index:1,unsignedChatContent:compound({
    text:text('展示'),extra:{type:'list',value:{type:'string',value:['文字']}},
    clickEvent:compound({action:text('run_command'),value:text('/say hidden')}),
    hoverEvent:compound({action:text('show_text'),contents:text('悬停内容')})})}));
  await f.receive('profileless_chat',{type,name:text('广播员'),message:text('提醒'),target:text('接收者')});
  await f.receive('system_chat',{content:text('系统通知'),isActionBar:false});
  await f.receive('system_chat',{content:text('系统横条'),isActionBar:true});
  await f.receive('action_bar',{text:text('横条')});
  await f.receive('set_title_text',{text:text('标题')});
  await f.receive('set_title_subtitle',{text:text('副标题')});
  const result=f.read();
  assert.deepEqual(result,{truncated:false,messages:[
    ['player','发言人','普通发言'],['player','发言人','展示文字'],['profileless','广播员','提醒'],['system',null,'系统通知'],
    ['action_bar',null,'系统横条'],['action_bar',null,'横条'],['title',null,'标题'],['subtitle',null,'副标题']
  ].map(([source,sender,text])=>({source,sender,text,status:'observed',ageMs:0,truncated:false}))});
  assert.deepEqual(f.read({source:'action_bar'}).messages.map(row=>row.text),['系统横条','横条']);
});

test('完全过滤和位掩码过滤均不取回正文；无法可靠展示的组件不回退到原串',async t=>{
  const f=await fixture(t);
  await f.receive('player_chat',player('被拦截的原串',{filterType:1,unsignedChatContent:text('覆盖的原串')}));
  await f.receive('player_chat',player('部分掩码',{filterType:2,filterTypeMask:[5n],networkTargetName:text('私下目标')}));
  await f.receive('player_chat',player('不能回退',{unsignedChatContent:compound({text:text('被打乱'),obfuscated:{type:'byte',value:1}})}));
  await f.receive('profileless_chat',{type,name:compound({selector:text('@s')}),message:compound({translate:text('chat.type.text')}),target:undefined});
  await f.receive('player_chat',player('正常可见',{networkName:compound({selector:text('@s')})}));
  const rows=f.read().messages;
  assert.deepEqual(rows.map(row=>[row.source,row.sender,row.status,row.text]),[
    ['player','发言人','filtered',null],['player','发言人','filtered',null],['player','发言人','unavailable',null],
    ['profileless',null,'unavailable',null],['player',null,'observed','正常可见']
  ]);
  assert.equal(rows.every(row=>Object.keys(row).sort().join(',')==='ageMs,sender,source,status,text,truncated'),true);
});

test('内联类型只展示聊天正文使用的字段，旁白和混淆样式不能补出隐藏内容',async t=>{
  const f=await fixture(t);
  /** @param {string[]} parameters @param {boolean} [hidden] */
  const inline=(parameters,hidden=false)=>({data:{
    chat:{translationKey:'chat.type.text',parameters,style:compound(hidden?{obfuscated:{type:'byte',value:1}}:{})},
    narration:{translationKey:'chat.type.text.narrate',parameters:['sender','content'],style:compound({})}
  }});
  await f.receive('profileless_chat',{type:inline(['content']),name:text('旁白姓名'),message:text('仅正文'),target:undefined});
  await f.receive('player_chat',player('仅旁白',{type:inline(['sender'])}));
  await f.receive('player_chat',player('混淆内容',{type:inline(['sender','content'],true)}));
  await f.receive('player_chat',player('两个参数',{type:inline(['sender','content'])}));
  assert.deepEqual(f.read().messages.map(row=>[row.sender,row.status,row.text]),[
    [null,'observed','仅正文'],['发言人','unavailable',null],[null,'unavailable',null],['发言人','observed','两个参数']
  ]);
});

test('注册与内联聊天只保留显示模板引用的参数，未引用内容不会出现在消息和界面文字中',async t=>{
  const f=await fixture(t);
  const both=['sender','content'],team=['target','sender','content'];
  const templates=[
    {translationKey:'item.minecraft.apple',parameters:both,sender:false,content:false},
    {translationKey:'custom.unknown',parameters:both,sender:false,content:false},
    {translationKey:'chat.type.text',parameters:['sender','target','content'],sender:true,content:false},
    {translationKey:'chat.type.text',parameters:['target','content','sender'],sender:false,content:true},
    {translationKey:'commands.message.display.outgoing',parameters:['target','content'],sender:false,content:true},
    ...['chat.type.text','chat.type.announcement','chat.type.emote','commands.message.display.incoming']
      .map(translationKey=>({translationKey,parameters:both,sender:true,content:true})),
    ...['chat.type.team.text','chat.type.team.sent'].map(translationKey=>({translationKey,parameters:team,sender:true,content:true}))
  ];
  await f.receive('start_configuration',{});
  await f.configure([],[],templates);
  for(const [index,{translationKey,parameters,sender,content}] of templates.entries()){
    const inline={data:{chat:{translationKey,parameters,style:compound({})},
      narration:{translationKey:'chat.type.text.narrate',parameters:both,style:compound({})}}};
    for(const type of [{chatType:5+index},inline]){
      if(type===inline)await f.receive('profileless_chat',{type,message:text('正文'),name:text('发言人'),target:text('目标')});
      else await f.receive('player_chat',player('正文',{type,networkTargetName:text('目标')}));
      const message=f.read({limit:1}).messages[0],line=f.panel({screen:'messages',limit:1}).lines[0];
      const expected=[sender?'发言人':null,content?'正文':null,content?'observed':'unavailable'];
      assert.deepEqual([message.sender,message.text,message.status],expected,translationKey);
      assert.deepEqual([line.detail,line.text,line.status],expected,translationKey);
    }
  }
});

test('注册和内联聊天装饰的字体限定同时适用于发言人和正文，不借用旁白',async t=>{
  const f=await fixture(t);
  const fonts=['craftbody:icons','minecraft:default'];
  await f.receive('start_configuration',{});
  await f.configure(['content'],fonts);
  for(const [index,font] of fonts.entries()){
    await f.receive('player_chat',player('注册消息',{type:{chatType:5+index}}));
    const decoration={translationKey:'chat.type.text',parameters:['sender','content']};
    const inline={data:{chat:{...decoration,style:compound({font:text(font)})},narration:{...decoration,style:compound({})}}};
    await f.receive('profileless_chat',{type:inline,name:text('署名'),message:text('内联消息'),target:undefined});
  }
  assert.deepEqual(f.read().messages.map(row=>[row.sender,row.status,row.text]),[
    [null,'unavailable',null],[null,'unavailable',null],['发言人','observed','注册消息'],['署名','observed','内联消息']
  ]);
});

test('编号类型使用本连接同步的画面参数，缺失类型与混淆类型不返回未展示的字段',async t=>{
  const f=await fixture(t);
  await f.receive('player_chat',player('正常正文'));
  await f.receive('player_chat',player('公告',{type:{chatType:1}}));
  await f.receive('profileless_chat',{type:{chatType:2},name:text('署名'),message:text('不展示'),target:undefined});
  await f.receive('player_chat',player('仅显示目标',{type:{chatType:3},networkTargetName:text('接收者')}));
  await f.receive('player_chat',player('样式混淆',{type:{chatType:4}}));
  await f.receive('player_chat',player('缺少类型',{type:{chatType:5}}));
  const rows=f.read().messages;
  assert.deepEqual(rows.map(row=>[row.sender,row.status,row.text]),[
    ['发言人','observed','正常正文'],[null,'observed','公告'],['署名','unavailable',null],
    [null,'unavailable',null],[null,'unavailable',null],[null,'unavailable',null]
  ]);
  await f.receive('start_configuration',{});
  await f.configure(['sender']);
  await f.receive('player_chat',player('新配置隐藏的正文',{type:{chatType:1}}));
  assert.deepEqual(f.read().messages.map(row=>[row.sender,row.status,row.text]),[['发言人','unavailable',null]]);
});

test('其他历史不能重复消费同一个活动协议回执，接收回调结束后也不能重放',async t=>{
  const f=await fixture(t);
  f.checkReplay();
  await f.receive('system_chat',{content:text('只读一次'),isActionBar:false});
  f.afterReceive();
  assert.deepEqual(f.read().messages.map(row=>row.text),['只读一次']);
});

test('完整签名只撤回对应消息，相同正文、前序签名、不同角色和未签名内容独立',async t=>{
  const first=await fixture(t),other=await fixture(t,'ChatTwo');
  const a=Buffer.alloc(256,7),b=Buffer.from(a);
  b[255]=9;
  await first.receive('player_chat',player('相同正文',{signature:a}));
  first.clock.advanceTo(10);
  await first.receive('player_chat',player('相同正文',{index:1,signature:b,previousMessages:[{id:0,signature:a}]}));
  await first.receive('player_chat',player('未签名',{index:2}));
  await other.receive('player_chat',player('另一角色',{signature:a}));
  assert.equal(first.read().messages.length,3);
  for(let i=0;i<2;i++)await first.receive('hide_message',{id:0,signature:Buffer.from(a)});
  const rows=first.read();
  assert.equal(rows.truncated,false);
  assert.deepEqual(rows.messages.map(row=>[row.text,row.ageMs]),[['相同正文',0],['未签名',0]]);
  assert.deepEqual(other.read().messages.map(row=>row.text),['另一角色']);
  await first.receive('hide_message',{id:0,signature:b});
  assert.deepEqual(first.read().messages.map(row=>row.text),['未签名']);
  assert.equal(Object.isFrozen(rows.messages),true);assert.equal(Object.isFrozen(rows.messages[0]),true);
  assert.equal(rows.messages.length,2);
});

test('无法定位的压缩撤回引用只影响签名历史，截断标记按消息来源和回溯时长计算',async t=>{
  const f=await fixture(t);
  await f.receive('player_chat',player('甲',{signature:Buffer.alloc(256,1)}));
  await f.receive('player_chat',player('乙',{index:1,signature:Buffer.alloc(256,2),previousMessages:[{id:1,signature:undefined}]}));
  f.clock.advanceTo(20);
  await f.receive('player_chat',player('丙',{index:2}));
  await f.receive('system_chat',{content:text('通知'),isActionBar:false});
  await f.receive('hide_message',{id:99,signature:undefined});
  const result=f.read();
  assert.deepEqual(result.messages.map(row=>row.text),['丙','通知']);
  assert.equal(result.truncated,true);
  assert.equal(f.read({source:'system'}).truncated,false);
  assert.equal(f.read({source:'player',lookbackMs:20}).truncated,true);
  assert.equal(f.read({source:'player',lookbackMs:19}).truncated,false);
});

test('个人重生点确认只取本连接新收到的非覆盖层系统根翻译，世界出生点和同文聊天不能确认',async t=>{
  const f=await fixture(t),g=await fixture(t,'ChatTwo');
  const last=()=>f.domain.lastSpawnSetSequence();
  const translate=text('block.minecraft.set_spawn'),notice=compound({translate});
  assert.equal(last(),null);
  await f.receive('spawn_position',{location:{x:4,y:64,z:-8},angle:0});
  await f.receive('player_chat',player('Respawn point set',{unsignedChatContent:notice}));
  await f.receive('profileless_chat',{type,name:text('提示'),message:notice,target:undefined});
  await f.receive('system_chat',{content:notice,isActionBar:true});
  for(const content of [translate,text('Respawn point set'),compound({translate:text('block.minecraft.bed.occupied')}),
    compound({text:text('提示'),extra:{type:'list',value:{type:'compound',value:[notice.value]}}}),
    compound({text:text('无关消息'),translate}),compound({translate,fallback:text('变更')})])
    await f.receive('system_chat',{content,isActionBar:false});
  assert.equal(last(),null);
  await f.receive('system_chat',{content:notice,isActionBar:false});
  const first=f.domain.inspect().sequence;
  assert.equal(last(),first);assert.equal(g.domain.lastSpawnSetSequence(),null);
  await f.receive('spawn_position',{location:{x:-2,y:80,z:7},angle:1});
  assert.equal(last(),first);
  await f.receive('system_chat',{content:compound({type:text('translatable'),translate}),isActionBar:false});
  assert.equal(last(),f.domain.inspect().sequence);assert.ok(f.domain.inspect().sequence>first);
  await f.receive('start_configuration',{});
  await f.configure();
  assert.equal(last(),null);
  await f.session.dispose();
  assert.throws(last);
});

test('消息按接收时钟和毫秒边界筛选，旧配置及断开连接的历史不可继续使用',async t=>{
  const f=await fixture(t);
  f.clock.advanceTo(0.75);
  await f.receive('player_chat',player('原连接',{timestamp:123n}));
  f.clock.advanceTo(50.75);
  await f.receive('system_chat',{content:text('后一条'),isActionBar:false});
  assert.deepEqual(f.read({lookbackMs:50}).messages.map(row=>row.ageMs),[50,0]);
  f.clock.advanceTo(51);
  assert.deepEqual(f.read({lookbackMs:50}).messages.map(row=>row.text),['后一条']);
  f.clock.advanceTo(historyAgeMs+0.75);
  assert.equal(f.read({source:'player'}).messages[0]?.ageMs,historyAgeMs);
  f.clock.advanceTo(historyAgeMs+1);
  assert.deepEqual(f.read({source:'player'}),{messages:[],truncated:false});
  assert.equal(f.read().messages.length,1);
  await f.receive('start_configuration',{});
  await f.configure();
  assert.deepEqual(f.read(),{messages:[],truncated:false});
  await f.receive('action_bar',{text:text('新配置')});
  assert.deepEqual(f.read().messages.map(row=>row.text),['新配置']);
  await f.session.dispose();
  assert.throws(()=>f.read());
});

test('小数毫秒接收时刻的回溯边界包含原消息，倒退时钟不得生成负年龄',async t=>{
  const f=await fixture(t);
  f.clock.advanceTo(0.1);
  await f.receive('system_chat',{content:text('边界消息'),isActionBar:false});
  f.clock.advanceTo(0.4);
  await f.receive('set_title_text',{text:text('整毫秒边界')});
  f.clock.advanceTo(1.4);
  assert.deepEqual(f.read({lookbackMs:1}).messages.map(row=>row.ageMs),[1]);
  f.clock.advanceTo(50.1);
  assert.deepEqual(f.read({source:'system',lookbackMs:50}).messages.map(row=>row.ageMs),[50]);
  f.clock.time=0;assert.throws(()=>f.read());
  f.clock.time=50.2;assert.equal(f.read({source:'system',lookbackMs:50}).messages.length,0);
});

test('100 条容量和读取条数分别截断；淘汰标记不影响未丢失的来源且按时失效',async t=>{
  const f=await fixture(t);
  await f.receive('player_chat',player('即将淘汰'));
  for(let i=1;i<=historyCapacity;i++){
    f.clock.advanceTo(i);
    await f.receive('system_chat',{content:text(String(i)),isActionBar:false});
  }
  assert.deepEqual(f.read({source:'player'}),{messages:[],truncated:true});
  const recent=f.read();
  assert.equal(recent.messages.length,16);
  assert.equal(recent.truncated,true);
  assert.deepEqual(recent.messages.slice(-2).map(row=>row.text),['99','100']);
  assert.equal(f.read({limit:32}).messages.at(-1)?.text,'100');
  const limited=f.read({source:'system',limit:2,lookbackMs:1});
  assert.deepEqual(limited.messages.map(row=>row.text),['99','100']);assert.equal(limited.truncated,false);
  assert.equal(f.read({source:'system',limit:1,lookbackMs:1}).truncated,true);
  f.clock.advanceTo(historyAgeMs+1);
  assert.equal(f.read({source:'player'}).truncated,false);
});

test('姓名和正文按完整字符截取，响应预算按实际 UTF-8 字节优先保留较新的整条消息',async t=>{
  const f=await fixture(t);
  await f.receive('player_chat',player('替代',{networkName:text('桃'.repeat(65)),unsignedChatContent:text('🍎'.repeat(513))}));
  const result=f.read();
  assert.equal(result.messages[0]?.sender,'桃'.repeat(64));assert.equal(result.messages[0]?.text,'🍎'.repeat(512));
  assert.equal(result.messages[0]?.truncated,true);assert.equal(result.truncated,true);
  await f.receive('system_chat',{content:text('🌲'.repeat(512)),isActionBar:false});
  const newer=f.read();
  assert.equal(newer.messages.length,1);assert.equal(newer.messages[0].source,'system');
  assert.equal(newer.messages[0].truncated,false);assert.equal(newer.truncated,true);
  assert.equal(f.read({source:'system'}).truncated,false);
});
