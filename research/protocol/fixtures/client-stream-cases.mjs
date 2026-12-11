import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  captured, closeFixture, compressedFrame, decodeWrittenFrames, fixture,
  frame, int64, observeIncoming, packetBody, parseBody, settle, states,
  uncompressedFrame, varint, version,
} from './client-stream-helpers.mjs';

const ping = time => packetBody(states.STATUS, 'ping', { time });

const cases = [];
function test(name, action) { cases.push({ name, action }); }
export const caseNames = [];
export async function runCase(index) {
  const selected = cases[index];
  if (!selected) throw new Error('未知客户端流用例');
  const records = [];
  await selected.action({ diagnostic: record => records.push(JSON.parse(record)) });
  return records;
}

function silent(result) {
  assert.equal(result.stdout, '', 'hideErrors/noErrorLogging 下候选 stdout 必须为空');
  assert.equal(result.stderr, '', 'hideErrors/noErrorLogging 下候选 stderr 必须为空');
}

function diagnostic(t, caseId, result, accepted, findings = []) {
  t.diagnostic(JSON.stringify({ caseId, version, admissionAccepted: accepted, findings, observation: result },
    (key, value) => typeof value === 'bigint' ? value.toString() : value));
}

test('公开 Client：TCP 分片与粘包保持包顺序和完整消费', async t => {
  const first = ping(101n);
  const second = packetBody(states.STATUS, 'server_info', { response: JSON.stringify({ description: '内存协议夹具' }) });
  const result = await captured(async () => {
    const value = fixture();
    try {
      const joined = Buffer.concat([frame(first), frame(second)]);
      for (let offset = 0; offset < 4; offset += 1) value.socket.receive(joined.subarray(offset, offset + 1));
      await settle();
      assert.equal(value.packets.length, 0);
      value.socket.receive(joined.subarray(4));
      await settle();
      assert.deepEqual(value.packets.map(packet => packet.name), ['ping', 'server_info']);
      assert.equal(int64(value.packets[0].data.time), 101n);
      assert.equal(value.packets[1].data.response, JSON.stringify({ description: '内存协议夹具' }));
      assert.ok(value.packets.every(packet => packet.size === packet.length));
      assert.deepEqual(value.errors, []);
    } finally { await closeFixture(value); }
  });
  silent(result);
  diagnostic(t, 'fragmented-and-coalesced', { packets: 2 }, true);
});

test('公开 Client：压缩开启及阈值边界输出符合固定阈值', async t => {
  const body = ping(202n);
  const observed = [];
  const result = await captured(async () => {
    for (const threshold of [body.length + 1, body.length, 0]) {
      const value = fixture();
      try {
        value.client.compressionThreshold = threshold;
        value.client.write('ping', { time: 202n });
        await settle();
        const frames = decodeWrittenFrames(value.socket.writes, true);
        assert.equal(frames.length, 1);
        assert.equal(frames[0].declaredLength, body.length >= threshold ? body.length : 0);
        assert.deepEqual(frames[0].body, body);
        assert.equal(int64(parseBody(states.STATUS, frames[0].body, true).data.params.time), 202n);
        observed.push({ threshold, declaredLength: frames[0].declaredLength });
      } finally { await closeFixture(value); }
    }
    const value = fixture();
    try {
      value.client.compressionThreshold = body.length;
      const joined = Buffer.concat([compressedFrame(body), uncompressedFrame(packetBody(states.STATUS, 'server_info', { response: '{}' }))]);
      value.socket.receive(joined.subarray(0, 2));
      value.socket.receive(joined.subarray(2));
      await settle();
      assert.deepEqual(value.packets.map(packet => packet.name), ['ping', 'server_info']);
      assert.deepEqual(value.errors, []);
    } finally { await closeFixture(value); }
  });
  silent(result);
  diagnostic(t, 'initial-compression-threshold', observed, true);
});

test('候选表征：二次压缩阈值赋值未改变实际输出阈值', async t => {
  const result = await captured(async () => {
    const value = fixture();
    try {
      value.client.compressionThreshold = 32;
      value.client.compressionThreshold = 0;
      value.client.write('ping', { time: 303n });
      await settle();
      const frames = decodeWrittenFrames(value.socket.writes, true);
      return { requestedThreshold: 0, reportedThreshold: value.client.compressionThreshold, declaredLength: frames[0].declaredLength };
    } finally { await closeFixture(value); }
  });
  silent(result);
  assert.deepEqual(result.value, { requestedThreshold: 0, reportedThreshold: 32, declaredLength: 0 });
  diagnostic(t, 'compression-threshold-change', result.value, false, ['公开 setter 未更新实际阈值']);
});

test('候选表征：未知包 ID 被发布为成功 packet', async t => {
  const result = await captured(() => observeIncoming(frame(varint(127))));
  silent(result);
  assert.equal(result.value.errors.length, 0);
  assert.equal(result.value.packets.length, 1);
  assert.equal(result.value.packets[0].name, 127);
  diagnostic(t, 'unknown-packet', result.value, false, ['未知包未被拒绝']);
});

test('候选表征：完整帧内截断包体被吞错，后续合法包继续发布', async t => {
  const valid = ping(404n);
  const result = await captured(() => observeIncoming(Buffer.concat([frame(valid.subarray(0, 4)), frame(valid)])));
  silent(result);
  assert.equal(result.value.errors.length, 0);
  assert.equal(result.value.endedBeforeCleanup, 0);
  assert.equal(result.value.packets.length, 1);
  assert.equal(int64(result.value.packets[0].data.time), 404n);
  diagnostic(t, 'truncated-packet-body', result.value, false, ['坏包未产生可观察错误或候选关闭']);
});

