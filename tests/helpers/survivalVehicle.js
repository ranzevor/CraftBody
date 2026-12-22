import assert from 'node:assert/strict';

/** @typedef {typeof testMounts[number]} TestMount */
export const testMounts=Object.freeze(/** @type {const} */([
  {group:'horse',typeId:53,species:'horse',animal:'马',seat:0.84375},
  {group:'camel',typeId:14,species:'camel',animal:'骆驼',seat:1.4},
  {group:'donkey',typeId:25,species:'donkey',animal:'驴',seat:0.5125},
  {group:'mule',typeId:71,species:'mule',animal:'骡',seat:0.6125},
  {group:'skeleton-horse',typeId:92,species:'skeleton_horse',animal:'骷髅马',seat:0.71875},
  {group:'zombie-horse',typeId:125,species:'zombie_horse',animal:'僵尸马',seat:0.71875}
]));

/** @typedef {import('../../src/contracts/walking.js').Point} Point */
/** @param {import('./survivalGame.js').SurvivalGame} g @param {'boat'|TestMount['species']} kind */
export function vehicleChecks(g,kind){
  const trace=g[kind==='boat'?'boat':'horse']??assert.fail('本场缺少原载具的协议观察。');
  const cargo=trace.typeId===17,species=cargo?'chest_boat':kind;
  const {command,player}=g,filter='type=minecraft:'+species+',tag=cb_'+species,selector='@e['+filter+',limit=1]';
  const rider=async()=>(await g.call('get_game_context',{intent:'player'})).data.player;
  /** @param {string} [entity] @param {'Pos'|'Motion'} [field] */
  async function vector(entity=selector,field='Pos'){
    const line=await command('data get entity '+entity+' '+field);
    const match=line.match(/\[([-+\d.Ee]+)d, ([-+\d.Ee]+)d, ([-+\d.Ee]+)d\]/);
    assert.ok(match,line);
    return {x:Number(match[1]),y:Number(match[2]),z:Number(match[3])};
  }
  /** @param {Point} a @param {Point} b */
  function near(a,b){
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)<0.003,JSON.stringify({a,b}));
  }
  async function identity(){
    const line=await command('data get entity '+selector+' UUID');
    const match=line.match(/\[I;\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\]/);
    assert.ok(match,line);
    const uuid=match.slice(1).map(n=>(Number(n)>>>0).toString(16).padStart(8,'0')).join('');
    assert.equal(trace.uuid?.replaceAll('-','').toLowerCase(),uuid);
    return uuid;
  }
  /** @param {string} uuid */
  async function sameVehicle(uuid){
    assert.equal(await identity(),uuid);
    assert.match(await command('execute as '+player+' on vehicle if entity @s['+filter+']'),/Test passed/);
    assert.equal(trace.passengers.length,1);
    assert.deepEqual(trace.passengers,[trace.localEntityId]);
    const local=await rider(),actual=await vector(player),vehicle=await vector();
    assert.equal(local.riding,true);
    if(cargo){
      const rotation=await command('data get entity '+selector+' Rotation');
      const yaw=Number(rotation.match(/\[([-+\d.Ee]+)f,/)?.[1])*Math.PI/180;
      // 乘客的 NBT Pos 保存载具的 X/Z 和本人的 Y。用服务端实体选择器另行核验实时座位。
      assert.ok(Math.hypot(vehicle.x-actual.x,vehicle.z-actual.z)<0.0001,JSON.stringify({vehicle,actual}));
      const x=vehicle.x-0.15*Math.sin(yaw),z=vehicle.z+0.15*Math.cos(yaw);
      const at=[x,actual.y,z].map(n=>n.toFixed(8)).join(' ');
      assert.match(await command('execute as '+player+' positioned '+at+' if entity @s[distance=..0.0001]'),/Test passed/);
      // 船头同步按整圈的 1/256 量化，座位相对船心的水平投影随之变化。
      assert.ok(Math.hypot(local.position.x-x,local.position.z-z)<0.15*2*Math.PI/256+0.0005,
        JSON.stringify({local:local.position,seat:{x,z}}));
      assert.ok(Math.abs(local.position.y-actual.y)<0.003);
    }else{
      near(local.position,actual);
      assert.ok(Math.hypot(vehicle.x-actual.x,vehicle.z-actual.z)<0.003,JSON.stringify({vehicle,actual}));
    }
    if(kind!=='boat'){
      const seat=testMounts.find(m=>m.species===kind)?.seat??assert.fail('座位未知');
      assert.ok(Math.abs(actual.y-vehicle.y-seat)<0.01,JSON.stringify({kind,vehicle,actual}));
    }
    return vehicle;
  }
  /** 中断结果只能给出已核实的前缀。末包可能仍在回程，等公开角色状态跟上后再独立核对服务器。
   * @param {string} uuid @param {Point} known */
  async function interrupted(uuid,known){
    const last=trace.sent.at(-1);
    assert.ok(last?.name==='vehicle_move');
    assert.ok(known&&trace.sent.some(p=>p.name==='vehicle_move'&&Math.hypot(p.x-known.x,p.y-known.y,p.z-known.z)<0.003));
    await g.wait(async()=>{
      const p=(await rider())?.position;
      if(!p)return false;
      if(cargo){
        const yaw=last.yaw*Math.PI/180;
        return Math.hypot(p.x-last.x+0.15*Math.sin(yaw),p.z-last.z-0.15*Math.cos(yaw))<0.0042;
      }
      return Math.hypot(p.x-last.x,p.z-last.z)<0.003;
    });
    const vehicle=await sameVehicle(uuid);
    near(last,vehicle);
    return vehicle;
  }
  /** @param {Point} before */
  async function stopped(before){
    await g.afterTicks(8);
    const speed=await vector(selector,'Motion');
    assert.ok(Math.hypot(speed.x,speed.z)<0.001&&
      (kind==='boat'?Math.hypot(speed.x,speed.y,speed.z)<0.001:speed.y<=0&&speed.y>=-0.08),JSON.stringify(speed));
    near(await vector(),before);
  }
  async function dismount(){
    if((await rider())?.riding){
      const before=g.wire.dismount;
      const result=await g.call('interact_entity',{intent:'dismount'});
      assert.equal(result.data.dismounted,true,JSON.stringify(result));
      await g.wait(async()=>trace.passengers.length===0&&(await rider()).riding===false);
      assert.equal(g.wire.dismount,before+1);
    }
  }
  // 未乘坐时玩家仍会发送正常的静止位置重报。
  const counters=()=>({player:trace.passengers.length?trace.playerPositions:null,correction:trace.playerCorrections,
    vehicle:trace.vehicleCorrections,dismount:g.wire.dismount,interact:g.wire.interact});
  return {trace,selector,rider,vector,near,identity,sameVehicle,interrupted,stopped,dismount,counters};
}
