import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createPlayerApplication, getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { matchesScreen } from '../src/contracts/player-content.js';
import { readBookPage } from '../src/adapters/minecraft/bookObservation.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { decodeComponentDomain } from '../src/adapters/minecraft/componentDomain.js';
import { literalGameText, plainGameText } from '../src/adapters/minecraft/gameText.js';

/** @typedef {import('../src/contracts/player-content.js').ChatRequest} ChatRequest */
/** @typedef {import('../src/contracts/player-content.js').DocumentRequest} Request */
/** @typedef {import('../src/contracts/player-content.js').DocumentResult} Document */
/** @param {unknown} tag */
function decode(tag){
  const ops=createComponentDomainOps('nbt',tag,createComponentDecodeBudget());
  return decodeComponentDomain(ops,ops.root);
}
/** @param {string} text */
function caption(text){return decode({type:'string',value:text});}
/** @param {unknown} value @param {boolean} [written] @param {string} [windowRef] */
function state(value,written=false,windowRef){
  const id=written?'minecraft:written_book':'minecraft:writable_book';
  const slots=Array.from({length:windowRef?63:46},(_,i)=>i===9?{kind:'resolved',value:{id,count:1,components:[{type:id+'_content',value}]}}:{kind:'empty'});
  return /** @type {Parameters<typeof readBookPage>[1]} */(/** @type {unknown} */(
    {inventory:{slots,externalWindowId:windowRef?1:null},window:{window:windowRef?{windowRef,windowId:1,slots,layout:{slotCount:63}}:null}}));
}

const spec=getPlayerToolSpecs().find(t=>t.name==='read_content');
assert.ok(spec);
const ajv=new Ajv2020({strict:true});
const accepts=ajv.compile(spec.inputSchema),returns=ajv.compile(spec.outputSchema);

test('记分板首页有标题，玩家列表第 82 行只能为页脚',()=>{
  /** @typedef {import('../src/contracts/player-content.js').ScreenLine} Line */
  /** @param {'players'|'scoreboard'} screen @param {number} offset @param {Line['source'][]} sources */
  function matches(screen,offset,sources){
    return matchesScreen({screen,offset},{screen,offset,windowRef:null,status:'observed',hasNext:false,truncated:false,
      lines:sources.map(source=>({source,detail:null,text:'字',status:'observed',ageMs:0,truncated:false}))});
  }
  assert.equal(matches('scoreboard',0,['entry']),false);
  assert.equal(matches('scoreboard',0,[]),false);
  assert.equal(matches('scoreboard',0,['heading','entry']),true);
  assert.equal(matches('scoreboard',3,['entry']),true);
  assert.equal(matches('players',81,['entry']),false);
  assert.equal(matches('players',80,['entry','footer']),true);
  assert.equal(matches('players',81,['footer']),true);
  assert.equal(matches('players',81,[]),true);
});

test('界面文字按来源保留可见的发送者、分数与窗口标题，拒绝跨来源附加内容',async t=>{
  const game=playerApplicationFixture(),[bot]=game.bots;
  /** @typedef {import('../src/contracts/player-content.js').ScreenResult} Page */
  /** @typedef {import('../src/contracts/player-content.js').ScreenLine} Line */
  /** @type {Page} */
  let page;
  const app=createPlayerApplication({bots:[{...bot,observations:{...bot.observations,screen:()=>page}}],
    allowedBotNames:[bot.name],defaultBotName:bot.name});
  t.after(async()=>{await app.dispose();await game.close();});
  let index=0;
  const call=()=>app.call('read_content',{intent:'visible_text',screen:page.screen,...(page.windowRef?{windowRef:page.windowRef}:{})},
    {requestKey:'screen-'+index++,signal:new AbortController().signal});
  /** @type {Line} */
  const heading={source:'heading',text:'名单',status:'observed',ageMs:1,detail:null,truncated:false};
  /** @type {Line} */
  const filtered={...heading,source:'player',text:null,status:'filtered',detail:'River'};
  /** @type {Line} */
  const entry={...heading,source:'entry',detail:'七'};
  /** @type {Line} */
  const caption={...heading,source:'caption'};
  /** @param {Page['screen']} screen @param {Line[]} lines @param {Partial<Page>[]} bad */
  async function verify(screen,lines,bad){
    const valid=page={screen,windowRef:screen==='window'?'chest':null,status:'observed',offset:0,lines,hasNext:false,truncated:false};
    const result=await call();
    assert.equal(returns(result),true);
    for(const patch of bad){
      page={...valid,...patch};
      assert.equal(returns({...result,data:page}),false,JSON.stringify(patch));
      await assert.rejects(call(),{code:'invalidResult'});
    }
  }
  await verify('messages',[filtered],[
    {lines:[{...filtered,source:'system'}]},{lines:[{...filtered,source:'profileless'}]},
    {lines:[{...heading,source:'title',detail:'River'}]},{lines:[{...filtered,detail:'甲'.repeat(65)}]},
    {lines:[{...filtered,ageMs:900001}]},{lines:[heading]},{offset:1},{hasNext:true,truncated:true}
  ]);
  await verify('scoreboard',[heading,entry],[{lines:[{...heading,source:'footer'}]},{lines:[caption]},
    {lines:[{...heading,detail:'隐藏'}]},{lines:[{...entry,text:null,status:'unavailable'}]},
    {lines:Array.from({length:17},()=>entry)}]);
  await verify('players',[heading,entry,{...heading,source:'footer'}],[{lines:[caption]},{lines:[filtered]},
    {lines:[{...entry,ageMs:null}]},{lines:[{...heading,source:'footer',detail:'隐藏'}]}]);
  await verify('window',[caption],[{lines:[]},{lines:[{...caption,detail:''}]},{lines:[{...filtered,source:'caption',detail:null}]},
    {lines:[heading]},{hasNext:true,truncated:true},{offset:2}]);
});

