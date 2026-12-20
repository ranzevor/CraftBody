import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { playerOutputSchema,playerIntentOutputSchema,playerErrorCodes } from '../src/contracts/player-results.js';
import { eatingReasons } from '../src/contracts/eating-reasons.js';
import { arrangementReasons } from '../src/contracts/arrangement.js';
import { redstoneReasons } from '../src/contracts/redstone.js';
import { blockStatePattern } from '../src/contracts/block-work.js';
import { compilePublishedPlayerSchema } from './helpers/publishedPlayerSchema.js';

/** @param {string} tool @param {string} intent */
function contract(tool,intent){
  const wire=JSON.parse(JSON.stringify(playerOutputSchema(tool)));
  const published=compilePublishedPlayerSchema(wire);
  const specific=compilePublishedPlayerSchema(playerIntentOutputSchema(tool,intent));
  /** @param {object} data @param {boolean} [valid] */
  return function verify(data,valid=true){
    const value={kind:'result',outcome:tool==='control_operations'?'not_applicable':'achieved',data};
    assert.equal(specific(value),valid,tool+'.'+intent+' '+JSON.stringify(data));
    assert.equal(published(value),valid,tool+' '+JSON.stringify(data));
  };
}

test('各目录的短引用只解析本工具的锚点，逐处接受边界值并拒绝非法值',()=>{
  const ajv=new Ajv2020({strict:true});
  for(const tool of ['observe_world','query_rules','inspect_operations','control_operations']){
    const schema=JSON.parse(JSON.stringify(playerOutputSchema(tool)));
    const {$schema,$defs={},...root}=schema;
    const bundled=tool==='inspect_operations'||tool==='control_operations';
    if(bundled)assert.equal(schema.$id,'craftbody:/v1/'+tool+'/');
    /** @type {Set<string>} */const resources=new Set();
    /** @type {string[]} */const references=[];
    /** @param {Record<string,any>} rule */
    const targetName=rule=>bundled?rule.$id:'#'+rule.$dynamicAnchor;
    /** @type {Record<string,any>[]} */const links=[];
    /** @type {Record<string,any>[]} */const anchors=[];
    /** @param {any} rule */
    function collect(rule){
      if(!rule||typeof rule!=='object')return;
      if(bundled){
        assert.equal(rule.$dynamicRef,undefined);
        if(rule.$id&&rule!==schema){
          assert.match(rule.$id,/^[A-Za-z0-9]+$/);
          assert.ok(!resources.has(rule.$id));
          resources.add(rule.$id);
          if(!Object.hasOwn($defs,rule.$id))anchors.push(rule);
        }
        if(rule.$ref!==undefined){
          assert.match(rule.$ref,/^[A-Za-z0-9]+$/);
          references.push(rule.$ref);
          if(!Object.hasOwn($defs,rule.$ref))links.push(rule);
        }
      }else{
        if(rule.$ref!==undefined)assert.ok(rule.$ref.startsWith('#'),tool+' '+rule.$ref);
        if(rule.$ref?.startsWith('#')&&!rule.$ref.startsWith('#/'))links.push(rule);
        if(rule.$dynamicAnchor)anchors.push(rule);
      }
      for(const value of Object.values(rule))collect(value);
    }
    collect(schema);
    assert.ok(links.length>0,tool);
    assert.equal(new Set(anchors.map(targetName)).size,anchors.length);
    // 从原文档取出引用做边界校验时须保留它的作用域和所有兄弟约束。
    if(bundled)for(const ref of references)assert.ok(resources.has(ref),tool+' '+ref);
    const prefixItems=bundled?links.map(({$id,...rule})=>({...rule,$ref:new URL(rule.$ref,schema.$id).href})):links;
    const check=ajv.compile({$schema,$defs:bundled?{root:schema}:{...$defs,root},type:'array',prefixItems,
      minItems:links.length,maxItems:links.length});
    const examples=links.map(link=>{
      const targets=anchors.filter(def=>targetName(def)===link.$ref);
      assert.equal(targets.length,1,tool+' '+link.$ref);
      const target=targets[0],type=Array.isArray(target.type)?target.type[0]:target.type;
      if(tool==='observe_world'){
        const position={x:8,y:17,z:10};
        const entity={entityRef:'a',category:'mob',species:'minecraft:cow',item:null,name:null,position};
        const visible={position,dimension:'minecraft:overworld',face:'north',reason:null,block:'minecraft:stone',
          coverage:{strategy:'direct_line_of_sight',complete:true}};
        if(target.properties?.entityRef)return {value:entity,invalid:[null,{},1,{...entity,entityRef:''},{...entity,name:''}]};
        if(type==='array'&&target.maxItems===16)return {value:[entity],invalid:[[1],{},Array(17).fill(entity)]};
        if(target.properties?.block&&target.minProperties===3){
          const value={position,block:'minecraft:stone',face:'up'};
          return {value,invalid:[{},null,{...value,face:'x'},{...value,block:null}]};
        }
        if(target.properties?.coverage||target.patternProperties?.['^block$']){
          return {value:visible,invalid:[1,null,{...visible,face:'wrong'},{...visible,block:null},{...visible,dimension:null}]};
        }
        if(target.enum?.includes('down'))return {value:'north',invalid:[1,'southwest',false]};
        if(target.enum?.includes('not_visible'))return {value:'not_loaded',invalid:[true,'visible','out_of_reach']};
        if(type==='integer'&&target.maximum===2047)return {value:-2048,invalid:[-2049,2048,null,'1',0.25]};
        if(Array.isArray(target.type)&&type==='integer'&&target.maximum===15)
          return {value:0,invalid:[-1,16,'1',0.25]};
        if(type==='integer'&&target.maximum===33554431)
          return {value:-33554432,invalid:[-33554433,33554432,'1',0.25,null]};
        if(Array.isArray(target.type)&&type==='string'&&target.maxLength===64)
          return {value:'c'.repeat(64),invalid:['','c'.repeat(65),{},1]};
        if(Array.isArray(target.type)&&type==='boolean')return {value:null,invalid:[0,'true',{}]};
        if(type==='integer'&&target.maximum===32)return {value:32,invalid:[-1,0.5,33,'1']};
        if(type==='string'&&target.maxLength===64)return {value:'minecraft:'+'a'.repeat(54),invalid:[null,'cow',1,'minecraft:'+'a'.repeat(55)]};
        if(target.anyOf?.[1]?.type==='null')return {value:'minecraft:air',invalid:[{},1,'','WATER']};
        if(target.anyOf?.[1]?.const===null)return {value:position,invalid:[{},0,{x:0,y:0,z:null}]};
      }
      const source=target.$ref&&anchors.find(def=>targetName(def)===target.$ref);
      if((target.patternProperties?.['^[xyz]$']&&link.patternProperties?.y)||
        (source?.patternProperties?.['^[xyz]$']&&target.patternProperties?.y)){
        const point={x:-30000000,y:2047,z:29999999};
        return {value:point,invalid:[null,{},1,{...point,x:-30000001},{...point,z:30000000},{...point,y:-2049},
          {...point,y:2048},{...point,x:1.5},{...point,y:1.5},{...point,z:'0'},{...point,w:1},{x:1,y:2,zz:3}]};
      }
      // 数量上限、可空性和严格正数可分在同一条静态引用链的不同层。
      if(bundled&&(target.maximum===2147483647||source?.maximum===2147483647||source?.$ref&&target.not?.const===0)){
        const base=source?.$ref?anchors.find(def=>targetName(def)===source.$ref):source??target;
        assert.equal(base?.maximum,2147483647);assert.equal(base?.minimum,0);
        assert.deepEqual(base?.type,['integer','null']);
        const chain=[link,target,...source?[source]:[]];
        const max=Math.min(...chain.map(row=>row.maximum??2147483647));
        const positive=chain.some(row=>row.not?.const===0||row.not?.enum?.includes(0));
        const required=chain.some(row=>row.type==='number'||row.type==='integer'||row.not?.enum?.includes(null));
        return {value:max,invalid:[-1,0.5,max+1,'1',...required?[null]:[],...positive?[0]:[]]};
      }
      if(target.$ref){
        assert.ok(source);
        if(source.maxLength===210)return {value:'minecraft:'+'a'.repeat(200),
          invalid:[null,1,'','a','minecraft:'+'a'.repeat(201),'A:stone','a:b:c']};
        if(source.properties?.code){
          const value={code:'EFFECT_UNCONFIRMED',retry:'inspect_first',message:'未确认'};
          return {value,invalid:[null,{...value,retry:'safe'},{...value,retry:'never'},{...value,message:''}]};
        }
        if(source.maxLength===200)return {value:'x'.repeat(200),invalid:[null,'','x'.repeat(201),0]};
        if(source.maximum===99)return {value:99,invalid:[0,null,-1,0.5,100,'1']};
        assert.equal(source.maximum,2147483647);
        return {value:2147483647,invalid:[null,-1,0.5,2147483648,'1']};
      }
      if(bundled&&target.not?.const===null)return {value:0,invalid:[null]};
      if(bundled&&target.const==='result')return {value:'result',invalid:['unknown','accepted','',null,1]};
      if(bundled&&target.enum?.includes(0)&&target.enum.length===3){
        assert.deepEqual(target.enum,[0,1,null]);
        return {value:1,invalid:[2,0.5,-1,false,'1',{}]};
      }
      if(tool==='query_rules'){
        if(target.properties?.code){
          const value={code:'INVALID_ARGUMENT',retry:'inspect_first',message:'参数不完整。'};
          return {value,invalid:[{...value,code:'EFFECT_UNCONFIRMED'},{...value,retry:'safe'},{...value,message:''}]};
        }
        if(target.patternProperties?.['^(en_us|zh_cn)$']){
          const value={en_us:'Apple',zh_cn:'苹果'};
          return {value,invalid:[{},1,{zh_cn:'苹果'},{...value,en_us:''},{...value,extra:true}]};
        }
        if(target.enum?.includes('common'))return {value:'epic',invalid:['minecraft:furnace',null,1,'']};
        if(target.properties?.items){
          const value={items:['minecraft:wheat'],total:1};
          return {value,invalid:[{...value,items:['wheat']},{...value,total:-1},{...value,role:'fuel'},
            {...value,items:['minecraft:wheat','minecraft:wheat']}]};
        }
        if(target.properties?.count&&!target.properties.hasComponentChanges){
          const value={item:'minecraft:emerald',count:99};
          return {value,invalid:[{...value,count:0},{...value,count:100},{...value,item:'emerald'},{...value,extra:1}]};
        }
        if(target.minimum===-2147483648)return {value:-2147483648,invalid:[-2147483649,2147483648,0.1,'1',null]};
        if(target.maxLength===64)return {value:'a'.repeat(64),invalid:[null,1,'','a'.repeat(65)]};
        if(target.pattern&&target.maxLength===200)return {value:'minecraft:'+'a'.repeat(190),
          invalid:[null,'x','a:b:c','minecraft:'+'a'.repeat(191)]};
      }
      if(target.enum?.includes('main')){
        assert.deepEqual(target.enum,['main','off',null]);
        return {value:'off',invalid:['head','minecraft:furnace','',1,false]};
      }
      if(target.enum)return {value:'minecraft:furnace',invalid:[false,1,'minecraft:chest']};
      if(type==='number'&&target.minimum===0&&!target.$ref&&target.maximum===undefined){
        assert.deepEqual(target.type,['number','null']);
        return {value:0.5,invalid:[-1,-0.01,'0',false,{}]};
      }
      if(type==='integer'){
        const max=target.maximum===20?20:target.maximum===99?99:target.maximum===32766?32766:target.maximum===3564?3564:2147483647;
        return {value:max,invalid:[-1,0.5,max+1,'1',...target.maximum===3564?[null]:[]]};
      }
      if(type==='string'){
        if(target.maxLength===210)return {value:'minecraft:'+'a'.repeat(200),invalid:['','a','minecraft:'+'a'.repeat(201),null,1]};
        const max=target.maxLength===400?400:200;
        return target.maxLength?{value:'x'.repeat(max),invalid:['','x'.repeat(max+1),0]}:{value:'',invalid:[false,1]};
      }
      if(type==='boolean')return {value:false,invalid:[0,'false']};
      if(type==='array')return {value:[1],invalid:[[],{}]};
      if(tool==='query_rules'&&target.properties?.hasComponentChanges){
        const value={item:'minecraft:stone',count:1,hasComponentChanges:false};
        return {value,invalid:[{...value,item:'stone'},{...value,count:0},{...value,count:2147483648},
          {...value,hasComponentChanges:1},{...value,extra:true},{item:'minecraft:stone',count:1},false]};
      }
      if(target.properties?.code){
        const value={code:'EFFECT_UNCONFIRMED',retry:'inspect_first',message:'未确认'};
        return {value,invalid:[{...value,retry:'safe'},{...value,message:''},null]};
      }
      if(target.anyOf?.[0]?.$ref){
        const linked=anchors.find(def=>targetName(def)===target.anyOf[0].$ref);
        assert.ok(linked?.patternProperties?.['^position$']);
        return {value:{arrived:true,position:null,sentToServer:false,message:null},invalid:[{},false,1]};
      }
      const operation=target.anyOf?.[0]?.properties?.state??target.properties?.state;
      if(operation&&link.maxProperties===2)
        return {value:{ref:'task',state:'running'},invalid:[null,{ref:'task',state:'interrupting'},{ref:'task',state:'running',message:'a'}]};
      if(operation)return {value:{ref:'task',state:'queued'},invalid:[{},1,{ref:'task',state:'completed'},{ref:'task',state:'queued',data:{}}]};
      if(target.patternProperties?.['^y$'])return {value:{x:-30000000,y:2047,z:0},invalid:[{},null,{x:0,y:2048,z:0}]};
      if(target.patternProperties?.['^position$'])return {value:{arrived:true,position:null,sentToServer:false,message:null},invalid:[{},null,1]};
      if(target.anyOf?.[0]?.patternProperties||type==='object'&&target.patternProperties)
        return {value:{x:0,y:0.5,z:1},invalid:[{},0,{x:0,y:0,z:null}]};
      assert.equal(type,'object');
      return {value:{complete:true},invalid:[{complete:false},'value']};
    });
    const values=examples.map(sample=>sample.value);
    assert.ok(check(values),tool+' '+JSON.stringify(check.errors));
    for(const [index,entry] of examples.entries())for(const bad of entry.invalid){
      const input=values.map((value,i)=>i===index?bad:value);
      assert.equal(check(input),false,tool+' '+index+' '+links[index].$ref);
    }
  }
});

