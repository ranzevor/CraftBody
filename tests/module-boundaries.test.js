import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { inspectModule } from '../tools/lib/module-checks.mjs';

const root = resolve(process.cwd());
/** @param {string} source @param {string} code */
function check(source, code) { return inspectModule(code, resolve(root, source), root, ['acorn', 'ajv/dist/2020.js']); }

test('语法分析核对导入和重导出，字符串及注释不作为依赖', () => {
  const result = check('src/safety/fixture.js', `import c from '../contracts/immutable.js'; export * from './movement.js'; const text = 'import hidden from "mineflayer"'; // console.log('example')`);
  assert.deepEqual(result.imports, ['../contracts/immutable.js', './movement.js']);
  assert.equal(check('tools/fixture.mjs', "import {parse} from 'acorn';").imports[0], 'acorn');
  assert.equal(check('src/contracts/fixture.js', "import data from './player-tool-catalog.json' with {type:'json'};").imports[0], './player-tool-catalog.json');
});

test('模块门禁拒绝变量导入、旧仓库、工程泄漏、反向层依赖和未准入入口', () => {
  for (const [file, code] of [
    ['src/contracts/fixture.js', "import('../adapters/mcp/server.js');"],
    ['src/safety/fixture.js', "export * from '../adapters/http/server.js';"],
    ['src/interaction/fixture.js', "import queue from '../scheduler/queue.js';"],
    ['src/viewer/fixture.js', "import control from '../physics/control.js';"],
    ['src/contracts/fixture.js', "import test from '../../tests/catalog.test.js';"],
    ['bin/fixture.js', "import state from '../src/world/playerEntity.js';"],
    ['bin/fixture.js', "import test from '../tests/helpers/fakeClock.js';"],
    ['tests/fixture.js', "await import(name);"],
    ['tests/fixture.js', "import {createBot} from 'mineflayer';"],
    ['tests/fixture.js', "export * from 'mineflayer-pathfinder';"],
    ['tests/fixture.js', "import '../../../../minecraft-mcp-server/src/bot.js';"],
    ['src/contracts/fixture.js', "import {parse} from 'acorn';"],
    ['tools/fixture.mjs', "import {parse} from 'acorn/dist/acorn.mjs';"],
    ['src/contracts/fixture.js', "const x = console['log'];"],
    ['src/contracts/fixture.js', "process['stdout'].write('x');"],
    ['src/sessions/fixture.js', "import { stdout as out } from 'node:process'; out.write('x');"],
    ['src/sessions/fixture.js', "const { stdout: out } = process; out.write('x');"],
    ['src/sessions/fixture.js', "import proc from 'node:process'; const alias = proc; alias.stdout.write('x');"],
    ['src/sessions/fixture.js', "const proc = await import('node:process'); proc.stdout.write('x');"],
    ['src/sessions/fixture.js', "globalThis['console'].log('x');"],
    ['src/sessions/fixture.js', "const {default: proc} = await import('node:process'); proc.stdout.write('x');"],
    ['src/sessions/fixture.js', "const proc = (await import('node:process')).default; proc.stdout.write('x');"],
    ['src/sessions/fixture.js', "import * as proc from 'node:process'; proc.default.stdout.write('x');"],
    ['src/sessions/fixture.js', "import {writeSync as out} from 'node:fs'; out(1,'x');"],
    ['src/sessions/fixture.js', "import * as fs from 'node:fs'; fs.writeSync(1,'x');"],
    ['src/sessions/fixture.js', "export {stdout} from 'node:process';"],
    ['tests/fixture.js', "const loader = createRequire(import.meta.url);"],
  ]) assert.throws(() => check(file, code));
});


test('入口适配器可调用对应应用服务，低层适配器与内核继续使用注入端口', () => {
  assert.equal(check('src/adapters/mcp/server.js', "import service from '../../application/service.js';").imports.length, 1);
  assert.equal(check('src/adapters/http/server.js', "import service from '../../management/service.js';").imports.length, 1);
  assert.throws(() => check('src/adapters/mcp/server.js', "import service from '../../management/service.js';"), /依赖方向/);
  assert.throws(() => check('src/adapters/minecraft/client.js', "import service from '../../application/service.js';"), /依赖方向/);
  assert.throws(() => check('src/sessions/botSession.js', "import arbiter from '../scheduler/controlArbiter.js';"), /依赖方向/);
});


test('JSDoc 类型依赖保持公共类型入口和层方向；普通文案不当成类型导入', () => {
  assert.throws(() => check('src/contracts/fixture.js', "/** @typedef {import('../scheduler/controlArbiter.js').ControlLease} ControlLease */"), /依赖方向/);
  assert.throws(() => check('src/contracts/fixture.js', "/** @import {ControlLease} from '../scheduler/controlArbiter.js' */"), /依赖方向/);
  assert.throws(() => check('src/contracts/fixture.js', "/** @typedef {import('mineflayer').Bot} Bot */"), /禁用/);
  assert.equal(check('src/contracts/fixture.js', "/** 示例 import('mineflayer') */").typeImports.length, 0);
  const typed = inspectModule("/** @type {import('ajv').ValidateFunction<any>} */", resolve(root, 'tools/fixture.mjs'), root, ['ajv/dist/2020.js'], ['ajv']);
  assert.deepEqual(typed.typeImports, ['ajv']);
  assert.throws(() => inspectModule("import Ajv from 'ajv';", resolve(root, 'tools/fixture.mjs'), root, ['ajv/dist/2020.js'], ['ajv']), /未准入/);
});

test('WS公开包只能进入事件传输适配器，不能反向渗入应用或内核', () => {
 const source="import {WebSocketServer} from 'ws';";
 assert.deepEqual(inspectModule(source, resolve(root,'src/adapters/events/managementWebSocket.js'),root,['ws']).imports,['ws']);
 for(const path of ['src/application/workerEvents.js','src/sessions/botSession.js','src/adapters/http/server.js'])assert.throws(()=>inspectModule(source,resolve(root,path),root,['ws']),/未准入/);
 assert.throws(()=>inspectModule("import Sender from 'ws/lib/sender.js';",resolve(root,'src/adapters/events/managementWebSocket.js'),root,['ws']),/未准入/);
});
