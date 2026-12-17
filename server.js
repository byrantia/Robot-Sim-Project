const path = require('node:path'), fs = require('node:fs'), http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');
const { CODES, ok, fail } = require('./src/protocol');
const { Engine } = require('./src/engine');
const { parseNavGraph } = require('./src/navgraph');
const { convertRmf, RmfError } = require('./src/importers/rmf');
const { Simulation } = require('./src/simulation');
const { terminalLog } = require('./src/terminal-log');

const PORT = process.env.PORT || 3000, HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public'), DATA = path.join(__dirname, 'data');
fs.mkdirSync(DATA, { recursive: true });

const engine = new Engine();
const sim = new Simulation(engine);   // the clock that moves robots; runs from start-up, sim:pause stops it
// what happens is printed here: LOG=all prints every robot:update, LOG=off nothing (default: movement about once a second)
const log = terminalLog(engine, process.env.LOG || 'normal');
const app = express(), server = http.createServer(app), io = new Server(server);

// ---- API trace (monitoring only): every command a client sends and the reply it gets, as the server received and
// answered it, goes to the clients that asked for it (api:trace:subscribe joins the "api-trace" room; the dashboard's
// API console). It is recorded after the reply is sent, so it never delays or changes a command or its reply; the
// subscribe events are not commands and are never traced. The last TRACE_MAX are kept for a client that subscribes
// later. Values under keys that look secret are hidden, and a very large payload or reply is cut to its size.
const TRACE_MAX = 200, TRACE_BYTES = 64 * 1024, TRACE_ROOM = 'api-trace', BOOT = Date.now().toString(36);
const SECRET = /pass(word)?|token|secret|auth|credential|api[-_]?key/i;
const traces = []; let traceSeq = 0;
const traceSafe = (v) => {
  let s; try { s = JSON.stringify(v, (k, x) => (k && SECRET.test(k) ? '[hidden]' : x)); } catch { return '[cannot be shown]'; }
  return s === undefined ? null : s.length > TRACE_BYTES ? { truncated: true, bytes: s.length } : JSON.parse(s);
};
// client: { id: socket id (null over HTTP), name: what it calls itself (Socket.IO auth.client) or 'HTTP' }
function trace(client, event, payload, reply, at, t0) {
  const t = { id: `${BOOT}-${++traceSeq}`, at, ms: Math.round(Number(process.hrtime.bigint() - t0) / 1e4) / 100,
    client, event, payload: traceSafe(payload), reply: traceSafe(reply) };
  traces.push(t); if (traces.length > TRACE_MAX) traces.shift();
  io.to(TRACE_ROOM).emit('api:trace', t);
}
const clientOf = (socket) => {
  const n = socket.handshake.auth && socket.handshake.auth.client;
  return { id: socket.id, name: typeof n === 'string' && n.trim() ? n.trim().slice(0, 40) : null };
};

// ---- HTTP: dashboard files + the single API endpoint from the draft (nav graph upload)
app.use(express.static(PUBLIC));
app.post('/api/map/import', (req, res, next) => { req.traceAt = new Date().toISOString(); req.traceT0 = process.hrtime.bigint(); next(); },
  express.json({ limit: '50mb' }), (req, res) => {
  let reply;
  try { const nav = parseNavGraph(req.body); engine.setNav(nav); reply = ok(nav.summary()); res.json(reply); }
  catch (e) { log.http(`map    import rejected: ${e.message}`); reply = fail(CODES.INVALID, e.message); res.status(400).json(reply); }
  trace({ id: null, name: 'HTTP' }, 'POST /api/map/import', { bytes: Number(req.headers['content-length']) || null }, reply, req.traceAt, req.traceT0);
});

