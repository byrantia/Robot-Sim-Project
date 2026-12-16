// API trace through the real server: every command from any Socket.IO client (and the HTTP map import) is traced to
// the clients that subscribed (api:trace:subscribe), with the exact reply that client got. Clients that did not
// subscribe get nothing, and commands and their replies are unchanged. server.js runs here as a child process.
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net'), path = require('node:path');
const { io } = require('socket.io-client');

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer(); s.unref(); s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server, url;
const clients = [];
test.before(async () => {
  const port = await freePort();
  url = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LOG: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 10000);
    server.stdout.on('data', (d) => { if (/Robot simulator API/.test(String(d))) { clearTimeout(t); resolve(); } });
    server.on('exit', (code) => reject(new Error(`server exited (${code})`)));
  });
  const map = { graphs: { L1: { A: { pose: { x: 0, y: 0 }, branches: ['B'] }, B: { pose: { x: 4, y: 0 }, locationName: 'Desk', branches: ['A'] } } } };
  const r = await fetch(`${url}/api/map/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(map) });
  assert.equal((await r.json()).success, true);
});
test.after(() => { for (const c of clients) c.close(); if (server) server.kill(); });

// a client; auth: what it calls itself (the dashboard sends { client: 'dashboard' }); traces: api:trace it receives
async function client(auth) {
  const s = io(url, { transports: ['websocket'], reconnection: false, auth });
  s.traces = []; s.on('api:trace', (t) => s.traces.push(t));
  await new Promise((resolve, reject) => { s.once('connect', resolve); s.once('connect_error', reject); });
  s.call = (ev, p) => s.timeout(5000).emitWithAck(ev, p ?? {});
  clients.push(s);
  return s;
}
const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await sleep(20); return cond(); };

test('a dashboard that subscribes sees an external client\'s robot:goto with the exact reply that client got', async () => {
  const dash = await client({ client: 'dashboard' }), ext = await client();
  const sub = await dash.call('api:trace:subscribe');
  assert.equal(sub.success, true);
  assert.equal(sub.data.clientID, dash.id);
  assert.ok(Array.isArray(sub.data.history));
  const id = (await ext.call('robot:create', { name: 'ext', startPosition: { level: 'L1', x: 0, y: 0 } })).data.robotID;
  const reply = await ext.call('robot:goto', { robotID: id, location: 'Desk' });
  assert.equal(reply.success, true);
  assert.ok(await until(() => dash.traces.some((t) => t.event === 'robot:goto')));
  const t = dash.traces.find((x) => x.event === 'robot:goto');
  assert.deepEqual(t.payload, { robotID: id, location: 'Desk' });
  assert.deepEqual(t.reply, reply);                          // the actual acknowledgement
  assert.deepEqual(t.client, { id: ext.id, name: null });    // which client sent it
  assert.equal(typeof t.ms, 'number');
  assert.ok(!Number.isNaN(Date.parse(t.at)));
  assert.equal(ext.traces.length, 0);                        // a client that did not subscribe gets no traces
});

test('failures are traced with their real code and message; two external clients are told apart', async () => {
  const dash = await client({ client: 'dashboard' }), a = await client(), b = await client({ client: 'test script' });
  await dash.call('api:trace:subscribe');
  const id = (await a.call('robot:create', { startPosition: { level: 'L1', x: 0, y: 0 } })).data.robotID;
  const okFault = await a.call('robot:fault', { robotID: id, type: 'motor', severity: 50 });
  const badFault = await b.call('robot:fault', { robotID: id, type: 'motor', severity: 150 });
  const unknown = await b.call('robot:get', { robotID: 'nope' });
  assert.equal(okFault.success, true);
  assert.equal(badFault.failureCode, 1001);
  assert.ok(await until(() => dash.traces.filter((t) => t.event === 'robot:fault').length === 2 && dash.traces.some((t) => t.event === 'robot:get')));
  const [f1, f2] = dash.traces.filter((t) => t.event === 'robot:fault');
  assert.deepEqual(f1.reply, okFault); assert.equal(f1.client.id, a.id);
  assert.deepEqual(f2.reply, badFault); assert.equal(f2.client.id, b.id); assert.equal(f2.client.name, 'test script');
  assert.deepEqual(dash.traces.find((t) => t.event === 'robot:get').reply, unknown);
  assert.notEqual(f1.client.id, f2.client.id);
});

test('the trace events are never traced themselves, and each command is traced once', async () => {
  const dash = await client({ client: 'dashboard' }), other = await client({ client: 'dashboard' });
  await dash.call('api:trace:subscribe');
  await other.call('api:trace:subscribe');
  await other.call('api:trace:unsubscribe');
  await other.call('teleop:get');
  await sleep(200);
  assert.deepEqual(dash.traces.map((t) => t.event), ['teleop:get']);
  assert.equal(other.traces.length, 0);   // unsubscribed
  const ids = dash.traces.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('a client that subscribes later gets the recent history; secret-looking fields are hidden in traces only', async () => {
  const ext = await client();
  const res = await ext.call('robot:create', { name: 'secret', token: 'abc123', startPosition: { level: 'L1', x: 0, y: 0 } });
  assert.equal(res.success, true);   // the command itself is not affected
  const late = await client({ client: 'dashboard' });
  const { history } = (await late.call('api:trace:subscribe')).data;
  const t = history.filter((x) => x.event === 'robot:create').pop();
  assert.equal(t.payload.token, '[hidden]');
  assert.equal(t.payload.name, 'secret');
  assert.deepEqual(t.reply, res);
  assert.ok(history.some((x) => x.event === 'POST /api/map/import' && x.client.name === 'HTTP' && x.reply.success === true));   // the HTTP import too
  assert.ok(history.length <= 200);
});

test('commands work and replies keep their format with no dashboard subscribed', async () => {
  const c = await client();
  const g = await c.call('teleop:get');
  assert.deepEqual(g, { success: true, data: { enabled: false } });
  const bad = await c.call('robot:get', { robotID: 'none' });
  assert.deepEqual(Object.keys(bad).sort(), ['failureCode', 'failureMessage', 'success']);
  assert.equal(c.traces.length, 0);
});