test('操作工具内的短名不能跨目录解析，重复读取只重用原有契约',()=>{
  const control=JSON.parse(JSON.stringify(playerOutputSchema('control_operations')));
  const status=JSON.parse(JSON.stringify(playerOutputSchema('inspect_operations')));
  const client=new Ajv2020({strict:true});
  const first=client.compile(control),second=client.compile(status);
  const reply={kind:'rejected',error:{code:'ACTION_FAILED',message:'请核对操作。',retry:'safe'}};
  for(const schema of [control,status,control,status]){
    const copy=JSON.parse(JSON.stringify(schema)),check=compilePublishedPlayerSchema(copy);
    assert.ok(check(reply));assert.equal(check({...reply,extra:true}),false);
    assert.equal(client.getSchema(copy.$id),schema===control?first:second);
  }
  assert.throws(()=>compilePublishedPlayerSchema({...control,oneOf:[]}),/同名工具契约/);
  for(const [schema,other] of [[control,status],[status,control]]){
    const own=JSON.parse(JSON.stringify(schema));
    // 删除当前文档实际使用的错误资源标识，另一工具内的同名标识不能补上此引用。
    const error=own.oneOf[0].properties.error;
    assert.ok(error.$id);assert.equal(other.oneOf[0].properties.error.$id,error.$id);
    assert.ok(JSON.stringify(own).includes('"$ref":"'+error.$id+'"'));
    const missingRef=new URL(error.$id,own.$id).href;
    delete error.$id;
    const isolated=new Ajv2020({strict:true});
    isolated.compile(other);
    assert.throws(()=>isolated.compile(own),{message:/resolve reference/,missingRef});
    if(schema.$defs&&Object.keys(schema.$defs).length){
      const separate=new Ajv2020({strict:true});
      separate.compile(other);
      assert.throws(()=>separate.compile({...schema,$defs:{}}),/resolve reference/);
    }
  }
});

