import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPacketBoundary } from '../../src/adapters/minecraft/packetBoundary.js';
import { minecraftEntityTypes } from '../../src/adapters/minecraft/entityTypeData.js';
import { minecraftProtocolData } from '../../src/adapters/minecraft/protocolData.js';
import { crashFixtureWorker } from './survivalRecovery.js';
import { testMounts } from './survivalVehicle.js';
import { childEnvironment, loopback, ownProcess, player, project } from './survivalServer.js';

/** @typedef {import('./survivalServer.js').LocalServer} LocalServer */
/** @typedef {{yaw:number,pitch:number}} RiderView */
/** @typedef {{name:'steer_boat',leftPaddle:boolean,rightPaddle:boolean}|
 * {name:'look',yaw:number,pitch:number,onGround:boolean}|
 * {name:'steer_vehicle',sideways:number,forward:number,jump:number}|
 * {name:'entity_action',entityId:number,actionId:'start_riding_jump'|'stop_riding_jump',jumpBoost:number}|
 * {name:'vehicle_move',x:number,y:number,z:number,yaw:number,pitch:number}} VehicleWrite */
/** @typedef {import('./survivalVehicle.js').TestMount['typeId']} HorseType */
/** @typedef {{typeId:10|17|HorseType,windowOpens:number,localEntityId:number|null,entityId:number|null,uuid:string|null,
 * position:import('../../src/contracts/walking.js').Point|null,
 * passengers:number[],passengersKnown:boolean,sent:VehicleWrite[],received:string[],initialView:RiderView|null,lastView:RiderView|null,
 * playerPositions:number,vehicleCorrections:number,playerCorrections:number}} VehicleTrace */

/** @param {10|17|HorseType} typeId @returns {VehicleTrace} */
function vehicleTrace(typeId){
  return {typeId,position:null,windowOpens:0,localEntityId:null,entityId:null,uuid:null,passengers:[],passengersKnown:false,sent:[],received:[],initialView:null,
    lastView:null,playerPositions:0,vehicleCorrections:0,playerCorrections:0};
}
/** @param {VehicleTrace} trace */
function driving(trace){return trace.localEntityId!==null&&trace.passengers[0]===trace.localEntityId;}

/** 跟踪本场的木船或坐骑，按本人实体编号匹配乘客。每次服务端更新标上已经过转发器的驾驶包数。
 * @param {VehicleTrace} trace @param {{name:string,params:any}} packet */
function observeVehicle(trace,{name,params:p}){
  if(name==='login'||name==='respawn'){
    if(name==='login')trace.localEntityId=p.entityId;
    trace.entityId=null;trace.uuid=null;trace.position=null;trace.passengers=[];trace.passengersKnown=false;trace.initialView=trace.lastView=null;
    return;
  }
  if(name==='spawn_entity'){
    if(p.type!==trace.typeId){
      if(p.entityId===trace.entityId){trace.position=null;trace.entityId=null;trace.uuid=null;trace.passengers=[];trace.passengersKnown=false;}
      return;
    }
    trace.entityId=p.entityId;trace.uuid=p.objectUUID;trace.passengers=[];trace.passengersKnown=false;trace.initialView=null;
  }
  if(name==='set_passengers'&&p.entityId!==trace.entityId&&trace.localEntityId!==null&&p.passengers.includes(trace.localEntityId))
    trace.passengers=trace.passengers.filter(id=>id!==trace.localEntityId);
  if(name==='entity_destroy'){
    if(!p.entityIds.includes(trace.entityId))return;
    trace.entityId=null;trace.uuid=null;trace.position=null;trace.passengers=[];trace.passengersKnown=false;
  }else if(name==='vehicle_move')trace.vehicleCorrections++;
  else if(name==='position')trace.playerCorrections++;
  else if(p.entityId!==trace.entityId)return;
  if(name==='spawn_entity'||name==='entity_teleport')trace.position={x:p.x,y:p.y,z:p.z};
  else if(p.dX!==undefined&&trace.position){
    // 独立还原实体差量。某一轴没有位移时，该轴仍沿用上次绝对位置的精度。
    const {x,y,z}=trace.position;
    /** @param {number} base @param {number} delta */
    const axis=(base,delta)=>delta?(Math.round(base*4096)+delta)/4096:base;
    trace.position={x:axis(x,p.dX),y:axis(y,p.dY),z:axis(z,p.dZ)};
  }
  if(name==='set_passengers'){
    const was=driving(trace);
    trace.passengers=[...p.passengers];trace.passengersKnown=true;
    if(!was&&driving(trace))trace.initialView=trace.lastView;
  }
  const values=name==='set_passengers'?trace.passengers:name==='entity_velocity'?[p.velocity.x,p.velocity.y,p.velocity.z]:
    [p.x??p.dX,p.y??p.dY,p.z??p.dZ,p.yaw??p.headYaw,p.pitch,p.flags?._value];
  if(name==='entity_update_attributes')for(const entry of p.properties)
    if(entry.key==='generic.movement_speed'||entry.key==='generic.jump_strength'||entry.key==='generic.scale')values.push(entry.key,entry.value);
  if(name==='entity_metadata')for(const entry of p.metadata)if([6,9,16,17,18,19].includes(entry.key))values.push(entry.key,entry.type,entry.value);
  if(trace.received.length>=128)trace.received.shift();
  trace.received.push([trace.sent.length,name,trace.entityId,...values.filter(v=>v!==undefined)].join(' '));
}

