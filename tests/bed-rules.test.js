import test from 'node:test';
import assert from 'node:assert/strict';
import { planRest } from '../src/rules/bedRules.js';

/** @typedef {Parameters<typeof planRest>[1]} Read */
const foot={x:-8,y:70,z:13},head={x:-7,y:70,z:13};
const beds={bedWorks:true,respawnAnchorWorks:false},anchors={bedWorks:false,respawnAnchorWorks:true};
/** @param {string} part @param {string} [facing] @param {string} [occupied] @param {string} [name] */
function bed(part,facing='east',occupied='false',name='minecraft:light_blue_bed'){
  return {name,properties:{facing,part,occupied}};
}
/** @param {string} charges @returns {Read} */
const anchor=charges=>()=>({name:'minecraft:respawn_anchor',properties:{charges}});

test('四个朝向均保留点击格，点床头和点床尾核实同一对方块',()=>{
  for(const [facing,dx,dz] of /** @type {const} */([['east',1,0],['west',-1,0],['south',0,1],['north',0,-1]])){
    const top={x:foot.x+dx,y:foot.y,z:foot.z+dz};
    for(const target of [foot,top])for(const action of /** @type {const} */(['sleep','set'])){
      const expected=[target,target===foot?top:foot];
      /** @type {Read} */
      const read=p=>{
        assert.deepEqual(p,expected.shift());
        return bed(p.x===top.x&&p.z===top.z?'head':'foot',facing);
      };
      assert.deepEqual(planRest(target,read,{bedWorks:true,respawnAnchorWorks:null},action),
        {ok:true,kind:'bed',action,target,foot,head:top,name:'minecraft:light_blue_bed',facing});
      assert.equal(expected.length,0);
    }
  }
});

test('床的部位、朝向、颜色、占用任一不同都拒绝，两半都占用不能睡觉或设点',()=>{
  for(const other of [bed('foot'),bed('head','west'),bed('head','east','false','minecraft:red_bed'),
    bed('head','east','true'),{name:'minecraft:air',properties:{}}]){
    const result=planRest(foot,p=>p.x===foot.x?bed('foot'):other,beds,'sleep');
    assert.deepEqual(result,{ok:false,reason:'inconsistent_bed'});
  }
  for(const action of /** @type {const} */(['sleep','set'])){
    const result=planRest(head,p=>bed(p.x===head.x?'head':'foot','east','true'),beds,action);
    assert.deepEqual(result,{ok:false,reason:'occupied'});
  }
});

test('维度能力按目标分别读取，未知或明确禁用均不放行，锚充能也受限',()=>{
  const unknown={bedWorks:null,respawnAnchorWorks:null};
  for(const action of /** @type {const} */(['sleep','set'])){
    for(const dimension of [null,unknown,anchors]){
      const result=planRest(foot,p=>{assert.deepEqual(p,foot);return bed('foot');},dimension,action);
      assert.deepEqual(result,{ok:false,reason:dimension===anchors?'wrong_dimension':'unknown'});
    }
  }
  for(const action of /** @type {const} */(['charge','set'])){
    for(const dimension of [null,unknown,beds]){
      assert.deepEqual(planRest(head,anchor('1'),dimension,action),
        {ok:false,reason:dimension===beds?'wrong_dimension':'unknown'});
    }
  }
});

test('重生锚按当前可见充能量区分设点与充能，不预报交互后的层数',()=>{
  const dimension={bedWorks:null,respawnAnchorWorks:true};
  for(let charges=0;charges<=4;charges++){
    const read=anchor(String(charges));
    assert.deepEqual(planRest(head,read,dimension,'set'),charges===0?{ok:false,reason:'uncharged'}:
      {ok:true,kind:'anchor',action:'set',target:head,charges});
    assert.deepEqual(planRest(head,read,dimension,'charge'),charges===4?{ok:false,reason:'fully_charged'}:
      {ok:true,kind:'anchor',action:'charge',target:head,charges});
  }
  for(const value of ['','01','-1','5'])assert.deepEqual(planRest(head,anchor(value),anchors,'set'),{ok:false,reason:'unknown'});
});

test('不替换错误目标，不根据半张床、缺失属性或越界坐标推断可用',()=>{
  const wrong={ok:false,reason:'wrong_target'},unknown={ok:false,reason:'unknown'};
  assert.deepEqual(planRest(head,anchor('1'),anchors,'sleep'),wrong);
  assert.deepEqual(planRest(head,()=>bed('head'),beds,'charge'),wrong);
  assert.deepEqual(planRest(head,()=>({name:'minecraft:stone',properties:{}}),beds,'set'),wrong);
  assert.deepEqual(planRest(head,()=>null,beds,'sleep'),unknown);
  assert.deepEqual(planRest(head,p=>p.x===head.x?bed('head'):null,beds,'sleep'),unknown);
  assert.deepEqual(planRest(head,p=>p.x===head.x?bed('head'):bed('foot','east',''),beds,'set'),unknown);
  assert.deepEqual(planRest(head,()=>({name:'minecraft:red_bed',properties:{}}),beds,'sleep'),unknown);
  assert.deepEqual(planRest({...foot,y:1.5},()=>assert.fail('非整格不应读取。'),beds,'sleep'),unknown);
  const edge={...foot,x:33554431};
  assert.deepEqual(planRest(edge,p=>{assert.deepEqual(p,edge);return bed('foot');},beds,'set'),unknown);
});