test('控制回执按同步停止、异步受理和不适用分支封闭字段，错误码完整匹配',()=>{
  const check=compilePublishedPlayerSchema(playerOutputSchema('control_operations'));
  const target={targetOperation:null,changed:false},clear={requestedCount:1};
  const stop={stopped:true,stoppedDirectInput:true,cancelledQueuedCount:0,interruptedOperation:null,message:null};
  for(const data of [{},{changed:true},{targetOperation:null},{...target,...clear},{...clear,changed:true},
    {...clear,targetOperation:null},{...target,requestedCount:-1},{...clear,extra:1}]){
    assert.equal(check({kind:'accepted',data}),false);
    assert.equal(check({kind:'result',outcome:'not_applicable',data}),false);
  }
  const pending={ref:'pending',state:'running'},failure={code:'ACTION_FAILED',message:'请核对。',retry:'inspect_first'};
  for(const reply of [{kind:'rejected',error:failure},{kind:'result',outcome:'unknown',error:failure},
    {kind:'result',outcome:'unknown',error:failure,operation:pending}]){
    assert.ok(check(reply));
    for(const key of ['kind','error'])assert.equal(check(Object.fromEntries(Object.entries(reply).filter(([name])=>name!==key))),false);
    assert.equal(check({...reply,data:target}),false);
    assert.equal(check({...reply,extra:true}),false);
  }
  assert.equal(check({kind:'rejected',operation:pending,error:failure}),false);
  assert.equal(check({kind:'result',error:failure,operation:pending}),false);
  for(const data of [target,clear,stop]){
    assert.equal(check({kind:'accepted',data}),data!==stop);
    assert.equal(check({kind:'result',outcome:'achieved',data}),data===stop);
    assert.ok(check({kind:'result',outcome:'not_applicable',data}));
    assert.equal(check({kind:'accepted',outcome:'not_applicable',data}),false);
    assert.equal(check({kind:'accepted',operation:pending,data}),false);
    assert.equal(check({kind:'result',outcome:'not_applicable',error:failure,data}),false);
    assert.equal(check({kind:'result',data}),false);
    assert.equal(check({outcome:'not_applicable',data}),false);
    assert.equal(check({kind:'result',outcome:'not_applicable',data:{...data,extra:true}}),false);
  }
  for(const code of playerErrorCodes){
    const error={code,retry:'inspect_first',message:'请先查询操作。'};
    assert.ok(check({kind:'rejected',error}),code);
    for(const suffix of ['\n','\r','\u001e','\u2028','\u2029','_'])assert.equal(check({kind:'rejected',error:{...error,code:code+suffix}}),false);
  }
  for(const code of ['INVALID_FAILED','ACTION_ARGUMENT','OPERATION_RUNNING','SESSION_NOT_RUNNING',true,null]){
    assert.equal(check({kind:'rejected',error:{code,retry:'inspect_first',message:'操作未完成。'}}),false);
  }
});

test('错误原因仅允许原分支的有限集合，不混用不同字段的前缀和后缀',()=>{
  const check=contract('inspect_operations','status');
  const meal={item:null,hand:null,consumedCount:0,confirmedCount:0,inventoryConfirmed:false,
    foodConfirmed:false,foodBefore:null,foodAfter:null,sentToServer:false,message:null};
  const arrange={requestedSlots:2,matchedSlots:null,changedSlots:null,remainingSlots:null,sentToServer:false,message:null};
  const circuit={position:{x:0,y:1,z:2},block:null,operation:'toggle',hand:null,face:null,before:null,after:null,
    sentToServer:false,confirmedInteractions:0,completedPulses:0,restored:null,handStatus:'unchanged'};
  for(const [data,reasons] of /** @type {const} */([[meal,eatingReasons],[arrange,arrangementReasons],[circuit,redstoneReasons]])){
    const allowed=new Set(reasons);
    for(const reason of new Set([...eatingReasons,...arrangementReasons,...redstoneReasons,'inventoryFull','handFailed','itemChanged','foodUnavailable\n','expired\u001e'])){
      check({operation:{ref:'example',state:'failed',outcome:'unmet',data:{...data,reason}},acknowledged:false},allowed.has(reason));
    }
  }
});

test('跨观察分支共用方块格式，已知、未知及命中条件仍按对应分支校验',()=>{
  const value=playerOutputSchema('observe_world');
  assert.equal(JSON.stringify(value).split(JSON.stringify(blockStatePattern)).length-1,1);
  const block=contract('observe_world','block'),interaction=contract('observe_world','interaction');
  const position={x:-33554432,y:2047,z:33554431},coverage={strategy:'direct_line_of_sight',complete:true};
  const common={position,coverage,dimension:'minecraft:overworld',reason:null,face:'up'};
  const seen={...common,block:'minecraft:stone_slab[type=bottom,waterlogged=false]'};
  const target={...common,withinReach:true,needsTurn:false};
  block(seen);interaction(target);
  block({...seen,coverage:{...coverage,complete:false},reason:'not_visible',face:null,block:null});
  for(const invalid of [{...position,x:-33554433},{...position,y:2048},{...position,z:0.5},{...position,'x\n':1}]){
    block({...seen,position:invalid},false);
    interaction({...target,position:invalid},false);
  }
  for(const text of ['minecraft:stone_slab[type=top,type=bottom]','stone\n','a'.repeat(201)])block({...seen,block:text},false);
  block({...seen,block:'stone[a=b,aa=b,b_a=c,ba=b]'});
  for(const text of ['stone[a=1,x=2,a=3]','stone[ab=1,b=2,ab=3]','stone[x=0,foo_1=a,y=c,foo_1=b]'])block({...seen,block:text},false);
  block({...seen,reason:'not_visible'},false);
  block({...seen,withinReach:true},false);
  interaction({...target,block:seen.block},false);
  interaction({...target,withinReach:false},false);
  interaction({...target,reason:'out_of_reach',withinReach:false,needsTurn:null,face:null});
});

test('工作站被遮挡时只给出原因，不允许任何外观字段泄露',()=>{
  const check=contract('observe_world','workstation');
  const observation={position:{x:3,y:64,z:1},dimension:'minecraft:overworld',reason:'not_visible',
    coverage:{strategy:'direct_line_of_sight',complete:false},face:null,block:null};
  const hidden={observation,workstation:null,lit:null,bottleCount:null,crafting:null,triggered:null};
  check(hidden);
  for(const extra of [{workstation:'furnace'},{lit:false},{bottleCount:0},{triggered:true},{crafting:false}]){
    check({...hidden,...extra},false);
  }
  check({...hidden,observation:{...observation,reason:null,block:'minecraft:furnace[facing=north,lit=true]',
    face:'north',coverage:{...observation.coverage,complete:true}},workstation:'furnace',lit:true});
});

test('丢弃在受理、状态和控制回执中均保持数量界限及独立的库存与统计确认',()=>{
  const drop=compilePublishedPlayerSchema(playerIntentOutputSchema('manage_inventory','drop'));
  const inventory=compilePublishedPlayerSchema(playerOutputSchema('manage_inventory'));
  const inspect=contract('inspect_operations','status'),control=contract('control_operations','interrupt');
  const operation={ref:'drop',state:'completed'};
  const row={item:'minecraft:stone',fromSlot:9,requestedCount:99,confirmedCount:99,droppedCount:99,
    sentToServer:true,inventoryConfirmed:true,statsConfirmed:true,reason:null};
  /** @param {object} data @param {boolean} valid @param {boolean} [unknown] */
  function verify(data,valid,unknown=false){
    const state=unknown?'failed':'completed',outcome=unknown?'unknown':'achieved';
    const error=unknown?{error:{code:'EFFECT_UNCONFIRMED',message:'请核对。',retry:'inspect_first'}}:{};
    const value={kind:'result',operation:{...operation,state},outcome,data,...error};
    assert.equal(drop(value),valid);assert.equal(inventory(value),valid);
    const inner={...operation,state,outcome,data,...error};
    inspect({operation:inner,acknowledged:false},valid);
    control({targetOperation:inner,changed:false},valid);
  }
  verify(row,true);
  verify({...row,fromSlot:44,requestedCount:null,confirmedCount:0,droppedCount:null,statsConfirmed:false,
    inventoryConfirmed:false,sentToServer:null,reason:'unconfirmed'},true,true);
  for(const change of [{fromSlot:8},{fromSlot:45},{requestedCount:0},{requestedCount:100},{confirmedCount:null},
    {confirmedCount:-1},{confirmedCount:100},{droppedCount:0.5},{droppedCount:100},{sentToServer:1},
    {statsConfirmed:null},{inventoryConfirmed:0},{reason:0},{item:null},{message:null}]){
    verify({...row,...change},false);
  }
  for(const key of Object.keys(row)){
    const missing=Object.fromEntries(Object.entries(row).filter(([k])=>k!==key));
    verify(missing,false);
    for(const name of [key+'\n',key+'X','x'+key,'movedCount','equipmentSlot','foodConfirmed'])verify({...missing,[name]:1},false);
  }
});

