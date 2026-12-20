import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { matchesDocument } from '../src/contracts/player-content.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { matchesContents } from '../src/contracts/container-contents.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { nextPageArguments, playerResultText } from '../web/shared.js';

const position={x:8,y:17,z:10},input={intent:'container',...position,fixedPosition:true};
const request=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});
const stack={item:'minecraft:bread',count:3,likeSlot:0};
const contents=[stack,null,{...stack,count:1},{...stack,likeSlot:3},...Array(23).fill(null)];
const data={position,block:'minecraft:chest',hand:'main',face:'north',hitPoint:{x:8.5,y:17.5,z:10.0625},
  confirmation:'targetBlockEventAndMenu',sentToServer:true,reason:null,windowRef:null,contents,access:'closed'};

/** @typedef {import('../src/contracts/container-contents.js').PageSelection} PageSelection */
const pageInput={...input,intent:'content',slot:53,page:2};
const {contents:unused,...pageAccess}=data;
const pageValue=Object.freeze({slot:53,page:2,windowRef:null,book:'minecraft:writable_book',title:null,author:null,
  pageCount:3,hasNext:true,text:'原页',truncated:false,status:/** @type {const} */('observed')});

test('取得箱中书页限于箱体坐标和箱槽，读取已取得的一页不能混入背包或当前窗口参数',()=>{
  const schemas=getPlayerToolSpecs();
  const read={intent:'document',operationRef:'page'};
  const receipt={kind:'result',operation:{ref:'page',state:'completed'},outcome:'achieved',data:pageAccess};
  const tool=schemas.find(s=>s.name==='access_object');assert.ok(tool);
  const accepts=new Ajv2020({strict:true}).compile(tool.outputSchema);
  assert.ok(accepts(receipt),JSON.stringify(accepts.errors));
  assert.ok(accepts({...receipt,data}));assert.ok(!accepts({...receipt,data:{...pageAccess,extra:1}}));
  for(const {name,valid,invalid} of [
    {name:'access_object',valid:[pageInput,{intent:'content',...position,slot:0}],
      invalid:[{...pageInput,slot:54},{...pageInput,page:0},{...pageInput,slot:1.5},{...pageInput,windowRef:'other'},
        {...pageInput,leaseMs:5},{intent:'content',...position},{intent:'content',slot:0}]},
    {name:'read_content',valid:[read,{...read,roleRef:'A'},{intent:'document',slot:45},{intent:'document',slot:67,windowRef:'win'}],
      invalid:[{...read,page:2},{...read,slot:0},{...read,windowRef:'win'},{intent:'document'},{intent:'document',slot:46}]}
  ]){
    const tool=schemas.find(s=>s.name===name);assert.ok(tool);
    const check=new Ajv2020({strict:true}).compile(tool.inputSchema);
    for(const row of valid){
      assert.ok(check(row),JSON.stringify(check.errors));
      assert.deepEqual(validatePlayerParameters(row,name),row);
    }
    for(const row of invalid){
      assert.equal(check(row),false,JSON.stringify(row));
      assert.throws(()=>validatePlayerParameters(row,name),{code:'invalidParameters'});
    }
  }
});

test('可编辑书最多一百页，页外查询与超过实际页数的成功回执分别校验',()=>{
  const check=(/** @type {unknown} */ value)=>validatePlayerResult('read_content',{kind:'result',outcome:'achieved',data:value},'document');
  const last={...pageValue,slot:9,page:100,pageCount:100,hasNext:false};
  const overflow={...last,page:101,pageCount:101};
  assert.ok(check(last));assert.equal(matchesDocument({slot:9,page:101},overflow),false);
  assert.throws(()=>check(overflow));assert.throws(()=>check({...overflow,operationRef:'page'}));
  assert.throws(()=>check({...last,text:'🌾'.repeat(513)}));
  assert.ok(check({...last,page:101,status:'out_of_range',text:null}));
  assert.ok(check({...overflow,book:'minecraft:written_book'}));
  const absent=/** @type {import('../src/contracts/container-contents.js').ContainerData} */({...pageAccess,reason:'bookSlotMissing'});
  assert.equal(matchesContents(absent,'partial',position,{size:null,request:{slot:0}}),false);
  assert.equal(matchesContents(absent,'partial',position,{size:null,request:{slot:27}}),true);
});

