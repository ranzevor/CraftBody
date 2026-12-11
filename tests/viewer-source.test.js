import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerViewerSource } from '../src/viewer/workerSource.js';

test('素材读取期间关闭来源必须等待读取退出，且不能随后打开worker订阅',async()=>{
  /** @type {(value:import('../src/contracts/viewer.js').ViewerModelsPage)=>void} */ let release=()=>{};
  const reading=new Promise(/** @param {(value:import('../src/contracts/viewer.js').ViewerModelsPage)=>void} resolve */resolve=>{release=resolve;});
  /** @type {string[]} */const calls=[];
  const worker=/** @type {any} */({invoke:async (/** @type {string} */method)=>{calls.push(method);return {};}});
  const source=createWorkerViewerSource({worker,resources:{models:()=>reading,resource:async()=>({mimeType:'image/png',bytes:new Uint8Array()})}});
  const opened=source.open({signal:new AbortController().signal});
  const rejected=assert.rejects(opened,{name:'AbortError'});
  let finished=false;
  const disposal=source.dispose().then(result=>{finished=true;return result;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);
  release({revision:'a'.repeat(64),models:[],nextCursor:null,atlas:{url:'/atlas.png',columns:1,rows:1}});
  await rejected;assert.equal((await disposal).status,'closed');assert.deepEqual(calls,[]);
});
