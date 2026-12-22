import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { initialRest, matchesRest } from '../src/contracts/rest.js';
import { matchesTreatment } from '../src/contracts/treatment.js';
import { mountResult } from '../src/contracts/mount.js';
import { dismountResult } from '../src/contracts/dismount.js';
import { wakeResult } from '../src/contracts/wake.js';
import { noPickup, pickupResult } from '../src/contracts/pickup.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { createToolCatalogPages } from '../src/contracts/tool-catalog-pages.js';
import { createOperationLookup, worldFields } from '../web/shared.js';
import { playerResultText, managementResultText, operationText, operationChoices, argumentLabel, argumentOptions, formArguments, nextPageArguments, stateLabel, intentLabel, toolLabel, slotLabel } from '../web/shared.js';

test('导航替换保留原列表序号，排队、中断中及终态引用不会被默认选入',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='navigate');assert.ok(spec);
  const {properties}=spec.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='reach');
  const operations=['queued','running','interrupting','completed'].map((state,i)=>({state,ref:'move-'+i}));
  const choices=operationChoices(operations,true,'move-1');
  for(const invalid of [undefined,'move-0','move-2','move-3','stale'])
    assert.deepEqual(operationChoices(operations,true,invalid),[]);
  assert.equal(choices.length,1);assert.equal(choices[0].value,'move-1');assert.match(choices[0].label,/第 2 项/);
  assert.equal(argumentLabel('replaceOperationRef',false),'要替换的持续导航');
  assert.deepEqual(formArguments(properties,[['replaceOperationRef','']]),{});
  assert.deepEqual(formArguments(properties,[['replaceOperationRef','move-1']]),{replaceOperationRef:'move-1'});
});

test('区域照明表单保留零高度、禁止制作和保护格，分别展示实测光、未知位置与火把消耗',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='build');assert.ok(spec);
  const {properties,dependentRequired}=spec.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='illuminate');
  for(const key of ['minLight','minDistanceBetweenTorches','autoCraft','stationX','stationY','stationZ'])
    assert.notEqual(argumentLabel(key,false),'操作条件');
  assert.match(argumentOptions('autoCraft',properties.autoCraft,false)?.[0]?.label??'',/是（默认）/);
  const protect=[{x:8,y:17,z:11}];
  const args=formArguments(properties,[['verticalRadius','0'],['radius','3'],['autoCraft','false'],['protect',JSON.stringify(protect)]],dependentRequired);
  assert.deepEqual(args,{verticalRadius:0,radius:3,autoCraft:false,protect});
  validatePlayerParameters({intent:'illuminate',...args},'build');
  assert.throws(()=>formArguments(properties,[['stationZ','8']],dependentRequired));
  assert.throws(()=>formArguments(properties,[['autoCraft','false'],['maxBatches','1']],dependentRequired),/允许制作/);
  const text=operationText({state:'failed',outcome:'unknown',data:{item:'minecraft:torch',position:protect[0],requestedCount:29,
    checkedCount:26,confirmedCount:24,darkCount:2,unknownCount:3,blockLight:0,remainingCount:5,placedCount:1,craftedCount:4,
    consumedCount:null,sentToServer:true,message:'请核对现场。'}});
  for(const line of ['实测最低方块光　0','剩余暗点　2','未核实位置　3','制作火把　4','消耗火把　尚未确认'])assert.ok(text.includes(line));
});

test('结构施工使用相对方块、绝对保护格和真实数量，列表与采集参数分开',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='build');assert.ok(spec);
  const fields=(/** @type {string} */ intent)=>spec.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const===intent).properties;
  const plan=fields('blueprint'),cell={dx:-1,dy:0,dz:1,block:'stone'},protect=[{x:9,y:17,z:0}];
  const args=formArguments(plan,[['x','8'],['y','17'],['z','10'],['blocks',JSON.stringify([cell])],
    ['protect',JSON.stringify(protect)],['maxBlocks','1']]);
  assert.deepEqual(args,{x:8,y:17,z:10,blocks:[cell],protect,maxBlocks:1});
  validatePlayerParameters({intent:'blueprint',...args},'build');
  for(const rows of [[],[cell,cell],[{...cell,dy:16}],[{...cell,run:'dig'}],[null],protect])
    assert.throws(()=>formArguments(plan,[['blocks',JSON.stringify(rows)]]));
  assert.throws(()=>formArguments(plan,[['protect',JSON.stringify([cell])]]));
  const shelter=fields('shelter');
  for(const field of ['width','length','height','entrance','protect'])assert.notEqual(argumentLabel(field,false),'操作条件');
  assert.equal(argumentOptions('entrance',shelter.entrance,false)?.at(0)?.label,'北面（默认）');
  const output=operationText({state:'failed',outcome:'unknown',data:{item:'minecraft:stone',position:protect[0],
    requestedCount:4,confirmedCount:2,placedCount:1,remainingCount:2,consumedCount:null,sentToServer:true,message:'请核对地形。'}});
  assert.match(output,/已符合目标　2\n本次确认放置　1/);assert.match(output,/确认消耗件数　尚未确认/);
  assert.match(output,/目标材料　minecraft:stone/);
});

test('书籍表单保留空页、空格与换行，未决保存不显示已确认空书',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='write_content');
  assert.ok(spec);
  for(const branch of spec.inputSchema.oneOf){
    const fields=branch.properties,intent=fields.intent.const;
    assert.equal(intentLabel(intent,'write_content'),intent==='edit'?'编辑书页':'签名成书');
    for(const key of ['slot',intent==='edit'?'text':'title'])assert.notEqual(argumentLabel(key,false),'操作条件');
    if(intent==='edit'){
      for(const text of ['','  ','第一行\n 第二行 🌙 ']){
        const args=formArguments(fields,[['slot','9'],['page',''],['text',text]]);
        assert.deepEqual(args,{slot:9,text});validatePlayerParameters({intent,...args},'write_content');
      }
    }else{
      const args=formArguments(fields,[['slot','45'],['title','归途']]);
      assert.deepEqual(args,{slot:45,title:'归途'});validatePlayerParameters({intent,...args},'write_content');
    }
  }
  const data={fromSlot:36,item:null,confirmedCount:0,sentToServer:null,message:'请重新读取。'};
  const pending=operationText({state:'interrupted',outcome:'unknown',data});
  assert.match(pending,/已发送保存请求　尚未确认/);assert.match(pending,/确认页数　尚未确认/);assert.doesNotMatch(pending,/确认页数　0/);
  const confirmed=operationText({state:'completed',outcome:'achieved',data:{...data,item:'minecraft:written_book',message:null,sentToServer:true}});
  assert.match(confirmed,/确认书籍　成书\n确认页数　0/);
});

test('食物获取表单在来源、加工、进食和储备之间保持各自目标，未决消耗不显示为零',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='collect_resources');
  const branch=spec?.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='food');
  assert.ok(branch);assert.equal(intentLabel('food','collect_resources'),'获取食物');
  const fields=branch.properties;
  const sources=argumentOptions('sources',fields.sources,false);
  assert.ok(sources);assert.equal(sources[0].value,'');assert.equal(sources.at(-1)?.value,'inventory,drops,craft');
  for(const name of Object.keys(fields).filter(k=>k!=='intent'&&k!=='roleRef'))assert.notEqual(argumentLabel(name,false),'操作条件',name);
  const args=formArguments(fields,[['item','bread'],['sources','inventory,craft'],['targetFood','18'],
    ['x','1'],['y','64'],['z','2'],['hand','main'],['maxBatches','2']],branch.dependentRequired);
  assert.deepEqual(args,{item:'bread',sources:['inventory','craft'],targetFood:18,x:1,y:64,z:2,hand:'main',maxBatches:2});
  validatePlayerParameters({intent:'food',...args},'collect_resources');
  assert.throws(()=>formArguments(fields,[['count','1'],['targetCount','3']]),/只填一项/);
  assert.throws(()=>formArguments(fields,[['sources','inventory'],['radius','8'],['targetFood','12']]),/允许拾取/);
  assert.throws(()=>formArguments(fields,[['sources','craft'],['item','apple']]),/面包/);
  assert.throws(()=>formArguments(fields,[['sources','inventory,drops'],['maxBatches','1']]),/允许制作/);
  assert.throws(()=>formArguments(fields,[['sources','drops,drops']]),/不重复/);
  assert.throws(()=>formArguments(fields,[['hand','off']],branch.dependentRequired),/饥饿/);
  const data={item:'minecraft:bread',unit:'hunger',requestedCount:18,storedCount:2,finalCount:null,confirmedCount:1,
    foodBefore:8,foodAfter:null,craftedCount:2,consumedCount:null,remainingCount:null,extraCount:null,sentToServer:true};
  const rendered=operationText({state:'interrupted',outcome:'unknown',data});
  assert.match(rendered,/本次制作件数　2\n本次入包件数　2\n最终库存件数　尚未确认/);
  assert.match(rendered,/确认吃完份数　1\n实际消耗件数　尚未确认/);assert.match(rendered,/结束时饥饿值　尚未确认/);
  assert.doesNotMatch(rendered,/掉落物堆数|经验|移除方块/);
});

test('采集表单按范围、样本和挖掘上限构造请求，数量不足和未知库存分别展示',()=>{
  const tool='collect_resources',spec=getPlayerToolSpecs().find(t=>t.name===tool);
  const branch=spec?.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='gather');
  assert.ok(branch);assert.equal(intentLabel('gather',tool),'批量采集');
  const fields=branch.properties;
  for(const name of Object.keys(fields).filter(k=>k!=='intent'&&k!=='roleRef'))assert.notEqual(argumentLabel(name,false),'操作条件',name);
  const values=formArguments(fields,[['item','dirt'],['blocks','dirt， grass_block'],['x','1'],['y','64'],['z','2'],
    ['radius','2'],['targetCount','4'],['maxBlocks','3'],['tool','iron_shovel'],['toolSlot','37']],branch.dependentRequired);
  assert.deepEqual(values,{item:'dirt',blocks:['dirt','grass_block'],x:1,y:64,z:2,radius:2,targetCount:4,maxBlocks:3,tool:'iron_shovel',toolSlot:37});
  assert.deepEqual(validatePlayerParameters({intent:'gather',...values},tool),{intent:'gather',...values});
  assert.equal(argumentOptions('toolSlot',fields.toolSlot,false)?.at(-1)?.value,'45');
  assert.throws(()=>formArguments(fields,[['blocks','dirt, minecraft:dirt']]),/不重复/);
  assert.throws(()=>formArguments(fields,[['blocks','stone, ,dirt']]),/空项/);
  assert.throws(()=>formArguments(fields,[['blocks','dirt'],['count','2'],['targetCount','3']]),/只能填写一项/);
  const data={unit:'stock',requestedCount:4,confirmedCount:1,storedCount:1,finalCount:3,extraCount:0,remainingCount:1,sentToServer:true};
  const partial=operationText({state:'failed',outcome:'partial',data});
  assert.match(partial,/目标库存件数　4[\s\S]*已确认移除方块　1\n本次入包件数　1\n最终库存件数　3\n还差件数　1/);
  const unknown=operationText({state:'failed',outcome:'unknown',data:{...data,storedCount:null,finalCount:null,remainingCount:null,extraCount:null}});
  assert.match(unknown,/本次入包件数　尚未确认\n最终库存件数　尚未确认\n还差件数　尚未确认/);
  assert.doesNotMatch(unknown,/经验|已发送移动/);
});

