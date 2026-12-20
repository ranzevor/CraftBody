import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs,validatePlayerParameters } from '../src/application/playerTools.js';
import { createAccessedOffers } from '../src/application/accessedOffers.js';
import { initialMerchant,matchesMerchant,merchantResult,offerRequest } from '../src/contracts/merchant.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { validatePlayerResult } from '../src/application/playerResults.js';

const target={entityRef:'merchant',id:13,incarnation:2,species:'minecraft:villager'};
const session=/** @type {import('../src/contracts/kernel.js').SessionSnapshot} */(
  {sessionRef:'game',epoch:1,dimensionEpoch:1,executionGeneration:1});
const request=offerRequest({entityRef:target.entityRef});
/** @param {number} index */
const offer=index=>({index,first:{item:'minecraft:wheat',count:2},second:null,
  output:{item:'minecraft:emerald',count:1},uses:1,maxUses:3,remaining:2,disabled:false});

test('商人按种类或原实体选择，报价续查只允许随访问操作提交，大小帧和应用同判',()=>{
  const checks=new Map();
  for(const maxBytes of [15744,65536]){
    const ajv=new Ajv2020({strict:true,allErrors:true});
    for(const tool of getPlayerToolSpecs({maxBytes}))if(['access_object','query_rules','trade'].includes(tool.name)){
      const rules=checks.get(tool.name)??[];
      rules.push(ajv.compile(tool.inputSchema));
      checks.set(tool.name,rules);
    }
  }
  /** @param {string} name @param {object} args @param {boolean} expected */
  function check(name,args,expected){
    assert.equal(checks.get(name).length,2);
    for(const rule of checks.get(name))assert.equal(rule(args),expected,JSON.stringify(args));
    if(expected)assert.doesNotThrow(()=>validatePlayerParameters(args,name));
    else assert.throws(()=>validatePlayerParameters(args,name));
  }
  for(const choice of [{},{radius:16,nearest:'villager'},{entityRef:'a'},{nearest:'wandering_trader',fixedPosition:true}])
    check('access_object',{intent:'offers',...choice},true);
  for(const choice of [{entityRef:'a',nearest:'villager'},{entityRef:'a',radius:1},{nearest:'pig'},{radius:17},{index:0}])
    check('access_object',{intent:'offers',...choice},false);
  const direct={intent:'execute',item:'emerald',payment:'wheat',paymentCount:2};
  for(const input of [direct,{...direct,entityRef:'e',secondPayment:'apple',secondPaymentCount:2,outputCount:4},
    {...direct,nearest:'villager',radius:10},{intent:'execute',offerRef:'a',maxInputCount:2}])check('trade',input,true);
  for(const input of [{intent:'execute'},{intent:'execute',item:'bread'},{...direct,paymentCount:0},
    {...direct,secondPaymentCount:3},{...direct,entityRef:'e',nearest:'villager'},
    {...direct,offerRef:'a'},{intent:'execute',offerRef:'a',radius:1}])check('trade',input,false);
  for(const change of [{payment:'minecraft:emerald'},{payment:'missing'},{secondPayment:'wheat'}])
    assert.throws(()=>validatePlayerParameters({...direct,...change},'trade'));
  check('trade',{...direct,payment:'missing'},false);
  check('trade',{...direct,payment:'red_wool',item:'saddle'},true);
  assert.deepEqual(validatePlayerParameters(direct,'trade'),validatePlayerParameters({...direct,
    item:'minecraft:emerald',payment:'minecraft:wheat',fixedPosition:false,radius:8,tradeExecutions:1,outputCount:1,maxInputCount:8192},'trade'));
  const cursor='p',operationRef='a',workstation='stonecutter',intent='workstation';
  for(const fields of [{operationRef},{operationRef,cursor},{workstation}])check('query_rules',{intent,...fields},true);
  for(const fields of [{},{cursor},{workstation,operationRef},{cursor,workstation},{cursor,operationRef,workstation}])
    check('query_rules',{intent,...fields},false);
});