test('方块和实体扫描共用游标约束，保留各自的原因、范围与命中条件',()=>{
  const world=playerOutputSchema('observe_world');
  let cursorRules=0;
  JSON.stringify(world,(_key,value)=>{
    if(value?.if?.properties?.nextCursor?.type==='string')cursorRules++;
    return value;
  });
  assert.equal(cursorRules,1);
  const blocks=contract('observe_world','blocks'),entities=contract('observe_world','entities');
  const center={x:0,y:64,z:0},coverage={strategy:'direct_line_of_sight',complete:true,truncated:false,reasons:[]};
  const page={center,dimension:'minecraft:overworld',shape:'box',radius:4,verticalRadius:4,status:'found',nextCursor:null,coverage};
  const tile={...page,blocks:[{position:center,block:'minecraft:stone',face:null}]};
  const row={entityRef:'sheep',category:'mob',species:'minecraft:sheep',name:null,item:null,position:center};
  const group={...page,entities:[row]};
  for(const [intent,data] of /** @type {const} */([['blocks',tile],['entities',group]])){
    const check=intent==='blocks'?blocks:entities;
    check(data);
    check({...data,nextCursor:'more'},false);
    const partial={...coverage,complete:false,truncated:true,reasons:['truncated']};
    check({...data,nextCursor:'more',coverage:partial});
    check({...data,coverage:partial},false);
    check({...data,coverage:{...partial,truncated:false,reasons:['not_visible']}},intent==='blocks');
    check({...data,coverage:{...coverage,extra:1}},false);
    check({...data,coverage:{...coverage,reasons:['expired','expired']}},false);
    check({...data,status:'inconclusive'},false);
    const empty={...data,[intent]:[],status:'not_found'};
    check(empty);
    check({...empty,coverage:{...coverage,complete:false}},false);
  }
  blocks({...tile,entities:[]},false);
  entities({...group,blocks:[]},false);
  for(const input of [tile,group]){
    for(const name of Object.keys(input)){
      const absent=Object.fromEntries(Object.entries(input).filter(([key])=>key!==name));
      ('blocks' in input?blocks:entities)(absent,false);
    }
  }
  blocks({...tile,radius:5},false);
  entities({...group,radius:32,verticalRadius:32});
  entities({...group,radius:0},false);
  entities({...group,dimension:null},false);
  entities({...group,center:null},false);
  entities({...group,entities:[{...row,item:'minecraft:stone',position:{...center,y:64.25}}]});
  entities({...group,entities:[{...row,species:'sheep'}]},false);
  entities({...group,blocks:[]},false);
});

test('红石状态仅在适用类型中取非空值，并保留枚举和整数边界',()=>{
  const check=contract('observe_world','redstone');
  const empty={position:{x:1,y:2,z:3},dimension:'minecraft:overworld',face:'up',reason:null,
    coverage:{strategy:'direct_line_of_sight',complete:true},powered:null,open:null,lit:null,locked:null,power:null,delay:null,mode:null};
  const repeater={...empty,block:'minecraft:repeater',kind:'repeater',powered:false,delay:1,locked:true};
  check(repeater);
  check({...repeater,delay:4});
  for(const change of [{powered:null},{open:false},{lit:false},{locked:null},{delay:0},{delay:4.5},{delay:5},{delay:null},{mode:'compare'}]){
    check({...repeater,...change},false);
  }
  const wire={...empty,block:'minecraft:redstone_wire',kind:'wire',power:0};
  check(wire);check({...wire,power:15});
  for(const power of [null,-1,0.5,16])check({...wire,power},false);
  const comparator={...empty,block:'minecraft:comparator',kind:'comparator',powered:true,mode:'compare'};
  check(comparator);check({...comparator,mode:'subtract'});
  check({...comparator,mode:null},false);check({...comparator,mode:'add'},false);
  check({...empty,block:'minecraft:oak_door',kind:'door',powered:true,open:false});
  check({...empty,block:'minecraft:redstone_lamp',kind:'lamp',lit:true});
  check({...empty,block:'minecraft:stone',kind:null,reason:'not_redstone'});
});

test('收集回执按名称、数量和可空值分别约束，其他动作不能借用收集字段',()=>{
  const pickup={unit:'items',item:null,craftedCount:null,consumedCount:null,foodBefore:null,foodAfter:null,
    requestedCount:2,confirmedCount:1,storedCount:3,extraCount:1,remainingCount:0,finalCount:null,levelBefore:null,levelAfter:null,
    xpBefore:null,xpAfter:null,repairedCount:null,sentToServer:true,message:null};
  const exp={...pickup,unit:'points',levelBefore:0,levelAfter:1,xpBefore:6,xpAfter:2,repairedCount:4};
  const ride={entityRef:'boat',mounted:true,sentToServer:true,approach:null,message:null};
  const walk={arrived:true,position:{x:0,y:64,z:0},sentToServer:true,message:null};
  for(const [name,intent] of [['inspect_operations','status'],['control_operations','interrupt']]){
    const check=contract(name,intent);
    /** @param {object} data @param {boolean} valid */
    function verify(data,valid){
      const op={ref:'current',state:'completed',outcome:'achieved',data};
      check(intent==='status'?{operation:op,acknowledged:false}:{targetOperation:op,changed:false},valid);
    }
    const gathered={...pickup,unit:'stock',confirmedCount:2,storedCount:2,finalCount:2,extraCount:0};
    const food={...pickup,item:'minecraft:bread',requestedCount:11,unit:'hunger',foodBefore:6,foodAfter:11,consumedCount:1,
      extraCount:0,finalCount:2,craftedCount:0};
    for(const data of [pickup,exp,food,gathered,{...gathered,unit:'gain'},ride,walk]){
      verify(data,true);
      const fields=Object.entries(data);
      for(const [key] of fields){
        const rest=Object.fromEntries(fields.filter(([k])=>k!==key));
        verify(rest,false);
        for(const extra of ['levelBefore','extraCount','message','x','arrived','item','approach','hand','mounted']){
          if(!Object.hasOwn(data,extra))verify({...rest,[extra]:null},false);
        }
      }
    }
    for(const change of [{sentToServer:null},{unit:'other'},{confirmedCount:null},{requestedCount:0},{requestedCount:0.5},{levelBefore:-1},
      {extraCount:2147483648},{remainingCount:-1},{finalCount:1.5},{craftedCount:-1},{foodBefore:21},{consumedCount:-1},{xpAfter:1.5},{repairedCount:-1},{xpBefore:'0'},{'levelBefore\n':1},{approach:walk}])
      verify({...pickup,...change},false);
    verify({...walk,sentToServer:null},false);
    verify({...ride,sentToServer:null,mounted:null},true);
    verify({...ride,approach:{...walk,sentToServer:null}},false);
  }
});