test('拾取表单按意图区分计数单位、样本槽与默认值，物品查询保留原名称',()=>{
  const tool='collect_resources',spec=getPlayerToolSpecs().find(t=>t.name===tool);
  assert.ok(spec);
  const capabilities=playerResultText({kind:'result',outcome:'achieved',data:{tools:[
    {name:'query_rules',intents:[{intent:'items',availability:'ready'}]},
    {name:tool,intents:[{intent:'items',availability:'requires_session'},{intent:'experience',availability:'ready'}]}
  ]}});
  assert.match(capabilities,/物品查询 · 可调用[\s\S]*拾取掉落物 · 需先连接角色\n吸收经验球 · 可调用/);
  for(const [intent,units,labels] of /** @type {const} */([
    ['items',['items','stacks'],['物品件数','掉落物堆数']],
    ['experience',['orbs','points','levels'],['经验球吸收次数','新增经验点数','提升等级数']]
  ])){
    const branch=spec.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const===intent);
    const fields=branch.properties;
    const choices=argumentOptions('unit',fields.unit,false),unit=units[units.length-1];
    assert.ok(choices);
    assert.deepEqual(choices.map(row=>row.value),['',...units]);
    assert.deepEqual(choices.map(row=>row.label),[labels[0]+'（默认）',...labels]);
    assert.match(argumentOptions('strictQuantity',fields.strictQuantity,false)?.find(row=>row.value==='true')?.label??'',/提前停止/);
    const inputs=Object.keys(fields).filter(name=>name!=='intent'&&name!=='roleRef');
    for(const name of inputs)assert.notEqual(argumentLabel(name,false),'操作条件',name);
    assert.deepEqual(formArguments(fields,inputs.map(name=>[name,''])),{});
    /** @type {[string,string][]} */
    const values=[['radius','16'],['unit',unit],['count','2147483647'],['entityRef','visible'],
      ['fixedPosition','true'],['strictQuantity','false'],['timeoutMs','5000']];
    if(intent==='items'){
      const slots=argumentOptions('likeSlot',fields.likeSlot,false);
      assert.ok(slots);assert.equal(slots[0].value,'');assert.equal(slots[1].value,'9');
      assert.deepEqual(slots.at(-1),{value:'45',label:'45 · 副手'});
      values.push(['item','minecraft:bread'],['likeSlot','45']);
    }else{
      assert.ok(!Object.hasOwn(fields,'item')&&!Object.hasOwn(fields,'likeSlot'));
    }
    const args={intent,roleRef:'player',...formArguments(fields,values)};
    assert.deepEqual(args,{intent,roleRef:'player',radius:16,unit,count:2147483647,entityRef:'visible',
      fixedPosition:true,strictQuantity:false,timeoutMs:5000,...(intent==='items'?{item:'minecraft:bread',likeSlot:45}:{})});
    assert.deepEqual(validatePlayerParameters(args,tool),args);
    assert.throws(()=>validatePlayerParameters({...args,unit:intent==='items'?'orbs':'items'},tool),{code:'invalidParameters'});
  }
});

test('拾取展示移动发送、确认堆数、入包件数与按所选单位计算的超量',()=>{
  const facts={...noPickup,confirmedCount:2,storedCount:9};
  const items=operationText({state:'completed',...pickupResult({unit:'items',radius:8,count:5},null,facts,true)});
  assert.match(items,/目标物品件数　5\n已发送移动（走近目标）　是\n已确认拾取堆数　2\n已入包件数　9\n超出目标的物品件数　4/);
  assert.doesNotMatch(items,/取消|经验|耐久|已发送拾取/);
  const stacks=operationText({state:'completed',...pickupResult({unit:'stacks',radius:8,count:1},null,facts)});
  assert.match(stacks,/已发送移动（走近目标）　否[\s\S]*已入包件数　9\n超出目标的掉落物堆数　1/);
  const partial=operationText({state:'completed',...pickupResult({unit:'items',radius:8,count:10},'exhausted',facts)});
  assert.match(partial,/部分完成[\s\S]*已入包件数　9\n超出目标的物品件数　0[\s\S]*未达到请求数量/);
  const strict=operationText({state:'completed',...pickupResult({unit:'items',radius:8,count:1,strictQuantity:true},'strict')});
  assert.match(strict,/目标未达成[\s\S]*已发送移动（走近目标）　否[\s\S]*无法保证精确数量/);
});

test('吸收次数、经验净增、本级进度、等级与耐久收益分别呈现，未知所得不补零',()=>{
  const facts={confirmedCount:2,storedCount:10,levelBefore:0,levelAfter:2,xpBefore:6,xpAfter:0,repairedCount:4};
  for(const [unit,count,extra] of /** @type {const} */([
    ['orbs',1,'经验球吸收次数　1'],['points',7,'新增经验点数　3'],['levels',2,'提升等级数　0']
  ])){
    const operation={state:'completed',...pickupResult({unit,count,radius:8},null,facts)};
    const text=playerResultText({kind:'result',outcome:'achieved',operation});
    assert.match(text,/已确认吸收次数　2\n已新增经验点数　10/);
    assert.ok(text.includes('超出目标的'+extra));
    assert.match(text,/吸收前等级　0\n吸收后等级　2\n吸收前本级经验点　6\n吸收后本级经验点　0\n已修复耐久值　4/);
    assert.doesNotMatch(text,/入包|拾取堆数|取消/);
  }
  const pending=pickupResult({unit:'points',count:1,radius:8},'unconfirmed',
    {...noPickup,confirmedCount:1,storedCount:null},false,true);
  const text=operationText({state:'failed',...pending});
  assert.match(text,/结果未确认[\s\S]*已确认吸收次数　1\n已新增经验点数　尚未确认\n超出目标的新增经验点数　尚未确认/);
  assert.match(text,/吸收前等级　尚未确认[\s\S]*吸收后本级经验点　尚未确认\n已修复耐久值　尚未确认/);
  assert.doesNotMatch(text,/　0|null|undefined/);
});

test('睡觉与重生点按意图显示目标，可自动选取或指定整组坐标，不能混用半径',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='operate_block');
  assert.ok(spec);
  assert.equal(argumentLabel('goal',false),'操作目标');
  assert.match(intentLabel('spawn_point'),/重生点.*充能/);
  for(const [intent,first,second,label] of /** @type {const} */([
    ['sleep','sleep','day',/入睡.*默认.*白天/],['spawn_point','set','charge',/个人重生点.*默认.*充能/]
  ])){
    const branch=spec.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const===intent);
    const fields=branch.properties;
    assert.equal(fields.radius.minimum,1);assert.equal(fields.radius.maximum,16);
    const options=argumentOptions('goal',fields.goal,false);
    assert.deepEqual(options?.map(row=>row.value),['',first,second]);
    assert.match(options.map(row=>row.label).join(' '),label);
    /** @param {[string,string][]} values */
    const read=values=>formArguments(fields,values,branch.dependentRequired);
    assert.deepEqual(read([['radius',''],['goal',''],['fixedPosition','']]),{});
    const auto=read([['goal',second],['radius','16'],['fixedPosition','true'],['timeoutMs','5000']]);
    assert.deepEqual(auto,{goal:second,radius:16,fixedPosition:true,timeoutMs:5000});
    const point=read([['x','0'],['y','-36'],['z','7'],['fixedPosition','false'],['goal',first]]);
    assert.deepEqual(point,{x:0,y:-36,z:7,fixedPosition:false,goal:first});
    for(const selection of [auto,point,{}]){
      const args={intent,roleRef:'player',...selection};
      assert.deepEqual(validatePlayerParameters(args,'operate_block'),args);
    }
    assert.throws(()=>read([['z','7']]),/目标 X/);
    assert.throws(()=>read([['x','0'],['y','-36'],['z','7'],['radius','1']]),/半径/);
    for(const invalid of [{radius:0},{radius:17},{goal:intent==='sleep'?'charge':'day'}])
      assert.throws(()=>validatePlayerParameters({intent,...invalid},'operate_block'),{code:'invalidParameters'});
  }
});

/** @param {import('../src/contracts/rest.js').RestData} data @param {string} outcome */
function showRest(data,outcome){
  assert.equal(matchesRest(data,outcome),true);
  return operationText({state:'completed',outcome,data});
}

test('接近床、发送交互、入睡、天亮、离床与个人重生点分别展示',()=>{
  const position={x:0,y:64,z:7},approach={arrived:true,sentToServer:true,position:{...position,x:2},message:null};
  const initial={...initialRest({goal:'day'}),position,approach,block:'minecraft:red_bed[facing=north,occupied=false,part=head]'};
  const changed=showRest({...initial,reason:'hand_changed'},'partial');
  assert.match(changed,/接近目标[\s\S]*已到达　是[\s\S]*已发送移动　是[\s\S]*已发送交互　否/);
  assert.match(changed,/手持物品已变化/);assert.doesNotMatch(changed,/hand_changed|已入睡　否/);
  const sent={...initial,hand:/** @type {const} */('main'),face:/** @type {const} */('up'),
    hitPoint:{x:0.5,y:64.5625,z:7.5},sentToServer:true,slept:true};
  const waiting=showRest({...sent,reason:'day_pending'},'partial');
  assert.match(waiting,/命中面　顶面[\s\S]*使用的手　主手[\s\S]*已发送交互　是/);
  assert.match(waiting,/已入睡　是\n已到白天　尚未确认\n已离床　尚未确认\n已设置个人重生点　尚未确认/);
  const early=showRest({...sent,daylight:false,awake:true,reason:'woke_early'},'partial');
  assert.match(early,/已到白天　否\n已离床　是/);assert.match(early,/天亮前已离床/);
  const day=showRest({...sent,daylight:true,awake:true,spawnSet:true},'achieved');
  assert.match(day,/已到白天　是\n已离床　是\n已设置个人重生点　是/);assert.doesNotMatch(day,/充能|萤石/);
  const sleep=showRest({...sent,goal:'sleep'},'achieved');
  assert.match(sleep,/入睡后返回/);assert.doesNotMatch(sleep,/已到白天　是|已离床　是/);
});

test('重生锚充能的零次、未知写入、扣料和设置个人重生点互不代替',()=>{
  /** @type {import('../src/contracts/rest.js').RestData} */
  const data={...initialRest({goal:'charge',x:3,y:64,z:7}),block:'minecraft:respawn_anchor[charges=0]',
    hand:'off',face:'up',hitPoint:{x:3.5,y:65,z:7.5},sentToServer:null,chargesBefore:0,consumedCount:null,reason:'charge_unconfirmed'};
  const unknown=showRest(data,'unknown');
  assert.match(unknown,/使用的手　副手\n已发送交互　尚未确认/);
  assert.match(unknown,/操作前充能次数　0\n操作后充能次数　尚未确认\n已扣萤石数量　尚未确认/);
  assert.doesNotMatch(unknown,/已入睡|个人重生点|charge_unconfirmed|undefined/);
  const observed={...data,sentToServer:true,chargesAfter:1,consumedCount:1};
  const pending=showRest(observed,'unknown');
  assert.match(pending,/操作后充能次数　1\n已扣萤石数量　1\n原因　尚未收到充能操作的完整确认/);
  const charged=showRest({...observed,reason:null},'achieved');
  assert.match(charged,/操作后充能次数　1\n已扣萤石数量　1/);
  const set={...data,goal:/** @type {const} */('set'),block:'minecraft:respawn_anchor[charges=1]',
    chargesBefore:1,chargesAfter:1,sentToServer:true,consumedCount:0};
  const waiting=showRest({...set,reason:'spawn_unconfirmed'},'unknown');
  assert.match(waiting,/已设置个人重生点　尚未确认/);assert.doesNotMatch(waiting,/已扣萤石|已入睡/);
  assert.match(showRest({...set,spawnSet:true,reason:null},'achieved'),/已设置个人重生点　是/);
});

