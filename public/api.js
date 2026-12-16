// Connects the nav graph viewer to the Socket.IO API. Loaded after the viewer's own script, so it can reach
// the viewer's globals (S, side, draw, el, assignTask, stopRobot, addRobot, loadText ...) and swap in server calls.
(() => {//iife means auto start when run
  const socket = io({ auth: { client: 'dashboard' } }); // the name the server's API trace shows for this page
  let net = 'connecting', mapMsg = '', simState = 'running';

  // API console (the Drive tab's Faults callout). The server traces every command any client sends and its reply
  // (api:trace, to clients that subscribe): that is the record, for this page's commands too, so none shows twice.
  // The page logs only what never got a reply from the server (not connected, no reply in time), as page-side. With a
  // server that does not trace (traceOn false), it logs what it sends itself, as before.
  // A command sent while the subscription is being set up waits for it, so the page knows whether to log it itself.
  let traceOn = false, subscribing = null;
  const mine = new Set();   // this page's connection ids (a new one after each reconnect)
  const subscribe = () => { subscribing = new Promise((done) => socket.timeout(5000).emit('api:trace:subscribe', {}, (err, res) => {
    subscribing = null; done();
    if (err || !res || !res.success) return;
    traceOn = true; mine.add(res.data.clientID);
    // what the page logged itself before this (the map import at page load) is in the server's history: drop the copy
    for (let i = apiLog.length - 1; i >= 0; i--) if (apiLog[i].source === untraced) apiLog.splice(i, 1); apiLogChanged();
    for (const t of res.data.history) apiLogTrace(t, mine.has(t.client && t.client.id));
  })); };
  socket.on('api:trace', (t) => apiLogTrace(t, mine.has(t.client && t.client.id)));
  socket.on('disconnect', () => { traceOn = false; });
  const pageSide = { label: 'this page', own: true, local: true }, untraced = { label: 'this page', own: true };

  // send a command and wait for its reply (the Socket.IO acknowledgement)
  const call = (event, payload = {}) => (subscribing ? subscribing.then(() => send(event, payload)) : send(event, payload));
  const send = (event, payload) => new Promise((resolve) => {
    const t0 = performance.now(), entry = traceOn || !socket.connected ? null : apiLogStart(event, payload, untraced);   // a server that does not trace
    const done = (reply, note) => {
      const e = entry || (note ? apiLogStart(event, payload, pageSide) : null);   // traced by the server unless it got no reply
      if (e) apiLogEnd(e, reply, note === 'not sent' ? null : Math.round(performance.now() - t0), note);
      resolve(reply);
    };
    if (!socket.connected) return done({ success: false, failureCode: 0, failureMessage: 'Not connected to the server.' }, 'not sent');
    socket.timeout(5000).emit(event, payload, (err, reply) =>
      err ? done({ success: false, failureCode: 0, failureMessage: 'No reply from the server.' }, 'no reply within 5 s') : done(reply));
  });
  window.robotApi = { socket, call };//global obj so everyone can access

  const badge = el('span', null, 'mute'); badge.id = 'net'; badge.setAttribute('role', 'status');
  $('#conn').append(badge);
  const note = (m) => {
    if (m !== undefined) mapMsg = m;
    const bad = /rejected|cannot reach/.test(mapMsg), up = net === 'connected';
    const text = !up ? (net === 'offline' ? 'Offline' : 'Connecting…') : bad ? 'Map not on server' : /sending/.test(mapMsg) ? 'Sending map…' : 'Connected';
    badge.innerHTML = `<span class="netdot ${!up || bad ? 'bad' : /sending/.test(mapMsg) ? 'wait' : ''}"></span>${text}${simState === 'paused' ? ' · paused' : ''}`;
    badge.title = `Server: ${net}${simState === 'paused' ? ' · simulation paused' : ''}${mapMsg ? ' · ' + mapMsg : ''}`;
  };
  // Live updates rebuild the side panel, but not while you are typing in one of its boxes (or in the bar over the
  // map): that would take you out of the box after every key. The rebuild then waits until you leave the box.
  const typing = () => sliding || (document.activeElement && document.activeElement.closest('#side input:not([type=checkbox]):not([type=color]):not([type=range]), #side select, #side textarea, #banner input, #assign select, #assign input'));
  let stale = false;
  const refresh = () => { if (typing()) stale = true; else { stale = false; side(); } };
  for (const box of ['#side', '#banner', '#assign']) $(box).addEventListener('focusout', () => setTimeout(() => { if (stale && !typing()) refresh(); }, 0));
  const fail = (r, res) => { S.msg = `${r ? r.name + ': ' : ''}${res.failureMessage} [${res.failureCode}]`; refresh(); draw(); };

  // The server plans the route. Its steps name levels and node ids; the page draws with level indexes and its own nodes.
  const lvOf = (name) => S.levels.findIndex((L) => L.name === name);
  const toSteps = (steps) => {
    const out = (steps || []).map((s) => s.type === 'drive'
      ? { type: 'drive', lv: lvOf(s.level), path: s.path.map((id) => S.levels[lvOf(s.level)]?.byId.get(id)).filter(Boolean) }
      : { type: 'lift', lift: s.lift, at: s.at, from: lvOf(s.from), to: lvOf(s.to) });
    return out.some((s) => s.lv < 0 || s.from < 0 || s.to < 0) ? [] : out;   // a level the page does not have: draw nothing
  };
  const taskFrom = (d) => ({ taskID: d.taskID, robotID: d.robotID, destination: d.node, destinationName: d.destination,
    destinationLevel: d.level, lift: d.lift, status: d.status, createdAt: d.createdAt, startedAt: d.startedAt, endedAt: d.endedAt,
    outcome: d.outcome, error: d.error, note: d.note,
    steps: toSteps(d.steps) });
  const sync = (list) => {
    S.robots = list.map((r) => Object.assign(S.robots.find((x) => x.robotID === r.robotID) || {}, r));
    for (const r of S.robots) r.color = r.color || nextColor();
    if (S.robot && !S.robots.includes(S.robot)) S.robot = null;
    robotSeq = Math.max(robotSeq, ...S.robots.map((r) => +String(r.robotID).replace(/\D/g, '') || 0));
    refresh(); draw();
  };

  socket.on('connect', () => {
    net = 'connected'; note(); subscribe(); refreshMaps();
    call('teleop:get').then((res) => { if (res.success) teleop(res.data.enabled); });   // re-sync after a reconnect too
  });
  socket.on('disconnect', () => { net = 'offline'; note(); });
  socket.on('robots:snapshot', sync);
  // The server owns state, position and route (live while robots move); the page keeps its own drawing details.
  // The side panel is rebuilt when the state, task or level changes; otherwise (route, settings, and about once a
  // second while robots move) only when you are not typing in it.
  let panelAt = 0;
  socket.on('robot:update', (d) => {
    const r = S.robots.find((x) => x.robotID === d.robotID), now = Date.now();
    const panel = !r || r.state !== d.state || r.activeTask !== d.activeTask || r.level !== d.level ||
      (!typing() && ('route' in d || now - panelAt > 1000));
    if (r) Object.assign(r, d); else S.robots.push({ ...d, color: nextColor() });
    if (panel) { panelAt = now; refresh(); }
    draw();
  });
  socket.on('task:update', (d) => {
    const t = S.tasks.find((x) => x.taskID === d.taskID);
    if (t) Object.assign(t, { robotID: d.robotID, status: d.status, startedAt: d.startedAt, endedAt: d.endedAt, outcome: d.outcome, error: d.error, note: d.note, steps: toSteps(d.steps) }); else S.tasks.push(taskFrom(d));
    refresh(); draw();
  });
  socket.on('task:removed', (d) => { S.tasks = S.tasks.filter((t) => t.taskID !== d.taskID); refresh(); draw(); });
  socket.on('sim:state', (s) => { if (s === 'reset') { S.tasks = []; refresh(); draw(); } else { simState = s; showSim(); } });

  // Assign task: task:assign creates the job (reserved for this robot, nothing moves yet), then robot:navigate has the
  // robot take it: the server plans the route and starts it moving (its updates arrive before this reply).
  // If the robot cannot start it (no route, busy ...), the job is cancelled so it is not left waiting.
  assignTask = async function (r, node, levelName, lift) {
    S.picking = null; S.msg = '';
    const job = await call('task:assign', { robotID: r.robotID, destination: node.poi || node.id, level: levelName, lift: lift || undefined });
    if (!job.success) return fail(r, job);
    const res = await call('robot:navigate', { robotID: r.robotID, taskID: job.data.taskID });
    // could not start it (no route, busy ...): cancel the job, keeping the real reason on it
    if (!res.success) { call('task:cancel', { taskID: job.data.taskID, reason: res.failureMessage, failureCode: res.failureCode || undefined }); return fail(r, res); }
    let t = S.tasks.find((x) => x.taskID === res.data.taskID);
    if (!t) { t = taskFrom(res.data); S.tasks.push(t); }
    side(); draw();
  };
  // E-stop: robot:emergency-stop. The page changes nothing itself: the robot (Error) and its job (Failed) change from
  // what the server sends before it replies (robot:update, task:update). If it fails, the error shows and nothing
  // changes. A click while one is on its way sends nothing more and gets that one's reply; once it is answered, the
  // next click sends a new one. Resolves with the reply, so Delete can wait for it.
  const estops = new Map();   // robotID -> the robot:emergency-stop on its way
  stopRobot = function (r) {
    const id = r.robotID;
    if (estops.has(id)) return estops.get(id);
    const p = call('robot:emergency-stop', { robotID: id }).then((res) => { estops.delete(id); if (!res.success) fail(r, res); else { refresh(); draw(); } return res; });
    estops.set(id, p); return p;
  };
  // Stop is a pause (robot:stop) until Resume (robot:start); Cancel task is task:cancel. The server holds the robot meanwhile.
  pauseRobot = function (r) { call('robot:stop', { robotID: r.robotID }).then((res) => { if (!res.success) fail(r, res); }); };
  resumeRobot = function (r) { call('robot:start', { robotID: r.robotID }).then((res) => { if (!res.success) fail(r, res); }); };
  // A Queued job with a note (why robot:navigate could not start it, e.g. no route) keeps that reason when cancelled.
  cancelTask = function (r, t) {
    const why = t.status === 'Queued' && t.note ? { reason: t.note, failureCode: /no route/i.test(t.note) ? 2003 : undefined } : {};
    call('task:cancel', { taskID: t.taskID, ...why }).then((res) => { if (!res.success) fail(r, res); });
  };

  // Go To (Drive tab): the places from location:list, then robot:goto (the server makes the job and starts it).
  listLocations = () => call('location:list');
  gotoLocation = (r, location, level) => call('robot:goto', { robotID: r.robotID, location, level });

  // Adding a robot on the map also creates it on the server, which assigns the real ID.
  const _add = addRobot;
  addRobot = function (x, y) {
    const r = _add(x, y);
    call('robot:create', { name: r.name, speed: r.speed, sensorRange: r.sensorRange, maxDetour: r.maxDetour, runtime: r.runtime,
      startPosition: { level: r.level, x: r.position.x, y: r.position.y, z: r.position.z, orientation: r.orientation } }).then((res) => {
      if (res.success) {
        r.robotID = res.data.robotID; r.state = res.data.state; r.position = res.data.position;   // the server sets z from the level
        S.robots = S.robots.filter((o, i, a) => a.findIndex((p) => p.robotID === o.robotID) === i);
        showRobot(S.robots.find((o) => o.robotID === r.robotID) || r);   // the robot you added is the one shown, card open
        side(); draw();
      } else { S.robots = S.robots.filter((o) => o !== r); if (S.robot === r) S.robot = null; fail(null, res); }
    });
    return r;
  };
  // Deleting a robot deletes it on the server: first an emergency stop if it is on a job or a move (the server will not
  // delete a robot with a job), then robot:delete. It leaves the page only once the server has deleted it (its
  // robots:snapshot and task:removed come first; _del then tidies up the page). If the E-stop fails, it is not deleted;
  // if the delete fails, it stays, with the error. While a delete is on its way (r.deleting) more clicks send nothing.
  const _del = deleteRobot, deletes = new Map();   // robotID -> the delete on its way
  deleteRobot = function (r) {
    const id = r.robotID;
    if (deletes.has(id)) return deletes.get(id);
    r.deleting = true;
    const p = (async () => {
      if (r.activeTask || r.activeMove) { const s = await stopRobot(r); if (!s.success) return s; }   // stopRobot shows its error
      const res = await call('robot:delete', { robotID: id });
      if (res.success) _del(r); else fail(r, res);
      return res;
    })().finally(() => { deletes.delete(id); r.deleting = false; refresh(); draw(); });
    deletes.set(id, p); refresh(); return p;
  };
  // Dragging a robot moves it on the server too (robot:localize). A robot on a task cannot be moved: it snaps back.
  robotMoved = function (r) {
    call('robot:localize', { robotID: r.robotID, level: r.level, position: { x: r.position.x, y: r.position.y } }).then((res) => {
      if (res.success) { Object.assign(r, res.data); side(); draw(); return; }
      fail(r, res);
      call('robot:get', { robotID: r.robotID }).then((g) => { if (g.success) { Object.assign(r, g.data); side(); draw(); } });
    });
  };
  // Low-level movement (robot:move): the server drives the robot over time and sends robot:update as it goes.
  moveRobot = function (r, command, amount) {
    const p = { robotID: r.robotID, command };
    if (command === 'rotate') p.angle = amount; else if (command !== 'stop') p.distance = amount;
    call('robot:move', p).then((res) => { if (!res.success && res.failureCode !== 1008) fail(r, res); });
  };
  // Teleop is the server's (teleop:get / teleop:set / teleop:update): S.teleop changes only from what it says, so the
  // page never shows Teleop ON when the server has it OFF. Switching OFF sends no robot:move stop: the server ends
  // every manual move itself; a key still held is just forgotten.
  const teleop = (on) => {
    on = on === true;
    if (!on) teleDrop();
    if (S.teleop === on) return;
    S.teleop = on; refresh(); draw();
  };
  socket.on('teleop:update', (d) => teleop(d && d.enabled));
  setTeleop = function (on) {
    call('teleop:set', { enabled: !!on }).then((res) => { if (res.success) teleop(res.data.enabled); else fail(null, res); });
  };
  // Settings changed in the panel go to the server (robot:configure).
  robotChanged = function (r, fields) {
    call('robot:configure', { robotID: r.robotID, fields }).then((res) => { if (!res.success) fail(r, res); });
  };
  // Heading (Hardware settings): robot:configure orientation. The page's heading changes only from the server's reply
  // (and its robot:update); if it is refused, the error shows and the box goes back to the robot's real heading.
  robotHeading = function (r, deg) {
    return call('robot:configure', { robotID: r.robotID, fields: { orientation: deg } }).then((res) => {
      if (res.success) { r.orientation = res.data.orientation; refresh(); draw(); } else fail(r, res);   // fail() redraws the panel
    });
  };
  // Faults set in the panel go to the server (robot:fault); its robot:update brings the result back.
  robotFault = function (r, type, value) {
    const p = { robotID: r.robotID, type };
    if (type === 'sensor' || type === 'map') p.active = !!value; else p.severity = value;   // sensor, map: yes / no; motor, wheel: %
    call('robot:fault', p).then((res) => { if (!res.success) fail(r, res); });
  };
  // Clear error (after an emergency stop) or Clear collision (after a sensor fault crash): robot:start.
  clearRobot = function (r) { call('robot:start', { robotID: r.robotID }).then((res) => { if (!res.success) fail(r, res); }); };

  // Obstacles live on the server, so every dashboard sees the same ones.
  socket.on('obstacles:snapshot', (list) => { S.obstacles = list; refresh(); draw(); });
  addObstacle = function (x, y) {
    const L = lvl(), radius = +S.obsDraft.radius > 0 ? +S.obsDraft.radius : 0.5;
    S.placingObs = false; S.obsGhost = null;
    call('obstacle:add', { level: L.name, x, y, radius }).then((res) => { if (!res.success) fail(null, res); });
  };
  removeObstacle = function (o) { call('obstacle:remove', { obstacleID: o.obstacleID }).then((res) => { if (!res.success) fail(null, res); }); };

  // Simulation controls (draft 5.1, 8.4): pause or resume the clock that moves robots; reset robots and tasks.
  const pauseBtn = ibtn('pause', 'Pause', 'Pause or resume all robot movement (sim:pause / sim:resume)');
  const resetBtn = ibtn('reset', 'Reset', 'Put every robot back at its start point and clear all jobs (sim:reset)');
  pauseBtn.onclick = () => call(simState === 'running' ? 'sim:pause' : 'sim:resume').then((res) => { if (!res.success) fail(null, res); });
  resetBtn.onclick = () => { if (confirm('Reset the simulation? Every robot goes back to its start point and all jobs are cleared.')) call('sim:reset').then((res) => { if (!res.success) fail(null, res); }); };
  // Run timer next to Reset: how long the simulation clock has been running since this page connected (stops while
  // paused, starts again from 0 when the page reconnects). Display only: it sends nothing to the server.
  const runClock = el('span', '0:00:00', 'mute');
  runClock.title = 'How long the simulation has been running (since this page connected; not counting pauses)';
  runClock.style.cssText = 'font-variant-numeric:tabular-nums;font-size:12px;min-width:52px';
  let runMs = 0, runSince = null;
  const runTime = () => runMs + (runSince ? Date.now() - runSince : 0);
  const showRun = () => { const s = Math.floor(runTime() / 1000); runClock.textContent = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const runFrom = (state) => {   // follows the clock: counts while it runs, holds while it is paused or offline
    if (state === 'running' && !runSince) runSince = Date.now();
    else if (state !== 'running' && runSince) { runMs += Date.now() - runSince; runSince = null; }
    showRun();
  };
  setInterval(showRun, 250);
  socket.on('connect', () => { runMs = 0; runSince = null; showRun(); });   // the server sends sim:state right after
  socket.on('disconnect', () => runFrom('offline'));
  $('#simtools').append(pauseBtn, resetBtn, runClock);
  function showSim() {
    runFrom(simState);
    const run = simState === 'running';
    pauseBtn.innerHTML = svg(run ? 'pause' : 'play') + `<span class="lbl">${run ? 'Pause' : 'Resume'}</span>`;
    pauseBtn.setAttribute('aria-pressed', String(!run)); note();
  }

  // Reordering levels on the page reorders them on the server too, so z (the level number) matches on both.
  const _order = setOrder;
  setOrder = function (next) {
    _order(next);
    call('map:level-order', { levels: S.levels.map((L) => L.name) }).then((res) => { if (!res.success) fail(null, res); });
  };

  // The nav graph is also sent to the server (the one HTTP endpoint in the draft); the server resets robots and tasks.
  // Resolves with the server's reply (or why there was none), so Apply map can wait for it; it is in the API console too.
  const sendMap = (text) => {
    note('sending nav graph…');
    const entry = traceOn ? null : apiLogStart('POST /api/map/import', { bytes: text.length }, untraced), t0 = performance.now();
    const done = (res, note2) => {   // the server traces the import itself; the page logs only a failure to reach it
      const e = entry || (note2 ? apiLogStart('POST /api/map/import', { bytes: text.length }, pageSide) : null);
      if (e) apiLogEnd(e, res, Math.round(performance.now() - t0), note2);
      return res;
    };
    return fetch('/api/map/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text })
      .then((r) => r.json())
      .then((res) => { if (res.success) GOTO.list = null;   // Go To fetches the new map's places
        note(res.success ? 'nav graph loaded on the server' : `server rejected the nav graph (${res.failureCode}): ${res.failureMessage}`); return done(res); })
      .catch(() => { note('cannot reach the server'); return done({ success: false, failureCode: 0, failureMessage: 'Cannot reach the server.' }, 'no reply'); });
  };
  sendNavGraph = sendMap;   // Apply map (edit mode), the map selector
  listMaps = () => call('map:list');   // the map selector
  const _load = loadText;
  loadText = function (text, src) { _load(text, src); if (!S.error) sendMap(text); };
  if (S.levels.length && S.json) sendMap(JSON.stringify(S.json));   // the page may have auto-loaded before this script ran
  note();
})();