test('共用槽号、数量和消息的动作仅接纳本分支字段，缺失和额外字段均拒绝',()=>{
  const transfer={fromSlot:0,toSlot:32766,requestedCount:1,movedCount:1,remainingCount:0,message:null};
  const swap={fromSlot:0,toSlot:32766,fromCount:1,toCount:2,swapped:true,message:'已交换。'};
  for(const [tool,intent] of [['inspect_operations','status'],['control_operations','interrupt']]){
    const check=contract(tool,intent);
    /** @param {object} data @param {boolean} valid */
    function verify(data,valid){
      const op={ref:'current',state:'completed',outcome:'achieved',data};
      check(intent==='status'?{operation:op,acknowledged:false}:{targetOperation:op,changed:false},valid);
    }
    for(const data of [transfer,swap]){
      verify(data,true);
      for(const key of Object.keys(data))verify(Object.fromEntries(Object.entries(data).filter(([k])=>k!==key)),false);
      for(const extra of [{toSlot:32767},{fromSlot:-1},{fromSlot:1.5},{message:''},{message:'长'.repeat(401)},
        {reason:null},{'toSlot\n':true},{item:'minecraft:stone'}])verify({...data,...extra},false);
    }
    verify({...transfer,...swap},false);
    const use={position:{x:1,y:64,z:3},block:'minecraft:chest',face:'north',hitPoint:{x:1.5,y:64.5,z:3},
      hand:'main',sentToServer:true,windowRef:'open',reason:null};
    const approach={arrived:true,position:{x:1.5,y:64,z:1.5},sentToServer:true,message:null};
    verify(use,true);
    verify({...use,approach},true);
    verify({...use,approach:{...approach,extra:0}},false);
    verify({...use,approach:{...approach,arrived:1}},false);
    verify({...use,approach:{...approach,position:{x:1,y:2}}},false);
    verify({...swap,approach},false);
    verify({...swap,fromCount:2147483647,message:'长'.repeat(400)},true);
    verify({...swap,fromCount:2147483648},false);
  }
});

test('乘坐与选槽同为五字段正常终态，等长动作不能相互借用字段补齐',()=>{
  const mount={entityRef:'ride',mounted:true,sentToServer:true,approach:null,message:null};
  const selected={requestedHotbarSlot:1,selectedHotbarSlot:1,sentToServer:true,serverCorrectionSlot:null,message:null};
  const jump={startY:0,peakY:1,endY:0,heightGain:1,tookOff:true,landed:true,horizontalDisplacement:0,sentToServer:true,message:null};
  const transfer={fromSlot:0,toSlot:32766,requestedCount:1,movedCount:1,remainingCount:0,message:null};
  const swap={fromSlot:0,toSlot:32766,fromCount:1,toCount:2,swapped:true,message:'已交换。'};
  const drop={item:'minecraft:dirt',fromSlot:36,requestedCount:1,confirmedCount:1,droppedCount:1,sentToServer:true,
    inventoryConfirmed:true,statsConfirmed:true,reason:null};
  const approach={arrived:true,position:{x:1,y:64,z:5},sentToServer:true,message:null};
  const book={fromSlot:36,item:'minecraft:writable_book',confirmedCount:1,sentToServer:true,message:null};
  const structure={item:null,position:null,requestedCount:8,confirmedCount:8,placedCount:7,
    remainingCount:0,consumedCount:7,sentToServer:true,message:null};
  const examples=[mount,selected,jump,transfer,swap,drop,book,structure];
  for(const [name,intent] of [['inspect_operations','status'],['control_operations','interrupt']]){
    const check=contract(name,intent);
    /** @param {object} data @param {boolean} valid */
    function verify(data,valid){
      const operation={ref:'current',state:'completed',outcome:'achieved',data};
      check(intent==='status'?{operation,acknowledged:false}:{targetOperation:operation,changed:false},valid);
    }
    verify({...mount,approach},true);
    for(const field of Object.keys(structure))verify(Object.fromEntries(Object.entries(structure).filter(([k])=>k!==field)),false);
    for(const invalid of [{position:{x:0,y:1}},{item:1},{placedCount:-1},{sentToServer:1},{message:''}])verify({...structure,...invalid},false);
    for(const field of Object.keys(book))verify(Object.fromEntries(Object.entries(book).filter(([k])=>k!==field)),false);
    for(const invalid of [{fromSlot:-1},{confirmedCount:2147483648},{sentToServer:1},{item:1},{message:''}])verify({...book,...invalid},false);
    for(const data of examples){
      verify(data,true);
      for(const [k,value] of Object.entries(Object.assign({},...examples))){
        if(Object.hasOwn(data,k))continue;
        verify({...data,[k]:value},false);
        for(const removed of Object.keys(data)){
          const rest=Object.fromEntries(Object.entries(data).filter(([key])=>key!==removed));
          verify({...rest,[k]:value},false);
        }
      }
    }
    for(const bad of [{mounted:1},{entityRef:''},{approach:{...approach,extra:true}},{'mounted\n':true}])
      verify({...mount,...bad},false);
  }
});

test('操作摘要和详情共用状态约束，摘要不带终态数据，完成详情必须带数据',()=>{
  const summary=contract('inspect_operations','list'),detail=contract('inspect_operations','status');
  const base={ref:'operation',state:'completed',outcome:'achieved'};
  const action={waitedMs:5};
  /** @param {object} operation @param {boolean} list @param {boolean} status */
  function verify(operation,list,status){
    summary({operations:[operation],nextCursor:null,complete:true},list);
    detail({operation,acknowledged:false},status);
  }
  verify(base,true,false);
  verify({...base,data:action},false,true);
  verify({...base,data:{waitedMs:0}},false,false);
  verify({ref:base.ref,state:'running'},true,true);
  verify({ref:base.ref,state:'running',data:action},false,false);
  verify({...base,state:'cancelled',outcome:'unmet',data:action},false,false);
  const unknown={...base,state:'failed',outcome:'unknown'};
  const error={code:'ACTION_FAILED',message:'结果待核对。',retry:'inspect_first'};
  verify(unknown,false,false);
  verify({...unknown,error},true,true);
  verify({...unknown,error:{...error,retry:'safe'}},false,false);
  verify({...unknown,error,data:action},false,true);
});

test('排列回执只有访问容器时允许接近，访问和接近均不能替代必填库存事实',()=>{
  const direct=compilePublishedPlayerSchema(playerOutputSchema('manage_inventory'));
  const arrange=compilePublishedPlayerSchema(playerIntentOutputSchema('manage_inventory','arrange'));
  const detail=contract('inspect_operations','status'),control=contract('control_operations','interrupt');
  const operation={ref:'arrange',state:'completed'};
  const base={requestedSlots:2,matchedSlots:2,remainingSlots:[],changedSlots:[9,36],sentToServer:true,reason:null,message:null};
  const approach={arrived:true,position:{x:8.5,y:17,z:8.5},sentToServer:true,message:null};
  /** @param {object} data @param {boolean} valid */
  function verify(data,valid){
    const reply={kind:'result',operation,outcome:'achieved',data};
    assert.equal(arrange(reply),valid,JSON.stringify(data));
    assert.equal(direct(reply),valid,JSON.stringify(data));
    const target={...operation,outcome:'achieved',data};
    detail({operation:target,acknowledged:false},valid);
    control({targetOperation:target,changed:false},valid);
  }
  for(const data of [base,{...base,access:'closed'},{...base,access:'closed',approach}]){
    verify(data,true);
    for(const field of Object.keys(base)){
      const missing=Object.fromEntries(Object.entries(data).filter(([key])=>key!==field));
      verify(missing,false);
      verify({...missing,extra:0},false);
    }
  }
  verify({...base,approach},false);
  verify({...base,approach,windowRef:'other'},false);
  for(const access of [null,false,'opened','open\n'])verify({...base,access,approach},false);
  for(const invalid of [null,{...approach,message:''},{...approach,position:{x:1,z:3}},{...approach,extra:1}]){
    verify({...base,access:'closed',approach:invalid},false);
  }
});

