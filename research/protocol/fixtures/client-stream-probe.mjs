import { captured, closeFixture, fixture, settle, varint } from './client-stream-helpers.mjs';
import { runCase } from './client-stream-cases.mjs';

const cases = {
  negativeLength: varint(-5),
  overlongLength: Buffer.alloc(10, 0x80),
};
const input = cases[process.argv[2]];
const isCase = process.argv[2]?.startsWith('case:');
if (!input && !isCase) throw new Error('未知流探针');

const observation = await captured(async () => {
  if (isCase) return runCase(Number(process.argv[2].slice(5)));
  const value = fixture();
  try {
    value.socket.receive(input);
    await settle();
    return { packets: value.packets, errors: value.errors, endedBeforeCleanup: value.ends.length };
  } finally {
    await closeFixture(value);
  }
});
process.stdout.write(`${JSON.stringify(observation)}\n`);