// Open-RMF maps: a ZIP with the building map (.building.yaml) and its floor-plan images, a .building.yaml alone, the
// same as JSON, or a generated RMF nav graph. The map is converted into the simulator's own nav graph
// (src/importers/rmf.js) and checked before anything changes; then it is loaded like any other map (the same reset).
// ?dryRun=1: convert only (the reply holds the converted map, for the dashboard to show and confirm first).
// ?saveAs=<name>.json: also write the converted map to data/ (then map:list lists it; ?overwrite=1 replaces a file).
// ?graph=<n>: which of several RMF nav graphs (graph_idx) to import. ?filename=: the upload's name, for messages.
const RMF_LIMIT = 60 * 1024 * 1024;
const stampTrace = (event) => (req, res, next) => { req.traceEvent = event; req.traceAt = new Date().toISOString(); req.traceT0 = process.hrtime.bigint(); next(); };
function saveConverted(name, map, overwrite) {
  const err = (m) => Object.assign(new Error(m), { code: 'RMF_SAVE' });
  if (!NAME.test(name) || path.basename(name) !== name) throw err(`"${name}" is not a valid map file name (letters, digits, spaces, . ( ) - and _, ending in .json).`);
  const file = path.join(DATA, name);
  if (fs.existsSync(file) && !overwrite) throw err(`data/${name} already exists. Choose another name, or replace it (overwrite=1).`);
  fs.writeFileSync(file + '.tmp', JSON.stringify(map)); fs.renameSync(file + '.tmp', file);
  return name;
}
app.post('/api/map/import-rmf', stampTrace('POST /api/map/import-rmf'), express.raw({ type: () => true, limit: RMF_LIMIT }), (req, res) => {
  const q = req.query, flag = (v) => v === '1' || v === 'true', dry = flag(q.dryRun);
  const filename = typeof q.filename === 'string' ? q.filename.slice(0, 200) : undefined;
  let reply;
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new RmfError('Send the map file as the request body.');
    const { map, warnings, report } = convertRmf(req.body, { filename, graph: q.graph });
    const nav = parseNavGraph(map);   // checked again exactly as a JSON import would be
    const savedAs = q.saveAs ? saveConverted(String(q.saveAs), map, flag(q.overwrite)) : null;
    if (!dry) engine.setNav(nav);
    reply = ok({ ...(dry ? {} : nav.summary()), applied: !dry, savedAs, warnings, report, ...(dry ? { map } : {}) });
    res.json(reply);
  } catch (e) {
    if (!(e instanceof RmfError) && e.code !== 'RMF_SAVE') log.http(`map    rmf import failed: ${e.message}`);
    reply = fail(CODES.INVALID, e.message);
    if (e.warnings && e.warnings.length) reply.data = { warnings: e.warnings };
    res.status(400).json(reply);
  }
  const shown = reply.data && reply.data.map ? { ...reply, data: { ...reply.data, map: '[the converted map]' } } : reply;
  trace({ id: null, name: 'HTTP' }, 'POST /api/map/import-rmf', { bytes: req.body && req.body.length || 0, filename, dryRun: dry, saveAs: q.saveAs || undefined, graph: q.graph }, shown, req.traceAt, req.traceT0);
});

// ---- helpers for the dashboard's own load and Save (kept so its Save button keeps working)
const NAME = /^[\w .()-]+\.json$/, EDITED = /^[\w .()-]+_edited\.json$/;
app.get('/api/default', (req, res) => {
  const f = fs.readdirSync(DATA).find((n) => NAME.test(n) && !EDITED.test(n));
  f ? res.json({ file: f }) : res.status(404).json(fail(CODES.INVALID, 'No .json file in data/.'));
});
app.get('/:name', (req, res, next) => {
  if (!NAME.test(req.params.name)) return next();
  res.sendFile(path.join(DATA, req.params.name), (err) => err && res.status(404).end());
});
app.put('/:name', express.text({ type: () => true, limit: '50mb' }), (req, res) => {
  if (!EDITED.test(req.params.name)) return res.status(400).json({ error: 'Only *_edited.json files can be saved.' });
  try { JSON.parse(req.body); } catch { return res.status(400).json({ error: 'Body is not valid JSON.' }); }
  fs.writeFileSync(path.join(DATA, req.params.name), req.body);
  res.json(ok());
});
app.use((err, req, res, next) => {
  const reply = fail(CODES.INVALID, err.message);
  res.status(err.status || 500).json(reply);
  if (req.traceT0) trace({ id: null, name: 'HTTP' }, req.traceEvent || 'POST /api/map/import', { bytes: Number(req.headers['content-length']) || null }, reply, req.traceAt, req.traceT0);   // e.g. not JSON
});