test('整理和补给的逐项差额在直接结果、操作详情和控制回执中保持相同边界',()=>{
  const direct=['organize','restock'].map(intent=>compilePublishedPlayerSchema(playerIntentOutputSchema('manage_inventory',intent)));
  const inventory=compilePublishedPlayerSchema(playerOutputSchema('manage_inventory'));
  const arrange=compilePublishedPlayerSchema(playerIntentOutputSchema('manage_inventory','arrange'));
  const detail=contract('inspect_operations','status'),control=contract('control_operations','interrupt');
  const operation={ref:'stock',state:'completed'},approach={arrived:true,position:null,sentToServer:true,message:null};
  const entry={index:0,item:'minecraft:torch',requestedCount:16,plannedCount:16,movedCount:16,missingCount:0,remainingCount:0};
  const base={items:[entry],sentToServer:true,reason:null,message:null};
  /** @param {object} data @param {boolean} valid @param {string} [outcome] */
  function verify(data,valid,outcome='achieved'){
    const op=outcome==='achieved'?operation:{...operation,state:'failed'};
    const error=outcome==='unknown'?{error:{code:'EFFECT_UNCONFIRMED',message:'请先核对库存。',retry:'inspect_first'}}:{};
    const reply={kind:'result',operation:op,outcome,data,...error};
    for(const check of [...direct,inventory])assert.equal(check(reply),valid,JSON.stringify(data));
    const target={...op,outcome,data,...error};
    detail({operation:target,acknowledged:false},valid);
    control({targetOperation:target,changed:false},valid);
  }
  assert.equal(arrange({kind:'result',operation,outcome:'achieved',data:base}),false);
  const slots={requestedSlots:2,matchedSlots:2,remainingSlots:[],changedSlots:[9,36],sentToServer:true,reason:null,message:null};
  for(const check of direct)assert.equal(check({kind:'result',operation,outcome:'achieved',data:slots}),false);
  verify({...base,...slots},false);
  verify({...base,items:[{...entry,plannedCount:8,movedCount:8,missingCount:8,remainingCount:8}]},true,'partial');
  verify({...base,reason:'unconfirmed',items:[{...entry,movedCount:null,remainingCount:null}]},true,'unknown');
  for(const data of [base,{...base,access:'open'},{...base,access:'closed',approach}]){
    verify(data,true);
    for(const key of Object.keys(base)){
      const missing=Object.fromEntries(Object.entries(data).filter(([name])=>name!==key));
      verify(missing,false);
      verify({...missing,requestedSlots:2},false);
    }
  }
  verify({...base,approach},false);
  verify({...base,access:'open',approach:{...approach,extra:true}},false);
  verify({...base,access:'opened'},false);
  verify({...base,sentToServer:null,reason:'unconfirmed',message:'长'.repeat(400)},true);
  for(const extra of [{sentToServer:1},{message:''},{message:'长'.repeat(401)},{reason:'notSent'},
    {matchedSlots:null},{messageExtra:'错误'},{accessExtra:'open'},{path:approach}])verify({...base,...extra},false);
  const items=Array.from({length:36},(_,index)=>({...entry,index}));
  verify({...base,items},true);
  for(const invalid of [null,[],[entry,entry],[...items,{...entry,item:'minecraft:coal'}]])verify({...base,items:invalid},false);
  for(const key of Object.keys(entry)){
    const missing=Object.fromEntries(Object.entries(entry).filter(([name])=>name!==key));
    verify({...base,items:[missing]},false);
    verify({...base,items:[{...missing,extra:0}]},false);
  }
  /** @param {object} changes @param {boolean} valid */
  function row(changes,valid){verify({...base,items:[{...entry,...changes}]},valid);}
  row({item:'a:'+'x'.repeat(208),index:35},true);
  for(const item of ['torch',':torch','a:','a:Bad','a:x\n','a:'+'x'.repeat(209),null])row({item},false);
  for(const index of [-1,0.5,36,null])row({index},false);
  for(const field of ['requestedCount','plannedCount','movedCount','missingCount','remainingCount']){
    for(const value of [0,3564])row({[field]:value},true);
    row({[field]:null},field!=='requestedCount');
    for(const value of [-1,0.5,3565,'1'])row({[field]:value},false);
  }
});

test('客户端收集全部错误时也不能把失败分支的字段计入正确分支',()=>{
  const position={x:1,y:17,z:2};
  const station={item:'minecraft:stone',workstation:position,windowRef:'window',windowClosed:false,reason:null};
  const furnace={...station,workstationType:'minecraft:furnace'};
  const smelt={...furnace,stage:'loaded',requestedStage:'load',recipeId:null,input:'minecraft:cobblestone',
    fuel:null,loadedInput:1,loadedFuel:0,outputCount:null};
  const craft={...station,recipeId:'minecraft:stone',recipeRef:'recipe',requestedBatches:1,completedBatches:1,
    craftedCount:1,storedCount:1,consumed:[{item:'minecraft:stone',count:1}],remainders:[]};
  const collect={...furnace,stage:'output_collected',requestedCount:1,takenCount:1,storedCount:1};
  const approach={arrived:true,position,sentToServer:true,message:null};
  const {item,...noItem}=smelt,{workstationType,...noType}=smelt;
  const arrangement={requestedSlots:2,matchedSlots:2,remainingSlots:[],changedSlots:[9,36],sentToServer:true,reason:null,message:null};
  const stock={items:[{index:0,item:'minecraft:torch',requestedCount:16,plannedCount:16,movedCount:16,missingCount:0,remainingCount:0}],
    sentToServer:true,reason:null,message:null};
  const {message,...noMessage}=stock;
  const visit={position,block:'minecraft:chest',hand:'main',face:'up',hitPoint:position,sentToServer:true,reason:null,windowRef:null};
  const dig={position,hand:'main',face:'up',hitPoint:position,sentToServer:true,reason:null,
    beforeBlock:'minecraft:dirt',afterBlock:'minecraft:air',dug:true};
  const {reason,...withoutReason}=dig;
  for(const allErrors of [false,true])for(const inlineRefs of [true,false]){
    const ajv=new Ajv2020({strict:true,allErrors,inlineRefs});
    for(const name of ['inspect_operations','control_operations']){
      const validate=ajv.compile(playerOutputSchema(name));
      /** @param {object} data @param {boolean} expected */
      function check(data,expected){
        const op={ref:'view',state:'completed',outcome:'achieved',data};
        const read=name==='inspect_operations';
        const value={kind:'result',outcome:read?'achieved':'not_applicable',
          data:read?{operation:op,acknowledged:false}:{targetOperation:op,changed:false}};
        assert.equal(validate(value),expected,name+' '+JSON.stringify(data));
      }
      const rod={item:'minecraft:fishing_rod',hand:'main',sentToServer:true,started:true,released:false,
        handStatus:'changed',reason:null,message:null,waitedMs:600};
      const {item:rodName,...missingRod}=rod;
      const care={entityRef:'sheep',item:'minecraft:shears',hand:'main',handStatus:'unchanged',confirmedCount:1,
        sentToServer:true,reason:null,message:null,durabilityUsed:1,consumedCount:0,approach:null,changed:true};
      const {entityRef,...withoutTarget}=care;
      check(care,true);
      const melee={entityRef:'target',weapon:'minecraft:iron_sword',hand:'main',item:null,consumedCount:0,hitPoint:null,
        started:null,loaded:null,charged:null,released:null,attackCount:1,hitCount:1,dead:false,defeated:false,
        damage:6,durabilityUsed:1,sentToServer:true,handStatus:'restored',message:null,reason:null,approach:null};
      check(melee,true);check({...melee,approach},true);check({...melee,damage:null},true);
      for(const [field,value] of Object.entries(melee)){
        const omitted=Object.fromEntries(Object.entries(melee).filter(([key])=>key!==field));
        check(omitted,false);check({...omitted,waitedMs:3},false);
        check({[field]:value},false);check({waitedMs:3,[field]:value},false);
      }
      check({waitedMs:1},true);check({waitedMs:119999},true);
      check({waitedMs:0},false);check({waitedMs:120000},false);
      for(const extra of [{fromSlot:9},{hand:1},{item:1},{chargeRef:'a'},{loaded:0},{charged:'true'},
        {started:1},{released:1},{hitPoint:{}},{consumedCount:-1},{damage:-0.5},{attackCount:0.1},{hitCount:-1},
        {weapon:true},{dead:1},{durabilityUsed:'0'},{approach:{}},{approach:{...approach,arrived:null}}])
        check({...melee,...extra},false);
      const treatment={position:{x:8,y:17,z:10},beforeBlock:'minecraft:end_portal_frame[eye=false,facing=north]',
        afterBlock:'minecraft:end_portal_frame[eye=true,facing=north]',face:'up',hitPoint:{x:8.5,y:17.8125,z:10.5},
        hand:'main',sentToServer:true,item:'minecraft:ender_eye',reason:null,consumedCount:1,mature:null,changed:true,
        durabilityUsed:null,broken:null,operation:'insert',approach:null,handStatus:'unchanged'};
      check(treatment,true);
      check({...treatment,operation:'light'},true);
      check({...treatment,operation:'other'},false);
      check({...treatment,consumedCount:2},false);
      const {broken,...missingToolFact}=treatment;
      check({...missingToolFact,waitedMs:10},false);
      check({...missingToolFact,entityRef:'entity'},false);
      check({...withoutTarget,waitedMs:0},false);check({...withoutTarget,fromSlot:0},false);
      check(rod,true);
      check({...missingRod,requestedCount:0},false);check({...missingRod,droppedCount:0},false);
      check({...noItem,requestedSlots:0},false);check({...noType,changedSlots:[]},false);
      for(const row of [smelt,collect,craft,arrangement,stock,visit,dig])check(row,true);
      for(const row of [smelt,collect,craft,visit])check({...row,approach},true);
      for(const row of [{...noItem,requestedBatches:0},{...noType,consumed:[]},{...smelt,remainders:[]},
        {items:0,sentToServer:true},{...noMessage,changedSlots:[]},{...arrangement,items:stock.items},{...withoutReason,windowRef:null},
        {...visit,dug:true},{...collect,loadedFuel:1},{...collect,approach,input:'minecraft:stone'}])check(row,false);
    }
  }
});