test('显示正文只取已解码的字面内容，截断按完整字符，不泄露样式事件和隐藏文字',()=>{
  assert.deepEqual(plainGameText('田地🌾甲',3),{text:'田地🌾',truncated:true});
  assert.equal(plainGameText('a\u0000b',3),null);
  assert.equal(plainGameText('\ud800',2),null);
  assert.equal(literalGameText({contents:{type:'text',text:'fake'}},20),null);
  assert.deepEqual(literalGameText(caption('正文'),2),{text:'正文',truncated:false});
  const literal={type:'string',value:'secret'};
  const hidden={type:'compound',value:{text:literal,obfuscated:{type:'byte',value:1}}};
  assert.equal(literalGameText(decode(hidden),64),null);
  const translation={type:'compound',value:{translate:{type:'string',value:'translation.key'}}};
  assert.equal(literalGameText(decode(translation),64),null);
});

test('书页绑定真实槽位、页码、窗口引用及文本筛选，空页与缺页分别返回',()=>{
  const input={slot:9};
  const blank=readBookPage(input,state({}),false);
  assert.equal(blank.status,'empty');assert.equal(blank.pageCount,0);
  const writable=state({pages:[{raw:'一',filtered:'*'},{raw:''}]});
  const signed=state({title:{raw:'原名',filtered:'题名'},author:'作者',pages:[
    {raw:caption('全文'),filtered:caption('替换')},{raw:caption('尾页')}]},true,'window');
  assert.equal(readBookPage(input,writable,false).text,'一');
  assert.equal(readBookPage(input,writable,true).text,'*');
  assert.equal(readBookPage({...input,page:2},writable,false).text,'');
  assert.equal(readBookPage({...input,page:3},writable,false).status,'out_of_range');
  for(const windowRef of [undefined,'old'])assert.equal(readBookPage({...input,windowRef},signed,false).status,'window_changed');
  const page=readBookPage({...input,windowRef:'window'},signed,true);
  assert.deepEqual([page.title,page.author,page.page,page.pageCount,page.text,page.hasNext],['题名','作者',1,2,'替换',true]);
  assert.equal(returns({kind:'result',outcome:'achieved',data:page}),true,JSON.stringify(returns.errors));
  for(const patch of [{book:null},{text:null},{status:'empty_slot'},{extra:true},{status:'unavailable'},{slot:32767}])
    assert.equal(returns({kind:'result',outcome:'achieved',data:{...page,...patch}}),false);
  const over=readBookPage(input,state({pages:[{raw:'页'.repeat(1100)}]}),false);
  assert.equal(over.truncated,true);assert.equal(over.text?.length,1024);
});

test('公开输入对窗口槽号、消息来源与回溯期限保持相同约束',()=>{
  for(const item of [{intent:'document',slot:45,page:1},{intent:'document',slot:62,windowRef:'A'},
    {intent:'visible_text',x:8,y:17,z:10},{intent:'visible_text',side:'back',x:-3,y:0,z:9},
    {intent:'visible_text',screen:'messages',source:'subtitle',limit:1,lookbackMs:2000},
    {intent:'visible_text',screen:'players',offset:60},{intent:'visible_text',screen:'window',windowRef:'one'},
    {intent:'visible_text',screen:'scoreboard',limit:3},
    {intent:'chat'},{intent:'chat',source:'action_bar',limit:32,lookbackMs:900000}]){
    assert.equal(accepts(item),true,JSON.stringify(accepts.errors));
    assert.deepEqual(validatePlayerParameters(item,'read_content'),item);
  }
  for(const item of [{intent:'document'},{intent:'document',slot:46},{intent:'document',slot:9,page:0},
    {intent:'document',slot:-1,windowRef:'A'},{intent:'chat',source:'other'},{intent:'chat',limit:33},
    {intent:'visible_text',x:8,z:3},{intent:'visible_text',x:8,y:1,z:9,side:'north'},
    {intent:'visible_text',x:8,y:1,z:9,slot:0},{intent:'visible_text',x:8.1,y:1,z:9},
    {intent:'visible_text',screen:'messages',offset:1},{intent:'visible_text',screen:'players',source:'player'},
    {intent:'visible_text',screen:'window'},{intent:'visible_text',screen:'scoreboard',windowRef:'bad'},
    {intent:'visible_text',screen:'players',x:0,y:0,z:1},{intent:'visible_text',screen:'window',offset:0,windowRef:'one'},
    {intent:'visible_text',screen:'scoreboard',side:'front'},{intent:'visible_text',limit:1,x:8,y:1,z:9},
    {intent:'chat',lookbackMs:0},{intent:'chat',slot:9}]){
    assert.equal(accepts(item),false,JSON.stringify(item));
    assert.throws(()=>validatePlayerParameters(item,'read_content'));
  }
});

