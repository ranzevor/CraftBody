import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { catalogForPage, createToolCatalogPages } from '../src/contracts/tool-catalog-pages.js';
import { getPlayerToolSpecs } from '../src/application/playerTools.js';
import { PassThrough, Writable } from 'node:stream';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };
const operationTools=['inspect_operations','control_operations'];
/** @param {string} name @param {number} [maxBytes] */
function toolSpec(name,maxBytes){
  const spec=getPlayerToolSpecs({maxBytes}).find(tool=>tool.name===name);
  assert.ok(spec);
  return spec;
}

test('单项含游标恰好装下时保持原目录，少一字节仅切换相应工具的输入表示',()=>{
  const full=getPlayerToolSpecs(),small=getPlayerToolSpecs({maxBytes:14600});
  assert.equal(getPlayerToolSpecs({maxBytes:65536}),full);
  assert.equal(full.length,24);
  assert.deepEqual(small.map(tool=>tool.name),full.map(tool=>tool.name));
  for(const [index,tool] of full.entries()){
    if(![...operationTools,'operate_block','query_rules','observe_world'].includes(tool.name)){
      assert.equal(small[index],tool);
      continue;
    }
    const pageBytes=Buffer.byteLength(JSON.stringify({tools:[tool],nextCursor:'0'.repeat(36)}));
    assert.equal(toolSpec(tool.name,pageBytes),tool);
    const compact=small[index];
    assert.deepEqual(toolSpec(tool.name,pageBytes-1),compact);
    assert.ok(Buffer.byteLength(JSON.stringify(compact.inputSchema))<Buffer.byteLength(JSON.stringify(tool.inputSchema)));
    assert.deepEqual({...compact,inputSchema:tool.inputSchema},tool);
  }
  assert.equal(getPlayerToolSpecs(),full);
});

test('操作目录严格接受相同的字段组合、引用、整数与手部枚举，不跨意图借用字段',()=>{
  const roles='𠮷'.repeat(200);
  const values={roleRef:roles,operationRef:'operation',hand:'off',cursor:'next',limit:100,includeFinished:true,acknowledgeTerminal:false};
  const valid=[
    [{intent:'list',roleRef:roles,limit:100,includeFinished:false,cursor:roles},{intent:'list'},
      {intent:'status',roleRef:roles,operationRef:roles,acknowledgeTerminal:true},{intent:'status',operationRef:'op'}],
    [{intent:'cancel',roleRef:roles,operationRef:roles},{intent:'interrupt',operationRef:'op'},
      {intent:'clear_pending'},{intent:'stop_motion',roleRef:'me'},{intent:'stop_behavior'},
      {intent:'release_item',roleRef:roles,operationRef:'op',hand:'main'},{intent:'release_item',hand:'off'}]
  ];
  const invalid=[
    [{intent:'status'},{intent:'status',operationRef:'a',limit:1},{intent:'list',operationRef:'a'},
      {intent:'list',acknowledgeTerminal:true},{intent:'list',limit:1.5},{intent:'list',cursor:roles+'字'}],
    [{intent:'cancel'},{intent:'clear_pending',operationRef:'op'},{intent:'stop_motion',operationRef:'op'},
      {intent:'stop_behavior',hand:'main'},{intent:'interrupt',hand:'off'},{intent:'release_item',hand:'both'}]
  ];
  const mutations={intent:['list','status','cancel','interrupt','release_item','stop_motion','invalid'],
    roleRef:[roles,roles+'字',0],operationRef:[roles,roles+'字',true],cursor:[roles,roles+'字',1],
    limit:[0,1,1.1,99,100,101,'1'],includeFinished:[0,true,false],acknowledgeTerminal:[1,false,true],
    hand:['main','off','left','main '],extra:[true],otherRef:['unrelated'],'operationRef\n':['x'],roleRefExtra:['x']};
  for(const [index,name] of operationTools.entries()){
    const ajv=new Ajv2020({strict:true}),source=toolSpec(name).inputSchema;
    const original=ajv.compile(source),compact=ajv.compile(toolSpec(name,14600).inputSchema);
    /** @param {Record<string,unknown>} input @param {boolean} [expected] */
    function compare(input,expected){
      const accepted=original(input);
      if(expected!==undefined)assert.equal(accepted,expected,JSON.stringify(input));
      assert.equal(compact(input),accepted,JSON.stringify(input));
    }
    for(const sample of invalid[index])compare(sample,false);
    for(const row of valid[index]){
      compare(row,true);
      for(const [key,options] of Object.entries(mutations))for(const value of [undefined,null,'',...options]){
        /** @type {Record<string,unknown>} */const sample={...row,[key]:value};
        if(value===undefined)delete sample[key];
        compare(sample);
      }
    }
    const entries=Object.entries(values);
    for(let mask=0;mask<2**entries.length;mask++)compare(Object.fromEntries(entries.filter((_,bit)=>mask&(1<<bit))),false);
    for(const branch of source.oneOf){
      const intent=branch.properties.intent.const;
      for(let mask=0;mask<2**entries.length;mask++){
        const fields=Object.fromEntries(entries.filter((_,bit)=>mask&(1<<bit)));
        compare({intent,...fields});
      }
    }
  }
});