test('书页随本角色访问操作保留，不读关窗后的背包，不向其他角色和新会话提供原书页',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let visits=0;
  Object.assign(f.bots[0],{windowControl:{prepareContainer:(/** @type {object} */ target,
    /** @type {boolean} */ fixed,/** @type {PageSelection} */ selection)=>async()=>{
    visits++;
    assert.deepEqual(target,position);assert.ok(fixed);assert.equal(selection.slot,53);assert.equal(selection.page,2);
    assert.equal(selection.receive({...pageValue,slot:52},54),false);
    assert.equal(selection.receive({...pageValue,page:1},54),false);
    assert.equal(selection.receive(pageValue,27),false);
    assert.equal(selection.receive({...pageValue,pageCount:101},54),false);
    assert.equal(selection.receive(pageValue,54),true);
    assert.equal(selection.receive({...pageValue,text:'另一页'},54),false);
    return createActionResult('achieved',pageAccess);
  }}});
  const call=(/** @type {string} */ tool,/** @type {object} */ args,/** @type {string} */ key)=>
    /** @type {Promise<any>} */(f.application.call(tool,args,request(key)));
  const accepted=await call('access_object',pageInput,'page');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(await call('access_object',pageInput,'page'),accepted);
  const operationRef=accepted.operation.ref;
  const lookup={intent:'document',operationRef},status={intent:'status',operationRef};
  const result=await call('inspect_operations',status,'detail');
  assert.equal(result.data.operation.outcome,'achieved');assert.deepEqual(result.data.operation.data,pageAccess);
  assert.match(playerResultText(result),/箱内槽 53 的第 2 页/);
  const roles=(await call('get_game_context',{intent:'roles'},'roles')).data.roles;
  await assert.rejects(call('read_content',{...lookup,roleRef:roles[1].roleRef},'other'),{code:'observationUnavailable'});
  const page=await call('read_content',lookup,'first');
  assert.deepEqual(page.data,{...pageValue,operationRef});assert.match(playerResultText(page),/箱内槽 53/);
  assert.equal(nextPageArguments(lookup,page),null);
  assert.deepEqual(await call('read_content',lookup,'repeat'),page);assert.equal(visits,1);
  const session=f.bots[0].session.inspect();
  Object.assign(f.bots[0].session,{inspect:()=>({...session,executionGeneration:session.executionGeneration+1})});
  assert.deepEqual(await call('read_content',lookup,'corrected'),page);
  Object.assign(f.bots[0].session,{inspect:()=>({...session,dimensionEpoch:session.dimensionEpoch+1})});
  assert.deepEqual(await call('read_content',lookup,'changed-dimension'),page);
  Object.assign(f.bots[0].session,{inspect:()=>({...session,epoch:2})});
  await assert.rejects(call('read_content',lookup,'reconnected'),{code:'observationUnavailable'});
  Object.assign(f.bots[0].session,{inspect:()=>session});
  const confirmed=await call('inspect_operations',{...status,acknowledgeTerminal:true},'release');
  assert.equal(confirmed.data.acknowledged,true);
  await assert.rejects(call('read_content',lookup,'after'),{code:'observationUnavailable',message:/已释放/});
});

test('仅成功开箱没有取得原页或返回了别的箱子，不能把书页标作已取得',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  for(const kind of ['noPage','position','contents','confirmation','extra']){
    Object.assign(f.bots[0],{windowControl:{prepareContainer:(/** @type {object} */ target,
      /** @type {boolean} */ fixed,/** @type {PageSelection} */ selection)=>async()=>{
      if(kind!=='noPage')selection.receive(pageValue,54);
      return createActionResult('achieved',{...pageAccess,...(kind==='position'?{position:{...position,x:9}}:
        kind==='contents'?{contents}:kind==='confirmation'?{confirmation:'ownMenuAtValidTarget'}:kind==='extra'?{extra:true}:{})});
    }}});
    const accepted=/** @type {any} */(await f.application.call('access_object',pageInput,request('open-'+kind)));
    await new Promise(resolve=>setImmediate(resolve));
    const operationRef=accepted.operation.ref;
    await assert.rejects(f.application.call('inspect_operations',{intent:'status',operationRef},request('result-'+kind)),{code:'invalidResult'});
    await assert.rejects(f.application.call('read_content',{intent:'document',operationRef},request('read-'+kind)));
  }
});