test('同一应用操作键接受等价交易条款，拒绝改价和跨角色复用，只准备并执行一次',async t=>{
  const game=playerApplicationFixture();t.after(game.close);
  const signal=new AbortController().signal;
  const roles=/** @type {any} */(await game.application.call('get_game_context',{intent:'roles'},{requestKey:'roles',signal}));
  const [a,b]=roles.data.roles;
  let prepared=0,executed=0;
  for(const bot of game.bots){
    /** @type {NonNullable<import('../src/contracts/player-application.js').OwnedPlayerBot['merchantActions']>} */
    const merchantActions={prepare(input){
      prepared++;
      return async()=>{executed++;return merchantResult(initialMerchant(input),'termsMissing');};
    }};
    Object.assign(bot,{merchantActions,itemActions:{currentWindowGeneration:()=>1},
      inventoryActions:{currentWindowRef:()=>null},openEntityObservation:()=>({
        list:()=>assert.fail(),read:()=>assert.fail(),resolveVisible:()=>null,dispose(){}
      })});
  }
  const input={intent:'execute',roleRef:a.roleRef,item:'bread',outputCount:4,payment:'emerald',
    paymentCount:4,secondPayment:'apple',secondPaymentCount:2,nearest:'villager'};
  /** @param {object} fields */
  const submit=fields=>game.application.call('trade',{...input,...fields},{requestKey:'price',signal});
  const accepted=await submit({});
  assert.equal(accepted.kind,'accepted');
  const equivalent={item:'minecraft:bread',payment:'minecraft:emerald',secondPayment:'minecraft:apple',
    radius:8,tradeExecutions:1,fixedPosition:false,maxInputCount:8192};
  assert.deepEqual(await submit(equivalent),accepted);
  await turn();
  for(const changed of [{roleRef:b.roleRef},{paymentCount:3},{secondPaymentCount:1},{outputCount:5},{tradeExecutions:2}])
    await assert.rejects(submit(changed),{code:'requestConflict'});
  assert.deepEqual(await submit(equivalent),accepted);
  assert.deepEqual([prepared,executed],[1,1]);
});

test('按原商人封存报价，跳过无法解析项时保留内部原序号和不同窗口访问的引用边界',()=>{
  const create=()=>createAccessedOffers('access',session,request);
  const book=create();
  assert.equal(book.receive({...target,entityRef:'other'},[offer(0)]),false);
  assert.equal(book.receive({...target,species:'minecraft:cow'},[offer(0)]),false);
  assert.equal(book.receive(target,[null,offer(0)]),false);
  assert.equal(book.receive(target,[null]),false);
  const first=offer(1);
  assert.equal(book.receive(target,[null,first,...Array.from({length:12},(_,i)=>offer(i+2))]),true);
  first.first.count=5;
  assert.equal(book.receive(target,[offer(0)]),false);
  const a=book.read(session);
  assert.ok(a&&a.nextCursor);
  assert.equal(a.offers.length,12);
  assert.equal(a.offers[0].first.count,2);
  assert.equal(Object.hasOwn(a.offers[0],'index'),false);
  assert.equal(Object.hasOwn(a,'id'),false);
  const b=book.read(session,a.nextCursor);
  assert.ok(b);
  assert.equal(b.offers.length,1);
  assert.equal(b.nextCursor,null);
  assert.equal(book.resolve(session,a.offers[0].offerRef)?.offer.index,1);
  assert.equal(book.resolve(session,b.offers[0].offerRef)?.offer.index,13);
  assert.deepEqual(book.read(session),a);
  assert.equal(book.read(session,'wrong'),null);
  const other=create();
  assert.equal(other.receive(target,[offer(0)]),true);
  assert.equal(other.read(session,a.nextCursor),null);
  assert.equal(other.resolve(session,a.offers[0].offerRef),null);
  for(const field of [{epoch:2},{sessionRef:'b'},{dimensionEpoch:2},{executionGeneration:2}]){
    assert.equal(book.read({...session,...field}),null);
    assert.equal(book.resolve({...session,...field},a.offers[0].offerRef),null);
  }
  for(const data of [a,b])assert.doesNotThrow(()=>validatePlayerResult('query_rules',
    {kind:'result',outcome:'achieved',data},'workstation'));
});

test('取得报价与完成关窗分别核验，报价回执不能充当宠物状态变更',()=>{
  const facts=initialMerchant(request);
  facts.sentToServer=true;facts.changed=true;facts.hand='main';facts.confirmedCount=1;
  const action=merchantResult(facts,null,()=>false);
  assert.equal(action.outcome,'achieved');
  const reply={kind:'result',operation:{ref:'op',state:'completed'},...action};
  assert.doesNotThrow(()=>validatePlayerResult('access_object',reply,'offers'));
  assert.throws(()=>validatePlayerResult('interact_entity',reply,'interact'));
  const settled=settleActionResult(action,{status:'settled',unknownEffects:[],releasedResources:[],confirmedChanges:[],issues:[]});
  assert.equal(settled.outcome,'unknown');
  const final=/** @type {import('../src/contracts/entity-care.js').EntityData} */(settled.data);
  assert.equal(final.confirmedCount,1);
  assert.ok(matchesMerchant(final,settled.outcome,request));
  for(const extra of [{entityRef:'other'},{consumedCount:1},{sentToServer:false},{durabilityUsed:1},{confirmedCount:257}])
    assert.equal(matchesMerchant({...final,...extra},settled.outcome,request),false);
});