test('近战目标与武器选择使用公开 ID，发起、伤害与击败不相互代替',()=>{
  const spec=getPlayerToolSpecs().find(tool=>tool.name==='combat');assert.ok(spec);
  const fields=spec.inputSchema.oneOf.find((/** @type {any} */ entry)=>entry.properties.intent.const==='fight').properties;
  const weapons=argumentOptions('weapon',fields.weapon,false);
  assert.ok(weapons?.some(o=>o.value==='empty_hand'&&o.label==='空手'));
  assert.ok(weapons?.some(o=>o.value==='minecraft:iron_axe'&&o.label==='铁斧 minecraft:iron_axe'));
  assert.ok(!weapons?.some(o=>o.value==='iron_axe'));
  assert.deepEqual(argumentOptions('hand',fields.hand,false),[{value:'',label:'主手'}]);
  assert.ok(argumentOptions('nearest',fields.nearest,false)?.some(o=>o.value==='husk'&&o.label==='尸壳'));
  assert.deepEqual(formArguments(fields,[['entityRef','a'],['radius','4']]),{entityRef:'a',radius:4});
  for(const invalid of [[],[['nearest','wolf']],[['entityRef','a'],['nearest','husk']],
    [['nearest','cow'],['from','36'],['weapon','empty_hand']],[['nearest','cow'],['count','2'],['targetDamage','6']]])
    assert.throws(()=>formArguments(fields,/** @type {[string,string][]} */(invalid)));
  const fieldsIn=formArguments(fields,[['nearest','husk'],['targetDamage','6'],['weapon','minecraft:iron_axe'],['from','13']]);
  const request={intent:'fight',nearest:'husk',targetDamage:6,weapon:'minecraft:iron_axe',from:13};
  assert.deepEqual(validatePlayerParameters({intent:'fight',...fieldsIn},'combat'),request);
  const data={weapon:request.weapon,entityRef:'目标甲',hand:'main',item:null,consumedCount:0,hitPoint:null,
    started:null,loaded:null,charged:null,released:null,attackCount:1,hitCount:0,dead:null,defeated:null,damage:null,
    durabilityUsed:null,sentToServer:true,handStatus:'unknown',message:'请查询原操作。',reason:'unconfirmed',approach:null};
  const text=playerResultText({kind:'result',outcome:'unknown',data});
  for(const expected of ['实体引用　目标甲','已发出攻击　是','已确认命中次数　0','目标生命净损失　尚未确认',
    '本人击败目标　尚未确认','耐久损耗　尚未确认','铁斧 minecraft:iron_axe','请查询原操作。'])assert.ok(text.includes(expected),text);
  const end=playerResultText({kind:'result',outcome:'achieved',
    data:{...data,hitCount:1,dead:true,defeated:true,damage:6,durabilityUsed:2,handStatus:'restored',message:null,reason:null}});
  assert.match(end,/本人击败目标　是/);assert.match(end,/目标生命净损失　6/);assert.match(end,/耐久损耗　2/);
});

test('远程表单独立呈现蓄力、弹药、原操作和射击目标，未确认发射不补成零消耗',()=>{
  const spec=getPlayerToolSpecs().find(tool=>tool.name==='combat');assert.ok(spec);
  /** @param {string} intent */
  const branch=intent=>spec.inputSchema.oneOf.find((/** @type {any} */ e)=>e.properties.intent.const===intent).properties;
  const shot=branch('projectile'),charge=branch('charge'),release=branch('release'),load=branch('load');
  assert.ok(argumentOptions('weapon',shot.weapon,false)?.some(o=>o.value==='minecraft:bow'&&o.label==='弓 minecraft:bow'));
  assert.equal(argumentOptions('weapon',charge.weapon,false)?.some(o=>o.value==='minecraft:crossbow'),false);
  assert.deepEqual(argumentOptions('goal',shot.goal,false)?.map(row=>row.value),['','launch','hit']);
  assert.equal(argumentOptions('ammoSlot',shot.ammoSlot,false)?.length,38);
  assert.equal(argumentOptions('ammunition',load.ammunition,false)?.at(-1)?.label,'普通箭 minecraft:arrow');
  const exact=formArguments(shot,[['x','8'],['y','19'],['z','9'],['face','north'],['goal','launch'],['radius','5']]);
  assert.deepEqual(exact,{x:8,y:19,z:9,face:'north',goal:'launch',radius:5});
  assert.deepEqual(formArguments(release,[['operationRef','held'],['entityRef','cow-A'],['goal','hit']]),
    {operationRef:'held',entityRef:'cow-A',goal:'hit'});
  const automatic=formArguments(shot,[['nearest','cow'],['weapon','minecraft:bow'],['ammoSlot','45'],['currentHand','true']]);
  assert.deepEqual(validatePlayerParameters({intent:'projectile',...automatic},'combat'),
    {intent:'projectile',nearest:'cow',weapon:'minecraft:bow',ammoSlot:45,currentHand:true});
  for(const bad of [[],[['x','5']], [['entityRef','a'],['nearest','cow']],[['nearest','cow'],['face','up']],
    [['x','8.5'],['y','16'],['z','8'],['face','up']],[['x','8'],['y','17'],['z','10'],['goal','hit']],
    [['entityRef','x'],['weapon','minecraft:trident'],['ammoSlot','9']],[['nearest','cow'],['radius','17']]])
    assert.throws(()=>formArguments(shot,/** @type {[string,string][]} */(bad)));
  assert.throws(()=>formArguments(load,[['from','9'],['ammoSlot','9']]));
  assert.throws(()=>formArguments(charge,[['from','38'],['currentHand','true']]));
  assert.throws(()=>formArguments(release,[['entityRef','a'],['weapon','bow']]));
  assert.throws(()=>formArguments(release,[['nearest','husk'],['operationRef','held'],['currentHand','false']]));
  const data={entityRef:'cow-A',weapon:'minecraft:bow',item:'minecraft:arrow',hand:'main',attackCount:1,hitCount:0,
    sentToServer:true,started:true,charged:true,loaded:null,released:null,consumedCount:null,hitPoint:null,damage:null,
    dead:null,defeated:null,handStatus:'unknown',durabilityUsed:null,reason:'unconfirmed',message:'请核对原操作。'};
  const result=playerResultText({kind:'result',outcome:'unknown',data});
  for(const label of ['弓 minecraft:bow','弹药　普通箭 minecraft:arrow','蓄力达标　是','已发送出手次数　1',
    '已确认发射　尚未确认','已消耗件数　尚未确认','命中位置　尚未确认','已确认命中次数　0','请核对原操作。'])
    assert.ok(result.includes(label),result);
  assert.doesNotMatch(result,/近战|弩中有箭/);
  const ready=playerResultText({kind:'result',outcome:'achieved',data:{...data,weapon:'minecraft:crossbow',entityRef:null,
    attackCount:0,loaded:true,released:false,consumedCount:1,durabilityUsed:0,handStatus:'unchanged',reason:null,message:null}});
  assert.match(ready,/弩中有箭　是/);assert.match(ready,/已确认发射　否/);assert.doesNotMatch(ready,/目标生命|命中位置/);
});

test('乘坐目标、接近事实和乘客回执分开呈现，载具和通用实体筛选互不覆盖',()=>{
  const spec=getPlayerToolSpecs().find(tool=>tool.name==='interact_entity');assert.ok(spec);
  const fields=spec.inputSchema.oneOf.find((/** @type {any} */ entry)=>entry.properties.intent.const==='mount').properties;
  const choices=argumentOptions('nearest',fields.nearest,false);
  assert.deepEqual(choices?.map(o=>o.label),['普通船或普通矿车','普通船','普通矿车','已装鞍的普通马','已装鞍的驴','已装鞍的骡','运输船','已装鞍的骷髅马','已装鞍的僵尸马','已装鞍的成年骆驼']);
  for(const [nearest,animal] of [['donkey','驴'],['mule','骡'],['skeleton_horse','骷髅马'],['zombie_horse','僵尸马']]){
    const mount=formArguments(fields,[['nearest',nearest]]);
    assert.deepEqual(validatePlayerParameters({intent:'mount',...mount},'interact_entity'),{intent:'mount',nearest});
    const detail=playerResultText({kind:'result',outcome:'achieved',data:{arrived:true,position:{x:1,y:7,z:2},
      sentToServer:true,message:'骑'+animal+'行程 · 原'+animal+'已在目标位置停稳。'}});
    assert.ok(detail.includes(animal+'蹄位置')&&detail.includes('已发送骑行操作　是'),detail);
  }
  const cargo=formArguments(fields,[['nearest','chest_boat']]);
  assert.deepEqual(validatePlayerParameters({intent:'mount',...cargo},'interact_entity'),{intent:'mount',nearest:'chest_boat'});
  assert.deepEqual(formArguments(fields,[['nearest','minecart'],['fixedPosition','true']]),{nearest:'minecart',fixedPosition:true});
  const approach={arrived:true,position:{x:1,y:65,z:1},sentToServer:true,message:null};
  for(const result of [mountResult('vehicle',null,approach,true),mountResult('vehicle','unconfirmed',null,true),
    mountResult('vehicle','writeUnconfirmed',null,null)]){
    const text=playerResultText({kind:'result',...result});
    assert.match(text,/实体引用　vehicle/);assert.match(text,/已发送乘坐动作/);
    if(result.outcome==='achieved'){assert.match(text,/接近载具/);assert.match(text,/已乘坐目标载具　是/);}
    else assert.match(text,/已乘坐目标载具　尚未确认/);
  }
});

test('下车的原乘坐状态、实际发送和结果分开显示，非法完成回执不可通过',()=>{
  const request={intent:'dismount',roleRef:'player',timeoutMs:100};
  assert.deepEqual(validatePlayerParameters(request,'interact_entity'),request);
  for(const args of [{entityRef:'ride'},{hand:'off'},{timeoutMs:1},{sideways:1},{jump:2}])
    assert.throws(()=>validatePlayerParameters({...request,...args},'interact_entity'),{code:'invalidParameters'});
  for(const reason of /** @type {const} */([null,'alreadyDismounted','dismountUnconfirmed','writeUnconfirmed','dismountBusy'])){
    const answer=dismountResult(reason);
    const receipt={kind:'result',...answer,...(answer.outcome==='unknown'?{
      error:{code:'EFFECT_UNCONFIRMED',retry:'inspect_first',message:answer.data.message}}:{})};
    for(const intent of ['dismount',undefined]){
      validatePlayerResult('interact_entity',receipt,intent);
      assert.throws(()=>validatePlayerResult('interact_entity',{...receipt,data:{...answer.data,dismounted:false}},intent));
    }
    const text=playerResultText(receipt);
    assert.match(text,/已发送下车动作/);assert.match(text,/已离开载具或坐骑/);
    if(reason==='alreadyDismounted')assert.match(text,/没有乘坐/);
    if(reason==='writeUnconfirmed')assert.match(text,/已发送下车动作　尚未确认/);
  }
});

test('起床只允许角色与期限，区分已醒、正常离床、尚未确认写出和等待离床',()=>{
  const request={intent:'wake',roleRef:'player',timeoutMs:100};
  assert.deepEqual(validatePlayerParameters(request,'operate_block'),request);
  for(const data of [{x:8},{item:'red_bed'},{hand:'main'},{timeoutMs:0},{operationRef:'wait'}])
    assert.throws(()=>validatePlayerParameters({...request,...data},'operate_block'),{code:'invalidParameters'});
  for(const reason of /** @type {const} */([null,'alreadyAwake','wakeUnconfirmed','writeUnconfirmed','wakeBusy'])){
    const answer=wakeResult(reason);
    const receipt={kind:'result',...answer,...(answer.outcome==='unknown'?{
      error:{code:'EFFECT_UNCONFIRMED',retry:'inspect_first',message:answer.data.message}}:{})};
    for(const intent of ['wake',undefined]){
      validatePlayerResult('operate_block',receipt,intent);
      assert.throws(()=>validatePlayerResult('operate_block',{...receipt,data:{...answer.data,awake:false}},intent));
    }
    const text=playerResultText(receipt);
    assert.match(text,/已发送起床动作/);assert.match(text,/当前已醒/);
    if(reason==='alreadyAwake')assert.match(text,/已经醒着/);
    if(reason==='writeUnconfirmed')assert.match(text,/已发送起床动作　尚未确认/);
  }
});