test('候选表征：包体余字节仍发布成功 packet', async t => {
  const valid = ping(505n);
  const result = await captured(() => observeIncoming(frame(Buffer.concat([valid, Buffer.from([1, 2, 3])]))));
  silent(result);
  assert.equal(result.value.packets.length, 1);
  assert.equal(result.value.errors.length, 0);
  assert.equal(result.value.packets[0].size, valid.length);
  assert.equal(result.value.packets[0].length, valid.length + 3);
  diagnostic(t, 'surplus-packet-body', result.value, false, ['包体未完整消费仍发布成功结果']);
});

test('候选表征：截断 TCP 帧在 EOF 时没有协议错误', async t => {
  const valid = frame(ping(606n));
  const result = await captured(() => observeIncoming(valid.subarray(0, valid.length - 2), { endIncoming: true }));
  silent(result);
  assert.equal(result.value.packets.length, 0);
  assert.equal(result.value.errors.length, 0);
  assert.equal(result.value.endedBeforeCleanup, 1);
  diagnostic(t, 'truncated-frame-at-eof', result.value, false, ['远端关闭可观察，截断帧未产生协议错误']);
});

test('候选表征：压缩阈值违规和解压长度不符仍发布成功包', async t => {
  const body = ping(707n);
  const cases = [
    { id: 'compressed-below-threshold', bytes: compressedFrame(body), threshold: body.length + 1 },
    { id: 'uncompressed-at-threshold', bytes: uncompressedFrame(body), threshold: body.length },
    { id: 'wrong-decompressed-length', bytes: compressedFrame(body, body.length + 4), threshold: 0 },
    { id: 'truncated-zlib-trailer', bytes: frame(Buffer.concat([varint(body.length), deflateSync(body).subarray(0, -4)])), threshold: 0 },
  ];
  for (const value of cases) {
    const result = await captured(() => observeIncoming(value.bytes, { threshold: value.threshold }));
    silent(result);
    assert.equal(result.value.packets.length, 1, value.id);
    assert.equal(int64(result.value.packets[0].data.time), 707n);
    assert.equal(result.value.errors.length, 0);
    diagnostic(t, value.id, result.value, false, ['非法压缩输入仍发布成功包']);
  }
});

test('候选表征：损坏 zlib 输入被吞错且连接保持打开', async t => {
  const input = frame(Buffer.concat([varint(9), Buffer.from([0, 0, 0, 0])]));
  const result = await captured(() => observeIncoming(input, { threshold: 0 }));
  silent(result);
  assert.deepEqual(result.value, { packets: [], errors: [], endedBeforeCleanup: 0 });
  diagnostic(t, 'corrupt-zlib', result.value, false, ['解压失败未产生可观察错误或候选关闭']);
});

test('公开 Client：两连接的压缩、状态、数据与关闭相互隔离', async t => {
  const result = await captured(async () => {
    const first = fixture();
    const second = fixture();
    try {
      first.client.compressionThreshold = 32;
      second.client.compressionThreshold = 0;
      first.socket.receive(uncompressedFrame(ping(801n)));
      second.socket.receive(compressedFrame(ping(802n)));
      await settle();
      assert.deepEqual(first.packets.map(packet => int64(packet.data.time)), [801n]);
      assert.deepEqual(second.packets.map(packet => int64(packet.data.time)), [802n]);
      first.client.state = states.CONFIGURATION;
      assert.equal(second.client.state, states.STATUS);
      assert.equal(second.client.compressionThreshold, 0);
      await closeFixture(first);
      assert.equal(first.ends.length, 1);
      assert.equal(second.ends.length, 0);
      assert.equal(second.socket.destroyed, false);
      second.socket.receive(compressedFrame(ping(803n)));
      second.client.write('ping', { time: 804n });
      await settle();
      assert.deepEqual(second.packets.map(packet => int64(packet.data.time)), [802n, 803n]);
      const output = decodeWrittenFrames(second.socket.writes, true);
      assert.equal(output.length, 1);
      assert.equal(int64(parseBody(states.STATUS, output[0].body, true).data.params.time), 804n);
      assert.deepEqual(first.errors, []);
      assert.deepEqual(second.errors, []);
      await closeFixture(second);
      assert.equal(second.ends.length, 1);
      assert.equal(first.ends.length, 1);
    } finally {
      await closeFixture(first);
      await closeFixture(second);
    }
  });
  silent(result);
  diagnostic(t, 'two-client-isolation', { uniqueEnds: [1, 1], secondSurvivesFirstClose: true }, true);
});

test('候选表征：六字节帧长度字段仍发布成功包', async t => {
  const body = ping(901n);
  const bytes = Buffer.concat([Buffer.from([0x89, 0x80, 0x80, 0x80, 0x80, 0x00]), body]);
  const result = await captured(() => observeIncoming(bytes));
  silent(result);
  assert.equal(result.value.packets.length, 1);
  assert.equal(int64(result.value.packets[0].data.time), 901n);
  assert.equal(result.value.errors.length, 0);
  diagnostic(t, 'overlong-length-with-valid-body', result.value, false, ['超长帧长度未被拒绝']);
});

caseNames.push(...cases.map(value => value.name));