/** @typedef {(x:number,y:number,z:number,id:number)=>void} Change */
/** @typedef {{player:number|null,targets:number[],hits:number[],deaths:number[],cows:Set<number>,
 * shots:{id:number,type:number}[],impacts:{target:number,direct:number}[]}} CombatTrace */
/** 对照测试格的原版光照、睡眠位置、载具乘客和拾取输入。
 * @param {import('node:net').Socket} server @param {{sky:number|null,above:number|null,block:number|null,updates:number}} light
 * @param {null|{active:boolean,events:string[],watchLayout:boolean,menu:string[]}} rest @param {VehicleTrace|null} vehicle
 * @param {{block:Change|null}} movement @param {CombatTrace|null} melee */
function observeFixtureInputs(server,light,rest,vehicle,movement,melee){
  const packets=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData});
  server.once('close',()=>packets.dispose());
  let input=Buffer.alloc(0);
  server.on('data',bytes=>{
    try{accept(bytes);}
    catch{light.updates=-1;server.destroy();}
  });
  /** @param {Buffer} bytes */
  function accept(bytes){
    input=Buffer.concat([input,bytes]);
    while(input.length){
      let off=0,size=0;
      for(;;){
        if(off>=input.length)return;
        assert.ok(off<3);
        const byte=input[off];
        size|=(byte&127)<<(7*off++);
        if(byte<128)break;
      }
      if(input.length<size+off)return;
      const frame=input.subarray(off,off+size);
      input=input.subarray(off+size);
      if(movement.block&&(frame[0]===0x09||frame[0]===0x49)){
        const {name,params}=packets.decode(frame).data;
        if(name==='block_change'){
          const {x,y,z}=params.location;
          movement.block(x,y,z,params.type);
        }else if(name==='multi_block_change'){
          const {x,y,z}=params.chunkCoordinates;
          for(const change of params.records)
            movement.block(x*16+((change>>8)&15),y*16+(change&15),z*16+((change>>4)&15),change>>>12);
        }
      }
      if(melee&&(frame[0]===0x2b||rest?.active&&(frame[0]===0x01||frame[0]===0x1a||frame[0]===0x1f||frame[0]===0x42))){
        const {name,params}=packets.decode(frame).data;
        if(name==='login'){melee.player=params.entityId;melee.cows.clear();}
        if(name==='spawn_entity'&&minecraftEntityTypes.typeById(params.type).name==='minecraft:cow')
          melee.cows.add(params.entityId);
        if(name==='entity_destroy')for(const id of params.entityIds)melee.cows.delete(id);
        if(name==='spawn_entity'&&melee.player!==null&&params.objectData===melee.player&&[4,99,109,41].includes(params.type))
          melee.shots.push({id:params.entityId,type:params.type});
        if(name==='damage_event'&&melee.player!==null&&params.sourceCauseId===melee.player+1&&
          melee.shots.some(s=>s.id+1===params.sourceDirectId))melee.impacts.push({target:params.entityId,direct:params.sourceDirectId-1});
        if(name==='damage_event'&&melee.player!==null&&params.sourceCauseId===melee.player+1&&
          params.sourceDirectId===melee.player+1&&params.sourcePosition==null)melee.hits.push(params.entityId);
        if(name==='entity_status'&&params.entityStatus===3)melee.deaths.push(params.entityId);
      }
      if(vehicle&&rest?.active&&frame[0]===0x33)vehicle.windowOpens++;
      if(vehicle&&(frame[0]===0x2b||rest?.active&&
        [0x01,0x2e,0x2f,0x30,0x31,0x40,0x42,0x47,0x48,0x58,0x5a,0x5f,0x70,0x75].includes(frame[0])))
        observeVehicle(vehicle,packets.decode(frame).data);
      if(rest?.active&&frame[0]===0x13&&frame[1]!==0){
        let at=2;
        while(at<frame.length&&(frame[at++]&128)){}
        if(rest.events.length>=32)rest.events.shift();
        rest.events.push('slots '+frame[at]);
        if(rest.watchLayout){
          /** @type {{items:{itemCount:number}[],stateId:number,carriedItem:{itemCount:number}}} */
          const {items,stateId,carriedItem}=packets.decode(frame).data.params;
          const layout=items.flatMap((s,i)=>s.itemCount?[i+'='+s.itemCount]:[]).join(',');
          if(rest.menu.length<64)rest.menu.push('full '+stateId+' cursor '+carriedItem.itemCount+' '+layout);
          if(rest.events.length>=32)rest.events.shift();
          rest.events.push('layout '+layout);
        }
      }
      if(rest?.active&&rest.watchLayout&&frame[0]===0x15&&rest.menu.length<64){
        const {stateId,windowId,slot,item}=packets.decode(frame).data.params;
        rest.menu.push('set '+stateId+' '+windowId+'/'+slot+'='+item.itemCount);
      }
      if(rest?.active&&[0x40,0x64,0x58,0x03,0x5f,0x6f,0x5c,0x14].includes(frame[0])){
        const {name,params}=packets.decode(frame).data;
        const record=(/** @type {string} */event)=>{if(rest.events.length>=32)rest.events.shift();rest.events.push(event);};
        if(name==='craft_progress_bar')record('setting '+params.property+' '+params.value);
        if(name==='collect')record('collect '+params.collectedEntityId+' '+params.collectorEntityId+' '+params.pickupItemCount);
        if(name==='experience')record('xp '+params.level+' '+params.experienceBar+' '+params.totalExperience);
        if(name==='set_passengers')record('riders '+params.entityId+' '+params.passengers.join(','));
        if(name==='position')record('p '+[params.x,params.y,params.z,params.flags._value].join(','));
        if(name==='update_time')record('t '+String(params.time));
        if(name==='animation'&&params.animation===2)record('wake');
        if(name==='entity_metadata')for(const entry of params.metadata){
          if(entry.key===9&&entry.type==='boolean'&&entry.value===true)record('bite '+params.entityId);
          if(entry.key===8&&entry.type==='byte')record('use '+params.entityId+' '+(entry.value&3));
          if(entry.key===6&&entry.type==='pose')record('pose '+entry.value);
          if(entry.key===14&&entry.type==='optional_block_pos')record(entry.value?'bed':'clear');
        }
      }
      const column=frame[0]===0x27&&frame.length>=9&&frame.readBigUInt64BE(1)===0n;
      if(!column&&!(frame[0]===0x2a&&frame[1]===0&&frame[2]===0))continue;
      const raw=packets.decode(frame).data.params;
      /** @param {'block'|'sky'} kind @param {number} y @param {number|null} previous */
      function at(kind,y,previous){
        const mask=raw[kind+'LightMask'][0]??0n,empty=raw['empty'+(kind==='sky'?'Sky':'Block')+'LightMask'][0]??0n;
        const index=Math.floor((y+64)/16)+1,bit=1n<<BigInt(index);
        if(empty&bit)return 0;
        if(!(mask&bit))return column?null:previous;
        const ordinal=(mask&(bit-1n)).toString(2).split('1').length-1;
        const byte=raw[kind+'Light'][ordinal][((y%16)*256+10*16+8)/2];
        return byte&15;
      }
      light.sky=at('sky',17,light.sky);light.above=at('sky',18,light.above);
      light.block=at('block',17,light.block);light.updates++;
    }
  }
}