const beaconInput={intent:'workstation',...position,workstation:'beacon',fixedPosition:true};
const beaconData={position,block:'minecraft:beacon',hand:'main',face:'north',hitPoint:{x:8.5,y:17.5,z:10},
  confirmation:'ownMenuAtValidTarget',sentToServer:true,reason:null,windowRef:null,access:'closed'};
const powers={levels:4,primary:'minecraft:haste',secondary:'minecraft:regeneration'};

test('访问信标与查询设置严格分离，工作站静态名称不作为窗口操作引用',()=>{
  const schemas=getPlayerToolSpecs();
  for(const {name,valid,invalid} of [
    {name:'access_object',valid:[beaconInput,{...beaconInput,workstation:'crafter'},{intent:'workstation',...position}],
      invalid:[{...beaconInput,slot:0},{...beaconInput,primary:'speed'},{...beaconInput,workstation:'smithing_table'},
        {...beaconInput,windowRef:'win'},{intent:'workstation',x:0,y:0}]},
    {name:'query_rules',valid:[{intent:'workstation',workstation:'smoker'},{intent:'workstation',operationRef:'op'}],
      invalid:[{intent:'workstation'},{intent:'workstation',workstation:'beacon'},
        {intent:'workstation',workstation:'smoker',operationRef:'op'},{intent:'workstation',operationRef:'',roleRef:'r'}]}
  ]){
    const tool=schemas.find(row=>row.name===name);assert.ok(tool);
    const matches=new Ajv2020({strict:true}).compile(tool.inputSchema);
    for(const row of valid){assert.ok(matches(row),JSON.stringify(matches.errors));assert.deepEqual(validatePlayerParameters(row,name),row);}
    for(const row of invalid){assert.equal(matches(row),false);assert.throws(()=>validatePlayerParameters(row,name),{code:'invalidParameters'});}
  }
});

test('规则小帧复用物品、工作站和引用约束，未选分支不能放过非法字段',()=>{
  const tool=(/** @type {number} */ maxBytes)=>getPlayerToolSpecs({maxBytes}).find(t=>t.name==='query_rules');
  const full=tool(65536),small=tool(15744);assert.ok(full&&small);
  assert.ok(JSON.stringify(small.inputSchema).length<JSON.stringify(full.inputSchema).length);
  assert.ok(Buffer.byteLength(JSON.stringify({tools:[small],nextCursor:'a'.repeat(36)}))<=15744);
  for(const allErrors of [false,true])for(const inlineRefs of [false,true]){
    const ajv=new Ajv2020({strict:true,inlineRefs,allErrors});
    const large=ajv.compile(full.inputSchema),compact=ajv.compile(small.inputSchema);
    for(const base of [{intent:'items'},{intent:'item',item:'stone'},
      {intent:'recipes',ingredient:'stone',item:'stone_slab',workstation:'stonecutter'},
      {intent:'workstation',operationRef:'menu'},{intent:'workstation',workstation:'furnace'},
      {intent:'materials',recipeId:'minecraft:planks',minOutputCount:1,maxExtraOutput:3}]){
      assert.equal(large(base),true,JSON.stringify(base));assert.equal(compact(base),true,JSON.stringify(base));
      for(const key of ['roleRef','operationRef','cursor','workstation','recipeId','ingredient','item','craftBatches','minOutputCount','maxExtraOutput'])
        for(const value of [0,1,-1,2147483648,true,null,'','stone','a:','x'.repeat(201),'campfire','crafter']){
          const args={...base,[key]:value};
          assert.equal(compact(args),large(args),JSON.stringify(args));
        }
    }
  }
});

