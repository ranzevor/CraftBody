import test from 'node:test';
import assert from 'node:assert/strict';
import { redstoneConditions, redstoneDataSchema, redstoneMechanism, redstoneParameters, validateRedstoneParameters } from '../src/contracts/redstone.js';
import { compilePublishedPlayerSchema } from './helpers/publishedPlayerSchema.js';
import { aimAtBlock, traceBlockView } from '../src/world/blockInteractionRay.js';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { playerOutputSchema } from '../src/contracts/player-results.js';
import { validatePlayerResult } from '../src/application/playerResults.js';

test('机关参数按操作限定状态、脉冲、档位和模式，公开 Schema 与运行时一致',()=>{
  const validate=compilePublishedPlayerSchema({type:'object',properties:redstoneParameters,additionalProperties:false,
    required:['operation'],allOf:redstoneConditions});
  for(const args of [{operation:'set_state',state:false},{operation:'toggle',hand:'main',face:'up'},
    {operation:'set_delay',delay:4},{operation:'set_mode',mode:'subtract'},{operation:'pulse'},
    {operation:'pulse',count:2,durationMs:500,intervalMs:100}]){
    assert.ok(validate(args));assert.ok(validateRedstoneParameters(args));
  }
  for(const args of [{operation:'set_state'},{operation:'toggle',state:true},{operation:'set_delay',delay:0},
    {operation:'set_delay',delay:1.5},{operation:'set_mode',mode:'add'},{operation:'pulse',count:0},
    {operation:'pulse',durationMs:1},{operation:'set_state',state:true,count:1},{operation:'pulse',intervalMs:20},
    {operation:'pulse',intervalMs:100,count:1},{operation:'pulse',intervalMs:100},{operation:'toggle',face:'all'}]){
    assert.equal(validate(args),false);assert.equal(validateRedstoneParameters(args),false);
  }
});

test('机关结果拒绝跨操作的状态、非法脉冲、伪造原因及未发包却已有确认的结果',()=>{
  const validate=compilePublishedPlayerSchema({...redstoneDataSchema,$defs:{BlockPosition:{type:'object'}}});
  const data={position:{x:0,y:0,z:2},operation:'toggle',before:false,after:true,block:'minecraft:lever',
    hand:'main',face:'up',sentToServer:true,confirmedInteractions:1,completedPulses:0,restored:null,handStatus:'unchanged',reason:null};
  assert.ok(validate(data));
  for(const changes of [{after:1},{operation:'set_delay'},{operation:'set_mode',before:'compare',after:'add'},
    {operation:'set_delay',before:1,after:5},{completedPulses:1},{restored:true},{sentToServer:false},
    {reason:'internalTrace'},{confirmedInteractions:2}])assert.equal(validate({...data,...changes}),false);
});

test('机关和开箱保留独立的受理及终态契约，查询与控制入口可编译完整结果',()=>{
  const accepted={kind:'accepted',operation:{ref:'action',state:'queued'}};
  for(const intent of ['interact','redstone'])assert.deepEqual(validatePlayerResult('operate_block',accepted,intent),accepted);
  const packet={kind:'result',operation:{ref:'action',state:'completed'},outcome:'achieved',
    data:{position:{x:0,y:0,z:2},operation:'set_mode',before:'compare',after:'subtract',block:'minecraft:comparator',
      hand:'main',face:'up',sentToServer:true,confirmedInteractions:1,completedPulses:0,restored:null,handStatus:'unchanged',reason:null}};
  assert.deepEqual(validatePlayerResult('operate_block',packet,'redstone'),packet);
  assert.throws(()=>validatePlayerResult('operate_block',packet,'interact'));
  assert.ok(compilePublishedPlayerSchema(playerOutputSchema('operate_block'))(packet));
  for(const name of ['inspect_operations','control_operations'])compilePublishedPlayerSchema(playerOutputSchema(name));
});

const target={x:0,y:0,z:0};
const air=minecraftBlockRules.stateById(0);
/** @param {import('../src/contracts/block-rules.js').BlockStateRule} rule */
function reader(rule){
  return (/** @type {typeof target} */ p)=>{
    const current=p.x===0&&p.y===0&&p.z===0?rule:air;
    return {stateId:current.stateId,rule:current};
  };
}
test('机关使用 1.21.1 选取轮廓，墙面朝向、按钮深度、门铰链与矮墙均可瞄准',()=>{
  const kinds=new Set();
  for(let id=0;id<minecraftBlockRules.stateCount;id++){
    const rule=minecraftBlockRules.stateById(id),kind=redstoneMechanism(rule.name);
    if(!kind)continue;
    kinds.add(kind);
    const read=reader(rule);
    const planned=aimAtBlock(target,{x:.5,y:1.62,z:-1.5},4.5,read,trig);
    assert.equal(planned.hit?.stateId,id,rule.name+' '+id);
    if(kind==='door'||kind==='trapdoor'){
      const box=minecraftBlockRules.collisionAt(id,target,null).boxes?.[0];
      assert.ok(box&&planned.hit);
      const {x,y,z}=planned.hit.point;
      assert.ok(x>=box.minX-1e-6&&x<=box.maxX+1e-6&&y>=box.minY-1e-6&&y<=box.maxY+1e-6&&z>=box.minZ-1e-6&&z<=box.maxZ+1e-6);
    }else if(kind==='repeater'||kind==='comparator'||kind==='gate'||rule.properties.face==='floor'){
      const hit=traceBlockView({x:.5,y:2,z:.5},0,90,4.5,read,trig).hit;
      const height=kind==='lever'?6:kind==='gate'?(rule.properties.in_wall==='true'?13:16):
        kind==='button'&&rule.properties.powered==='true'?1:2;
      assert.ok(hit&&Math.abs(hit.point.y-height/16)<1e-6,rule.name+' '+id);
    }
  }
  assert.deepEqual([...kinds].sort(),['button','comparator','door','gate','lever','repeater','trapdoor']);
  for(const id of ['minecraft:iron_door','minecraft:iron_trapdoor','minecraft:stone','other:stone_button'])
    assert.equal(redstoneMechanism(id),null);
});