test('建造预览传递距离和独立开关，点击面与目标格分开显示，空页不误报未找到',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='observe_world');
  assert.ok(spec);
  const branch=spec.inputSchema.oneOf.find((/** @type {any} */ b)=>b.properties.intent.const==='build_preview');
  const fields=worldFields(spec.inputSchema,branch);
  const args=formArguments(fields,[['radius','0'],['reachDistance','1.5'],['faceFilter','up'],['avoidEntities','false']]);
  assert.deepEqual(args,{radius:0,reachDistance:1.5,faceFilter:'up',avoidEntities:false});
  assert.ok(argumentOptions('faceFilter',fields.faceFilter,false)?.some(row=>row.label==='水平侧面'));
  const center={x:8,y:17,z:8},data={center,dimension:'minecraft:overworld',complete:false,reason:null,nextCursor:'more'};
  const view=playerResultText({kind:'result',outcome:'achieved',data:{...data,candidates:[{position:center,
    reference:{position:{...center,y:16},block:'minecraft:stone',face:'up'},distance:1,score:0.5}]}});
  assert.match(view,/目标格.*17.*1\.00 格.*0\.500/);
  assert.match(view,/参考方块 minecraft:stone.*16/);
  const empty=playerResultText({kind:'result',outcome:'achieved',data:{...data,candidates:[]}});
  assert.match(empty,/本页没有新的候选/);assert.match(empty,/还有未查看的位置/);
  assert.doesNotMatch(empty,/本次范围内没有/);
  assert.deepEqual(nextPageArguments(args,{data}),{...args,cursor:'more'});
});

test('照明预览表单按整数保留间距，区别实测零光、占位、未知照明与累计估算',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='observe_world');
  assert.ok(spec);
  const branch=spec.inputSchema.oneOf.find((/** @type {any} */ b)=>b.properties.intent.const==='lighting_preview');
  const fields=worldFields(spec.inputSchema,branch);
  const args=formArguments(fields,[['radius','8'],['minDistanceBetweenTorches','3']]);
  assert.deepEqual(args,{radius:8,minDistanceBetweenTorches:3});
  const data={center:{x:8,y:17,z:8},dimension:'minecraft:overworld',radius:8,complete:false,reason:'not_visible',
    columns:[{x:8,z:8,complete:false,surfaces:[{y:17,blockLight:0,canPlace:false,selected:false}]},
      {x:8,z:7,complete:false,surfaces:[{y:17,blockLight:0,canPlace:true,selected:true}]},
      {x:7,z:8,complete:false,surfaces:[{y:17,blockLight:null,canPlace:true,selected:false}]}],
    nextCursor:'next',estimatedTorches:1};
  const view=playerResultText({kind:'result',outcome:'achieved',data});
  assert.match(view,/暗点.*实体占位/);assert.match(view,/暗点.*建议放置火把/);assert.match(view,/方块光未知/);
  assert.match(view,/累计估算.*1 支火把/);assert.doesNotMatch(view,/已放置|undefined|null/);
  assert.deepEqual(nextPageArguments(args,{data}),{...args,cursor:'next'});
});

test('地形表单保留中心和半径，显示实测零光、未核实的地基与续页条件',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='observe_world');
  assert.ok(spec);
  const branch=spec.inputSchema.oneOf.find((/** @type {any} */ b)=>b.properties.intent.const==='region');
  const fields=worldFields(spec.inputSchema,branch);
  assert.equal(fields.z.type,'integer');
  assert.equal(fields.radius.maximum,24);
  const options=argumentOptions('mode',fields.mode,false);
  assert.ok(options?.some(row=>row.value==='shelter_analysis'&&row.label.includes('庇护')));
  const args={intent:'region',...formArguments(fields,[['x','0'],['y','17'],['z','8'],['radius','4'],['mode','full']],branch.dependentRequired)};
  assert.deepEqual(args,{intent:'region',x:0,y:17,z:8,radius:4,mode:'full'});
  assert.throws(()=>formArguments(fields,[['z','8']],branch.dependentRequired));
  const data={center:{x:0,y:17,z:8},radius:4,dimension:'minecraft:overworld',mode:'full',
    columns:[{x:0,z:8,complete:false,groundY:16,blockLight:0,waterY:null,roofY:20,boundaryGap:null,
      foundation:[null,true,false,null,null,null]}],candidates:[],complete:false,reason:'not_visible',nextCursor:'next'};
  const view=playerResultText({kind:'result',outcome:'achieved',data});
  assert.match(view,/地面 Y 16.*方块光 0.*可见水格 未知.*顶板 Y 20.*未知、实心、空缺/);
  assert.doesNotMatch(view,/边界开口|undefined/);
  assert.deepEqual(nextPageArguments(args,{data}),{...args,cursor:'next'});
});

test('消息被截断且筛选为空时限定查询范围，工作站的归还失败显示具体原因',()=>{
  /** @param {object} data */
  const show=data=>playerResultText({kind:'result',outcome:'achieved',data});
  const empty=show({messages:[],truncated:true});
  assert.match(empty,/保留的记录中没有匹配/);assert.doesNotMatch(empty,/所选时段内没有/);
  assert.match(show({messages:[],truncated:false}),/所选时段内没有/);
  const craft=show({requestedBatches:1,storedCount:0,consumed:[],remainders:[],reason:'workstationRecoveryUnavailable'});
  const furnace=show({workstationType:'furnace',stage:null,storedCount:0,reason:'workstationChanged'});
  assert.match(craft,/背包没有足够空间/);assert.match(furnace,/核对工作站和背包/);
  assert.doesNotMatch(craft+furnace,/workstation(Changed|RecoveryUnavailable)/);
});

test('方块操作能固定站位，接近完成与实际交互分别显示',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='operate_block');
  const {properties}=spec.inputSchema.oneOf.find((/** @type {any} */ branch)=>branch.properties.intent.const==='interact');
  assert.equal(argumentLabel('fixedPosition',false),'固定站位');
  assert.deepEqual(formArguments(properties,[['fixedPosition','true']]),{fixedPosition:true});
  assert.deepEqual(formArguments(properties,[['fixedPosition','false']]),{fixedPosition:false});
  const data={position:{x:8,y:17,z:14},face:null,hitPoint:null,hand:'main',block:null,windowRef:null,
    approach:{arrived:true,sentToServer:true,position:{x:8.5,y:17,z:10.5},message:null},sentToServer:false,reason:'targetChanged'};
  const text=operationText({state:'failed',outcome:'partial',data});
  assert.match(text,/已到达　是/);assert.match(text,/已发送移动　是/);
  assert.match(text,/已发交互包　否/);assert.match(text,/目标已改变/);
});

test('物品分类保留物品 ID、组件变体、窗口槽号和未知范围，副手不冒充样本',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='inspect_inventory');
  const {properties}=spec.inputSchema.oneOf.find((/** @type {any} */ branch)=>branch.properties.intent.const==='classify');
  assert.deepEqual(formArguments(properties,[['item',''],['windowRef','']]),{});
  assert.deepEqual(formArguments(properties,[['item','bread'],['windowRef','chest']]),{item:'bread',windowRef:'chest'});
  const group={item:'minecraft:bread',count:2,food:true,stackable:true,maxStackSize:64,
    durable:false,container:false,likeSlot:9,stacks:[{slot:9,count:2}]};
  const all={status:'complete',reason:null,groups:[group,{...group,likeSlot:null,stacks:[{slot:45,count:2}]}],
    windowRef:null,unknownSlots:[],emptySlots:[12,13]};
  /** @param {object} data */
  const show=data=>playerResultText({kind:'result',outcome:'achieved',data});
  const own=show(all);
  assert.equal(own.match(/minecraft:bread × 2/g)?.length,2);
  assert.match(own,/有食物组件、可堆叠/);
  assert.match(own,/槽 9 × 2.+排列样本槽 9/);
  assert.match(own,/槽 45 × 2.+无可用排列样本/);
  assert.match(own,/已确认空槽　12、13/);
  const chest=show({...all,windowRef:'chest',groups:[{...group,likeSlot:0,stacks:[{slot:0,count:2}]}]});
  assert.match(chest,/容器　chest/);assert.match(chest,/槽 0 × 2.+排列样本槽 0/);
  assert.doesNotMatch(chest,/合成结果|副手/);
  const partial=show({...all,status:'partial',reason:'classificationLimit',unknownSlots:[9,45],groups:[]});
  assert.match(partial,/未确认槽位　9、45/);assert.match(partial,/已确认的槽位中没有匹配物品/);
  const unavailable=show({status:'unavailable',reason:'windowChanged',windowRef:null,groups:null,emptySlots:null,unknownSlots:null});
  assert.match(unavailable,/窗口已关闭或更换/);assert.doesNotMatch(unavailable,/无匹配|空槽|0 件|未确认槽位/);
});

test('切换角色、切回同角色、并发查询和退页时，过期操作详情及失败均不覆盖当前角色',async()=>{
  let roleRef='A',generation=1,closed=false;
  /** @type {Map<string,{done:(value:any)=>void,fail:(error:Error)=>void}>} */
  const pending=new Map();
  /** @type {string[]} */const displayed=[];
  const lookup=createOperationLookup({
    view:()=>closed?null:{generation,roleRef},
    get:path=>new Promise((done,fail)=>pending.set(path,{done,fail})),
    display:result=>displayed.push(result)
  });
  /** @param {string} role @param {string} id */
  function response(role,id){
    const value=pending.get('/api/player/roles/'+role+'/operation/'+id);
    assert.ok(value);return value;
  }
  const first=lookup('A','first');
  roleRef='B';generation++;
  response('A','first').done({result:'A1'});await first;
  await lookup('A','ignored');assert.equal(pending.size,1);
  const stale=lookup('B','old');
  roleRef='A';generation++;roleRef='B';generation++;
  response('B','old').fail(new Error('旧角色'));await stale;
  const early=lookup('B','early'),latest=lookup('B','late');
  response('B','late').done({result:'B2'});await latest;
  response('B','early').done({result:'B1'});await early;
  const failed=lookup('B','problem');
  response('B','problem').fail(new Error('当前角色'));
  await assert.rejects(failed,/当前角色/);
  const exit=lookup('B','exit');closed=true;
  response('B','exit').done({result:'B3'});await exit;
  assert.deepEqual(displayed,['B2']);
});

test('物品规则查询保留命名空间、下划线和最长资源 ID',()=>{
  for(const requested of ['minecraft:'+'_'.repeat(200),'acid:stone_name','minecraft:bread']){
    const data={scope:'builtin_defaults',requested,status:'not_found',item:null};
    assert.ok(playerResultText({kind:'result',outcome:'achieved',data}).includes('查询物品　'+requested));
  }
});

test('金苹果的附加效果与已消耗数分开显示',()=>{
  const full=playerResultText({kind:'result',outcome:'achieved',data:{
    item:'minecraft:golden_apple',confirmedCount:1,consumedCount:1,effectsConfirmed:true,
    sentToServer:true,foodBefore:20,foodAfter:null,foodConfirmed:false,inventoryConfirmed:true}});
  assert.match(full,/饥饿值已满/);assert.match(full,/附加效果　已确认/);
  assert.doesNotMatch(full,/饥饿值变化　已确认|进食后饥饿值　20/);
  for(const effectsConfirmed of [true,false]){
    const data={item:'minecraft:golden_apple',confirmedCount:effectsConfirmed?1:0,consumedCount:1,effectsConfirmed,
      sentToServer:true,foodBefore:9,foodAfter:13,foodConfirmed:true,inventoryConfirmed:true};
    const text=playerResultText({kind:'result',outcome:effectsConfirmed?'achieved':'unknown',data});
    assert.match(text,/累计消耗份数　1/);
    assert.ok(text.includes('最后一份附加效果　'+(effectsConfirmed?'已确认':'尚未确认')));
  }
});