test('本次信标读数已关窗仍可重读，角色、连接、操作种类和安全释放分别约束来源',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let visits=0;
  Object.assign(f.bots[0],{windowControl:{prepareStation:(/** @type {object} */ target,/** @type {boolean} */ fixed,
    /** @type {(value:typeof powers)=>boolean} */ receive)=>async()=>{
    visits++;
    assert.deepEqual(target,position);assert.equal(fixed,true);
    assert.equal(receive({...powers,levels:5}),false);assert.equal(receive({...powers,primary:'minecraft:water_breathing'}),false);
    assert.ok(receive(powers));assert.equal(receive({...powers,levels:3}),false);
    return createActionResult('achieved',beaconData);
  }}});
  const call=(/** @type {string} */ name,/** @type {object} */ args,/** @type {string} */ key)=>
    /** @type {Promise<any>} */(f.application.call(name,args,request(key)));
  const first=await call('access_object',beaconInput,'visit');
  assert.equal(first.kind,'accepted');await new Promise(resolve=>setImmediate(resolve));
  const operationRef=first.operation.ref,query={intent:'workstation',operationRef};
  assert.deepEqual(await call('access_object',beaconInput,'visit'),first);
  const detail=await call('inspect_operations',{intent:'status',operationRef},'detail');
  assert.equal(detail.data.operation.outcome,'achieved');assert.deepEqual(detail.data.operation.data,beaconData);
  assert.match(playerResultText(detail),/信标/);assert.doesNotMatch(playerResultText(detail),/箱子|书页/);
  const report=await call('query_rules',query,'report');
  assert.deepEqual(report.data,{operationRef,scope:'window_options',workstation:'beacon',...powers});
  assert.match(playerResultText(report),/急迫/);assert.match(playerResultText(report),/生命恢复/);
  const roles=(await call('get_game_context',{intent:'roles'},'roles')).data.roles;
  await assert.rejects(call('query_rules',{...query,roleRef:roles[1].roleRef},'other'),{code:'observationUnavailable'});
  await assert.rejects(call('read_content',{intent:'document',operationRef},'page'),{code:'observationUnavailable'});
  const state=f.bots[0].session.inspect();
  Object.assign(f.bots[0].session,{inspect:()=>({...state,epoch:state.epoch+1})});
  await assert.rejects(call('query_rules',query,'another'),{code:'observationUnavailable'});
  Object.assign(f.bots[0].session,{inspect:()=>state});
  assert.deepEqual(await call('query_rules',query,'second'),report);assert.equal(visits,1);
  const released=await call('inspect_operations',{intent:'status',operationRef,acknowledgeTerminal:true},'release');
  assert.equal(released.data.acknowledged,true);await assert.rejects(call('query_rules',query,'removed'),{code:'observationUnavailable'});
});

test('合成器菜单只归原访问角色，读取保留当时九格、组件变化、供电和预览，拒绝混入信标数据',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const input={...beaconInput,workstation:'crafter'},item={item:'minecraft:oak_log',count:2,hasComponentChanges:true};
  const settings={grid:[null,item,null,null,null,null,null,null,null],disabledSlots:[0,6],powered:false,
    preview:{item:'minecraft:oak_planks',count:4,hasComponentChanges:false}};
  let visits=0;
  Object.assign(f.bots[0],{windowControl:{prepareStation:(/** @type {object} */ target,/** @type {boolean} */ fixed,
    /** @type {(value:object)=>boolean} */ receive,/** @type {string} */ type)=>async()=>{
    visits++;assert.deepEqual(target,position);assert.equal(fixed,true);assert.equal(type,'crafter');
    for(const bad of [powers,{grid:[]},{disabledSlots:[0,0]},{disabledSlots:[1]},{disabledSlots:[9]},
      {powered:1},{preview:{...item,count:-2}},{preview:{...item,item:'invalid'}}])
      assert.equal(receive(bad===powers?bad:{...settings,...bad}),false);
    assert.equal(receive(settings),true);assert.equal(receive(settings),false);
    return createActionResult('achieved',{...beaconData,block:'minecraft:crafter'});
  }}});
  const call=(/** @type {string} */ name,/** @type {object} */ args,/** @type {string} */ key)=>
    /** @type {Promise<any>} */(f.application.call(name,args,request(key)));
  const first=await call('access_object',input,'read-grid');
  assert.equal(first.kind,'accepted');await new Promise(resolve=>setImmediate(resolve));
  const operationRef=first.operation.ref,query={intent:'workstation',operationRef};
  assert.deepEqual(await call('access_object',input,'read-grid'),first);
  const detail=await call('inspect_operations',{intent:'status',operationRef},'detail');
  assert.equal(detail.data.operation.outcome,'achieved');assert.match(playerResultText(detail),/合成器/);
  const expected=structuredClone(settings);item.count=12;settings.disabledSlots.pop();settings.preview.count=1;
  const report=await call('query_rules',query,'report');
  assert.deepEqual(report.data,{scope:'window_options',operationRef,workstation:'crafter',...expected});
  assert.match(playerResultText(report),/oak_log/);assert.match(playerResultText(report),/预览.*oak_planks/);
  const roles=(await call('get_game_context',{intent:'roles'},'roles')).data.roles;
  await assert.rejects(call('query_rules',{...query,roleRef:roles[1].roleRef},'other'),{code:'observationUnavailable'});
  assert.equal(visits,1);
  await call('inspect_operations',{intent:'status',operationRef,acknowledgeTerminal:true},'release');
  await assert.rejects(call('query_rules',query,'removed'),{code:'observationUnavailable'});
});