test('操作分组沿用源字段，新增额外条件时不丢失限制',()=>{
  for(const name of operationTools){
    const source=structuredClone(toolSpec(name));
    const input=source.inputSchema;
    if(name==='inspect_operations')input.oneOf[0].properties.limit.maximum=3;
    else input.patternProperties['Ref$'].maxLength=3;
    const compact=catalogForPage([source],14600)[0];
    assert.notEqual(compact,source);
    const check=new Ajv2020({strict:true}).compile(compact.inputSchema);
    assert.ok(check(name==='inspect_operations'?{intent:'list',limit:3}:{intent:'cancel',operationRef:'abc'}));
    assert.equal(check(name==='inspect_operations'?{intent:'list',limit:4}:{intent:'cancel',operationRef:'abcd'}),false);
    input.oneOf[0].not={properties:{roleRef:true},required:['roleRef']};
    assert.equal(catalogForPage([source],14600)[0],source);
  }
});

test('方块小帧保留放置、作物、床、重生锚和红石的各自约束',()=>{
  const full=toolSpec('operate_block'),small=toolSpec('operate_block',14600);
  const bytes=(/** @type {unknown} */ value)=>Buffer.byteLength(JSON.stringify(value));
  assert.ok(bytes(full.inputSchema)-bytes(small.inputSchema)>=1300);
  const treat=full.inputSchema.oneOf.find((/** @type {any} */ row)=>row.properties.intent.const==='treat');
  assert.ok(JSON.stringify(small.inputSchema).includes(treat.description));
  const ajv=new Ajv2020({strict:true}),source=ajv.compile(full.inputSchema),compact=ajv.compile(small.inputSchema);
  /** @param {Record<string,unknown>} input @param {boolean} [expected] */
  function compare(input,expected){
    const accepted=source(input);
    if(expected!==undefined)assert.equal(accepted,expected,JSON.stringify(input));
    assert.equal(compact(input),accepted,JSON.stringify(input));
  }
  const point={x:-30000000,y:2047,z:29999999},exact={...point,roleRef:'甲',timeoutMs:120000};
  const work={...exact,expectedState:'minecraft:stone',face:'up'},switches={intent:'redstone',...exact,face:'west',hand:'off'};
  const valid=[
    {intent:'dig',...work},{intent:'place',...work,item:'dirt',desiredState:'minecraft:dirt'},
    {intent:'harvest',...work},{intent:'plant',...work,item:'wheat_seeds',desiredState:'minecraft:wheat[age=0]'},
    {intent:'interact',...exact,fixedPosition:false},{intent:'treat',...work,operation:'till',item:'iron_hoe'},
    {intent:'treat',...exact,operation:'path',hand:'off',from:45},{intent:'treat',...point,operation:'fertilize'},
    {intent:'wake',timeoutMs:2},{intent:'sleep'},{intent:'spawn_point'},
    {intent:'sleep',...exact,goal:'day',fixedPosition:true},{intent:'sleep',goal:'sleep',radius:16},
    {intent:'spawn_point',...exact,goal:'set',fixedPosition:false},{intent:'spawn_point',radius:1,goal:'charge'},
    {...switches,operation:'toggle'},{...switches,operation:'set_state',state:false},
    {...switches,operation:'set_delay',delay:4},{...switches,operation:'set_mode',mode:'subtract'},
    {...switches,operation:'pulse'},{...switches,operation:'pulse',count:64,durationMs:50,intervalMs:120000}
  ];
  const mutations={intent:['bad',...valid.map(row=>row.intent)],roleRef:['𠮷'.repeat(200),'甲'.repeat(201),1],
    x:[0,0.1,-30000001,30000000],y:[0,1.5,-2049,2048],z:[0,1.5,-30000001,30000000],radius:[0,1,1.1,16,17],
    fixedPosition:[true,false,1],goal:['sleep','day','set','charge','unknown'],timeoutMs:[1,2,3.5,120000,120001],
    item:['dirt','a'.repeat(201),'!'],face:['up','down','north','bad'],expectedState:['a','a[x=1,x=2]','a'.repeat(201)],
    desiredState:['dirt','dirt[','a'.repeat(201)],from:[8,9,45,46,20.5],operation:['till','path','fertilize','toggle','pulse','set_state','set_delay','set_mode','bad'],
    state:[true,1],mode:['compare','subtract','bad'],delay:[0,1,4,5,2.1],count:[0,1,2,64,65,2.5],
    hand:['main','off','both'],durationMs:[49,50,120001,50.5],intervalMs:[49,50,120001,50.5],extra:[true]};
  for(const row of valid){
    compare(row,true);
    for(const [key,values] of Object.entries(mutations))for(const value of [undefined,null,'',...values]){
      /** @type {Record<string,unknown>} */const sample={...row,[key]:value};
      if(value===undefined)delete sample[key];
      compare(sample);
    }
  }
  for(const intent of ['sleep','spawn_point']){
    for(let mask=0;mask<16;mask++){
      const location=Object.entries({...point,radius:5}).filter((_,i)=>mask&(1<<i));
      compare({intent,...Object.fromEntries(location)},mask===0||mask===7||mask===8);
    }
  }
  for(const operation of ['toggle','pulse','set_state','set_delay','set_mode']){
    const fields=Object.entries({state:false,mode:'compare',delay:1,count:2,durationMs:50,intervalMs:50});
    for(let mask=0;mask<64;mask++)compare({...switches,operation,...Object.fromEntries(fields.filter((_,i)=>mask&(1<<i)))});
  }
  for(const input of [{intent:'dig',...work,operation:null},{intent:'place',...work,item:'dirt',operation:'pulse',count:2},
    {intent:'plant',...work,item:'wheat_seeds',face:'north'},{intent:'treat',roleRef:'甲'},{intent:'treat',timeoutMs:100},
    {intent:'sleep',goal:'charge'},{intent:'spawn_point',goal:'sleep'},{intent:'wake',...point},
    {...switches,operation:'pulse',intervalMs:50},{...switches,operation:'pulse',count:1,intervalMs:50}])compare(input,false);
});

