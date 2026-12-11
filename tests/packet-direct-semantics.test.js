import test from 'node:test';
import assert from 'node:assert/strict';
import { createPacketBoundary, PacketBoundaryError } from '../src/adapters/minecraft/packetBoundary.js';
import { createWireEncoder } from '../src/adapters/minecraft/wireEncoder.js';
import { metadataData } from './helpers/metadataWire.js';

/** @param {(packet:any,writer:ReturnType<typeof createWireEncoder>)=>Buffer} serialize */
function boundary(serialize) {
  const data=metadataData(),writer=createWireEncoder({types:{...data.protocol.types,...data.protocol.play.toClient.types},root:'packet'});
  let writes=0,parses=0,disposed=0;
  const port=createPacketBoundary({data,state:'play',direction:'toClient',
    createSerializer:()=>({createPacketBuffer:packet=>{writes++;return serialize(packet,writer);},destroy:()=>{disposed++;writer.dispose();}}),
    createDeserializer:()=>({parsePacketBuffer:()=>{parses++;throw new Error('目标包不调用候选parser。');},destroy:()=>{disposed++;}})
  });
  return {port,counts:()=>({writes,parses,disposed})};
}
/** @param {any[]} metadata */
function packet(metadata) {return {name:'entity_metadata',params:{entityId:1,metadata}};}
/** @param {()=>unknown} run */
function mismatch(run) {assert.throws(run,error=>error instanceof PacketBoundaryError&&error.code==='packetParameterMismatch');}

test('旧渐变粉尘serializer的合法长度错误线序被语义核验拒绝，同端口恢复',t=>{
  let stale=true;
  const {port,counts}=boundary((value,writer)=>stale?Buffer.from('58010a12010e3f80000040000000404000003f0000004080000040a0000040c00000ff','hex'):writer.encode(value));
  t.after(()=>port.dispose());
  const value=packet([{key:10,type:'particles',value:[{type:'dust_color_transition',data:{fromRed:1,fromGreen:2,fromBlue:3,toRed:4,toGreen:5,toBlue:6,scale:0.5}}]}]);
  mismatch(()=>port.encode(value));assert.equal(counts().writes,1);
  stale=false;assert.deepEqual(port.encode(value),Buffer.from('58010a12010e3f80000040000000404000004080000040a0000040c000003f000000ff','hex'));
  assert.equal(counts().parses,0);
});

test('候选改写自己的params或包名无法污染候选调用前参考，调用方对象保持隔离',t=>{
  let mutate=true;
  const {port}=boundary((value,writer)=>{if(mutate){value.params.metadata[0].value=2;value.name='echo';return writer.encode({name:'entity_metadata',params:value.params});}return writer.encode(value);});
  t.after(()=>port.dispose());
  const value=packet([{key:0,type:'byte',value:1}]),before=structuredClone(value);
  mismatch(()=>port.encode(value));assert.deepEqual(value,before);
  mutate=false;assert.deepEqual(port.encode(value),Buffer.from('5801000001ff','hex'));
});

test('NaN不同位型按数值比较，负零仍与正零分别核验',t=>{
  let body=Buffer.from('580109037fa00001ff','hex');
  const {port}=boundary(()=>body);t.after(()=>port.dispose());
  const value=packet([{key:9,type:'float',value:NaN}]);
  assert.deepEqual(port.encode(value),body);
  body=Buffer.from('5801090300000000ff','hex');
  mismatch(()=>port.encode(packet([{key:9,type:'float',value:-0}])));
  body=Buffer.from('5801090380000000ff','hex');
  assert.deepEqual(port.encode(packet([{key:9,type:'float',value:-0}])),body);
});

test('NBT Compound键序不改变线值，任意字段值变化仍拒绝',t=>{
  let alter=false;
  const {port}=boundary((value,writer)=>{
    const tree=value.params.metadata[0].value;
    tree.value={b:tree.value.b,a:tree.value.a};
    if(alter)tree.value.a.value=2;
    return writer.encode(value);
  });
  t.after(()=>port.dispose());
  const value=packet([{key:19,type:'compound_tag',value:{type:'compound',value:{a:{type:'byte',value:1},b:{type:'string',value:'x'}}}}]);
  assert.deepEqual(port.decode(port.encode(value)).data.params,value.params);
  alter=true;mismatch(()=>port.encode(value));
});

test('期望从自有wire归一，f32舍入、数字mapper与Optional null可用',t=>{
  const {port}=boundary((value,writer)=>writer.encode(value));t.after(()=>port.dispose());
  const value=packet([{key:9,type:3,value:0.1},{key:2,type:6,value:null},{key:10,type:18,value:[{type:102,data:undefined}]}]);
  const rows=port.decode(port.encode(value)).data.params.metadata;
  assert.equal(rows[0].value,Math.fround(0.1));assert.equal(rows[1].value,undefined);
  assert.equal(rows[2].value[0].type,'trial_spawner_detection');
});

test('metadata条目数量、重复条目线序与终止后的语义不由结构通过替代',t=>{
  let action='drop';
  const {port}=boundary((value,writer)=>{
    if(action==='drop')value.params.metadata.pop();
    if(action==='reverse')value.params.metadata.reverse();
    return writer.encode(value);
  });
  t.after(()=>port.dispose());
  const value=packet([{key:0,type:'byte',value:1},{key:0,type:'byte',value:2}]);
  mismatch(()=>port.encode(value));action='reverse';mismatch(()=>port.encode(value));
  action='keep';assert.deepEqual(port.decode(port.encode(value)).data.params.metadata,value.params.metadata);
});

test('非法参数在候选调用前拒绝，失败后仍接受合法请求',t=>{
  const {port,counts}=boundary((value,writer)=>writer.encode(value));t.after(()=>port.dispose());
  assert.throws(()=>port.encode(packet([{key:0,type:'byte',value:128}])),
    error=>error instanceof PacketBoundaryError&&error.code==='encodeFailed');
  assert.equal(counts().writes,0);
  assert.deepEqual(port.encode(packet([])),Buffer.from('5801ff','hex'));assert.equal(counts().writes,1);
});

test('候选编码时关闭端口阻止迟到结果，重复关闭只销毁各端口一次',()=>{
  /** @type {ReturnType<typeof createPacketBoundary>|undefined} */let closing;
  const {port,counts}=boundary((value,writer)=>{const body=writer.encode(value);closing?.dispose();return body;});closing=port;
  assert.throws(()=>port.encode(packet([])),error=>error instanceof PacketBoundaryError&&error.code==='disposed');
  port.dispose();assert.equal(counts().disposed,2);assert.equal(counts().writes,1);
  assert.throws(()=>port.encode(packet([])),error=>error instanceof PacketBoundaryError&&error.code==='disposed');
});

test('返回编码产物隔离候选Buffer，参考读写不触发候选parser',t=>{
  let body=Buffer.from('5801000001ff','hex');
  const {port,counts}=boundary(()=>body);t.after(()=>port.dispose());
  const output=port.encode(packet([{key:0,type:'byte',value:1}]));body.fill(0);
  assert.deepEqual(output,Buffer.from('5801000001ff','hex'));assert.equal(counts().parses,0);
});