test('信标接近回执核对实际脚位，超出方块触距的结果不能用于查询',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  for(const x of [8,1000]){
    Object.assign(f.bots[0],{windowControl:{prepareStation:(/** @type {object} */ target,/** @type {boolean} */ fixed,
      /** @type {(value:typeof powers)=>boolean} */ receive)=>async()=>{
      assert.equal(fixed,false);assert.ok(receive(powers));
      return createActionResult('achieved',{...beaconData,approach:{arrived:true,sentToServer:true,message:null,position:{x,y:17,z:8}}});
    }}});
    const reply=/** @type {any} */(await f.application.call('access_object',{...beaconInput,fixedPosition:false},request('access-'+x)));
    await new Promise(resolve=>setImmediate(resolve));
    const operationRef=reply.operation.ref;
    const status=()=>f.application.call('inspect_operations',{intent:'status',operationRef},request('status-'+x));
    const read=()=>f.application.call('query_rules',{intent:'workstation',operationRef},request('read-'+x));
    if(x===8){await status();await read();}
    else{await assert.rejects(status(),{code:'invalidResult'});await assert.rejects(read());}
  }
});

test('信标访问不接受仅开窗、错坐标、其他设施或跨菜单的读数',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let i=0;
  for(const patch of [null,{position:{...position,y:18}},{block:'minecraft:furnace'},{windowRef:'open'},
      {access:'open'},{confirmation:'targetBlockEventAndMenu'},{sentToServer:false},{hitPoint:{x:8.5,y:17.5,z:10.25}}]){
    Object.assign(f.bots[0],{windowControl:{prepareStation:(/** @type {object} */ target,/** @type {boolean} */ fixed,
      /** @type {(value:typeof powers)=>boolean} */ receive)=>async()=>{
      if(patch)receive(powers);
      return createActionResult('achieved',{...beaconData,...patch});
    }}});
    const reply=/** @type {any} */(await f.application.call('access_object',beaconInput,request('access-'+ ++i)));
    await new Promise(resolve=>setImmediate(resolve));
    const operationRef=reply.operation.ref;
    await assert.rejects(f.application.call('inspect_operations',{intent:'status',operationRef},request('status-'+i)),{code:'invalidResult'});
    await assert.rejects(f.application.call('query_rules',{intent:'workstation',operationRef},request('read-'+i)));
  }
});

test('已读箱体的命中面与单箱、双箱轮廓一致，按眼高和触距上限核对自动接近结果',()=>{
  const receipt=/** @type {import('../src/contracts/container-contents.js').ContainerData} */(data);
  const at=(x=8.5,y=17.5,z=10.0625)=>({x,y,z});
  const match=(/** @type {object} */ patch)=>matchesContents({...receipt,...patch},'achieved',position);
  assert.ok(match({}));assert.ok(match({face:'up',hitPoint:at(8.5,17.875,10.5)}));
  for(const hitPoint of [at(8.5,17.99),at(8.5,17.5,10),at(8.02)])assert.ok(!match({hitPoint}));
  assert.ok(!match({face:'south'}));assert.ok(!match({face:'up'}));
  const double=[...contents,...Array(27).fill(null)];
  assert.ok(match({contents:double,hitPoint:at(8.5,17.5,10)}));
  assert.ok(!match({contents:double,hitPoint:at(8,17.5,10)}));
  const approach={arrived:true,position,sentToServer:true,message:null};
  assert.ok(match({approach}));
  assert.ok(!match({approach:{...approach,position:{x:1200,y:102,z:1300}}}));
  assert.ok(!match({approach:{...approach,position:{...position,y:-120}}}));
});