test('修改单个方块意图的值域不会改变其他分支，原输入中的独立规则仍然生效',()=>{
  const full=structuredClone(toolSpec('operate_block')),input=full.inputSchema;
  const branches=Object.fromEntries(input.oneOf.map((/** @type {any} */ option)=>[option.properties.intent.const,option]));
  branches.sleep.properties.radius.maximum=4;
  branches.spawn_point.properties.goal.enum=['set'];
  branches.redstone.properties.count.maximum=5;
  input.properties.desiredState.pattern='^minecraft:stone$';
  const small=catalogForPage([full],14600)[0];
  assert.notEqual(small,full);
  const ajv=new Ajv2020({strict:true}),original=ajv.compile(input),compact=ajv.compile(small.inputSchema);
  const point={x:1,y:2,z:3},place={intent:'place',...point,item:'stone',expectedState:'minecraft:dirt'};
  const pulse={intent:'redstone',...point,operation:'pulse'};
  for(const sample of [{intent:'sleep',radius:4},{intent:'spawn_point',radius:5,goal:'set'},
    {...place,desiredState:'minecraft:stone'},{...pulse,count:5}]){
    assert.ok(original(sample));assert.ok(compact(sample));
  }
  for(const sample of [{intent:'sleep',radius:5},{intent:'spawn_point',goal:'charge'},
    {...place,desiredState:'minecraft:dirt'},{...pulse,count:6}]){
    assert.equal(original(sample),false);assert.equal(compact(sample),false);
  }
});