test('汤类已确认的空碗与仍未知的最终消耗分别显示',()=>{
  const data={item:'minecraft:beetroot_soup',confirmedCount:1,consumedCount:null,bowlCount:1,
    sentToServer:true,foodBefore:9,foodAfter:15,foodConfirmed:false,inventoryConfirmed:false};
  const text=playerResultText({kind:'result',outcome:'unknown',data});
  assert.match(text,/已确认归还空碗　1 个/);
  assert.match(text,/消耗份数　尚未确认/);
  assert.doesNotMatch(playerResultText({kind:'result',outcome:'unknown',data:{...data,bowlCount:undefined}}),/已确认归还空碗/);
});

test('实体表单使用中文分类，保留名称、可见引用和分页条件，失效后不展示旧位置',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='observe_world');
  const branch=spec.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='entities');
  const fields=worldFields(spec.inputSchema,branch);
  assert.equal(argumentLabel('entityRef',false),'实体引用');
  assert.equal(argumentLabel('species',false),'种类 ID');
  const options=argumentOptions('category',fields.category,false);
  assert.equal(options?.[0].label,'全部分类');assert.ok(options?.some(row=>row.value==='item'&&row.label==='掉落物'));
  const args={intent:'entities',...formArguments(fields,[['shape','cylinder'],['radius','6'],['verticalRadius','3'],
    ['category','item'],['species','item'],['name','麦包']])};
  assert.deepEqual(validatePlayerParameters(args,'observe_world'),{intent:'entities',shape:'cylinder',radius:6,verticalRadius:3,
    category:'item',species:'item',name:'麦包'});
  const entity={entityRef:'observed-ref',category:'item',species:'minecraft:item',name:'麦包',item:'minecraft:bread',
    position:{x:3,y:17,z:8}};
  const data={shape:'cylinder',center:{x:0,y:18,z:8},radius:6,verticalRadius:3,dimension:'minecraft:overworld',
    entities:[entity],nextCursor:'hidden-cursor',status:'found',coverage:{strategy:'direct_line_of_sight',complete:false,truncated:true,
      reasons:['unsupported','truncated']}};
  const page={kind:'result',outcome:'achieved',data};
  const text=playerResultText(page);
  for(const fragment of ['掉落物','minecraft:bread','麦包','observed-ref','下一页','尚未全部确认'])assert.ok(text.includes(fragment));
  assert.doesNotMatch(text,/hidden-cursor|方块|格子/);
  assert.deepEqual(nextPageArguments(args,page),{...args,cursor:'hidden-cursor'});
  const single=playerResultText({...page,data:{entity,status:'observed',dimension:data.dimension}});
  assert.match(single,/实体引用　observed-ref/);
  for(const [type,label] of [['minecart','矿车'],['chest_minecart','运输矿车'],['hopper_minecart','漏斗矿车'],
    ['furnace_minecart','动力矿车'],['spawner_minecart','刷怪笼矿车'],['command_block_minecart','命令方块矿车'],
    ['tnt_minecart','TNT 矿车']]){
    const cart={...entity,category:'vehicle',species:'minecraft:'+type,item:null,name:null};
    const text=playerResultText({...page,data:{entity:cart,status:'observed',dimension:data.dimension}});
    assert.ok(text.includes('载具　'+label+'　'+cart.species),text);assert.match(text,/实体引用　observed-ref/);
  }
  const gone=playerResultText({...page,data:{entity:null,status:'expired',dimension:null}});
  assert.match(gone,/实体引用已失效/);assert.doesNotMatch(gone,/麦包|位置|observed-ref/);
});

test('区域表单按名称列表与范围提交并原样续查，未知区域和交互条件不会显示成空气',()=>{
  const spec=getPlayerToolSpecs().find(entry=>entry.name==='observe_world');
  const branch=spec.inputSchema.oneOf.find((/** @type {any} */ entry)=>entry.properties.intent.const==='blocks');
  const properties=worldFields(spec.inputSchema,branch),center={x:8,y:17,z:10};
  const args={intent:'blocks',...formArguments(properties,[['x','8'],['y','17'],['z','10'],['shape','box'],
    ['radius','1'],['verticalRadius','0'],['names','stone， minecraft:dirt']])};
  assert.deepEqual(validatePlayerParameters(args,'observe_world'),{intent:'blocks',...center,shape:'box',
    radius:1,verticalRadius:0,names:['stone','minecraft:dirt']});
  assert.throws(()=>formArguments(properties,[['names','stone,,dirt']]),/空项/);
  assert.ok(argumentOptions('shape',properties.shape,true)?.some(item=>item.label==='圆柱体'));
  const data={center,dimension:'minecraft:overworld',radius:1,verticalRadius:0,shape:'box',
    nextCursor:'continue',blocks:[],status:'inconclusive',
    coverage:{strategy:'direct_line_of_sight',complete:false,truncated:true,reasons:['not_visible','truncated']}};
  const response={kind:'result',outcome:'achieved',data};
  assert.deepEqual(nextPageArguments(args,response),{...args,cursor:'continue'});
  const message=playerResultText(response);
  assert.match(message,/未确认的格子/);assert.match(message,/下一页/);
  assert.doesNotMatch(message,/整个范围，没有匹配|空气/);
  const check={position:center,withinReach:true,needsTurn:false,face:'up',reason:null,
    coverage:{strategy:'direct_line_of_sight',complete:true}};
  const read=playerResultText({...response,data:check});
  assert.match(read,/可命中的面　顶面/);assert.match(read,/需要转向　否/);
  assert.doesNotMatch(read,/方块状态未知|空气/);
});

test('路线显示目标、路点、原地和未知，红石读取保留零强度与关闭状态',()=>{
  const position={x:8.5,y:17.5,z:9.5};
  const plan={target:position,distance:0.25,mode:'walk',terrainChanges:false,materials:[],reason:null};
  /** @param {object} data */
  const render=data=>playerResultText({kind:'result',outcome:'achieved',data});
  assert.equal(argumentLabel('distance',false),'水平到达半径（格）');
  assert.match(render({...plan,route:[position]}),/0.25 格[\s\S]*经过 1 个路点/);
  assert.match(render({...plan,route:[]}),/已在目标范围内/);
  const options=argumentOptions('mode',{type:'string',enum:['walk','water','water_only','wade','rail','boat','horse']},false);
  assert.deepEqual(options?.map(row=>row.value),['','walk','water','water_only','wade','rail','boat','horse']);
  for(const choice of options?.slice(1)??[]){
    assert.ok(render({...plan,route:[position],mode:choice.value}).includes(choice.label));
  }
  assert.match(render({...plan,route:[],mode:'water_only'}),/全程保持水路/);
  assert.match(render({...plan,route:null,reason:'unsafe_ground'}),/缺少安全落脚点/);
  const rail=render({position,arrived:false,sentToServer:true,message:'矿车行程 · 乘坐关系已变化。'});
  assert.match(rail,/已到站　否[\s\S]*矿车位置[\s\S]*已发送发车按钮操作　是/);
  assert.doesNotMatch(rail,/脚位|已发送移动/);
  const refused=/** @param {string} mode */mode=>render({...plan,mode,route:null,reason:'unsupported'});
  for(const mode of ['wade','water','water_only']){
    assert.match(refused(mode),/水道/);assert.doesNotMatch(refused(mode),/步行/);
  }
  assert.match(refused('rail'),/乘坐普通矿车/);assert.doesNotMatch(refused('rail'),/步行/);
  assert.match(refused('boat'),/普通木船首位/);assert.doesNotMatch(refused('boat'),/前方|90 度/);
  const horse=render({...plan,mode:'horse',route:null,reason:'unsupported'});
  assert.match(horse,/目标马蹄位置[\s\S]*骑普通马[\s\S]*装鞍/);
  assert.match(render({...plan,mode:'horse',route:null,reason:'obstructed'}),/同层整块地面[\s\S]*每级高一格[\s\S]*中间台面至少两格深[\s\S]*交替升降时可在平台停稳后转一至两次直角[\s\S]*每段直道至少跨过一级[\s\S]*一格高台或浅沟[\s\S]*两格停步[\s\S]*12 格/);
  const ridden=render({position,arrived:false,sentToServer:true,message:'骑马行程 · 已中断。'});
  assert.match(ridden,/已到达　否[\s\S]*马蹄位置[\s\S]*已发送骑行操作　是/);
  assert.doesNotMatch(ridden,/船底|按键|矿车/);
  const boat=render({...plan,mode:'boat',route:null,reason:'unsafe_ground'});
  assert.match(boat,/目标船底中心[\s\S]*驾驶普通木船[\s\S]*同层开阔静水/);
  assert.doesNotMatch(boat,/脚位|步行|落脚/);
  assert.match(render({...plan,mode:'boat',route:null,reason:'obstructed'}),/两侧绕行空间/);
  assert.match(render({...plan,mode:'water',route:null,reason:'unsafe_ground'}),/浅台位置/);
  for(const sentToServer of [false,true]){
    const travel=render({position:{...position,y:17.3},arrived:true,sentToServer,message:'木船航行 · 已在目标水域停稳。'});
    assert.match(travel,/已到达　是[\s\S]*船底位置[\s\S]*17\.3/);
    assert.ok(travel.includes('已发送驾驶操作　'+(sentToServer?'是':'否')));
    assert.doesNotMatch(travel,/脚位|按键|矿车|已发送移动/);
  }
  assert.match(render({position,arrived:true,sentToServer:false,message:null}),/已到达　是[\s\S]*已发送移动　否/);
  const observed={position,coverage:{strategy:'direct_line_of_sight',complete:true}};
  assert.match(render({...observed,block:'minecraft:redstone_wire',power:0}),/信号强度　0/);
  assert.match(render({...observed,block:'minecraft:oak_door',open:false,powered:false}),/供能状态　否[\s\S]*开合　关闭/);
  assert.match(render({...observed,block:'minecraft:redstone_lamp',lit:false}),/亮灭　灭/);
});

test('单格观察区分实际空气和不可见，机关表单保留 false、档位和脉冲的单位',()=>{
  const pos={x:8,y:17,z:10};
  const read={position:pos,dimension:'minecraft:overworld',block:null,face:null,reason:'not_visible',
    coverage:{strategy:'direct_line_of_sight',complete:false}};
  /** @param {object} data */
  const render=data=>playerResultText({kind:'result',outcome:'achieved',data});
  assert.match(render(read),/看不到这一格/);
  assert.doesNotMatch(render(read),/空气|minecraft:air/);
  assert.match(render({...read,reason:null,block:'minecraft:air',coverage:{...read.coverage,complete:true}}),/minecraft:air/);
  const spec=getPlayerToolSpecs().find(entry=>entry.name==='operate_block');
  const {properties}=spec.inputSchema.oneOf.find((/** @type {any} */ entry)=>entry.properties.intent.const==='redstone');
  assert.deepEqual(argumentOptions('operation',properties.operation,true)?.map(option=>option.label),
    ['设置开关','切换一次','设置重复器延迟','设置比较器模式','发送脉冲']);
  const fields=formArguments(properties,[['operation','set_state'],['state','false'],['delay',''],['mode','']]);
  assert.deepEqual(validatePlayerParameters({intent:'redstone',...pos,...fields},'operate_block'),{intent:'redstone',...pos,operation:'set_state',state:false});
  const facts={position:pos,block:'minecraft:lever',operation:'pulse',before:false,after:null,hand:'main',face:'up',
    sentToServer:true,completedPulses:1,confirmedInteractions:3,restored:null,reason:'unconfirmed'};
  const text=operationText({state:'interrupted',outcome:'unknown',data:facts});
  for(const label of ['完整脉冲　1 次','已确认交互　3 次','机关已复位　未知','操作前　关闭或断电','操作后　未知','命中面　顶面'])assert.ok(text.includes(label),text);
  assert.match(argumentLabel('intervalMs',false),/毫秒/);
});

