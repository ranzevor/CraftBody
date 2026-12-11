import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { createBotSession } from '../src/sessions/botSession.js';
import { createSocketConnector } from '../src/adapters/minecraft/socketConnector.js';
import { createFrameTransport } from '../src/adapters/minecraft/frameTransport.js';


test('S2 实际TCP组合：压缩切换即时回复，两会话取消与资源收尾隔离',{timeout:10000},async()=>{
  const serverClock=createMonotonicClock();
  /** @type {Set<import('node:net').Socket>} */const peers=new Set();
  /** @type {ReturnType<typeof createFrameTransport>[]} */const serverFrames=[];
  /** @type {string[]} */const failures=[];
  const server=createServer(socket=>{
    peers.add(socket);socket.on('error',()=>{});
    const transport=createFrameTransport({clock:serverClock,onError:error=>{failures.push(error.code);socket.destroy();},onPacket:async body=>{
      const name=body.toString('utf8');
      if(name==='start') {
        socket.write(await transport.encode(Buffer.from('compression')));
        transport.setCompressionThreshold(0);
        socket.write(await transport.encode(Buffer.from('challenge')));
      } else if(name==='ready')socket.write(await transport.encode(Buffer.from('accepted')));
      else if(name==='ping')socket.write(await transport.encode(Buffer.from('pong')));
      else throw new Error('组合夹具收到错误包体。');
    }});
    serverFrames.push(transport);
    socket.on('data',bytes=>transport.decode(bytes));
    socket.once('close',()=>{transport.cancel();peers.delete(socket);});
  });
  await new Promise(/** @param {(value?:void)=>void} resolve */(resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const endpoint=server.address();assert.ok(endpoint&&typeof endpoint==='object');
  if(!endpoint||typeof endpoint==='string')throw new Error('本机端点未知。');
  const port=endpoint.port;
  /** @type {ReturnType<typeof body>[]} */const bodies=[];
  function body() {
    const clock=createMonotonicClock();
    /** @type {import('node:net').Socket|null} */let socket=null;
    /** @type {ReturnType<typeof createSocketConnector>|null} */let connector=null;
    /** @type {ReturnType<typeof createFrameTransport>|null} */let transport=null;
    let resolveReady=()=>{};
    /** @type {(error:Error)=>void} */let rejectReady=()=>{};
    const ready=new Promise(/** @param {(value?:void)=>void} resolve */(resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
    void ready.catch(()=>{});
    let resolvePong=()=>{};
    const pong=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{resolvePong=resolve;});
    let disconnects=0;
    const session=createBotSession({sessionRef:'same-session',connectionKey:'fixture',clock,connectTimeoutMs:3000,cleanupTimeoutMs:1000,
      driver:{createConnection:options=>{
        const frame=createFrameTransport({clock,onError:error=>{failures.push(error.code);session.disconnect('transportError');},onPacket:async bytes=>{
          if(options.context.signal.aborted)return;
          const name=bytes.toString('utf8');
          if(name==='compression') {
            frame.setCompressionThreshold(0);
            const encoded=await frame.encode(Buffer.from('ready'));
            if(!options.context.signal.aborted)write(encoded);
          } else if(name==='accepted') {
            options.onReady({dimensionEpoch:options.initialDimensionEpoch,executionGeneration:options.initialExecutionGeneration,dimensionRef:'synthetic-world',synchronized:{rules:true,world:true,player:true,position:true,inventory:true}});
            resolveReady();
          } else if(name==='pong')resolvePong();
          else if(name!=='challenge')throw new Error('组合夹具收到错误包体。');
        }});
        transport=frame;
        const connection=createSocketConnector({context:options.context,host:'127.0.0.1',port,cleanupTimeoutMs:1000,
          isCurrent:()=>!options.context.signal.aborted,
          onFailure:reason=>{rejectReady(new Error(reason));},
          onDisconnected:()=>{disconnects++;options.onDisconnect();},
        });
        connector=connection;
        options.context.signal.addEventListener('abort',()=>frame.cancel(),{once:true});
        return {start:()=>{connection.connect({setSocket:owned=>{
          socket=/** @type {import('node:net').Socket} */(owned);owned.on('data',bytes=>frame.decode(bytes));
          owned.once('connect',()=>{void frame.encode(Buffer.from('start')).then(write,error=>rejectReady(error));});
        }});},close:async()=>{frame.cancel();await frame.idle();const result=await connection.close(clock.nowMonoMs()+1000);if(result.status!=='closed'||!result.socketClosed)throw new Error('组合连接未关闭。');assert.equal(frame.inspect().nativeJobs,0,'组合关闭不能遗留原生作业。');}};
      }},
    });
    /** @param {Buffer} data */
    function write(data) {const state=session.inspect();if(socket&&!state.isolated&&['connecting','synchronizing','ready'].includes(state.state))socket.write(data);}
    return {clock,session,ready,pong,async ping(){assert.ok(transport);write(await transport.encode(Buffer.from('ping')));},async close(){await session.dispose();clock.dispose();},get frame(){return transport;},get connector(){return connector;},get disconnects(){return disconnects;}};
  }
  try {
    const a=body();const b=body();bodies.push(a,b);a.session.connect();b.session.connect();
    await Promise.all([a.ready,b.ready]);
    assert.equal(a.session.inspect().state,'ready');assert.equal(b.session.inspect().state,'ready');
    await a.close();assert.equal(a.disconnects,1);assert.equal(a.connector?.inspect().socketClosed,true);assert.equal(a.frame?.inspect().state,'cancelled');
    assert.equal(b.session.inspect().state,'ready');assert.equal(b.disconnects,0);
    await b.ping();await b.pong;await b.close();assert.equal(b.disconnects,1);
    assert.deepEqual(failures,[]);
    for(const frame of serverFrames){await frame.idle();assert.equal(frame.inspect().nativeJobs,0);}
  } finally {
    for(const value of bodies)await value.close();
    for(const peer of peers)peer.destroy();
    for(const frame of serverFrames){frame.cancel();await frame.idle();}
    await new Promise(/** @param {(value?:void)=>void} resolve */(resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    serverClock.dispose();
  }
});
