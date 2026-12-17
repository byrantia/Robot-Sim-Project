// POST /api/map/import-rmf through the real server: an Open-RMF upload is converted and checked before anything
// changes; dryRun only converts; saveAs writes the converted map to data/ (then map:list lists it); a refused upload
// leaves the simulator on the map it had. The robot commands are the usual ones. server.js runs as a child process.
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net'), path = require('node:path'), fs = require('node:fs');
const { io } = require('socket.io-client');
const F = require('./rmf-fixtures');

const CGH = fs.readFileSync(path.join(__dirname, 'fixtures', 'rmf', 'CGH_rmf.zip'));
const ARCHIVES = ['CGH_rmf.zip', 'test_rmf.zip'].map((f, i) => ({ file: f, buf: fs.readFileSync(path.join(__dirname, 'fixtures', 'rmf', f)), saveAs: `zz_rmf_test_${process.pid}_${i}.json` }));
const DATA = path.join(__dirname, '..', 'data'), SAVED = `zz_rmf_test_${process.pid}.json`;
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer(); s.unref(); s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

let server, url, c;
const upload = (body, q = {}) => fetch(`${url}/api/map/import-rmf?${new URLSearchParams(q)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body })
  .then(async (r) => ({ status: r.status, ...(await r.json()) }));
const levels = async () => { const m = await c.call('map:get'); return m.success ? m.data.levels.map((l) => l.name) : m.failureCode; };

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
test.after(() => { if (c) c.close(); if (server) server.kill(); for (const n of [SAVED, ...ARCHIVES.map((a) => a.saveAs)]) fs.rmSync(path.join(DATA, n), { force: true }); });

test('dryRun converts and reports, and changes nothing', async () => {
  const before = await levels();
  const r = await upload(CGH, { dryRun: 1, filename: 'CGH_rmf.zip' });
  assert.equal(r.success, true, r.failureMessage);
  assert.equal(r.data.applied, false);
  assert.equal(r.data.report.building, 'CGH');
  assert.deepEqual(Object.keys(r.data.map.sites[r.data.map.activeSiteId].graphs), ['L3_CGH']);
  assert.equal(r.data.map.overlays[0].meta.imageWidth, 3492);
  assert.ok(r.data.warnings.length > 0);
  assert.deepEqual(await levels(), before);
});

test('importing CGH: map:get, location:list, robot:create and robot:goto work on it; bad destinations get the usual errors', async () => {
  const r = await upload(CGH, { filename: 'CGH_rmf.zip' });
  assert.equal(r.success, true, r.failureMessage);
  assert.equal(r.data.applied, true);
  assert.equal(r.data.map, undefined);   // only dryRun sends the converted map back
  assert.deepEqual(await levels(), ['L3_CGH']);
  const m = await c.call('map:get');
  assert.equal(m.data.levels[0].floorPlan, true);
  const locs = (await c.call('location:list')).data.locations;
  assert.ok(locs.some((l) => l.name === 'MC_3A') && locs.filter((l) => l.charger).length === 2);
  const b = locs.find((l) => l.name === 'MC_3B');
  const robot = await c.call('robot:create', { startPosition: { level: 'L3_CGH', x: b.x, y: b.y, orientation: 0 } });
  assert.equal(robot.success, true, robot.failureMessage);
  const go = await c.call('robot:goto', { robotID: robot.data.robotID, location: 'MC_3A' });
  assert.equal(go.success, true, go.failureMessage);
  assert.equal((await c.call('robot:goto', { robotID: robot.data.robotID, location: 'Nowhere' })).failureCode, 2002);
  assert.equal((await c.call('robot:goto', { robotID: 'robot_99', location: 'MC_3A' })).failureCode, 1002);
});

test('a refused upload (one-way lanes, not a map, damaged ZIP) leaves the simulator on its map', async () => {
  const before = await levels(), robots = (await c.call('robot:list')).data.length;
  const one = await upload(F.twoFloorsZip({ oneWay: true }), { filename: 'oneway.zip' });
  assert.equal(one.status, 400);
  assert.equal(one.failureCode, 1001);
  assert.match(one.failureMessage, /one-way lane/);
  assert.ok(Array.isArray(one.data.warnings));
  for (const body of [Buffer.from('hello'), CGH.subarray(0, 5000), F.zip({ '../x.building.yaml': 'name: x' }), Buffer.alloc(0)]) {
    const r = await upload(body);
    assert.equal(r.success, false);
    assert.equal(r.status, 400);
  }
  assert.deepEqual(await levels(), before);
  assert.equal((await c.call('robot:list')).data.length, robots);
});

test('saveAs writes the converted map to data/: map:list lists it and the page can fetch it; names are checked', async () => {
  const r = await upload(F.twoFloorsZip(), { dryRun: 1, saveAs: SAVED });
  assert.equal(r.success, true, r.failureMessage);
  assert.equal(r.data.savedAs, SAVED);
  assert.ok((await c.call('map:list')).data.maps.some((m) => m.name === SAVED));
  const saved = await (await fetch(`${url}/${encodeURIComponent(SAVED)}`)).json();
  assert.deepEqual(Object.keys(saved.sites[saved.activeSiteId].graphs), ['L1', 'L2']);
  assert.equal((await upload(F.twoFloorsZip(), { dryRun: 1, saveAs: SAVED })).failureMessage, `data/${SAVED} already exists. Choose another name, or replace it (overwrite=1).`);
  assert.equal((await upload(F.twoFloorsZip(), { dryRun: 1, saveAs: SAVED, overwrite: 1 })).success, true);
  for (const bad of ['../evil.json', 'x.txt', 'a/b.json']) assert.match((await upload(F.twoFloorsZip(), { dryRun: 1, saveAs: bad })).failureMessage, /not a valid map file name/);
  // a failed save applies nothing
  const before = await levels();
  assert.equal((await upload(F.twoFloorsZip(), { saveAs: SAVED })).success, false);
  assert.deepEqual(await levels(), before);
});

for (const A of ARCHIVES) {
  test(`${A.file} as uploaded: saved and applied; map:list, map:get, location:list, robot:create, robot:goto, robot:path, task:assign and robot:navigate`, async () => {
    const r = await upload(A.buf, { filename: A.file, saveAs: A.saveAs });
    assert.equal(r.success, true, r.failureMessage);
    assert.equal(r.data.applied, true);
    assert.equal(r.data.savedAs, A.saveAs);
    assert.ok((await c.call('map:list')).data.maps.some((m) => m.name === A.saveAs));   // the map selector lists it
    const m = await c.call('map:get');
    const names = r.data.report.levels.map((l) => l.name);
    assert.deepEqual(m.data.levels.map((l) => l.name), names);
    assert.ok(m.data.levels.every((l) => l.floorPlan === true));
    const locs = (await c.call('location:list')).data.locations;
    assert.equal(locs.filter((l) => !/_charger_\d+$/.test(l.name)).length, r.data.report.levels.reduce((s, l) => s + l.pois, 0));
    const [a, b] = [locs[0], locs[locs.length - 1]];
    const robot = await c.call('robot:create', { speed: 2, startPosition: { level: a.level, x: a.x, y: a.y, orientation: 0 } });
    assert.equal(robot.success, true, robot.failureMessage);
    const robotID = robot.data.robotID;
    const go = await c.call('robot:goto', { robotID, location: b.name });
    assert.equal(go.success, true, go.failureMessage);
    assert.equal(go.data.node, b.nodeID);
    const route = (await c.call('robot:path', { robotID })).data.route;
    assert.equal(route.at(-1).nodeID, b.nodeID);
    let moved = 0;   // the robot drives off (it may first turn on the spot), in real time
    for (let i = 0; i < 50 && moved < 0.5; i++) {
      await new Promise((res) => setTimeout(res, 200));
      const pos = (await c.call('robot:get', { robotID })).data.position;
      moved = Math.hypot(pos.x - a.x, pos.y - a.y);
    }
    assert.ok(moved >= 0.5, 'the robot is driving');
    assert.equal((await c.call('task:cancel', { taskID: go.data.taskID })).success, true);
    const job = await c.call('task:assign', { robotID, destination: a.name, level: a.level });
    assert.equal(job.success, true, job.failureMessage);
    assert.equal((await c.call('robot:navigate', { robotID, taskID: job.data.taskID })).success, true);
    assert.equal((await c.call('robot:path', { robotID })).data.route.at(-1).nodeID, a.nodeID);
    // a Robohub JSON map still opens after it, through the unchanged JSON import
    const j = await fetch(`${url}/api/map/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ graphs: { L1: { A: { pose: { x: 0, y: 0 }, branches: ['B'] }, B: { pose: { x: 5, y: 0 }, locationName: 'Lab', branches: ['A'] } } } }) }).then((x) => x.json());
    assert.equal(j.success, true, j.failureMessage);
    assert.deepEqual(await levels(), ['L1']);
  });
}

test('the JSON import is unchanged: a Robohub nav graph still loads through POST /api/map/import', async () => {
  const r = await fetch(`${url}/api/map/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ graphs: { L1: { A: { pose: { x: 0, y: 0 }, branches: ['B'] }, B: { pose: { x: 5, y: 0 }, locationName: 'Lab', branches: ['A'] } } } }) }).then((x) => x.json());
  assert.equal(r.success, true);
  assert.deepEqual(await levels(), ['L1']);
});