/** 仅转发本次独占专服的未压缩帧。按 767 的固定编号独立计数，不改写、补发或合成回包。
 * @param {number} port @param {boolean} watchLight @param {boolean} watchRest @param {boolean|'chest_boat'} [watchBoat] @param {HorseType} [watchHorse] @param {boolean} [watchMelee] */
export async function observeConnection(port,watchLight,watchRest,watchBoat=false,watchHorse,watchMelee=false){
  /** @type {CombatTrace|null} */
  const melee=watchMelee?{player:null,targets:[],hits:[],deaths:[],cows:new Set(),shots:[],impacts:[]}:null;
  const boat=watchBoat?vehicleTrace(watchBoat==='chest_boat'?17:10):null,horse=watchHorse?vehicleTrace(watchHorse):null;
  const vehicle=boat??horse;
  const rest={active:false,expectedHand:0,watchLayout:false,menu:/** @type {string[]} */([]),events:/** @type {string[]} */([])};
  const light=/** @type {{sky:number|null,above:number|null,block:number|null,updates:number}} */({sky:null,above:null,block:null,updates:0});
  const wire={use:0,release:0,beacon:0,cut:0,trade:0,configure:0,book:0,bookOff:0,click:0,chat:0,drop:0,stats:0,close:0,place:0,interact:0,attack:0,wake:0,dismount:0,dig:0,select:0,main:0,off:0};
  const timing={usedAt:0,releasedAt:0};
  const movement={changes:0,x:NaN,y:NaN,z:NaN,maxX:-Infinity,block:/** @type {Change|null} */(null),
    observe:/** @type {null|((point:import('../../src/contracts/walking.js').Point)=>void)} */(null)};
  /** @type {Set<import('node:net').Socket>} */const sockets=new Set();
  /** @type {import('node:net').Socket|null} */let paused=null;
  let connections=0,stopAt=Infinity,monitor=false,invalid=false,stopPacket=-1;
  const relay=createServer(client=>{
    connections++;
    const server=createConnection({host:'127.0.0.1',port});
    for(const socket of [client,server]){
      sockets.add(socket);socket.setNoDelay(true);
      socket.once('error',()=>socket.destroy());
      socket.once('close',()=>{sockets.delete(socket);(socket===client?server:client).destroy();});
    }
    let input=Buffer.alloc(0),first=true;
    client.on('data',bytes=>{
      input=Buffer.concat([input,bytes]);
      while(input.length){
        let size=0,index=0;
        for(;;){
          if(index>=3){invalid=true;client.destroy();return;}
          if(index===input.length)return;
          const value=input[index++];
          size|=(value&127)<<((index-1)*7);
          if(value<128)break;
        }
        if(input.length<index+size)return;
        const frame=input.subarray(index,index+size);
        input=input.subarray(index+size);
        if(first){
          if(frame[0]!==0||frame[1]!==0xff||frame[2]!==0x05)invalid=true;
          first=false;
        }
        if(vehicle&&frame[0]===0x1b&&frame.length===34){
          const yaw=frame.readFloatBE(25),pitch=frame.readFloatBE(29);
          if(!Number.isFinite(yaw)||!Number.isFinite(pitch))invalid=true;
          vehicle.lastView={yaw,pitch};
          if(driving(vehicle)&&!vehicle.sent.length)vehicle.initialView=vehicle.lastView;
        }
        if(!monitor)continue;
        if(frame[0]===stopPacket){server.pause();paused=server;stopPacket=-1;}
        switch(frame[0]){
          case 0x1a:
          case 0x1b:{
            if(vehicle)vehicle.playerPositions++;
            if(frame.length!==(frame[0]===0x1a?26:34)){invalid=true;break;}
            const x=frame.readDoubleBE(1),y=frame.readDoubleBE(9),z=frame.readDoubleBE(17);
            if(![x,y,z].every(Number.isFinite)){invalid=true;break;}
            if(movement.x!==x||movement.y!==y||movement.z!==z)movement.changes++;
            Object.assign(movement,{x,y,z,maxX:Math.max(movement.maxX,x)});
            movement.observe?.({x,y,z});
            break;
          }
          case 0x1c:{
            if(!vehicle)break;
            if(frame.length!==10||frame[9]>1){invalid=true;break;}
            const yaw=frame.readFloatBE(1),pitch=frame.readFloatBE(5);
            if(!Number.isFinite(yaw)||!Number.isFinite(pitch)){invalid=true;break;}
            if(driving(vehicle)){
              if(!vehicle.sent.length)vehicle.initialView=vehicle.lastView;
              vehicle.sent.push({name:'look',yaw,pitch,onGround:frame[9]===1});
            }
            vehicle.lastView={yaw,pitch};
            break;
          }
          case 0x14:
            wire.book++;
            if(frame[1]===40)wire.bookOff++;
            else if(frame[1]>8)invalid=true;
            break;
          case 0x39:
            timing.usedAt=performance.now();
            wire.use++;
            if(frame[1]===0)wire.main++;else if(frame[1]===1)wire.off++;else invalid=true;
            break;
          case 0x24:
            if(frame[1]===5){wire.release++;timing.releasedAt=performance.now();}
            else wire.dig++;
            break;
          case 0x06: wire.chat++;break;
          case 0x09:
            if(frame[1]===1)wire.stats++;
            break;
          case 0x2d:
            if(frame.length!==2&&frame.length!==3||frame[1]>=128&&(frame.length!==3||frame[2]!==1)||
              frame[1]<128&&frame.length!==2)invalid=true;
            wire.trade++;break;
          case 0x0d:
            if(frame.length!==3||frame[1]===0||frame[2]>=128)invalid=true;
            if(watchRest&&rest.active){
              if(rest.events.length>=32)rest.events.shift();
              rest.events.push('cut '+frame[2]);
            }
            wire.cut++;break;
          case 0x0e:
            if(rest.watchLayout&&rest.menu.length<64){
              let pos=2,state=0,shift=0;
              for(;pos<frame.length;shift+=7){
                const value=frame[pos++];state|=(value&127)<<shift;
                if(!(value&128))break;
              }
              rest.menu.push('click '+state+' '+frame[1]+'/'+frame.readInt16BE(pos)+' button '+frame[pos+2]);
            }
            if(frame[1]===0){
              let slot=2;
              while(slot<frame.length&&(frame[slot++]&128)){}
              if(frame[slot+3]===4){
                if(frame[slot+2]!==0||frame.readInt16BE(slot)<9||frame.readInt16BE(slot)>44||
                  frame[slot+4]!==0||frame[slot+5]!==0||frame.length!==slot+6)invalid=true;
                wire.drop++;
              }
            }
            if(++wire.click===stopAt){server.pause();paused=server;}
            break;
          case 0x0f: wire.close++;break;
          case 0x10:
            if(frame.length!==4||frame[1]>8||!frame[2]||frame[3]>1)invalid=true;
            if(watchRest&&rest.active){
              if(rest.events.length>=32)rest.events.shift();
              rest.events.push('configure '+frame[1]+' '+frame[3]);
            }
            wire.configure++;break;
          case 0x16:{
            let offset=1;
            while(offset<frame.length&&frame[offset++]>=128){}
            if(melee){
              // 近战用攻击分支，线上没有手位字段。目标编号必须与服务端反馈对应。
              if(offset>6||frame.length!==offset+2||frame[offset]!==1||frame[offset+1]!==0)invalid=true;
              let target=0;
              for(let i=1;i<offset&&i<=5;i++)target|=(frame[i]&127)<<((i-1)*7);
              melee.targets.push(target);wire.attack++;break;
            }
            if(offset>6||frame.length!==offset+3||frame[offset]!==0||(rest.expectedHand!==0&&rest.expectedHand!==1)||
              frame[offset+1]!==rest.expectedHand||frame[offset+2]!==0)invalid=true;
            if(watchRest){rest.events.length=0;rest.events.push('interact');}
            wire.interact++;
            break;
          }
          case 0x25:{
            let offset=1;
            let entityId=0,shift=0,continued=true;
            while(continued&&offset<frame.length&&shift<=28){
              const value=frame[offset++];entityId|=(value&127)<<shift;continued=value>=128;shift+=7;
            }
            if(continued||offset>=frame.length){invalid=true;break;}
            const actionId=frame[offset];
            if(actionId===2){
              if(frame.length!==offset+2||frame[offset+1]!==0)invalid=true;
              wire.wake++;
            }else if(actionId===5||actionId===6){
              const jumpBoost=frame[offset+1];
              if(!vehicle||!horse||!driving(vehicle)||frame.length!==offset+2||jumpBoost>100||actionId===6&&jumpBoost!==0)invalid=true;
              else vehicle.sent.push({name:'entity_action',entityId,
                actionId:actionId===5?'start_riding_jump':'stop_riding_jump',jumpBoost});
            }
            break;
          }
          case 0x1e:{
            if(!vehicle)break;
            if(frame.length!==33||!driving(vehicle)){invalid=true;break;}
            const x=frame.readDoubleBE(1),y=frame.readDoubleBE(9),z=frame.readDoubleBE(17);
            const yaw=frame.readFloatBE(25),pitch=frame.readFloatBE(29);
            if(![x,y,z,yaw,pitch].every(Number.isFinite)){invalid=true;break;}
            vehicle.sent.push({name:'vehicle_move',x,y,z,yaw,pitch});
            break;
          }
          case 0x1f:
            if(horse){invalid=true;break;}
            if(!boat)break;
            if(frame.length!==3||frame[1]>1||frame[2]>1||!driving(boat)){invalid=true;break;}
            boat.sent.push({name:'steer_boat',leftPaddle:frame[1]===1,rightPaddle:frame[2]===1});
            break;
          case 0x26:
            if(vehicle&&frame.length===10&&frame[9]===0){
              const sideways=frame.readFloatBE(1),forward=frame.readFloatBE(5);
              const impulse=Math.fround(0.98);
              if(!driving(vehicle)||![-impulse,0,impulse].includes(forward)||
                ![-impulse,0,impulse].includes(sideways)||sideways!==0&&(horse||forward!==0)){invalid=true;break;}
              vehicle.sent.push({name:'steer_vehicle',sideways,forward,jump:frame[9]});
              break;
            }
            if(frame.length!==10||frame.readFloatBE(1)!==0||frame.readFloatBE(5)!==0||frame[9]!==2)invalid=true;
            wire.dismount++;
            break;
          case 0x38: wire.place++;break;
          case 0x2e: wire.beacon++;break;
          case 0x2f: wire.select++;break;
        }
      }
    });
    if(watchLight||watchRest||vehicle||melee)observeFixtureInputs(server,light,watchRest||vehicle||melee?rest:null,vehicle,movement,melee);
    client.pipe(server);server.pipe(client);
  });
  const local=await loopback(relay);
  function resume(){stopPacket=-1;stopAt=Infinity;paused?.resume();paused=null;}
  return {connections:()=>connections,wire,timing,movement,light,rest,boat,horse,melee,port:local,
    /** @param {import('../../src/contracts/walking.js').Point} position */
    begin(position){
      assert.equal(invalid,false);
      // 监测开始之前登录回包已同步脚位，首个相同坐标的周期报告没有产生位移。
      const {x,y,z}=position;
      assert.ok([x,y,z].every(Number.isFinite));
      Object.assign(movement,{x,y,z});
      monitor=true;rest.active=true;
    },
    /** @param {number} n */
    holdAfterClick(n){
      assert.ok(Number.isSafeInteger(n)&&n>0&&stopAt===Infinity&&stopPacket===-1&&!paused);
      stopAt=wire.click+n;
      return resume;
    },
    /** @param {'chat'|'use'|'book'|'place'|'cut'|'configure'|'interact'|'attack'|'release'|'trade'} kind */
    holdAfter(kind){
      assert.ok(stopAt===Infinity&&stopPacket===-1&&!paused);
      stopPacket=kind==='release'?0x24:kind==='trade'?0x2d:kind==='interact'||kind==='attack'?0x16:kind==='chat'?0x06:kind==='book'?0x14:kind==='place'?0x38:kind==='cut'?0x0d:kind==='configure'?0x10:0x39;
      return resume;
    },
    async close(){
      resume();
      for(const socket of sockets)socket.destroy();
      await new Promise(/** @param {(value?:void)=>void} done */done=>relay.close(()=>done()));
      assert.equal(invalid,false,'未读到合法的 767 游戏帧。');
    }
  };
}