test('同步配方按工作站展示原料、候选总数和引用，窗口选项与未知匹配另行说明',()=>{
  const query={scope:'server_recipes',gameVersion:'1.21.1',matched:2,unresolvedCount:1,unknownMatches:3,truncated:true,nextCursor:'more',
    recipes:[{recipeId:'minecraft:bread',recipeRef:'recipe-ref',workstation:'crafting_table',kind:'shaped',grid:'3x3',width:3,height:1,
      result:{item:'minecraft:bread',count:1,hasComponentChanges:false},ingredients:[{items:['minecraft:wheat'],total:1}]},
      {recipeId:'minecraft:example',recipeRef:null,kind:'smithingTrim',workstation:'smithing_table',result:null,
        ingredients:[{role:'template',items:['minecraft:template'],total:40}]}]};
  const result={kind:'result',outcome:'achieved',data:query};
  const text=playerResultText(result);
  for(const label of ['服务器同步配方','配方引用　recipe-ref','锻造台','共 40 种','模板　minecraft:template','根据实际输入确定产物',
    '原料格 1　minecraft:wheat','无法判断是否符合条件　3 条','尚未解析　1 条','窗口的可选项'])assert.ok(text.includes(label),text);
  assert.doesNotMatch(text,/undefined|匹配物品|已解锁配方/);
  const args={intent:'recipes',ingredient:'wheat',limit:2};
  assert.deepEqual(nextPageArguments(args,result),{...args,cursor:'more'});
  assert.equal(argumentLabel('ingredient',false),'原料 ID');
});

test('网格超出工作台容量和特殊配方的未列明原料有不同提示',()=>{
  for(const kind of ['shaped','shapeless','special']){
    const special=kind==='special';
    const row={recipeId:'example:grid',workstation:'crafting_table',kind,ingredients:null,
      ...special?{result:null}:{grid:'unsupported',result:{item:'minecraft:bread',count:1}}};
    const text=playerResultText({kind:'result',outcome:'achieved',data:{scope:'server_recipes',gameVersion:'1.21.1',matched:1,recipes:[row]}});
    assert.equal(text.includes('原料由特殊规则决定'),special);
    assert.equal(text.includes('原料格数超过工作台容量，未列出原料'),!special);
  }
  assert.equal(argumentLabel('leaseMs',false),'窗口持有时间（毫秒）');
});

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


test('锄耕、修土径、施肥、嵌眼和点燃共用处理选项，仅使用物品可省略处理方式',()=>{
  const specs=getPlayerToolSpecs();
  for(const [name,intent] of /** @type {const} */([['operate_block','treat'],['use_item','use']])){
    const schema=specs.find(tool=>tool.name===name).inputSchema;
    const branch=schema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const===intent);
    const fields=branch.properties,required=branch.required.includes('operation');
    assert.equal(required,intent==='treat');
    const choices=argumentOptions('operation',fields.operation,required);
    assert.deepEqual(choices?.map(option=>option.label),[...(required?[]:['按物品 ID 判断']),'用锄头锄耕','用锹修土径','用骨粉施肥',
      '嵌入末影之眼','点燃营火或蜡烛']);
    assert.deepEqual(argumentOptions('from',fields.from,false,true)?.at(-1),{value:'45',label:'45 · 副手'});
    assert.deepEqual(argumentOptions('hand',fields.hand,false)?.map(option=>option.label),['自动选择','主手','副手']);
    /** @param {[string,string][]} values */
    const read=values=>({intent,...formArguments(fields,[['x','0'],['y','64'],['z','-2'],...values])});
    const exact=read([['operation','till'],['item','minecraft:iron_hoe'],['face','up'],['hand','off'],
      ['from','45'],['fixedPosition','false'],['expectedState','minecraft:dirt'],['timeoutMs','1200']]);
    assert.deepEqual(exact,{intent,x:0,y:64,z:-2,operation:'till',item:'minecraft:iron_hoe',face:'up',hand:'off',
      from:45,fixedPosition:false,expectedState:'minecraft:dirt',timeoutMs:1200});
    assert.deepEqual(validatePlayerParameters(exact,name),exact);
    assert.throws(()=>read([]),/处理方式/);
    assert.throws(()=>read([['operation','till'],['item','stone_shovel']]),/不一致/);
    assert.throws(()=>read([['operation','path'],['item','bone_meal']]),/不一致/);
    assert.throws(()=>read([['operation','fertilize'],['item','minecraft:diamond_hoe']]),/不一致/);
    assert.throws(()=>read([['operation','till'],['item','other:iron_hoe']]),/物品 ID/);
    assert.throws(()=>read([['operation','insert'],['item','flint_and_steel']]),/不一致/);
    assert.throws(()=>read([['operation','light'],['item','ender_eye']]),/不一致/);
    for(const [operation,item] of [['insert','ender_eye'],['light','flint_and_steel']]){
      const chosen=read([['operation',operation],['item',item]]);
      assert.deepEqual(validatePlayerParameters(chosen,name),chosen);
    }
    if(required)assert.throws(()=>read([['item','bone_meal']]),/处理方式/);
    else for(const item of ['wooden_hoe','minecraft:golden_shovel','bone_meal','ender_eye','minecraft:flint_and_steel']){
      const args=read([['item',item],['operation','']]);
      assert.deepEqual(args,{intent,x:0,y:64,z:-2,item});
      assert.deepEqual(validatePlayerParameters(args,name),args);
    }
  }
});

/** @param {import('../src/contracts/treatment.js').TreatmentData} data @param {string} outcome */
function showTreatment(data,outcome){
  assert.ok(matchesTreatment(data,outcome));
  return operationText({state:outcome==='achieved'?'completed':'failed',outcome,data});
}

test('处理方块分别展示移动、实际交互、方块变化、耗材、工具耐久和破损',()=>{
  const position={x:0,y:64,z:-2};
  /** @type {import('../src/contracts/treatment.js').TreatmentData} */
  const data={position,beforeBlock:'minecraft:dirt',afterBlock:'minecraft:farmland[moisture=0]',
    face:'up',hitPoint:{x:0.5,y:65,z:-1.5},hand:'off',sentToServer:true,item:'minecraft:iron_hoe',reason:null,
    changed:true,mature:null,consumedCount:0,durabilityUsed:0,broken:false,operation:'till',handStatus:'restored',
    approach:{arrived:true,sentToServer:true,position:{...position,x:2.5},message:null}};
  const till=showTreatment(data,'achieved');
  assert.match(till,/用锄头锄耕[\s\S]*接近目标[\s\S]*已发送移动　是[\s\S]*命中面　顶面/);
  assert.match(till,/使用物品　minecraft:iron_hoe\n使用的手　副手\n已发送交互　是/);
  assert.match(till,/方块已变化　是\n实际消耗件数　0\n耐久损耗　0\n工具已损坏　否\n手持装备　已恢复/);
  assert.doesNotMatch(till,/作物已成熟|undefined/);
  const path=showTreatment({...data,operation:'path',item:'minecraft:stone_shovel',afterBlock:'minecraft:dirt_path',
    consumedCount:1,durabilityUsed:1,broken:true,handStatus:'changed',reason:'equipment_changed'},'partial');
  assert.match(path,/用锹修土径[\s\S]*实际消耗件数　1\n耐久损耗　1\n工具已损坏　是\n手持装备　已变化/);
  assert.match(path,/核对当前手持物品/);
  const frame=showTreatment({...data,item:'minecraft:ender_eye',operation:'insert',consumedCount:1,broken:null,
    durabilityUsed:null,beforeBlock:'minecraft:end_portal_frame[eye=false,facing=north]',
    afterBlock:'minecraft:end_portal_frame[eye=true,facing=north]'},'achieved');
  assert.match(frame,/嵌入末影之眼[\s\S]*实际消耗件数　1/);
  assert.doesNotMatch(frame,/耐久损耗|工具已损坏|作物已成熟/);
  const lit=showTreatment({...data,item:'minecraft:flint_and_steel',operation:'light',durabilityUsed:1,
    beforeBlock:'minecraft:candle[candles=1,lit=false,waterlogged=false]',
    afterBlock:'minecraft:candle[candles=1,lit=true,waterlogged=false]'},'achieved');
  assert.match(lit,/点燃营火或蜡烛[\s\S]*耐久损耗　1/);
  const used=showTreatment({...data,durabilityUsed:1},'achieved');
  assert.match(used,/实际消耗件数　0\n耐久损耗　1\n工具已损坏　否/);
  const unknown=showTreatment({...data,sentToServer:null,afterBlock:null,
    changed:null,durabilityUsed:null,broken:null,consumedCount:null,handStatus:'unknown',reason:'unconfirmed'},'unknown');
  for(const label of ['已发送交互','操作后方块','方块已变化','耐久损耗','工具已损坏','实际消耗件数','手持装备'])
    assert.ok(unknown.includes(label+'　尚未确认'),unknown);
  assert.doesNotMatch(unknown,/unconfirmed|undefined/);
});

test('骨粉扣减、方块变化和作物成熟分别展示，未知成熟度不得显示为未成熟',()=>{
  /** @type {import('../src/contracts/treatment.js').TreatmentData} */
  const data={position:{x:2,y:64,z:3},beforeBlock:'minecraft:wheat[age=1]',afterBlock:'minecraft:wheat[age=4]',
    face:'up',hitPoint:{x:2.5,y:64.25,z:3.5},hand:'main',sentToServer:true,item:'minecraft:bone_meal',reason:null,
    changed:true,mature:false,consumedCount:1,durabilityUsed:null,broken:null,operation:'fertilize',
    handStatus:'unchanged',approach:null};
  const growing=showTreatment(data,'achieved');
  assert.match(growing,/用骨粉施肥[\s\S]*方块已变化　是\n实际消耗件数　1\n作物已成熟　否/);
  assert.doesNotMatch(growing,/工具已损坏|耐久损耗|接近目标/);
  const ready=showTreatment({...data,mature:true,afterBlock:'minecraft:wheat[age=7]'},'achieved');
  assert.match(ready,/作物已成熟　是/);
  const pending=showTreatment({...data,changed:null,mature:null,afterBlock:null,reason:'unconfirmed'},'unknown');
  assert.match(pending,/方块已变化　尚未确认\n实际消耗件数　1\n作物已成熟　尚未确认/);
});