test('只读意图按本角色分发，拒绝窗口错配、越界时刻、条数超限和不匹配的消息来源',async t=>{
  const game=playerApplicationFixture();let mismatch=false;
  const bots=game.bots.map(bot=>({...bot,observations:{...bot.observations,
    /** @param {import('../src/contracts/player-content.js').ScreenRequest} input
     * @returns {import('../src/contracts/player-content.js').ScreenResult} */
    screen(input){
      return {screen:input.screen,windowRef:input.windowRef??null,offset:mismatch?1:input.offset??0,status:'observed',
        lines:[{source:'entry',text:bot.name,status:'observed',detail:null,ageMs:1,truncated:false}],hasNext:false,truncated:false};
    },
    /** @param {import('../src/contracts/player-content.js').TextRequest} input
     * @returns {import('../src/contracts/player-content.js').TextResult} */
    visibleText(input){
      const {x,y,z}=input;
      return {position:{x,y,z},dimension:bot.session.inspect().dimensionRef,status:'observed',
        block:'minecraft:oak_sign',side:mismatch?'back':'front',lines:[bot.name,'','',''],truncated:false};
    },
    document:/** @param {Request} request */request=>
      readBookPage({...request,slot:mismatch?8:request.slot},state({pages:[{raw:bot.name}]}),false),
    chat:/** @param {ChatRequest} request */request=>({truncated:false,
      messages:Array.from({length:mismatch?2:1},()=>({source:/** @type {const} */('system'),sender:null,
        status:/** @type {const} */('observed'),ageMs:mismatch?9:1,text:bot.name,truncated:false}))})
  }}));
  const app=createPlayerApplication({bots,allowedBotNames:bots.map(bot=>bot.name),defaultBotName:null});
  t.after(async()=>{await app.dispose();await game.close();});
  let index=0;
  /** @param {string} tool @param {object} args */
  const call=async(tool,args)=>/** @type {any} */(await app.call(tool,args,{requestKey:'read-'+index++,signal:new AbortController().signal}));
  const roles=(await call('get_game_context',{intent:'roles'})).data.roles;
  assert.ok(roles.length>=2);
  for(const {name,roleRef} of roles){
    const list=await call('read_content',{intent:'visible_text',screen:'players',roleRef});
    assert.equal(list.data.lines[0].text,name);
    assert.equal(returns(list),true);
    const sign=await call('read_content',{intent:'visible_text',x:1,y:0,z:2,side:'front',roleRef});
    assert.equal(sign.data.lines[0],name);
    assert.equal(returns(sign),true);
    for(const patch of [{status:'not_visible'},{side:null},{block:'minecraft:stone'},{lines:['隐藏']},{raw:'秘密'},
      {block:'minecraft:oak_wall_sign',side:'back'},{block:'minecraft:oak_hanging_sign',lines:['字'.repeat(61),'','','']},
      {lines:['一\n二','','','']},{lines:['一\r二','','','']},{lines:['\u0000','','','']},{lines:['§x','','','']}])
      assert.equal(returns({...sign,data:{...sign.data,...patch}}),false);
    const book=await call('read_content',{intent:'document',slot:9,roleRef});
    assert.equal(book.data.text,name);
    const chat=await call('read_content',{intent:'chat',limit:1,source:'system',roleRef});
    assert.equal(chat.data.messages[0].text,name);assert.equal(returns(chat),true);
  }
  mismatch=true;
  for(const args of [{intent:'visible_text',screen:'players'},{intent:'visible_text',x:1,y:0,z:2,side:'front'},{intent:'document',slot:9},{intent:'chat',limit:1},{intent:'chat',lookbackMs:5},{intent:'chat',source:'title'}])
    await assert.rejects(call('read_content',{...args,roleRef:roles[0].roleRef}),{code:'invalidResult'});
});