/** @param {()=>unknown} condition @param {number} [timeoutMs] */
export async function wait(condition,timeoutMs=8000){
  const end=performance.now()+timeoutMs;
  while(!await condition()){
    if(performance.now()>=end)throw new Error('等待服务端状态超时。'+String(condition).slice(0,160));
    await sleep(40);
  }
}

/** 行回调的异常不能越过拥有专服和租约的异步调用链。
 * @param {NodeJS.ReadableStream} input @param {(value:any)=>void} receive @param {(error:Error)=>void} reject */
export function receiveMcpMessages(input,receive,reject){
  const lines=createInterface({input});
  let invalid=false;
  function fail(){
    if(invalid)return;
    invalid=true;
    reject(new Error('正式 CLI 的标准输出包含无效 MCP 消息。'));
  }
  lines.on('error',fail);
  lines.on('line',line=>{
    if(invalid)return;
    let frame;
    try{frame=JSON.parse(line);}
    catch{fail();return;}
    if(!frame||frame.jsonrpc!=='2.0'||Array.isArray(frame)||
       (typeof frame.method!=='string'&&(!Object.hasOwn(frame,'id')||Object.hasOwn(frame,'result')===Object.hasOwn(frame,'error')))){
      fail();return;
    }
    try{receive(frame);}catch{fail();}
  });
}