test('工作站终态共享字段后只能命中一个分支，接近或混入其他分支的字段不能替补必填项',()=>{
  const position={x:2,y:64,z:9};
  const approach={arrived:true,position,sentToServer:true,message:null};
  const common={item:'minecraft:stone',workstation:position,windowRef:'window',windowClosed:false,reason:null};
  const craft={...common,recipeId:'minecraft:stone',recipeRef:'recipe',requestedBatches:1,completedBatches:1,
    craftedCount:1,storedCount:1,consumed:[{item:'minecraft:stone',count:1}],remainders:[]};
  const furnace={...common,workstationType:'minecraft:furnace'};
  const smelt={...furnace,stage:'loaded',requestedStage:'load',recipeId:null,input:'minecraft:cobblestone',fuel:null,
    loadedInput:1,loadedFuel:0,outputCount:null};
  const collect={...furnace,stage:'output_collected',requestedCount:1,takenCount:1,storedCount:1};
  const stations=[craft,smelt,collect];
  for(const [name,intent] of [['inspect_operations','status'],['control_operations','interrupt']]){
    const check=contract(name,intent);
    /** @param {object} data @param {boolean} valid */
    function verify(data,valid){
      const operation={ref:'work',state:'completed',outcome:'achieved',data};
      check(intent==='status'?{operation,acknowledged:false}:{targetOperation:operation,changed:false},valid);
    }
    verify({...craft,consumed:[{item:'minecraft:stone',count:0}]},false);
    for(const station of stations){
      for(const data of [station,{...station,approach}]){
        verify(data,true);
        for(const field of Object.keys(station)){
          const missing=Object.fromEntries(Object.entries(data).filter(([key])=>key!==field));
          verify(missing,false);
          verify({...missing,unexpected:0},false);
        }
        for(const sibling of stations.filter(other=>other!==station)){
          verify({...data,...sibling},false);
          for(const [key,value] of Object.entries(sibling)){
            if(Object.hasOwn(station,key))continue;
            verify({...data,[key]:value},false);
            const {item,...partial}=data;
            verify({...partial,[key]:value},false);
          }
        }
      }
      verify({...station,approach:{...approach,position:null,extra:1}},false);
      verify({...station,approach:null},false);
    }
    for(const data of [smelt,collect]){
      verify({...data,stage:null},true);
      verify({...data,stage:null,...(data===collect?{fuel:null}:{storedCount:1})},false);
    }
  }
});

test('挖放的互斥字段与成功条件、红石的状态类型在两个操作工具中一致',()=>{
  const position={x:8,y:17,z:10};
  const common={position,hand:'main',face:'up',sentToServer:true,reason:null};
  const dig={...common,beforeBlock:'minecraft:dirt',afterBlock:'minecraft:air',hitPoint:position,dug:true};
  const place={...common,beforeBlock:dig.afterBlock,afterBlock:dig.beforeBlock,hitPoint:position,
    item:'minecraft:dirt',placed:true,consumedCount:1};
  const delay={...common,block:'minecraft:repeater',operation:'set_delay',before:1,after:4,confirmedInteractions:3,
    completedPulses:0,restored:null,handStatus:'unchanged'};
  for(const [tool,intent] of [['inspect_operations','status'],['control_operations','interrupt']]){
    const check=contract(tool,intent);
    /** @param {object} data @param {boolean} [valid] */
    function verify(data,valid=true){
      const op={ref:'current',state:'completed',outcome:'achieved',data};
      check(intent==='status'?{operation:op,acknowledged:false}:{targetOperation:op,changed:false},valid);
    }
    for(const data of [dig,place]){
      verify(data);
      for(const key of Object.keys(data))verify(Object.fromEntries(Object.entries(data).filter(([k])=>k!==key)),false);
      for(const change of [{beforeBlock:null},{afterBlock:''},{face:null},{hitPoint:null},{hitPoint:{x:1}},
        {sentToServer:false},{reason:'notSent'},{consumedCount:0}])verify({...data,...change},false);
    }
    const open={...common,block:'minecraft:chest',hitPoint:position,windowRef:'open'};
    const approach={arrived:true,position,sentToServer:true,message:null};
    const visit={...open,access:'closed'},slot={item:'minecraft:stone',count:99,likeSlot:53};
    verify(visit);
    for(const n of [27,54]){
      const contents=Array(n).fill(null);contents[0]=slot;contents[1]='unresolved';
      verify({...visit,contents,approach});
      verify({...open,contents},false);
      for(const invalid of [{likeSlot:54},{count:0},{count:100},{item:'stone'},{item:null},{source:1}]){
        verify({...visit,contents:[{...slot,...invalid},...contents.slice(1)]},false);
      }
    }
    for(const n of [0,26,28,53,55])verify({...visit,contents:Array(n).fill(null)},false);
    verify({...visit,contents:null},false);
    for(const data of [open,{...open,approach},{...open,confirmation:'targetBlockEventAndMenu'},
      {...open,approach,confirmation:'ownMenuAtValidTarget'}]){
      verify(data);
      for(const key of Object.keys(open)){
        const missing=Object.fromEntries(Object.entries(data).filter(([k])=>k!==key));
        verify(missing,false);
        verify({...missing,beforeBlock:null},false);
      }
      for(const field of [{dug:false},{placed:false},{consumedCount:0},{item:'minecraft:stone'},{afterBlock:null},dig,place]){
        verify({...data,...field},false);
      }
    }
    for(const data of [dig,place]){
      for(const extra of [{block:null},{windowRef:null},{approach},{confirmation:null}]){
        verify({...data,...extra},false);
        const {beforeBlock,...missing}=data;
        verify({...missing,...extra},false);
      }
    }
    verify({...place,dug:false},false);
    verify({...place,placed:false,consumedCount:null,afterBlock:null,face:null,hitPoint:null,reason:'unconfirmed'});
    verify({...dig,dug:false,sentToServer:false,beforeBlock:null,afterBlock:null,reason:'notSent'});
    verify(delay);
    for(const change of [{before:0},{after:5},{after:1.5},{confirmedInteractions:4},{operation:'toggle'},
      {operation:'set_mode'},{operation:'missing'}])verify({...delay,...change},false);
    verify({...delay,operation:'set_mode',before:'compare',after:'subtract',confirmedInteractions:1});
    verify({...delay,operation:'toggle',before:true,after:false,confirmedInteractions:1});
    for(const confirmedInteractions of [-1,0.5,2]){
      verify({...delay,operation:'toggle',before:true,after:false,confirmedInteractions},false);
    }
    verify({...delay,operation:'pulse',before:true,after:false,confirmedInteractions:128});
  }
});