test('读箱使用明确的方块位置，不接受持有、换槽或其他窗口的指令',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='access_object');assert.ok(spec);
  const accepts=new Ajv2020({strict:true}).compile(spec.inputSchema);
  for(const valid of [input,{...input,x:-8,timeoutMs:500},{intent:'container',...position}]){
    assert.ok(accepts(valid));assert.deepEqual(validatePlayerParameters(valid,spec.name),valid);
  }
  for(const row of [{...input,x:2.5},{...input,y:2048},{intent:'container',x:8,z:10},
    {...input,leaseMs:2000},{...input,windowRef:'chest'},{...input,from:1},{...input,layout:[]}]){
    assert.equal(accepts(row),false);assert.throws(()=>validatePlayerParameters(row,spec.name),{code:'invalidParameters'});
  }
});

test('领取一次的箱子内容按角色查询，重放不重复开窗，空槽和同组件引用可读',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let prepares=0,runs=0;
  Object.assign(f.bots[0],{windowControl:{prepareContainer:(/** @type {object} */ target,/** @type {boolean} */ fixed)=>{
    assert.deepEqual(target,position);assert.equal(fixed,true);prepares++;
    return async()=>{runs++;return createActionResult('achieved',data);};
  }}});
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},request('roles'))).data.roles;
  const accept=()=>f.application.call('access_object',input,request('list-chest'));
  const first=/** @type {any} */(await accept());
  assert.equal(first.kind,'accepted');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(await accept(),first);assert.deepEqual([prepares,runs],[1,1]);
  const query={intent:'status',operationRef:first.operation.ref};
  await assert.rejects(f.application.call('inspect_operations',{...query,roleRef:roles[1].roleRef},request('other')));
  const result=/** @type {any} */(await f.application.call('inspect_operations',query,request('read')));
  assert.deepEqual(result.data.operation.data,data);
  const text=playerResultText(result);
  assert.match(text,/已打开并关闭箱子/);assert.match(text,/槽 2　minecraft:bread × 1　与槽 0 组件相同/);
  assert.match(text,/空槽　24 \/ 27/);
});

test('读箱按原请求核对位置、命中和物品分组，部分结果保留未解析槽，单条异常不影响列表',async t=>{
  const f=playerApplicationFixture({maxRetained:30});t.after(f.close);
  let next=0;
  /** @param {object} facts @param {'achieved'|'partial'|'unknown'} [outcome] */
  async function query(facts,outcome='achieved'){
    Object.assign(f.bots[0],{windowControl:{prepareContainer:()=>async()=>createActionResult(outcome,facts)}});
    const accepted=/** @type {any} */(await f.application.call('access_object',input,request('box-'+ ++next)));
    await new Promise(resolve=>setImmediate(resolve));
    return /** @type {any} */(await f.application.call('inspect_operations',
      {intent:'status',operationRef:accepted.operation.ref},request('status-'+next))).data.operation;
  }
  for(const patch of [{position:{...position,x:9}},{hitPoint:{x:7,y:17,z:10}},{sentToServer:false},{windowRef:'foreign'},
    {confirmation:null},{block:'minecraft:furnace'},{access:'open'},{contents:null},{contents:[...contents,null]},
    {contents:[{...stack,likeSlot:2},...contents.slice(1)]},{contents:[stack,null,{...stack,likeSlot:1},...contents.slice(3)]},
    {contents:[stack,{...stack,item:'minecraft:stone'},...contents.slice(2)]},
    {contents:[stack,stack,{...stack,likeSlot:1},...contents.slice(3)]},
    {contents:['unresolved',...contents.slice(1)]},
    {approach:{arrived:true,position,sentToServer:true,message:null}}])
    await assert.rejects(query({...data,...patch}),{code:'invalidResult'});
  const unresolved={...data,contents:[stack,'unresolved',...contents.slice(2)],reason:'itemStackUnavailable'};
  assert.deepEqual((await query(unresolved,'partial')).data,unresolved);
  assert.match(playerResultText({kind:'result',outcome:'partial',data:unresolved}),/槽 1　物品尚未解析/);
  assert.equal((await query({...data,access:'unconfirmed'},'unknown')).data.contents.length,27);
  const large={...data,contents:[...contents,...Array(27).fill(null)]};
  assert.deepEqual((await query(large)).data,large);
  const page=/** @type {any} */(await f.application.call('inspect_operations',{intent:'list'},request('page'))).data;
  assert.equal(page.operations.length,next);
  assert.equal(page.operations.filter((/** @type {any} */ op)=>op.outcome==='achieved').length,1);
});
