import WebSocket from 'ws';
/** @param {Readonly<{server:Readonly<{origin:string}>}>} f @param {any} login @param {any} [options] */
export function connect(f, login, options = {}) {
  const ws = new WebSocket(f.server.origin.replace('http:', 'ws:') + (options.path ?? '/api/events'), options.protocol ?? 'craftbody.events.v1', {
    perMessageDeflate: false, headers: { origin: f.server.origin, ...(login.cookie ? { cookie: login.cookie } : {}), ...options.headers }
  });
  /** @type {any[]} */ const messages = [];
  /** @type {((value:any)=>void)[]} */ const readers = [];
  ws.on('message', data => { const value = JSON.parse(data.toString()); const read = readers.shift(); if (read) read(value); else messages.push(value); });
  const closed = new Promise(resolve => ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })));
  const opened = new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); ws.once('unexpected-response', (_request, response) => { response.resume(); ws.terminate(); reject(Error('HTTP ' + response.statusCode)); }); });
  ws.on('error', () => {});
  return { ws, opened, closed, messages, next: () => messages.length ? Promise.resolve(messages.shift()) : new Promise(resolve => readers.push(resolve)),
    subscribe: (extra = {}) => ws.send(JSON.stringify({ schemaVersion: 1, type: 'subscribe', csrfToken: login.csrf, botName: 'A', ...extra })) };
}