test('进食回执只为三种汤保留碗数，增加可选字段不能代替原必填事实',()=>{
  const meal={item:'minecraft:bread',hand:'main',consumedCount:1,confirmedCount:1,inventoryConfirmed:true,
    foodConfirmed:true,foodBefore:8,foodAfter:13,sentToServer:true,reason:null,message:null};
  for(const [tool,intent] of [['inspect_operations','status'],['control_operations','interrupt']]){
    const check=contract(tool,intent);
    /** @param {object} data @param {boolean} [valid] @param {string} [outcome] */
    function verify(data,valid=true,outcome='achieved'){
      const op={ref:'serving',state:outcome==='achieved'?'completed':'failed',outcome,data};
      check(intent==='status'?{operation:op,acknowledged:false}:{targetOperation:op,changed:false},valid);
    }
    verify(meal);
    verify({...meal,confirmedCount:0},false);
    for(const effectsConfirmed of [true,false])verify({...meal,effectsConfirmed},false);
    for(const item of ['minecraft:golden_apple','minecraft:enchanted_golden_apple']){
      const apple={...meal,item};
      verify(apple);
      verify({...apple,confirmedCount:0},false);
      for(const effectsConfirmed of [true,false]){
        const serving={...apple,effectsConfirmed};
        verify(serving);
        verify({...serving,confirmedCount:0},!effectsConfirmed,'partial');
        verify({...serving,confirmedCount:0,consumedCount:0},false,'partial');
        for(const key of Object.keys(meal))verify(Object.fromEntries(Object.entries(serving).filter(([k])=>k!==key)),false);
        verify({...serving,bowlCount:1},false);
      }
      for(const effectsConfirmed of [null,1,'true',{}])verify({...apple,effectsConfirmed},false);
      for(const reason of ['foodEffectsActive','foodEffectsChanged']){
        verify({...apple,effectsConfirmed:false,reason},true,'unmet');
      }
    }
    verify({...meal,bowlCount:1},false);
    verify({...meal,item:'minecraft:suspicious_stew',bowlCount:1},false);
    for(const item of ['minecraft:mushroom_stew','minecraft:beetroot_soup','minecraft:rabbit_stew']){
      const serving={...meal,item,foodAfter:item==='minecraft:rabbit_stew'?18:14};
      const soup={...serving,bowlCount:1};
      verify(soup);
      verify(serving,false);
      verify({...serving,effectsConfirmed:true},false);
      verify({...soup,effectsConfirmed:false},false);
      for(const key of Object.keys(meal)){
        const withEffects={...soup,effectsConfirmed:true};
        verify(Object.fromEntries(Object.entries(withEffects).filter(([k])=>k!==key)),false);
      }
      verify({...soup,consumedCount:99,confirmedCount:99,bowlCount:99});
      for(const bowlCount of [0,1.5,100,null])verify({...soup,bowlCount},false);
      for(const key of Object.keys(meal))verify(Object.fromEntries(Object.entries(soup).filter(([k])=>k!==key)),false);
      const interrupted={...serving,inventoryConfirmed:false,foodConfirmed:false,foodAfter:null,reason:'unconfirmed'};
      for(const changes of [{confirmedCount:0,inventoryConfirmed:true},{consumedCount:null}]){
        verify({...interrupted,...changes,bowlCount:1},true,'partial');
        verify({...interrupted,...changes},false,'partial');
      }
      const untouched={...interrupted,consumedCount:0,confirmedCount:0,sentToServer:false,reason:'notSent'};
      verify(untouched,true,'unmet');
      verify({...untouched,bowlCount:1},false,'unmet');
    }
  }
});

test('商人报价、窗口和工作站的引用互不代替，收集所有错误时同样拒绝残缺条款',()=>{
  const first={item:'minecraft:wheat',count:2},output={item:'minecraft:emerald',count:1};
  const quote={offerRef:'a',first,second:null,output,remaining:3};
  const data={scope:'window_options',workstation:'merchant',entityRef:'v',operationRef:'op',offers:[quote],nextCursor:null};
  for(const allErrors of [false,true]){
    const ajv=new Ajv2020({strict:true,allErrors});
    for(const schema of [playerOutputSchema('query_rules'),playerIntentOutputSchema('query_rules','workstation')]){
      const validate=ajv.compile(schema);
      /** @param {object} row */
      const accepts=row=>validate({kind:'result',outcome:'achieved',data:row});
      assert.ok(accepts(data));
      assert.ok(accepts({...data,offers:[{...quote,second:output,remaining:0}],nextCursor:'p'}));
      for(const row of [{...data,operationRef:0},{...data,offers:[]},{...data,extra:'x'},
        {...data,nextCursor:''},{...data,workstation:'beacon'},{...data,entityRef:undefined},
        ...[{...quote,first:null},{...quote,remaining:-1},{...quote,first:{...first,item:'wheat'}},
          {...quote,second:{...first,count:0}},{...quote,index:1},{...quote,output:{...output,extra:true}}]
          .map(value=>({...data,offers:[value]}))])assert.equal(accepts(JSON.parse(JSON.stringify(row))),false);
    }
  }
});

test('配方种类保留工作站、网格、烧炼和锻造原料各自的字段范围',()=>{
  const recipes=contract('query_rules','recipes');
  const page={scope:'server_recipes',gameVersion:'1.21.1',windowOptions:'unobserved',matched:1,unknownMatches:0,
    unresolvedCount:0,complete:true,truncated:false,nextCursor:null};
  const choice={items:['minecraft:stone'],total:1};
  const base={recipeId:'minecraft:sample',recipeRef:null,result:{item:'minecraft:stone',count:1,hasComponentChanges:false},
    ingredients:[choice]};
  const craft={...base,workstation:'crafting_table',grid:'2x2'};
  const smith={...base,workstation:'smithing_table',ingredients:['template','base','addition'].map(role=>({...choice,role}))};
  const shaped={...craft,kind:'shaped',width:1,height:1};
  const cooking={...base,kind:'cooking',workstation:'smoker',cookingTime:1,experience:null};
  /** @param {object} row @param {boolean} [valid] */
  function verify(row,valid=true){recipes({...page,recipes:[{type:'minecraft:example',...row}]},valid);}
  for(const row of [shaped,{...craft,kind:'shapeless'},cooking,{...base,kind:'stonecutting',workstation:'stonecutter'},
    {...base,kind:'special',workstation:'crafting_table',ingredients:null,result:null},
    {...smith,kind:'smithingTransform'},{...smith,kind:'smithingTrim',result:null}]){
    verify(row);
    for(const key of Object.keys(row))verify(Object.fromEntries(Object.entries(row).filter(([k])=>k!==key)),false);
    verify({...row,kind:'unknown'},false);
    verify({...row,extra:true},false);
  }
  verify({...base,workstation:'stonecutter',kind:'stonecutting',recipeRef:'cut'});
  verify({...cooking,recipeRef:'cut'},false);
  verify({...smith,kind:'smithingTransform',recipeRef:'cut'},false);
  verify({...base,kind:'special',workstation:'crafting_table',ingredients:null,result:null,recipeRef:'cut'},false);
  verify({...shaped,kind:'shapeless'},false);
  verify({...shaped,grid:'unsupported',recipeRef:'recipe'},false);
  verify({...shaped,ingredients:[]},false);
  verify({...cooking,grid:'3x3'},false);
  verify({...cooking,workstation:'crafting_table'},false);
  verify({...smith,kind:'smithingTrim'},false);
  verify({...smith,kind:'smithingTransform',ingredients:[...smith.ingredients].reverse()},false);
});

test('可选原型组件与配方必填字段压缩后仍区分省略、合法空值及错误数据',()=>{
  const item=contract('query_rules','item');
  const base={scope:'builtin_defaults',gameVersion:'1.21.1',serverOverrides:'unobserved',status:'known',requested:'stone'};
  const fields={id:'minecraft:stone',names:{zh_cn:'石头',en_us:'Stone'},defaultMaxStackSize:64,craftingRemainder:null};
  const defaults={'minecraft:attribute_modifiers':{modifiers:[]},'minecraft:enchantments':{levels:{}},
    'minecraft:lore':[],'minecraft:max_stack_size':64,'minecraft:rarity':'common','minecraft:repair_cost':0};
  /** @param {object} extra @param {boolean} valid */
  function verify(extra,valid){item({...base,item:{...fields,defaultComponents:{...defaults,...extra}}},valid);}
  verify({},true);
  verify({'minecraft:bees':[],'minecraft:banner_patterns':[],'minecraft:map_decorations':{}},true);
  verify({'minecraft:bees':{}},false);
  verify({'minecraft:bees\n':[]},false);
  verify({'minecraft:map_decorations':[]},false);
  verify({'minecraft:unknown':[]},false);
  item({...base,status:'not_found',item:null});
  item({...base,item:null},false);
  const recipes=contract('query_rules','recipes');
  const page={scope:'server_recipes',gameVersion:'1.21.1',windowOptions:'unobserved',matched:0,unknownMatches:0,
    unresolvedCount:0,complete:true,truncated:false,nextCursor:null,recipes:[]};
  recipes(page);
  for(const key of Object.keys(page))recipes(Object.fromEntries(Object.entries(page).filter(([k])=>k!==key)),false);
  for(const invalid of [{complete:false},{truncated:true},{nextCursor:'x'},{matched:1},{unknownMatches:1}])recipes({...page,...invalid},false);
});
