// Apply map through the real server: the dashboard sends the edited nav graph to POST /api/map/import (the same map
// import as opening a file). Afterwards map:get, location:list and robot:goto all use the new map; a map the server
// refuses changes nothing. server.js starts listening when it is loaded, so it runs here as a child process.
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net'), path = require('node:path');
const { io } = require('socket.io-client');

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer(); s.unref(); s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server, url, c;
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
  c = io(url, { transports: ['websocket'], reconnection: false });
  await new Promise((resolve, reject) => { c.once('connect', resolve); c.once('connect_error', reject); });
  c.call = (ev, p) => c.timeout(5000).emitWithAck(ev, p ?? {});
});
test.after(() => { if (c) c.close(); if (server) server.kill(); });

const apply = (map) => fetch(`${url}/api/map/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof map === 'string' ? map : JSON.stringify(map) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));
const node = (x, y, branches, locationName = '') => ({ pose: { x, y, z: 0 }, locationName, branches, actions: { values: [] } });
// L1: A(0,0) - B(5,0) "Desk"
const base = () => ({ graphs: { L1: { A: node(0, 0, ['B']), B: node(5, 0, ['A'], 'Desk') } } });
// the same map edited: a new node C(5,5) named "Kitchen", linked to B
const edited = () => { const m = base(); m.graphs.L1.B.branches.push('C'); m.graphs.L1.C = node(5, 5, ['B'], 'Kitchen'); return m; };

test('applying an edited map: map:get, location:list and robot:goto use it, and the old robots and jobs are gone', async () => {
  assert.equal((await apply(base())).body.success, true);
  const id = (await c.call('robot:create', { name: 'old', speed: 2, startPosition: { level: 'L1', x: 0, y: 0 } })).data.robotID;
  assert.equal((await c.call('robot:goto', { robotID: id, location: 'Desk' })).success, true);
  assert.equal((await c.call('robot:goto', { robotID: id, location: 'Kitchen' })).success, false);   // not on this map yet
  assert.deepEqual((await c.call('location:list')).data.locations.map((l) => l.name), ['Desk']);

  const snapshots = []; c.on('robots:snapshot', (list) => snapshots.push(list.length));
  const res = await apply(edited());
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.levels[0].nodes, 3);   // the reply describes the new map

  const map = (await c.call('map:get')).data;
  assert.equal(map.levels[0].nodes, 3);
  assert.equal(map.levels[0].pois, 2);
  assert.deepEqual((await c.call('location:list')).data.locations.map((l) => l.name).sort(), ['Desk', 'Kitchen']);
  assert.deepEqual((await c.call('robot:list')).data, []);           // reset: the old robot (and its job) is gone
  await sleep(100);
  assert.ok(snapshots.includes(0), 'every client is told the robots are gone');

  const r2 = (await c.call('robot:create', { name: 'new', speed: 2, startPosition: { level: 'L1', x: 0, y: 0 } })).data.robotID;
  const go = await c.call('robot:goto', { robotID: r2, location: 'Kitchen' });
  assert.equal(go.success, true, go.failureMessage);
  const route = (await c.call('robot:get', { robotID: r2 })).data.route.map((q) => q.node || q.nodeID || q.id).filter(Boolean);
  assert.ok(route.includes('C'), `the route uses the new node C: ${route}`);
});

test('a map the server refuses is not applied: it keeps the map, robots and jobs it had', async () => {
  assert.equal((await apply(edited())).body.success, true);
  const id = (await c.call('robot:create', { name: 'keep', startPosition: { level: 'L1', x: 0, y: 0 } })).data.robotID;
  const before = (await c.call('map:get')).data;
  for (const bad of ['{ not json', {}, { graphs: { L1: { A: { pose: { x: 'a', y: 0 }, branches: [] } } } }]) {
    const res = await apply(bad);
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(typeof res.body.failureMessage, 'string');
  }
  assert.deepEqual((await c.call('map:get')).data, before);
  assert.deepEqual((await c.call('robot:list')).data.map((r) => r.robotID), [id]);
});
