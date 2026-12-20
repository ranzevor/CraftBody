import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createNotificationObservation } from '../src/bootstrap/notificationObservation.js';
import { createPlayerApplication, getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/notification-rules.js').Notice} Notice */
/** @typedef {import('../src/contracts/entity-observation.js').ObservedEntity} Mob */
/** @typedef {import('../src/contracts/player-application.js').OwnedPlayerBot} Bot */
const dimension='minecraft:overworld',position={x:1,y:2,z:3};
const mob=Object.freeze({entityRef:'cow-1',category:/** @type {const} */('mob'),name:null,species:'minecraft:cow',item:null,position});
const spec=getPlayerToolSpecs().find(t=>t.name==='set_notification_rules');
assert.ok(spec);
const validate=new Ajv2020({strict:true}).compile(spec.inputSchema);
const ruleReceipt=new Ajv2020({strict:true}).compile(spec.outputSchema);

test('通知更新和替换共用同一回执，公开目录只匹配一个严格的结果分支',()=>{
  const data={rules:{blocks:['minecraft:dirt'],mobs:[]},changed:true};
  const receipt={kind:'result',outcome:'achieved',data};
  assert.ok(ruleReceipt(receipt));
  for(const invalid of [{rules:data.rules},{...data,raw:true},{...data,changed:0},
    {...data,rules:{blocks:['dirt'],mobs:[]}}])assert.equal(ruleReceipt({...receipt,data:invalid}),false);
});

test('关注规则的局部和整类变更各自限定参数，分类、格式和别名不混用',()=>{
  const change={watch:'blocks',intent:'update',names:['stone','oak_planks'],change:'add'};
  const replace={watch:'mobs',intent:'replace',names:[]};
  for(const input of [change,replace,{...change,change:'remove'}]){
    assert.ok(validate(input),JSON.stringify(validate.errors));
    const args=validatePlayerParameters(input,'set_notification_rules');
    assert.deepEqual(args.names,input.names.length?['minecraft:oak_planks','minecraft:stone']:[]);
  }
  for(const input of [{...replace,change:'add'},{...change,names:[]},{...change,change:'reset'},
    {...change,names:[null]},{...change,watch:'debug'},{...change,names:['other:stone']},
    {...replace,names:['stone','stone']},{...change,names:Array.from({length:65},(_,i)=>'id_'+i)}]){
    assert.equal(validate(input),false);
    assert.throws(()=>validatePlayerParameters(input,'set_notification_rules'),{code:'invalidParameters'});
  }
  assert.throws(()=>validatePlayerParameters({...change,names:['stone','minecraft:stone']},'set_notification_rules'),
    {code:'invalidParameters'});
});

/** @param {import('node:test').TestContext} t */
function fixture(t){
  const clock=new FakeClock(),game=playerApplicationFixture({clock});
  /** @param {Bot} bot */
  function create(bot){
    let visible=true,block='minecraft:stone',disposed=0,complete=true,opens=0;
    /** @type {Mob[]} */let entities=[];
    const source=createNotificationObservation({getSession:bot.session.inspect,clock,rules:minecraftBlockRules,entities:minecraftEntityTypes,
      read:point=>({position:point,dimension,block:visible?block:null,face:visible?'up':null,reason:visible?null:'not_visible',
        coverage:{strategy:'direct_line_of_sight',complete:visible}}),
      open:()=>{
        opens++;
        return {dispose(){disposed++;},
          list:ids=>({dimension,complete,entities:entities.filter(m=>ids.has(m.species)).map(m=>({
            key:m.entityRef,species:m.species,position:m.position}))})};
      }});
    /** @param {string} [name] @param {number} [x] */
    function change(name='stone',x=1){
      const id=minecraftBlockRules.stateByName?.(name);assert.ok(id);
      block=id.name;source.blocks([{position:{...position,x},stateId:id.stateId}]);
    }
    return {source,bot:{...bot,notifications:source.port},change,opens:()=>opens,disposed:()=>disposed,
      visible:(/** @type {boolean} */ value)=>{visible=value;},
      mobs:(/** @type {Mob[]} */ value,full=true)=>{entities=value;complete=full;clock.advanceTo(clock.nowMonoMs()+1001);source.tick();}};
  }
  const [a,b]=game.bots.map(create);
  const build=()=>createPlayerApplication({bots:[a.bot,b.bot],allowedBotNames:['A','B'],defaultBotName:'A',eventOptions:{clock}});
  const app=build(),other=build();
  let n=0;
  /** @param {object} input @param {typeof app} [client] */
  async function call(input,client=app){
    const edit=Reflect.get(input,'intent')!=='notifications'&&Reflect.get(input,'intent')!=='roles';
    return /** @type {any} */(await client.call(edit?'set_notification_rules':'get_game_context',input,
      {requestKey:'rule-'+n++,signal:new AbortController().signal}));
  }
  t.after(async()=>{await app.dispose();await other.dispose();a.source.dispose();b.source.dispose();await game.close();});
  return {a,b,app,other,call,read:async()=> (await call({intent:'notifications'})).data};
}

test('版本目录校验 82 类生物。坏名称整次不生效，替换一个类别不清空另一个',async t=>{
  const {a,call,read,other}=fixture(t);
  const all=Array.from({length:minecraftEntityTypes.typeCount},(_,i)=>minecraftEntityTypes.typeById(i).name);
  assert.equal(all.filter(id=>a.source.port.accepts('mobs',id)).length,82);
  for(const id of ['minecraft:villager','minecraft:zombie_horse','minecraft:giant','minecraft:illusioner','minecraft:pufferfish'])
    assert.equal(a.source.port.accepts('mobs',id),true);
  for(const id of ['minecraft:player','minecraft:armor_stand','minecraft:oak_boat','minecraft:marker','minecraft:block_display'])
    assert.equal(a.source.port.accepts('mobs',id),false);
  const set={intent:'replace',watch:'blocks',names:['stone']};
  assert.equal((await call(set)).data.changed,true);
  assert.equal((await call(set)).data.changed,false);
  await call({...set,watch:'mobs',names:['cow','sheep']});
  for(const input of [{...set,names:['dirt','not_a_block']},{...set,watch:'mobs',names:['player']}]){
    await assert.rejects(call(input),{code:'invalidParameters'});
  }
  const edit={...set,intent:'update',watch:'mobs',names:['sheep'],change:'remove'};
  await call(edit);
  await call({...edit,names:['pig'],change:'add'});
  assert.deepEqual((await read()).rules,{blocks:['minecraft:stone'],mobs:['minecraft:cow','minecraft:pig']});
  const roles=(await call({intent:'roles'})).data.roles;
  assert.deepEqual((await call({intent:'notifications',roleRef:roles[1].roleRef})).data.rules.blocks,[]);
  assert.deepEqual((await call({intent:'notifications'},other)).data.rules.mobs,[]);
  await assert.rejects(call({...set,roleRef:roles[0].roleRef},other),{code:'roleRequired'});
  await call({...set,names:[]});
  assert.deepEqual((await read()).rules,{blocks:[],mobs:['minecraft:cow','minecraft:pig']});
});

test('只有同一世界可见且再核对仍匹配的方块变更才通知。按初始游标重放原事件，跨应用不可读',async t=>{
  const {app,call,read,a,b,other}=fixture(t);
  const set={intent:'replace',watch:'blocks',names:['stone']};
  await call(set);
  const channel=app.events.open({botNames:['A']});
  assert.ok(channel.subscription);
  a.visible(false);a.change();a.source.tick();
  a.visible(true);a.change();a.change('dirt');a.source.tick();
  a.change();a.source.column(0,0);a.source.tick();
  b.change();b.source.tick();
  a.change();a.source.reset();a.source.tick();
  assert.deepEqual((await read()).recent,[]);
  a.change();a.source.tick();
  const result=(await read()).recent;
  assert.deepEqual(result,[{watch:'blocks',name:'minecraft:stone',dimension,position}]);
  const event=(await channel.subscription.next()).value;
  assert.equal(event.type,'WORLD_NOTICE');assert.equal(event.data.role.name,'A');assert.deepEqual(event.data.notice,result[0]);
  assert.deepEqual((await call({intent:'notifications'},other)).data.recent,[]);
  channel.subscription.close();
  const replay=app.events.open({botNames:['A'],cursor:channel.cursor});
  assert.ok(replay.subscription);
  const replayed=(await replay.subscription.next()).value;
  assert.equal(replayed.type,event.type);assert.deepEqual(replayed.data,event.data);
  assert.ok(typeof replayed.cursor==='string'&&replayed.cursor.length);
  replay.subscription.close();
  a.change();await call({...set,names:[]});a.source.tick();assert.deepEqual((await read()).recent,[]);
  assert.equal(a.opens(),0);
});

test('首次看到生物时通知，不因不完整观察反复推送。离开后重新出现可再次通知，断线保留规则',async t=>{
  const {app,a,read,call}=fixture(t);
  await call({intent:'replace',watch:'mobs',names:['cow']});
  a.mobs([mob]);a.mobs([mob]);a.mobs([],false);a.mobs([mob]);
  assert.equal((await read()).recent.length,1);
  a.mobs([]);a.mobs([mob]);
  assert.equal((await read()).recent.length,2);
  await a.bot.session.disconnect();
  const after=await read();assert.deepEqual(after.recent,[]);assert.deepEqual(after.rules.mobs,['minecraft:cow']);
  await app.dispose();assert.equal(a.opens(),a.disposed());
});

test('单独修改一类规则不丢另一类的待核对位置，也不重复通知持续可见的同一生物',async t=>{
  const {a,call,read}=fixture(t);
  await call({intent:'replace',watch:'mobs',names:['cow']});
  a.mobs([mob]);
  await call({intent:'replace',watch:'blocks',names:['stone']});
  a.mobs([mob]);
  assert.equal((await read()).recent.length,1);
  a.change();
  await call({intent:'update',watch:'mobs',change:'add',names:['pig']});
  a.source.tick();a.mobs([mob]);
  assert.deepEqual((await read()).recent.map((/** @type {Notice} */row)=>row.name),['minecraft:cow','minecraft:stone']);
  a.change('stone',2);
  await call({intent:'update',watch:'blocks',change:'remove',names:['stone']});
  await call({intent:'update',watch:'blocks',change:'add',names:['stone']});
  a.source.tick();
  assert.equal((await read()).recent.length,1);
});

test('最近通知只保留 16 条，顺序和截断标记不因查询被消费',async t=>{
  const {a,read,call}=fixture(t);
  await call({intent:'replace',watch:'blocks',names:['stone']});
  for(let x=0;x<17;x++){a.change('stone',x);a.source.tick();}
  const page=await read();assert.equal(page.truncated,true);assert.equal(page.recent.length,16);
  assert.equal(page.recent[0].position.x,1);assert.equal(page.recent.at(-1).position.x,16);
  assert.deepEqual(await read(),page);
});