// ---- Socket.IO: command events (each answered with a reply) and live events
const handlers = {
  'robot:create': (p) => engine.createRobot(p),
  'robot:list': () => engine.listRobots(),
  'robot:get': (p) => engine.getRobot(p),
  'robot:status': (p) => engine.robotStatus(p),
  'robot:configure': (p) => engine.configureRobot(p),
  'robot:delete': (p) => engine.deleteRobot(p),
  'robot:start': (p) => engine.startRobot(p),
  'robot:emergency-stop': (p) => engine.emergencyStop(p),
  'robot:position': (p) => engine.robotPosition(p),
  'robot:path': (p) => engine.robotPath(p),
  'robot:localize': (p) => engine.localize(p),
  'robot:move': (p) => engine.moveRobot(p),         // refused (1008) while Teleop is OFF
  'teleop:get': () => engine.getTeleop(),             // { enabled }
  'teleop:set': (p) => engine.setTeleop(p),           // { enabled: true | false }; OFF ends every manual move
  'robot:stop': (p) => engine.stopRobot(p),
  'robot:fault': (p) => engine.setFault(p),          // { robotID, type: motor | wheel, severity: 0-100 }: slower; 100 = cannot move
  'task:cancel': (p) => engine.cancelTask(p),
  'robot:obstacles': (p) => engine.robotObstacles(p),
  'obstacle:add': (p) => engine.addObstacle(p),
  'obstacle:list': () => engine.listObstacles(),
  'obstacle:remove': (p) => engine.removeObstacle(p),
  'task:assign': (p) => engine.assignTask(p),        // creates the job (Queued); nothing moves yet
  'robot:navigate': (p) => engine.navigateRobot(p),  // { robotID, taskID }: the robot takes the job and starts driving
  'robot:goto': (p) => engine.gotoLocation(p),       // { robotID, location, level?, lift? }: task:assign + robot:navigate
  'location:list': (p) => engine.listLocations(p),   // { level? }: points of interest and charging places
  'task:get': (p) => engine.getTask(p),
  'map:get': () => engine.getMap(),
  'map:level-order': (p) => engine.setLevelOrder(p),
  'map:list': () => ok({ maps: fs.readdirSync(DATA).filter((n) => NAME.test(n)).sort().map((name) => ({ name, edited: EDITED.test(name) })) }),
  'sim:reset': () => engine.reset(),
  'sim:start': () => ok(sim.start()),
  'sim:resume': () => ok(sim.start()),
  'sim:pause': () => ok(sim.pause()),
};
// In the draft but not built yet: they answer cleanly instead of timing out.
for (const ev of ['robot:pause', 'robot:return-to-dock',
  'test:list', 'test:run', 'test:get'])
  handlers[ev] = () => fail(CODES.NOT_IMPLEMENTED, `${ev} is not implemented yet.`);

// Thin adapter: engine events -> Socket.IO broadcasts
for (const ev of ['robot:update', 'task:update', 'task:removed', 'robots:snapshot', 'obstacles:snapshot', 'collision:event', 'map:loaded', 'sim:state', 'teleop:update']) engine.on(ev, (d) => io.emit(ev, d));

io.on('connection', (socket) => {
  log.clients(io.engine.clientsCount, true);
  socket.on('disconnect', () => log.clients(io.engine.clientsCount, false));
  socket.emit('sim:state', sim.state);
  socket.emit('teleop:update', engine.getTeleop().data);
  socket.emit('robots:snapshot', engine.snapshot());
  socket.emit('obstacles:snapshot', engine.obstacleList());
  for (const t of engine.taskList()) socket.emit('task:update', t);
  const client = clientOf(socket);
  for (const [ev, fn] of Object.entries(handlers)) {
    socket.on(ev, (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = {}; }
      const at = new Date().toISOString(), t0 = process.hrtime.bigint();
      let reply;
      try { reply = fn(payload && typeof payload === 'object' ? payload : {}); }
      catch (e) { console.error(e); reply = fail(CODES.INTERNAL, 'Internal error.'); }
      log.command(ev, payload, reply);
      if (typeof ack === 'function') ack(reply);
      trace(client, ev, payload, reply, at, t0);   // after the reply: monitoring only
    });
  }
  // API trace subscription (monitoring, not a command): replies with the traces kept so far and this client's id
  socket.on('api:trace:subscribe', (p, ack) => {
    if (typeof p === 'function') ack = p;
    socket.join(TRACE_ROOM);
    if (typeof ack === 'function') ack(ok({ clientID: socket.id, history: traces }));
  });
  socket.on('api:trace:unsubscribe', (p, ack) => {
    if (typeof p === 'function') ack = p;
    socket.leave(TRACE_ROOM);
    if (typeof ack === 'function') ack(ok());
  });
});

sim.start();
server.listen(PORT, HOST, () => console.log(`Robot simulator API: http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`));