test('小帧世界目录与逐意图定义按相同输入集严格校验，额外字段不能借其他分支进入',t=>{
  const game=playerApplicationFixture();t.after(game.close);
  const specs=/** @type {readonly any[]} */(game.application.listTools());
  const pages=createToolCatalogPages(game.application.listTools({maxBytes:15744}),{maxBytes:15744});
  let page=pages.read();
  while(page.nextCursor&&!page.tools.some(row=>row.name==='observe_world'))page=pages.read(page.nextCursor);
  const compact=page.tools.find(row=>row.name==='observe_world');
  const full=specs.find(row=>row.name==='observe_world');
  assert.ok(compact&&full);
  assert.ok(Buffer.byteLength(JSON.stringify({tools:[compact],nextCursor:'0'.repeat(36)}))<=15744);
  assert.notDeepEqual(compact.inputSchema,full.inputSchema);
  assert.deepEqual(compact.outputSchema,full.outputSchema);
  assert.deepEqual(compact.annotations,full.annotations);
  assert.deepEqual(compact._meta,full._meta);
  const ajv=new Ajv2020({strict:true}),check=ajv.compile(compact.inputSchema),original=ajv.compile(full.inputSchema);
  for(const code of [0,10,13,31,32,126,127,128,159,160,166,167,168,0x1f349]){
    const input={intent:'entities',shape:'sphere',radius:4,name:'青'+String.fromCodePoint(code)};
    const allowed=code>=32&&(code<127||code>159)&&code!==167;
    assert.equal(original(input),allowed,String(code));assert.equal(check(input),allowed,String(code));
  }
  const point={x:8,y:17,z:10},blocks={intent:'blocks',...point,shape:'sphere',radius:4};
  const valid=[{intent:'danger'},{intent:'resolve',block:'gold_block',...point},
    {intent:'resolve',species:'cow',name:'青禾',radius:32,nearest:true},{intent:'entity',entityRef:'seen'},
    blocks,{...blocks,shape:'box',verticalRadius:0,keyword:'stone',limit:16},{...blocks,names:['dirt'],cursor:'next'},
    {intent:'entities',shape:'cylinder',verticalRadius:32,radius:1,species:'minecraft:cow',category:'mob'},
    {intent:'entities',shape:'sphere',radius:32},{intent:'entities',shape:'box',radius:4,verticalRadius:0},
    {...blocks,shape:'cylinder',verticalRadius:4},{intent:'interaction',...point,face:'north'},
    {intent:'region'},{intent:'region',...point,radius:24,mode:'shelter_analysis',cursor:'next'},
    {intent:'build_preview'},{intent:'build_preview',radius:128,faceFilter:'horizontal',requireReach:false,maxVerticalDiff:16,
      maxResults:100,avoidEntities:false,requireSafeSupport:false,avoidHazards:false,requireVisibleReference:false,reachDistance:32},
    {intent:'lighting_preview'},{intent:'lighting_preview',radius:24,minDistanceBetweenTorches:1,cursor:'page'},
    {intent:'route_preview',...point,y:17.5,z:10.3,distance:0.1},
    ...['walk','water','water_only','wade','rail','boat','horse','camel'].map(mode=>({intent:'route_preview',...point,mode})),
    ...['workstation','block','redstone'].map(intent=>({intent,...point}))];
  const values={intent:['absent','blocks','entity','danger','region','resolve','entities','block','route_preview'],
    x:[0,0.5,-30000001],y:[0,1.25,2048],z:[0,1.5,30000000],shape:['sphere','cylinder','box','circle'],radius:[-1,0,1,4,5,24,25,32,33],
    verticalRadius:[0,4,5,32,33],roleRef:['a','a'.repeat(201)],keyword:['water','a'.repeat(65),'a\n'],
    names:[[],['a','a'],['a'],['!']],species:['cow','minecraft:cow','cow\n'],block:['dirt','!'],face:['up','!'],
    name:['猫','𠮷'.repeat(64),'𠮷'.repeat(65),'x\n'],nearest:[false,0],entityRef:['owned','a'.repeat(65)],
    limit:[0,16,17],cursor:['ok','a'.repeat(65)],distance:[0.1,0,9],mode:['topography','full','walk','water','water_only','wade','rail','boat','horse','camel','donkey','bad'],
    launch:[true,false],
    faceFilter:['any','up','horizontal','all'],requireReach:[true,false,'true'],requireVisibleReference:[true,false,1],
    requireSafeSupport:[false,true],avoidHazards:[0,false],avoidEntities:[1,true],avoidEntitiesX:[false],
    maxVerticalDiff:[0,16,17],reachDistance:[0.2,0.5,32,33],maxResults:[0,1,100,101],
    category:['mob','bad'],minDistanceBetweenTorches:[-1,0,0.5,1,2,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER+1],extra:[true]};
  for(const row of valid){
    assert.ok(check(row),JSON.stringify(row));assert.ok(original(row),JSON.stringify(row));
    for(const [key,options] of Object.entries(values))for(const value of [undefined,null,'',...options]){
      /** @type {Record<string,unknown>} */const sample={...row,[key]:value};
      if(value===undefined)delete sample[key];
      assert.equal(check(sample),original(sample),JSON.stringify(sample));
    }
  }
  for(const branch of full.inputSchema.oneOf){
    const intent=branch.properties.intent.const;
    assert.equal(check({intent}),original({intent}),intent);
    assert.equal(check({intent,unknown:true}),false);
  }
});

