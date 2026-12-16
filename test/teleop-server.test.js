// Teleop through the real server: an external Socket.IO client cannot get round it, and every connected client is
// told when it changes. server.js starts listening when it is loaded, so it runs here as a child process on a free port.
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
});
test.after(() => { if (server) server.kill(); });

// a client that records every teleop:update it receives (from the moment it connects)
async function client() {
  const s = io(url, { transports: ['websocket'], reconnection: false });
  s.updates = []; s.on('teleop:update', (d) => s.updates.push(d.enabled));
  await new Promise((resolve, reject) => { s.once('connect', resolve); s.once('connect_error', reject); });
  s.call = (ev, p) => s.timeout(5000).emitWithAck(ev, p ?? {});
  return s;
}
const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await sleep(20); return cond(); };

test('an external Socket.IO client cannot drive a robot while Teleop is OFF', async () => {
  const c = await client();
  try {
    assert.deepEqual(await c.call('teleop:get'), { success: true, data: { enabled: false } });
    const id = (await c.call('robot:create', { name: 'ext', speed: 1, startPosition: { x: 0, y: 0, orientation: 0 } })).data.robotID;
    const before = (await c.call('robot:get', { robotID: id })).data;
    for (const p of [{ command: 'forward', distance: 1 }, { command: 'backward', distance: 1 }, { command: 'rotate', angle: 90 }, { command: 'stop' }]) {
      const res = await c.call('robot:move', { robotID: id, ...p });
      assert.deepEqual(res, { success: false, failureCode: 1008, failureMessage: 'Teleop is OFF. robot:move commands are disabled.' }, p.command);
    }
    await sleep(500);
    const after = (await c.call('robot:get', { robotID: id })).data;
    assert.deepEqual([after.position, after.orientation, after.activeMove, after.state], [before.position, before.orientation, null, 'Idle']);
    // ON: it drives; OFF again: the server stops it itself (robot:move stop would be refused)
    assert.equal((await c.call('teleop:set', { enabled: true })).success, true);
    assert.equal((await c.call('robot:move', { robotID: id, command: 'forward', distance: 5 })).success, true);
    await sleep(600);
    assert.equal((await c.call('teleop:set', { enabled: false })).success, true);
    const stopped = (await c.call('robot:get', { robotID: id })).data;
    assert.ok(stopped.position.x > 0, 'it had moved');
    assert.deepEqual([stopped.activeMove, stopped.state], [null, 'Idle']);
    await sleep(400);
    assert.equal((await c.call('robot:get', { robotID: id })).data.position.x, stopped.position.x);
    assert.equal((await c.call('robot:delete', { robotID: id })).success, true);
  } finally { c.close(); }
});

test('every connected client gets the same Teleop status, whoever changes it', async () => {
  const a = await client(), b = await client();
  try {
    assert.ok(await until(() => a.updates.length && b.updates.length), 'told on connect');
    assert.deepEqual([a.updates, b.updates], [[false], [false]]);
    assert.deepEqual(await a.call('teleop:set', { enabled: true }), { success: true, data: { enabled: true } });
    assert.ok(await until(() => a.updates.length === 2 && b.updates.length === 2));
    assert.deepEqual([a.updates, b.updates], [[false, true], [false, true]]);
    assert.deepEqual(await b.call('teleop:set', { enabled: false }), { success: true, data: { enabled: false } });
    assert.ok(await until(() => a.updates.length === 3 && b.updates.length === 3));
    assert.deepEqual([a.updates, b.updates], [[false, true, false], [false, true, false]]);
    // the same value again, or a bad one: no update to anyone
    assert.equal((await a.call('teleop:set', { enabled: false })).success, true);
    assert.equal((await b.call('teleop:set', { enabled: 'yes' })).failureCode, 1001);
    await sleep(300);
    assert.deepEqual([a.updates.length, b.updates.length], [3, 3]);
    // a client that connects later is told the current value
    const c = await client();
    try { assert.ok(await until(() => c.updates.length)); assert.deepEqual(c.updates, [false]); } finally { c.close(); }
    assert.deepEqual([(await a.call('teleop:get')).data, (await b.call('teleop:get')).data], [{ enabled: false }, { enabled: false }]);
  } finally { a.close(); b.close(); }
});
