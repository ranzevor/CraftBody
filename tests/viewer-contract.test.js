import test from 'node:test';
import assert from 'node:assert/strict';
import { parseViewerClientMessage } from '../src/contracts/viewer.js';

test('观看上行限定为订阅、顺序确认和保活', () => {
  for (const value of [
    { schemaVersion: 1, type: 'subscribe', botName: 'A', csrfToken: 'x'.repeat(43) },
    { schemaVersion: 1, type: 'ack', sequence: 0 },
    { schemaVersion: 1, type: 'ack', sequence: Number.MAX_SAFE_INTEGER },
    { schemaVersion: 1, type: 'ping', nonce: 'ping_1-test' }
  ]) assert.deepEqual({ ...parseViewerClientMessage(JSON.stringify(value)) }, value);
});

test('观看解析拒绝重复转义字段、写操作、越界序号和多余字段', () => {
  for (const text of [
    '{"schemaVersion":1,"type":"ack","sequence":1,"sequence":2}',
    '{"schemaVersion":1,"type":"ack","sequence":1,"seque\\u006ece":2}',
    '{"schemaVersion":1,"type":"input","forward":1}',
    '{"schemaVersion":1,"type":"ack","sequence":-1}',
    '{"schemaVersion":1,"type":"ack","sequence":9007199254740992}',
    '{"schemaVersion":1,"type":"ack","sequence":0,"nonce":"x"}',
    '{"schemaVersion":2,"type":"ping","nonce":"x"}',
    '{"schemaVersion":1,"type":"ping","nonce":""}',
    '{"schemaVersion":1,"type":"subscribe","botName":"A","csrfToken":"x"}',
    ' '.repeat(1025),
    '[]'
  ]) assert.throws(() => parseViewerClientMessage(text));
});