/** 出生和传送时可能有连续校正。只对明确在分派前被拒绝的无副作用读取重查，等待下一游戏帧。
 * @param {(method:string,params:object,key?:string)=>Promise<any>} rpc
 * @param {string} name @param {object} args @param {string} [key] */
export async function callSurvivalTool(rpc,name,args,key){
  const readOnly=key===undefined&&(['get_game_context','inspect_inventory'].includes(name)||
    name==='inspect_operations'&&'intent' in args&&args.intent==='status'&&!('acknowledgeTerminal' in args));
  for(let attempt=0;;attempt++){
    const {structuredContent:answer}=await rpc('tools/call',{name,arguments:args},key);
    if(!answer||answer.error||answer.kind==='rejected'){
      if(attempt<3&&readOnly&&answer?.kind==='rejected'&&answer.error?.code==='SESSION_CHANGED'&&answer.error.retry==='safe'){
        await sleep(50);
        continue;
      }
      throw new Error(name+' '+JSON.stringify(args)+' '+JSON.stringify(answer));
    }
    return answer;
  }
}

/** @param {LocalServer} server @param {number} port @param {string} label */
async function stdio({directory},port,label){
  const config=join(directory,'client-'+label+'.json');
  const events=label==='events'||label==='recovery',bots=[{name:'Tester',username:player,autoConnect:true}];
  if(label==='events')bots.push({name:'Reader',username:'CraftBody_Event',autoConnect:true});
  /** @type {any[]} */const updates=[];
  await writeFile(config,JSON.stringify({schemaVersion:1,minecraft:{host:'127.0.0.1',port,gameVersion:'1.21.1',auth:'offline'},
    bots,mcp:{allowedBotNames:bots.map(bot=>bot.name),defaultBotName:'Tester'},
    workers:{startupTimeoutMs:30000,restartOnCrash:label==='recovery'},web:{enabled:false}}),{flag:'wx'});
  const child=spawn(process.execPath,['bin/craftbody.js','--config',config],{cwd:project,env:childEnvironment(directory),windowsHide:true});
  const owner=ownProcess(child);
  /** @type {Map<string,{done:(value:any)=>void,fail:(cause:Error)=>void}>} */const waiting=new Map();
  let id=0,err='',ended=false;
  child.stderr.on('data',bytes=>{err=(err+bytes.toString()).slice(-500);});
  /** @type {Error|null} */let protocolFailure=null;
  receiveMcpMessages(child.stdout,response=>{
    if(response.method==='notifications/resources/updated'){
      assert.ok(events&&response.id===undefined&&updates.length<64);
      updates.push(response.params);return;
    }
    const entry=waiting.get(response.id);
    if(!entry)return;
    if(response.error)entry.fail(new Error(JSON.stringify(response.error)));
    else entry.done(response.result);
  },failure=>{
    protocolFailure=failure;
    end();
  });
  function end(){
    ended=true;
    for(const request of waiting.values())request.fail(protocolFailure??new Error('正式 CLI 提前退出。'+err));
  }
  void owner.closed.then(end,end);
  /** @param {string} method @param {object} params @param {string} [key] @returns {Promise<any>} */
  function rpc(method,params,key='p'+ ++id){
    if(protocolFailure)throw protocolFailure;
    assert.ok(!ended&&!waiting.has(key),'MCP 会话已结束或请求仍在途。'+err);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>fail(new Error('MCP 未响应。'+method+' '+err)),40000);
      function close(){clearTimeout(timer);waiting.delete(key);}
      /** @param {Error} error */
      function fail(error){close();reject(error);}
      waiting.set(key,{done:value=>{close();resolve(value);},fail});
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:key,method,params})+'\n');
    });
  }
  /** @param {string} name @param {object} args @param {string} [key] */
  function call(name,args,key){return callSurvivalTool(rpc,name,args,key);}
  /** @param {string} name @param {object} args @param {string} [key] @returns {Promise<string>} */
  async function start(name,args,key){
    const reply=await call(name,args,key);
    assert.equal(reply.kind,'accepted',JSON.stringify(reply));
    assert.ok(reply.operation.ref);
    return reply.operation.ref;
  }
  /** @param {string} operationRef @param {number} [timeoutMs] */
  async function done(operationRef,timeoutMs=15000){
    let state;
    await wait(async()=>{
      state=(await call('inspect_operations',{intent:'status',operationRef})).data.operation;
      assert.equal(state.ref,operationRef);
      return state.outcome!==undefined;
    },timeoutMs);
    return state;
  }
  /** @param {string} key */
  async function recover(key){
    const uri='craftbody://request/'+encodeURIComponent(JSON.stringify(key));
    const result=await rpc('resources/read',{uri});
    const record=JSON.parse(result.contents[0].text);
    assert.equal(record.requestId,key);assert.equal(record.acceptance.status,'recorded');
    return record.acceptance.operation;
  }
  async function connect(){
    const capabilities=events?{experimental:{craftbodyEvents:{version:1}}}:{};
    const handshake=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities,clientInfo:{name:'survival',version:'1'}});
    if(events)assert.equal(handshake.capabilities.resources.subscribe,true);
    assert.equal(handshake.protocolVersion,'2025-06-18');
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
    let connection;
    try{
      await wait(async()=>{
        connection=(await call('get_game_context',{intent:'roles'})).data.roles[0];
        if(['isolated','disposed'].includes(connection.state))throw new Error('测试角色已经停止。');
        return connection.ready;
      },45000);
    }catch(error){throw new Error('角色未就绪。'+JSON.stringify(connection)+' '+err+' '+String(error),{cause:error});}
    assert.equal((await call('get_game_context',{intent:'connection'})).data.ready,true);
    const state=(await call('get_game_context',{intent:'player'})).data.player;
    assert.equal(state.gameMode,'survival');
    return state.position;
  }
  /** @param {boolean} completed */
  async function close(completed){
    const pending=completed&&label.endsWith('-unknown');
    try{
      await owner.stop('',pending?1:0);
      if(protocolFailure)throw protocolFailure;
      if(pending)assert.match(err,/CraftBody服务未正常结束：failed/);
      else if(completed&&label==='recovery')
        assert.equal(err,'CraftBody正在重启角色进程：Tester [workerRestarting]\nCraftBody已重启角色进程：Tester [workerRestarted]\n');
      else assert.equal(err,'');
    }catch(error){throw new Error('CLI 退出检查失败。'+String(error)+' '+err,{cause:error});}
  }
  /** @param {string} name @param {object} args @param {string} key */
  async function unconfirmed(name,args,key){
    const {structuredContent:answer}=await rpc('tools/call',{name,arguments:args},key);
    assert.equal(answer?.kind,'result',JSON.stringify(answer));assert.equal(answer.outcome,'unknown');
    assert.equal(answer.error?.code,'EFFECT_UNCONFIRMED');assert.equal(answer.error.retry,'inspect_first');
    return answer;
  }
  let disrupted=false;
  async function crashWorker(){
    assert.equal(label,'recovery');assert.ok(!ended&&!disrupted);
    disrupted=true;await crashFixtureWorker(child,directory);
  }
  /** @param {'read'|'subscribe'|'unsubscribe'} action @param {string} uri @param {string} [cursor] */
  function eventResource(action,uri,cursor){
    assert.ok(events);
    return rpc('resources/'+action,{uri,...(cursor?{_meta:{craftbodyCursor:cursor}}:{})});
  }
  return {call,start,done,recover,connect,close,unconfirmed,crashWorker,eventResource,updates};
}