test('挖放表单区分前置状态及期望结果，Web 展示未确认的扣料', () => {
  const spec=/** @type {any} */ (getPlayerToolSpecs().find(tool=>tool.name==='operate_block'));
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

test('进食表单将主副手、来源槽和有效组件提交给玩家入口，份数与饥饿目标互斥', () => {
  const spec = /** @type {any} */ (getPlayerToolSpecs().find(tool => tool.name === 'use_item'));
  const { properties, required } = spec.inputSchema.oneOf.find((/** @type {any} */ row) => row.properties.intent.const === 'eat');
  const choices = (/** @type {string} */ name) => argumentOptions(name, properties[name], required.includes(name), true);
  assert.deepEqual(choices('hand'), [
    { value: '', label: '自动选择' }, { value: 'main', label: '主手' }, { value: 'off', label: '副手' }
  ]);
  assert.equal(choices('from')?.length, 38);
  assert.deepEqual(choices('from')?.at(-1), { value: '45', label: '45 · 副手' });
  assert.equal(choices('components'), null);
  assert.equal(argumentLabel('count', false, true), '进食份数');
  assert.equal(argumentLabel('count', false), '数量');
  for (const name of Object.keys(properties).filter(name => !['intent', 'roleRef'].includes(name))) {
    assert.notEqual(argumentLabel(name, false, true), '操作条件', name);
  }
  assert.deepEqual(formArguments(properties, [['hand', ''], ['count', ''], ['targetFood', ''], ['components', ''], ['from', '']]), {});
  const components = { 'minecraft:food': { nutrition: 5, saturation: 6 } };
  const args = formArguments(properties, [['item', 'bread'], ['hand', 'main'], ['from', '45'], ['count', '2'],
    ['components', JSON.stringify(components)], ['timeoutMs', '8000']]);
  assert.deepEqual(args, { item: 'bread', hand: 'main', from: 45, count: 2, components, timeoutMs: 8000 });
  assert.doesNotThrow(() => validatePlayerParameters({ intent: 'eat', ...args }, 'use_item'));
  assert.deepEqual(formArguments(properties, [['hand', 'off'], ['targetFood', '20']]), { hand: 'off', targetFood: 20 });
  assert.throws(() => formArguments(properties, [['count', '1'], ['targetFood', '20']]), /进食份数和目标饥饿值/);
  for (const value of ['{', '[]', '{}', 'null', '"bread"']) {
    assert.throws(() => formArguments(properties, [['components', value]]), /物品组件/);
  }
});

test('排列表单沿用玩家契约，保留窗口槽 0、空槽、样本槽和期限', () => {
  const pages = createToolCatalogPages(getPlayerToolSpecs(), { maxBytes: 32768 });
  let page = pages.read();
  const tools = [...page.tools];
  while (page.nextCursor && tools.length < 24) {
    page = pages.read(page.nextCursor);
    tools.push(...page.tools);
  }
  assert.equal(tools.length, 24);
  assert.equal(page.nextCursor, undefined);
  const spec = tools.find(tool => tool.name === 'manage_inventory');
  const { properties, required } = spec.inputSchema.oneOf.find((/** @type {any} */ row) => row.properties.intent.const === 'arrange');
  assert.ok(required.includes('layout'));
  assert.equal(argumentLabel('layout', false), '目标槽位布局（JSON 数组）');
  assert.equal(argumentOptions('layout', properties.layout, true), null);
  const layout = [{ slot: 0, count: 0 }, { slot: 27, item: 'minecraft:bread', count: 2, likeSlot: 0 }];
  const args = formArguments(properties, [['layout', JSON.stringify(layout)], ['windowRef', 'storage'], ['timeoutMs', '8000']]);
  assert.deepEqual(args, { layout, windowRef: 'storage', timeoutMs: 8000 });
  assert.doesNotThrow(() => validatePlayerParameters({ intent: 'arrange', ...args }, 'manage_inventory'));
  const parse = (/** @type {string} */ text) => formArguments(properties, [['layout', text], ['windowRef', '']]);
  const full = Array.from({ length: 90 }, (_, slot) => ({ slot, count: 0 }));
  assert.deepEqual(parse(JSON.stringify(full)), { layout: full });
  const bread = { slot: 36, item: 'bread', count: 2, likeSlot: 9 }, empty = { slot: 9, count: 0 };
  assert.deepEqual(parse(JSON.stringify([bread, empty])), { layout: [bread, empty] });
  for (const text of ['', '[']) assert.throws(() => parse(text), /JSON 格式/);
  for (const invalid of [null, {}, [], [...full, { slot: 90, count: 0 }], [null], [{ slot: 1.5, count: 0 }],
    [{ slot: -1, count: 0 }], [{ slot: 32767, count: 0 }], [{ ...empty, item: 'bread' }], [{ ...empty, likeSlot: 9 }],
    [{ slot: 9, count: 1 }], [{ ...bread, slot: 9 }, empty], [bread], [{ ...bread, likeSlot: '9' }, empty],
    [{ ...bread, item: 'a b' }, empty], [{ ...bread, count: 100 }, empty], [{ ...bread, count: 1.5 }, empty],
    [{ ...bread, drop: true }, empty]]) {
    assert.throws(() => parse(JSON.stringify(invalid)), /目标|槽位|样本槽/);
    assert.throws(() => validatePlayerParameters({ intent: 'arrange', layout: invalid }, 'manage_inventory'));
  }
});

test('排列结果区分未达标、预检需核对和状态未知，保留已完成的槽位数', () => {
  const data = { requestedSlots: 3, matchedSlots: 3, changedSlots: [0, 27], remainingSlots: [], sentToServer: true,
    reason: null, message: null };
  const done = playerResultText({ kind: 'result', data: { operation: { state: 'completed', outcome: 'achieved', data } } });
  for (const fact of ['目标槽位数　3', '已达标槽位数　3', '未达标槽位　无', '已变化槽位　0、27', '已发送排列请求　是']) {
    assert.ok(done.includes(fact), fact);
  }
  const partial = operationText({ state: 'interrupted', outcome: 'partial',
    data: { ...data, matchedSlots: 1, remainingSlots: [27, 28] } });
  assert.match(partial, /已达标槽位数　1/);
  assert.match(partial, /未达标槽位　27、28/);
  const message = '请核对每种物品的数量。';
  const conflict = operationText({ state: 'failed', outcome: 'unmet', error: { message },
    data: { ...data, matchedSlots: null, remainingSlots: [0], changedSlots: [], sentToServer: false, reason: 'quantityMismatch', message } });
  for (const fact of ['需核对的槽位　0', '已变化槽位　无', '已发送排列请求　否']) assert.ok(conflict.includes(fact), fact);
  assert.equal(conflict.split(message).length, 2);
  assert.doesNotMatch(conflict, /quantityMismatch|未达标槽位/);
  const unknown = operationText({ state: 'timedOut', outcome: 'unknown',
    data: { ...data, matchedSlots: null, remainingSlots: null, changedSlots: null, sentToServer: null, reason: 'unconfirmed' } });
  for (const fact of ['已达标槽位数', '需核对的槽位', '已变化槽位', '已发送排列请求']) assert.ok(unknown.includes(fact + '　尚未确认'), fact);
  assert.doesNotMatch(unknown, /unconfirmed|undefined|　0|　无|　否/);
  assert.doesNotMatch(managementResultText({ accepted: true, data }), /槽位/);
});

test('枚举、布尔和快捷栏的选项保留各自标签与值', () => {
  assert.deepEqual(argumentOptions('forward', { type: 'boolean' }, false)?.map(option => option.label), ['使用默认值', '是', '否']);
  assert.deepEqual(argumentOptions('equipmentSlot', { enum: ['head', 'off'] }, true)?.map(option => option.label), ['头盔', '副手']);
  assert.deepEqual(argumentOptions('face', { enum: ['up'] }, false)?.map(option => option.label), ['自动选择可见面', '顶面']);
  assert.deepEqual(argumentOptions('amountMode', { const: 'all' }, false)?.at(-1), { value: 'all', label: '当前全部' });
  assert.deepEqual(argumentOptions('hotbarIndex', { minimum: 0, maximum: 8 }, true)?.[0], { value: '0', label: '快捷栏 1' });
});

test('进食结果分别展示已确认份数、库存净减和饥饿值，未知消耗不显示为零', () => {
  const data = { item: 'minecraft:bread', hand: 'off', consumedCount: 1, confirmedCount: 1, foodBefore: 18, foodAfter: 20,
    inventoryConfirmed: true, foodConfirmed: true, sentToServer: true, message: null, reason: null };
  const text = playerResultText({ kind: 'result', outcome: 'achieved', data: { operation: { state: 'completed', outcome: 'achieved', data } } });
  for (const fact of ['食物 ID　minecraft:bread', '手持位置　副手', '已发送进食请求　是', '已确认进食份数　1', '消耗份数　1',
    '进食前饥饿值　18', '进食后饥饿值　20', '最后一份库存扣减　已确认', '最后一份饥饿值变化　已确认']) assert.ok(text.includes(fact), fact);
  const last = { ...data, hand: 'main', foodBefore: 10, reason: 'unconfirmed', message: '请核对背包和饥饿值。' };
  const inventoryOnly = operationText({ state: 'interrupted', outcome: 'unknown',
    data: { ...last, consumedCount: 2, foodConfirmed: false, foodAfter: null } });
  for (const fact of ['已中断', '手持位置　主手', '已确认进食份数　1', '消耗份数　2', '进食后饥饿值　未知',
    '最后一份饥饿值变化　尚未确认', last.message]) assert.ok(inventoryOnly.includes(fact), fact);
  const healthOnly = operationText({ state: 'timedOut', outcome: 'unknown',
    data: { ...last, consumedCount: null, inventoryConfirmed: false } });
  assert.match(healthOnly, /消耗份数　尚未确认/);
  assert.match(healthOnly, /已发送进食请求　是/);
  assert.match(healthOnly, /最后一份库存扣减　尚未确认/);
  assert.doesNotMatch(healthOnly, /消耗份数　0|unconfirmed|undefined/);
  const full = operationText({ state: 'completed', outcome: 'unmet', data: { ...data, hand: null, sentToServer: false, foodBefore: 20,
    inventoryConfirmed: false, foodConfirmed: false, consumedCount: 0, confirmedCount: 0, message: '当前饥饿值已满。' } });
  assert.match(full, /已发送进食请求　否/);
  assert.match(full, /消耗份数　0/);
  assert.doesNotMatch(full, /最后一份|手持位置|尚未确认/);
  const mixed=operationText({state:'completed',outcome:'achieved',data:{...data,item:'minecraft:apple',consumedCount:2,confirmedCount:2}});
  for(const label of ['最后一份食物 ID　minecraft:apple','最后一份手持位置　副手','累计已确认进食份数　2','累计消耗份数　2']){
    assert.ok(mixed.includes(label),mixed);
  }
});

test('进食写出未确认时保留单侧事实，操作错误与进食提示相同只显示一次', () => {
  const message = '请查询原操作、背包和生存状态。';
  const data = { item: 'minecraft:bread', hand: 'main', sentToServer: false, confirmedCount: 0, foodBefore: 12,
    foodAfter: null, consumedCount: null, inventoryConfirmed: false, foodConfirmed: false, reason: 'unconfirmed', message };
  for (const facts of [data, { ...data, inventoryConfirmed: true, consumedCount: 1 }, { ...data, foodConfirmed: true, foodAfter: 17 }]) {
    const text = operationText({ state: 'failed', outcome: 'unknown', error: { message }, data: facts });
    assert.match(text, /已发送进食请求　尚未确认/);
    assert.doesNotMatch(text, /已发送进食请求　否/);
    assert.equal(text.split(message).length, 2);
    assert.ok(text.includes('最后一份库存扣减　' + (facts.inventoryConfirmed ? '已确认' : '尚未确认')));
    assert.ok(text.includes('最后一份饥饿值变化　' + (facts.foodConfirmed ? '已确认' : '尚未确认')));
  }
  const distinct = operationText({ state: 'failed', outcome: 'unknown', error: { message: '连接已断开。' }, data });
  assert.match(distinct, /连接已断开。/);
  assert.ok(distinct.includes(message));
});

test('工作台表单保留精确的配方引用、整数组合和零超产，结果分开显示产出与入包', () => {
  const spec = /** @type {any} */ (getPlayerToolSpecs().find(tool => tool.name === 'operate_workstation'));
  const branch = spec.inputSchema.oneOf.find((/** @type {any} */ row) => row.properties.intent.const === 'craft');
  const {properties,dependentRequired} = branch;
  const inputs = /** @type {[string,string][]} */ ([['item','minecraft:oak_planks'],['recipeId','minecraft:oak_planks'],['recipeRef','Case-Sensitive_ref'],
    ['materials','{"0":{"likeSlot":9,"item":"oak_log"}}'],['windowRef','window-1'],['x','0'],['y','-60'],['z','7'],['fixedPosition','true'],['craftBatches','2'],['minOutputCount','8'],['maxExtraOutput','0'],['timeoutMs','']]);
  assert.deepEqual(Object.keys(properties).filter(k=>k!=='intent'&&k!=='roleRef').sort(),inputs.map(([k])=>k).sort());
  assert.throws(()=>formArguments(properties,[['x','0']],dependentRequired),/目标 X.*目标 Y.*目标 Z/);
  assert.throws(()=>formArguments(properties,[['maxExtraOutput','0']],dependentRequired),/允许额外产出件数.*最少产出件数/);
  assert.deepEqual(formArguments(properties,inputs,dependentRequired),{item:'minecraft:oak_planks',recipeId:'minecraft:oak_planks',recipeRef:'Case-Sensitive_ref',
    materials:{0:{likeSlot:9,item:'oak_log'}},windowRef:'window-1',x:0,y:-60,z:7,fixedPosition:true,craftBatches:2,minOutputCount:8,maxExtraOutput:0});
  assert.deepEqual(formArguments(properties,[['materials','']]),{});
  for(const invalid of ['null','{}','[]','{"0":{}}','{"9":{"item":"dirt"}}','{"0":{"likeSlot":45}}','{"0":{"likeSlot":8}}','{"0":{"id":9}}'])
    assert.throws(()=>formArguments(properties,[['materials',invalid]]));
  for (const [name] of inputs) assert.notEqual(argumentLabel(name,true),'操作条件',name);
  assert.equal(argumentLabel('item',true),'目标产物 ID'); assert.equal(argumentLabel('item',false),'物品名称');
  const data = {item:'minecraft:oak_planks',recipeId:'minecraft:oak_planks',recipeRef:'Case-Sensitive_ref',
    requestedBatches:2,completedBatches:1,craftedCount:4,storedCount:3,consumed:[{item:'minecraft:oak_log',count:1}],
    remainders:[{item:'minecraft:bucket',count:1}],workstation:{x:0,y:-60,z:7},windowRef:'window-1',windowClosed:false,reason:'noOutputSpace'};
  const text = operationText({state:'completed',outcome:'partial',data});
  for (const fact of ['配方 ID　minecraft:oak_planks','配方引用　Case-Sensitive_ref','请求批次　2','已完成批次　1','已制作件数　4','已存入背包　3',
    '已确认消耗　minecraft:oak_log × 1','已确认余料　minecraft:bucket × 1','工作站坐标　(0, -60, 7)','当前窗口引用　window-1','窗口已关闭　否','背包空间不足'])
    assert.ok(text.includes(fact),fact);
  const unknown = operationText({state:'failed',outcome:'unknown',data:{...data,consumed:[],remainders:[],workstation:null,windowClosed:null,windowRef:null,reason:'staleRecipeRef'}});
  assert.match(unknown,/已确认消耗　无/);assert.match(unknown,/窗口已关闭　未知/);assert.match(unknown,/配方引用已失效/);
  assert.doesNotMatch(unknown,/当前窗口引用|窗口仍打开|staleRecipeRef|undefined/);
  const closed = operationText({state:'completed',outcome:'achieved',data:{...data,windowRef:null,windowClosed:true,reason:null}});
  assert.match(closed,/窗口已关闭　是/);assert.doesNotMatch(closed,/当前窗口引用/);
});

test('配置自动合成器只提交选中的启停位，已确认和待核实分开显示',()=>{
  const properties={intent:{const:'configure'},slots:{type:'object'},workstation:{type:'string'}};
  assert.equal(intentLabel('configure','operate_workstation'),'配置自动合成器');
  const read=(/** @type {string} */ input)=>formArguments(properties,[['slots',input]]);
  for(const invalid of ['', 'null','[]','{}','{"0":1}','{"9":false}','{"1":true,"00":false}','{"0":"false"}'])
    assert.throws(()=>read(invalid),/合成器槽位/);
  assert.deepEqual(read('{"0":true,"8":false}'),{slots:{0:true,8:false}});
  const text=operationText({state:'interrupted',outcome:'partial',data:{requestedSlots:2,changedSlots:[0],
    matchedSlots:1,remainingSlots:[8],sentToServer:true,reason:'cancelled',message:'自动合成器配置已中断。',access:'closed'}});
  for(const label of ['自动合成器','已变化槽位　0','未达标槽位　8','已发送槽位调整　是'])assert.ok(text.includes(label),text);
  assert.doesNotMatch(text,/箱子|排列请求/);
});

test('切石机加工只允许原料下标 0，保留精确配方、数量、样本与坐标约束',()=>{
  const tool='operate_workstation',intent='process';
  const spec=/** @type {any} */(getPlayerToolSpecs().find(row=>row.name===tool));
  const branch=(/** @type {string} */ value)=>spec.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const===value);
  const {properties,dependentRequired}=branch(intent);
  assert.equal(intentLabel(intent,tool),'加工（切石机）');
  assert.deepEqual(argumentOptions('workstation',properties.workstation,false)?.map(option=>option.value),['','stonecutter']);
  const inputs=/** @type {[string,string][]} */([['item','stone_slab'],['workstation','stonecutter'],['recipeId','example:cut'],
    ['recipeRef','Cut-Case_A'],['windowRef','Window-B'],['x','0'],['y','-60'],['z','7'],['fixedPosition','true'],
    ['craftBatches','2'],['minOutputCount','4'],['maxExtraOutput','0'],['materials','{"0":{"item":"stone","likeSlot":44}}'],['timeoutMs','5000']]);
  assert.deepEqual(Object.keys(properties).sort(),['intent','roleRef',...inputs.map(([name])=>name)].sort());
  const args={intent,...formArguments(properties,inputs,dependentRequired)};
  assert.deepEqual(args,{intent,item:'stone_slab',workstation:'stonecutter',recipeId:'example:cut',recipeRef:'Cut-Case_A',
    windowRef:'Window-B',x:0,y:-60,z:7,fixedPosition:true,craftBatches:2,minOutputCount:4,maxExtraOutput:0,
    materials:{0:{item:'stone',likeSlot:44}},timeoutMs:5000});
  validatePlayerParameters(args,tool);
  const simple=formArguments(properties,[['item','stone_slab'],['workstation',''],['materials','']],dependentRequired);
  assert.deepEqual(simple,{item:'stone_slab'});validatePlayerParameters({intent,...simple},tool);
  assert.throws(()=>formArguments(properties,[['z','0']],dependentRequired),/目标 Z.*目标 X.*目标 Y/);
  assert.throws(()=>formArguments(properties,[['maxExtraOutput','0']],dependentRequired),/允许额外产出件数.*最少产出件数/);
  assert.throws(()=>formArguments(properties,[['workstation','smoker']]),/切石机/);
  for(const invalid of ['{"1":{"item":"stone"}}','{"0":{"item":"stone"},"8":{"item":"stone"}}','{"00":{"likeSlot":9}}'])
    assert.throws(()=>formArguments(properties,[['materials',invalid]]),/下标只能为 0/);
  for(const invalid of ['{"0":{"likeSlot":8}}','{"0":{"likeSlot":45}}','{"0":{"button":1}}','{"0":{}}'])
    assert.throws(()=>formArguments(properties,[['materials',invalid]]),/下标 0.*9 至 44/);
  assert.deepEqual(formArguments(properties,[['materials','{"0":{"likeSlot":9}}']]),{materials:{0:{likeSlot:9}}});
  assert.deepEqual(formArguments(branch('craft').properties,[['materials','{"8":{"item":"stone"}}']]),{materials:{8:{item:'stone'}}});
});

test('切石加工分开显示批次、产量、入包与消耗，未确认的选项提示先查询',()=>{
  const data={item:'minecraft:stone_slab',recipeId:'example:cut',recipeRef:'Cut-Case_A',requestedBatches:3,completedBatches:2,
    craftedCount:4,storedCount:2,consumed:[{item:'minecraft:stone',count:2}],remainders:[],workstation:{x:2,y:64,z:0},
    windowRef:'Window-B',windowClosed:false,reason:'outputNotStored'};
  const partial=operationText({state:'completed',outcome:'partial',data});
  for(const fact of ['部分完成','请求批次　3','已完成批次　2','已制作件数　4','已存入背包　2','已确认消耗　minecraft:stone × 2',
    '工作站坐标　(2, 64, 0)','配方引用　Cut-Case_A','当前窗口引用　Window-B','产物入包数量尚未确认'])
    assert.ok(partial.includes(fact),fact);
  assert.doesNotMatch(partial,/工作台|已合成|outputNotStored/);
  for(const [reason,feedback] of Object.entries({cutInputOccupied:'取回原料',cutChoiceMismatch:'核对原料和当前配方',
    cutChoiceUnconfirmed:'先查询原操作和当前窗口',recipeOutputMismatch:'产物预览与所选配方不符',
    overproduction:'允许额外产出件数',staleRecipeRef:'同一角色重新查询配方',workstationMismatch:'指定工作站不匹配'})){
    const text=operationText({state:'failed',outcome:'unknown',data:{...data,reason,completedBatches:0,craftedCount:0,
      storedCount:0,consumed:[],windowRef:null,windowClosed:null}});
    assert.ok(text.includes(feedback),text);assert.ok(!text.includes(reason),text);
    assert.doesNotMatch(text,/工作台|当前窗口引用|undefined/);assert.match(text,/窗口已关闭　未知/);
  }
});

test('炉类表单保留指定数量，结果分别呈现装料、烧炼和取回', () => {
  const spec=/** @type {any} */(getPlayerToolSpecs().find(tool=>tool.name==='operate_workstation'));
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
  assert.match(text, /槽位 9 · 背包第 1 行第 1 格/);
  assert.match(text, /槽位 36 · 快捷栏 1 · 名称　建筑石料\n物品类型　石头\n物品 ID　minecraft:stone\n/);
});

test('背包采用中文名称投影，自定义名优先并保留物品类型', () => {
  const item = { id: 'minecraft:diamond_sword', displayName: '钻石剑', count: 1, customNameStatus: 'absent' };
  const render = (/** @type {object} */ value) => playerResultText({ kind: 'result', outcome: 'achieved', data: { item: value } });
  assert.match(render(item), /名称　钻石剑/);
  assert.match(render(item), /名称　钻石剑\n物品 ID　minecraft:diamond_sword\n/);
  assert.ok(!render(item).includes('diamond sword'));
  const renamed = render({ ...item, customNameStatus: 'observed', customName: { content: { type: 'text', text: '战备佩剑' }, siblings: [] } });
  assert.match(renamed, /名称　战备佩剑\n物品类型　钻石剑/);
  assert.equal((renamed.match(/战备佩剑/g) ?? []).length, 1);
  assert.equal((renamed.match(/物品 ID　minecraft:diamond_sword/g) ?? []).length, 1);
  const translated = playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'resolved', slot: 9,
    item: { id: 'minecraft:stone', displayName: null, count: 1, customNameStatus: 'absent' } } });
  assert.match(translated, /名称　石头\n物品 ID　minecraft:stone\n/);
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
  assert.match(text, /窗口槽位 36 · 名称　苹果\n物品 ID　minecraft:apple\n/);
  const renamed = { ...item, customNameStatus: 'observed', customName: { content: { type: 'text', text: '果园特产' }, siblings: [] } };
  const storage = playerResultText({ kind: 'result', data: { status: 'observed', window: {
    ...window, offset: 0, slots: [{ slot: 0, status: 'resolved', item: renamed }]
  } } });
  assert.match(storage, /窗口槽位 0 · 名称　果园特产\n物品类型　苹果\n物品 ID　minecraft:apple\n/);
  const player = playerResultText({ kind: 'result', outcome: 'achieved', data: { status: 'observed', window: { ...window, type: 'minecraft:inventory', title: null, titleStatus: 'absent', slotCount: 46, hasMore: false } } });
  assert.match(player, /快捷栏 1/);
  assert.match(player, /槽位 36 · 快捷栏 1/);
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
