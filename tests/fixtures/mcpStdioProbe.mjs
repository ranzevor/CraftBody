import { createMcpStdioServer } from '../../src/adapters/mcp/stdio.js';
import { createMonotonicClock } from '../../src/sessions/clock.js';
import { playerApplicationFixture } from '../helpers/playerApplication.js';
const clock = createMonotonicClock();
const f = playerApplicationFixture({ clock });
const server = createMcpStdioServer({ application: f.application, input: process.stdin, output: process.stdout, clock, maxMessageBytes: Number(process.argv[2] ?? 262144), onClose: f.close });
const result = await server.done;
clock.dispose();
if (result.cleanup !== 'settled') process.exitCode = 1;
