import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const folder=resolve(process.argv[2]??'var/recovery/2026-10-14-movement-collision/physics-candidate');
const require=createRequire(resolve(folder,'package/package.json'));
const {Physics,PlayerState}=require(resolve(folder,'package'));
const {Vec3}=require('vec3'),data=require('minecraft-data')('1.21.1');
assert.equal(require(resolve(folder,'package/package.json')).version,'1.11.1');
const world={getBlock(position){const at=position.floored(),blocked=at.x===0&&at.y===0&&at.z===0;return {position:at,type:blocked?data.blocksByName.stone.id:data.blocksByName.air.id,metadata:0,shapes:blocked?[[0.4,0,0.4,1,1,1]]:[]};}};
const controls={forward:false,back:false,left:false,right:false,jump:false,sprint:false,sneak:false};
const bot={version:'1.21.1',entity:{position:new Vec3(0,0,0),velocity:new Vec3(1,0,2),onGround:false,isInWater:false,isInLava:false,isInWeb:false,
  isCollidedHorizontally:false,isCollidedVertically:false,elytraFlying:false,attributes:{},effects:{},yaw:0,pitch:0},
  inventory:{slots:Array(46).fill(null)},jumpTicks:0,jumpQueued:false,fireworkRocketDuration:0};
const physics=Physics(data,world),player=new PlayerState(bot,controls);
physics.simulatePlayer(player,world);
const actual={x:player.pos.x,y:player.pos.y,z:player.pos.z};
const native=JSON.parse(readFileSync(new URL('../reference/movement-collision-inputs-1.21.1.json',import.meta.url),'utf8')).find(row=>row.bounds[0]===-0.3&&row.movement[0]===1&&row.movement[1]===0&&row.movement[2]===2&&row.groups[0]?.[0]?.[0]===0.4);
assert.ok(native);
const reference=JSON.parse(readFileSync(new URL('../../../tests/fixtures/movement-collision-java-1.21.1.json',import.meta.url),'utf8')).find(row=>row.id===native.id);
assert.ok(reference);assert.deepEqual(reference.movement,{x:1,y:0,z:2});
assert.deepEqual(actual,{x:1,y:0,z:0.10000000000000003});
const result={candidate:{name:'prismarine-physics',version:'1.11.1',entries:['Physics','PlayerState','simulatePlayer']},referenceId:native.id,
  input:reference.input,actual,official:reference.movement,defaults:{width:physics.playerHalfWidth*2,height:physics.playerHeight,stepHeight:physics.stepHeight,gravity:physics.gravity}};
if(process.argv[3])writeFileSync(resolve(process.argv[3]),JSON.stringify(result,null,2)+'\n');
process.stdout.write(JSON.stringify({candidate:result.candidate,actual,official:reference.movement})+'\n');