test('真实24工具目录在允许的16384字节报文限制内可完整分页读取，游标不消费或重复注册', async t => {
  const clock = new FakeClock(), game = playerApplicationFixture({ clock }), input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  /** @type {number[]} */ const sizes = [];
  const output = new Writable({ write(bytes, _encoding, done) { sizes.push(bytes.length); messages.push(JSON.parse(bytes.toString('utf8'))); done(); } });
  const server = createMcpStdioServer({ application: game.application, clock, input, output, maxMessageBytes: 16384, onClose: game.close });
  t.after(async () => { await server.dispose(); input.destroy(); output.destroy(); });
  /** @param {any} value */ function send(value) { input.write(Buffer.from(JSON.stringify(value) + '\n')); }
  /** @param {any} value */ async function request(value) {
    send(value); for (let i = 0; i < 30; i++) { await flush(); const row = messages.find(row => row.id === value.id); if (row) return row; }
    throw Error('MCP response absent');
  }
  await request({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'catalog-pages', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await flush();
  /** @type {string[]} */ const names = [];
  /** @type {string|undefined} */ let cursor;
  let pages = 0;
  for (let i = 0; i < 24; i++) {
    const params = cursor === undefined ? {} : { cursor };
    const page = await request({ jsonrpc: '2.0', id: 'page-' + i, method: 'tools/list', params });
    assert.equal(page.error, undefined, 'valid configured limit must still expose the actual tool catalog');
    assert.ok(Array.isArray(page.result.tools)); assert.ok(page.result.tools.length > 0);
    const repeated = await request({ jsonrpc: '2.0', id: 'repeat-' + i, method: 'tools/list', params });
    assert.deepEqual(repeated.result, page.result);
    names.push(...page.result.tools.map((/** @type {any} */ tool) => tool.name)); pages++;
    cursor = page.result.nextCursor;
    if (cursor === undefined) break;
    assert.equal(typeof cursor, 'string'); assert.ok(cursor.length <= 200);
  }
  assert.deepEqual(names, game.application.listTools().map(tool => tool.name));
  assert.equal(new Set(names).size, 24); assert.ok(pages > 1);
  assert.ok(sizes.every(size => size <= 16384)); assert.equal(game.bots[0].queue.inspect().retained, 0);
  const invalid = await request({ jsonrpc: '2.0', id: 'invalid-cursor', method: 'tools/list', params: { cursor: 'unknown' } });
  assert.equal(invalid.error.code, -32602);
});