/** @typedef {Awaited<ReturnType<typeof stdio>> & Pick<Awaited<ReturnType<typeof observeConnection>>,'connections'|'holdAfterClick'|'holdAfter'|'wire'|'timing'|'movement'|'light'|'rest'|'boat'|'horse'|'melee'>} SurvivalClient */
/** @param {LocalServer} server @param {string} label @param {(c:SurvivalClient)=>Promise<void>} run */
export async function withPlayer(server,label,run){
  const horseGroup=label.endsWith('-jump')?label.slice(0,-5):label;
  const relay=await observeConnection(server.port,label==='crops'||label==='perception'||label==='upstream'||label==='lighting'||label==='lighting-unknown',label==='rest'||label==='fishing'||label==='sustain'||label==='sustain-unknown'||label==='mount'||label==='rail'||label==='pickup'||label==='beacon'||label==='cutting'||label==='cutting-unknown'||label==='crafter'||label==='crafter-unknown',label==='chest-boat'?'chest_boat':label==='boat',testMounts.find(m=>m.group===horseGroup)?.typeId,label==='melee'||label==='melee-unknown'||label==='launcher'||label==='launcher-unknown'||label==='launcher-start-unknown');
  try{
    const client=await stdio(server,relay.port,label);
    let completed=false;
    /** @type {unknown} */let original;
    try{
      const initialPosition=await client.connect();
      relay.begin(initialPosition);
      await run({...client,connections:relay.connections,wire:relay.wire,rest:relay.rest,boat:relay.boat,horse:relay.horse,melee:relay.melee,light:relay.light,timing:relay.timing,movement:relay.movement,holdAfterClick:relay.holdAfterClick,holdAfter:relay.holdAfter});
      completed=true;
    }catch(error){original=error;throw error;}
    finally{
      try{await client.close(completed);}
      catch(error){
        if(!original)throw error;
        process.stderr.write('CLI 收尾异常。'+String(error)+'\n');
      }
    }
  }finally{await relay.close();}
}
