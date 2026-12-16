// Task Engine + virtual robot environment. No network code in here, so it can be tested on its own.
// Every command method returns a standard reply { success, failureCode?, failureMessage?, data? }.
const { EventEmitter } = require('node:events');
const { CODES: C, ok, fail } = require('./protocol');
const { planRoute, planDetour } = require('./planner');
const { advance, routeLength, firstBlock, blocks, edgeDist, distToPath, entry, norm, ROBOT_RADIUS, STOP_GAP, SLOW_FACTOR, TURN_RATE } = require('./simulation');
const { TrafficManager, SAFE_DIST, RESUME_GAP, polyline, nearest, pathGap, corridorMap } = require('./traffic');
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// A duration: seconds (a number), or text such as "1 day", "2 hours", "1h 30m", "5 mins", "45 s". Returns seconds, or
// null when it cannot be read (text without a unit, nothing above 0).
function parseDuration(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v !== 'string') return null;
  const unit = { d: 86400, h: 3600, m: 60, s: 1 }, re = /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi;
  let total = 0, used = '';
  for (const [all, n, u] of v.matchAll(re)) { total += +n * unit[u[0].toLowerCase()]; used += all; }
  return total > 0 && v.replace(/[\s,]|and/gi, '').length === used.replace(/\s/g, '').length ? total : null;
}
const FAULTS = ['motor', 'wheel'];   // physical faults robot:fault can set (severity 0-100 %)
const clone = (o) => structuredClone(o);
const CHARGE_RADIUS = 0.5;  // m: a robot this close to a charging place, with nothing to do, is Charging
const DEFAULT_RUNTIME = 8 * 3600;   // s: how long a full battery lasts, unless the robot is given its own runtime
const DONE_SECONDS = 2;    // a robot stays Completed this long after reaching its destination, then goes Idle
const DECIDE_SECONDS = 1;  // after stopping for an obstacle, the robot waits this long before trying a reroute
const RETRY_SECONDS = 3;   // while waiting at an obstacle, it tries a reroute again this often
const STUCK_SECONDS = 10;  // still no reroute this long after the first failed try: the robot goes from Waiting to Stuck
const FAR_DETOUR = 25;     // m: how far off the planned path to look for any way round, to tell "too far" from "none"
const GIVE_WAY_SECONDS = 5;        // robots blocking each other this long: the lower-priority one gives way
const GIVE_WAY_STEP = 2;           // ... and if it cannot, the next one tries this much later (all before STUCK_SECONDS)
const PARKED_SECONDS = 2;          // waiting this long for a parked robot (no job) in its way: go round it on the floor
const MAKE_WAY_METRES = 20;        // a robot making way drives at most this far to a node off the other robots' paths

class Engine extends EventEmitter {
  constructor({ now = () => new Date().toISOString() } = {}) {
    super();
    this.now = now; this.nav = null;
    this.robots = new Map(); this.starts = new Map(); this.tasks = new Map();
    this.obstacles = new Map(); this.obstacleSeq = 0;   // obstacleID -> { obstacleID, level, x, y, z, radius }
    this.motion = new Map();   // robotID -> movement bookkeeping while it drives a route, or { idleIn } after it arrives
    this.robotSeq = 0; this.taskSeq = 0;
    this.traffic = new TrafficManager(); this.trafficSeq = 0;   // multi-robot path reservations (see traffic.js)
    this.broken = new Map();   // robotID -> { state, status }: a fault stops it (Error); what it was doing before
    this.teleop = false;       // Teleop (simulator-wide): robot:move is accepted only while it is ON. Starts OFF.
  }
  snapshot() { return [...this.robots.values()].map(clone); }
  taskList() { return [...this.tasks.values()].map(clone); }
  _pushRobot(r) { this.emit('robot:update', clone(r)); }
  _pushTask(t) { this.emit('task:update', clone(t)); }
  _find(p) {
    if (typeof p.robotID !== 'string') return [null, fail(C.INVALID, 'robotID is required.')];
    const r = this.robots.get(p.robotID);
    return r ? [r] : [null, fail(C.ROBOT_NOT_FOUND, `No robot ${p.robotID}.`)];
  }
  // Where a robot with nothing to do rests: Charging when it stands at a charging place (within CHARGE_RADIUS of a node
  // whose name has "charg" in it, on its level), else Idle.
  _rest(r) {
    const at = this.nav && (this.nav.chargers || []).some((c) => c.level === r.level && Math.hypot(c.x - r.position.x, c.y - r.position.y) <= CHARGE_RADIUS);
    return at ? 'Charging' : 'Idle';
  }
  // level name -> z (its index in the nav graph), or null when there is no nav graph
  _z(level) { const i = this.nav ? this.nav.levelNames.indexOf(level) : -1; return i >= 0 ? i : null; }

  setNav(nav) {
    this.nav = nav; this.obstacles.clear(); this.obstacleSeq = 0;
    this.reset(true); this._pushObstacles(); this.emit('map:loaded', nav.summary());
  }
  getMap() { return this.nav ? ok(this.nav.summary()) : fail(C.NO_NAV_GRAPH, 'No nav graph imported yet.'); }
  // location:list { level? }: the places a robot can be sent to by name: points of interest and charging places (an
  // unnamed charging place is listed under its node id), in level order.
  listLocations(p) {
    if (!this.nav) return fail(C.NO_NAV_GRAPH, 'No nav graph imported yet.');
    if (p.level !== undefined && !this.nav.levelNames.includes(p.level)) return fail(C.INVALID, `No level "${p.level}" on the map.`);
    const places = new Map();   // "level node" -> location
    for (const q of this.nav.pois) places.set(`${q.level} ${q.node}`, { name: q.name, level: q.level, nodeID: q.node, x: q.x, y: q.y, charger: false });
    for (const c of this.nav.chargers) {
      const k = `${c.level} ${c.node}`;
      if (places.has(k)) places.get(k).charger = true;
      else places.set(k, { name: c.name, level: c.level, nodeID: c.node, x: c.x, y: c.y, charger: true });
    }
    const order = this.nav.levelNames;
    const locations = [...places.values()].filter((l) => p.level === undefined || l.level === p.level)
      .sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
    return ok({ locations });
  }
  // The dashboard reordered its levels: z (the level number) follows the new order for robots, start points and tasks.
  setLevelOrder(p) {
    if (!this.nav) return fail(C.NO_NAV_GRAPH, 'No nav graph imported yet.');
    const names = this.nav.levelNames, l = p.levels;
    if (!Array.isArray(l) || l.length !== names.length || !names.every((n) => l.includes(n))) return fail(C.INVALID, 'levels must list every level name once.');
    names.splice(0, names.length, ...l);
    for (const r of this.robots.values()) { r.position.z = this._z(r.level); for (const q of r.route) q.z = this._z(q.level); }
    for (const s of this.starts.values()) s.position.z = this._z(s.level);
    for (const t of this.tasks.values()) { t.z = this._z(t.level); this._pushTask(t); }
    for (const o of this.obstacles.values()) o.z = this._z(o.level);
    this._pushObstacles();
    this.emit('robots:snapshot', this.snapshot());
    return ok(this.nav.summary());
  }

  // reset(true) also forgets the robots (used when a new nav graph replaces the environment)
  reset(forgetRobots = false) {
    this.tasks.clear(); this.taskSeq = 0; this.motion.clear(); this.broken.clear();
    if (forgetRobots) { this.robots.clear(); this.starts.clear(); this.robotSeq = 0; }
    for (const r of this.robots.values()) Object.assign(r, clone(this.starts.get(r.robotID)), { state: 'Idle', activeTask: null, route: [], routeIndex: 0, routeProgress: 0, blockedBy: [], activeMove: null, stopped: false, faults: { motor: 0, wheel: 0, sensor: false, map: false }, mapLevel: null, battery: 100 });
    for (const r of this.robots.values()) r.state = this._rest(r);
    this.emit('sim:state', 'reset'); this.emit('robots:snapshot', this.snapshot());
    return ok();
  }

  createRobot(p) {
    if (p.name !== undefined && (typeof p.name !== 'string' || !p.name.trim())) return fail(C.INVALID, 'name must be non-empty text.');
    if (p.speed !== undefined && !(isNum(p.speed) && p.speed > 0)) return fail(C.INVALID, 'speed must be a number above 0.');
    const bad = this._badSensing(p); if (bad) return bad;
    const bat = this._badBattery(p); if (bat) return bat;
    const sp = p.startPosition === undefined ? {} : p.startPosition;
    if (!sp || typeof sp !== 'object') return fail(C.INVALID, 'startPosition must be an object.');
    for (const k of ['x', 'y', 'z', 'orientation']) if (sp[k] !== undefined && !isNum(sp[k])) return fail(C.INVALID, `startPosition.${k} must be a number.`);
    if (sp.level !== undefined && this.nav && !this.nav.levels[sp.level]) return fail(C.INVALID, 'startPosition.level is not on the nav graph.');
    if (sp.z !== undefined && !Number.isInteger(sp.z)) return fail(C.INVALID, 'startPosition.z must be a whole level number.');
    const id = 'robot_' + ++this.robotSeq;
    const level = sp.level ?? (this.nav ? this.nav.levelNames[0] : null);
    const r = {
      robotID: id, name: p.name ? p.name.trim() : 'Robot ' + this.robotSeq, state: 'Idle', level,
      // z is the level: its index in the nav graph (the node pose.z in the file is a heading, not a floor)
      position: { x: sp.x ?? 0, y: sp.y ?? 0, z: this._z(level) ?? sp.z ?? 0 }, orientation: sp.orientation ?? 0,
      speed: p.speed ?? 0.5, activeTask: null, route: [], routeIndex: 0, routeProgress: 0,
      // sensorRange: how far (m) it senses obstacles; maxDetour: how far (m) a reroute may stray from the planned path
      sensorRange: p.sensorRange ?? 2, maxDetour: p.maxDetour ?? 5, blockedBy: [],
      activeMove: null,   // the robot:move command it is carrying out: { command, distance | angle, done }
      stopped: false,     // paused by robot:stop (holds its task or move until robot:start)
      // physical faults (robot:fault): motor / wheel %: slower, and at 100 it cannot move; sensor: it cannot sense
      // obstacles or walls, so it drives into them (Collision); map: after a lift its map does not switch
      faults: { motor: 0, wheel: 0, sensor: false, map: false },
      mapLevel: null,     // with a map switch fault: the level whose map it is still using (null: its own level's)
      // battery: % left; runtime: how long (s) a full battery lasts. It drains while the robot is not charging; at 0 it
      // is Offline until it is put on a charging place (where it is charged to 100 % at once)
      battery: p.battery ?? 100, runtime: p.runtime === undefined ? DEFAULT_RUNTIME : parseDuration(p.runtime),
    };
    this.robots.set(id, r);
    r.state = this._rest(r);
    this.starts.set(id, { level: r.level, position: clone(r.position), orientation: r.orientation });
    this._pushRobot(r);
    return ok(clone(r));
  }
  listRobots() { return ok(this.snapshot()); }
  getRobot(p) { const [r, e] = this._find(p); return e || ok(clone(r)); }
  robotStatus(p) { const [r, e] = this._find(p); return e || ok({ robotID: r.robotID, state: r.state }); }
  configureRobot(p) {
    const [r, e] = this._find(p); if (e) return e;
    const f = p.fields;
    if (!f || typeof f !== 'object') return fail(C.INVALID, 'fields is required.');
    for (const k of Object.keys(f)) if (!['name', 'speed', 'sensorRange', 'maxDetour', 'runtime', 'battery', 'orientation'].includes(k)) return fail(C.INVALID, `Cannot change "${k}".`);
    const bat = this._badBattery(f); if (bat) return bat;
    if (f.battery !== undefined && r.state === 'Offline') return this._offlineFail(r);
    if (f.orientation !== undefined) { const no = this._badHeading(r, f.orientation); if (no) return no; }
    const bad = this._badSensing(f); if (bad) return bad;
    if (f.name !== undefined && (typeof f.name !== 'string' || !f.name.trim())) return fail(C.INVALID, 'name must be non-empty text.');
    if (f.speed !== undefined && !(isNum(f.speed) && f.speed > 0)) return fail(C.INVALID, 'speed must be a number above 0.');
    if (f.name !== undefined) r.name = f.name.trim();
    if (f.speed !== undefined) r.speed = f.speed;
    if (f.sensorRange !== undefined) r.sensorRange = f.sensorRange;
    if (f.maxDetour !== undefined) r.maxDetour = f.maxDetour;
    if (f.runtime !== undefined) r.runtime = parseDuration(f.runtime);
    // turned on the spot: only its heading changes (not its position, its start point or its state)
    if (f.orientation !== undefined) r.orientation = norm(f.orientation % 360);
    if (f.battery !== undefined) { r.battery = f.battery; if (r.battery <= 0) { this._offline(r); return ok(clone(r)); } }
    this._pushRobot(r);
    return ok(clone(r));
  }
  // Heading set by hand (robot:configure orientation, degrees; kept as -180 to 180 like every heading): only while the
  // robot stands still and is free (Idle, Charging, or Completed: just arrived, as task:assign allows). On a job the route sets its heading, robot:move turns it, and after an emergency
  // stop (Error), a collision or a breakdown it must be cleared first.
  _badHeading(r, deg) {
    if (!isNum(deg)) return fail(C.INVALID, 'orientation must be a number of degrees.');
    if (r.state === 'Offline') return this._offlineFail(r);
    if (r.activeTask) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} has ${r.activeTask}: its heading follows the route. Cancel the job or let it finish first.`);
    if (r.activeMove) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is carrying out robot:move. Stop it first.`);
    if (!['Idle', 'Charging', 'Completed'].includes(r.state)) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is ${r.state}: its heading can only be set while it stands still with no job (Idle, Charging or Completed).`);
    return null;
  }
  _badSensing(f) {
    if (f.sensorRange !== undefined && !(isNum(f.sensorRange) && f.sensorRange > 0)) return fail(C.INVALID, 'sensorRange must be a number above 0.');
    if (f.maxDetour !== undefined && !(isNum(f.maxDetour) && f.maxDetour >= 0)) return fail(C.INVALID, 'maxDetour must be a number, 0 or more.');
    return null;
  }
  deleteRobot(p) {
    const [r, e] = this._find(p); if (e) return e;
    if (r.activeTask) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} has a task. Stop it first (robot:emergency-stop).`);
    this.robots.delete(r.robotID); this.starts.delete(r.robotID); this.motion.delete(r.robotID); this.broken.delete(r.robotID);
    // its tasks go with it, so none are left pointing at a robot that no longer exists
    for (const t of [...this.tasks.values()]) if (t.robotID === r.robotID) {
      this.tasks.delete(t.taskID); this.emit('task:removed', { taskID: t.taskID, robotID: r.robotID });
    }
    this.emit('robots:snapshot', this.snapshot());
    return ok();
  }
  // Resumes a robot paused by robot:stop, carrying on with its task or move from where it is.
  // Otherwise clears an Error state (or a finished Completed one) so the robot can take a task again.
  startRobot(p) {
    const [r, e] = this._find(p); if (e) return e;
    if (r.state === 'Offline') return this._offlineFail(r);
    if (this.broken.has(r.robotID)) return this._cannotMove(r);
    const m = this.motion.get(r.robotID);
    if (r.state === 'Collision') {   // carry on after a collision (with its task, if it had one)
      const t = r.activeTask && this.tasks.get(r.activeTask);
      r.blockedBy = [];
      if (m && m.crash) {
        m.crash = false; r.state = 'Moving';
        if (t) { t.status = 'Running'; t.note = `Collision cleared (robot:start). Carrying on${r.faults.sensor ? ', still with a sensor fault' : ''}.`; this._pushTask(t); }
      } else r.state = this._rest(r);
      this._pushRobot(r);
      return ok(clone(r));
    }
    if (r.stopped && m && m.stopped) {
      const t = this.tasks.get(r.activeTask), was = m.stopped;
      delete m.stopped;
      r.stopped = false; r.state = was.state;
      if (t) { t.status = was.status; t.note = 'Resumed (robot:start).'; this._pushTask(t); }
      this._pushRobot(r);
      return ok(clone(r));
    }
    if (r.state === 'Error' || r.state === 'Completed') { this.motion.delete(r.robotID); r.state = this._rest(r); this._pushRobot(r); }
    else if (!['Idle', 'Charging'].includes(r.state)) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is ${r.state}.`);
    return ok(clone(r));
  }
  // Pause (draft 8.2 robot:stop): the robot holds where it is, keeping its task or move, until robot:start resumes it.
  // While stopped the robot is Paused (and stopped: true); its task stays active as Waiting. Waiting on the robot itself
  // means it is working out a way past an obstacle (or riding a lift). task:cancel cancels the task instead.
  stopRobot(p) {
    const [r, e] = this._find(p); if (e) return e;
    if (r.state === 'Offline') return this._offlineFail(r);
    const m = this.motion.get(r.robotID);
    if (!m || !(r.activeTask || r.activeMove)) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} has no task or move to stop.`);
    if (r.stopped) return ok(clone(r));
    if (this.broken.has(r.robotID)) return this._cannotMove(r);
    if (r.state === 'Collision') return this._collided(r);
    const t = this.tasks.get(r.activeTask);
    m.stopped = { state: r.state, status: t ? t.status : null };
    r.stopped = true; r.state = 'Paused';
    if (t) { t.status = 'Waiting'; t.note = 'Paused (robot:stop). robot:start resumes it, task:cancel cancels it.'; this._pushTask(t); }
    this._pushRobot(r);
    return ok(clone(r));
  }
  // Cancels a task that is still active (running, waiting or stopped). It ends as Failed with a "Cancelled" outcome,
  // and its robot goes Idle where it is.
  cancelTask(p) {
    const t = typeof p.taskID === 'string' && this.tasks.get(p.taskID);
    if (!t) return fail(C.TASK_NOT_FOUND, `No task ${p.taskID}.`);
    if (!['Queued', 'Running', 'Waiting'].includes(t.status)) return fail(C.INVALID, `${t.taskID} is ${t.status}: only an active task can be cancelled.`);
    // reason (optional): why it is cancelled, kept on the job in place of the plain "Cancelled" (with failureCode, if
    // given: the failure that made it pointless, such as 2003 no route when robot:navigate could not start it)
    if (p.reason !== undefined && (typeof p.reason !== 'string' || !p.reason.trim())) return fail(C.INVALID, 'reason must be non-empty text.');
    if (p.failureCode !== undefined && !Number.isInteger(p.failureCode)) return fail(C.INVALID, 'failureCode must be a whole number.');
    const reason = p.reason && p.reason.trim().slice(0, 500), started = t.status !== 'Queued';
    Object.assign(t, { status: 'Failed', endedAt: this.now(),
      outcome: reason ? `${started ? 'Cancelled' : 'Not started'}: ${reason}` : 'Cancelled before reaching the destination.',
      error: { failureCode: reason && p.failureCode !== undefined ? p.failureCode : C.TASK_CANCELLED, failureMessage: reason || 'Cancelled (task:cancel).' }, note: null });
    this._pushTask(t);
    const r = this.robots.get(t.robotID);
    if (r && r.activeTask === t.taskID) {
      Object.assign(r, { activeTask: null, route: [], routeIndex: 0, routeProgress: 0, blockedBy: [], stopped: false });
      this._setState(r, this._rest(r), null);   // Idle or Charging; a broken robot stays in Error until its fault is cleared
      this.motion.delete(r.robotID);
      this._pushRobot(r);
    }
    return ok(clone(t));
  }
  emergencyStop(p) {
    const [r, e] = this._find(p); if (e) return e;
    if (r.state === 'Offline') return this._offlineFail(r);
    const t = r.activeTask && this.tasks.get(r.activeTask);
    if (t) {
      Object.assign(t, { status: 'Failed', endedAt: this.now(), outcome: 'Not reached. Emergency stop.', error: { failureCode: C.EMERGENCY_STOP, failureMessage: 'Emergency stop' } });
      this._pushTask(t);
    }
    r.activeTask = null; this._setState(r, 'Error', null); r.route = []; r.routeIndex = 0; r.routeProgress = 0; r.blockedBy = []; r.activeMove = null; r.stopped = false; this.motion.delete(r.robotID);
    this._pushRobot(r);
    return ok(clone(r));
  }
  // Physical faults (robot:fault { robotID, type: 'motor' | 'wheel', severity: 0-100 }), to test how the fleet copes.
  // A fault slows the robot: it drives and turns at (1 - severity / 100) of its normal rate, and faults multiply
  // (motor 50 and wheel 50: a quarter). At 100 it cannot move at all. It then stops where it is (Error), keeping its
  // task (Waiting) or move, and others keep out of its way and wait for it. Lower or clear the fault (severity 0)
  // and it carries on by itself. While it cannot move, robot:start / robot:stop / robot:move are refused;
  // task:cancel and robot:emergency-stop still work, and it can still be moved by hand (robot:localize).
  // Sensor fault (robot:fault { robotID, type: 'sensor', active: true | false }): the robot keeps moving but cannot
  // sense obstacles or walls, so it does not slow down, stop or go round them: it drives into them and stops there
  // (Collision, see _crash). active false: its sensors work again.
  setFault(p) {
    const [r, e] = this._find(p); if (e) return e;
    if (r.state === 'Offline') return this._offlineFail(r);
    if (p.type === 'sensor') return this._sensorFault(r, p);
    if (p.type === 'map') return this._mapFault(r, p);
    if (!FAULTS.includes(p.type)) return fail(C.INVALID, `type must be ${FAULTS.join(', ')}, sensor or map.`);
    if (!(isNum(p.severity) && p.severity >= 0 && p.severity <= 100)) return fail(C.INVALID, 'severity must be a number from 0 (no fault) to 100 (cannot move).');
    r.faults[p.type] = p.severity;
    const t = r.activeTask && this.tasks.get(r.activeTask), health = this._health(r), id = r.robotID;
    if (health <= 0 && !this.broken.has(id)) {   // breaks down: stops where it is
      this.broken.set(id, { state: r.state, status: t ? t.status : null });
      r.state = 'Error';
      if (t) { t.status = 'Waiting'; t.note = `${this._faultText(r)}: it cannot move. Lower or clear the fault (robot:fault) to carry on.`; }
    } else if (health > 0 && this.broken.has(id)) {   // can move again: back to what it was doing
      const was = this.broken.get(id);
      this.broken.delete(id);
      r.state = was.state;
      if (t) { t.status = was.status || t.status; t.note = health < 1 ? `${this._faultText(r)}: carrying on at ${Math.round(health * 100)}% speed.` : 'Fault cleared: carrying on.'; }
    } else if (t && health > 0) t.note = health < 1 ? `${this._faultText(r)}: driving at ${Math.round(health * 100)}% speed.` : 'Fault cleared.';
    if (t) this._pushTask(t);
    this._pushRobot(r);
    return ok(clone(r));
  }
  // how much of its normal speed (and turn rate) the robot has with its faults: 1 healthy, 0 cannot move
  _health(r) { return FAULTS.reduce((h, k) => h * (1 - (r.faults[k] || 0) / 100), 1); }
  _sensorFault(r, p) {
    if (typeof p.active !== 'boolean') return fail(C.INVALID, 'active must be true (sensor fault) or false (sensors work).');
    r.faults.sensor = p.active;
    const m = this.motion.get(r.robotID), t = r.activeTask && this.tasks.get(r.activeTask);
    if (p.active && m && m.avoid) {   // it no longer sees the obstacle it was stopped for: it drives on
      m.avoid = null; r.blockedBy = [];
      if (['Waiting', 'Stuck'].includes(r.state)) { r.state = 'Moving'; if (t) t.status = 'Running'; }
    }
    if (t) { t.note = p.active ? 'Sensor fault: it cannot sense obstacles or walls, and may drive into them.' : 'Sensor fault cleared: it senses obstacles and walls again.'; this._pushTask(t); }
    this._pushRobot(r);
    return ok(clone(r));
  }
  // Map switch fault (robot:fault { robotID, type: 'map', active: true | false }): when the robot comes out of a lift its
  // map does not switch to the new floor. It thinks it is at the same spot on the floor it came from, and drives the
  // route that floor's map gives it, on the real floor (_lose). Its sensors still work: when a real wall or obstacle
  // is in the way it stops in front of it (Stuck), and it does not reroute (it has no right map to do it with).
  // active false: its map switches to the floor it is on, and it plans again from where it is (_relocate).
  _mapFault(r, p) {
    if (typeof p.active !== 'boolean') return fail(C.INVALID, 'active must be true (the map does not switch) or false (it does).');
    r.faults.map = p.active;
    const m = this.motion.get(r.robotID), t = r.activeTask && this.tasks.get(r.activeTask);
    if (!p.active && m && m.lost && t) this._relocate(r, m, t);
    else if (t) { t.note = p.active ? 'Map switch fault: after a lift it will keep using the map of the floor it came from.' : 'Map switch fault cleared.'; this._pushTask(t); }
    this._pushRobot(r);
    return ok(clone(r));
  }
  // Came out of a lift onto r.level, still using mapLevel's map: its route is now that map's route, from the same spot
  // to the node there nearest the destination's spot, and on to that spot, driven on the real floor.
  _lose(r, m, t, mapLevel) {
    const real = r.level, here = { x: r.position.x, y: r.position.y };
    const dest = (this.nav.graph[t.level] && this.nav.graph[t.level].nodes.get(t.node)) || here;
    let goal = null, best = Infinity;
    for (const [id, n] of this.nav.graph[mapLevel].nodes) { const d = Math.hypot(n.x - dest.x, n.y - dest.y); if (d < best) { best = d; goal = id; } }
    const plan = goal ? planRoute(this.nav, { level: mapLevel, ...here }, { level: mapLevel, node: goal }, null) : { error: 'no nodes' };
    const pts = plan.error ? [] : plan.route.filter((q) => q.level === mapLevel);
    pts.push({ x: dest.x, y: dest.y });
    r.route = pts.map((q) => ({ level: real, nodeID: null, mapNode: q.nodeID || null, x: q.x, y: q.y, z: this._z(real), lost: true }));
    r.routeIndex = 0; r.mapLevel = mapLevel;
    Object.assign(m, { total: m.travelled + routeLength(r), lost: { map: mapLevel, stopped: false }, avoid: null, claim: null });
    t.note = `Map did not switch: it is on ${real} but still using ${mapLevel}'s map, so it follows that map's route.`;
    this._pushTask(t); this._pushRobot(r);
  }
  // Its map switches to the floor it is on: it plans again from where it is, and carries on.
  _relocate(r, m, t) {
    const plan = planRoute(this.nav, { level: r.level, x: r.position.x, y: r.position.y }, { level: t.level, node: t.node }, t.lift);
    if (plan.error) { t.note = `Map switched to ${r.level}, but there is no route from here: ${plan.error}`; this._pushTask(t); return; }
    t.steps = plan.steps;
    r.route = plan.route.map((q) => ({ ...q, z: this._z(q.level) })); r.routeIndex = 0; r.mapLevel = null; r.blockedBy = [];
    Object.assign(m, { total: m.travelled + routeLength(r), lost: null, avoid: null, claim: null,
      planned: [{ level: r.level, x: r.position.x, y: r.position.y }, ...r.route] });
    if (r.state === 'Stuck') { r.state = 'Moving'; t.status = 'Running'; }
    t.note = `Map switched to ${r.level}: route planned again from here.`;
    this._pushTask(t);
  }
  // Driving with the wrong floor's map: how far it can go before it must stop for a real obstacle or wall (STOP_GAP
  // short of touching it; its whole route is checked against the real floor plan). { at, o } or { at, wall } or null.
  _lostBlock(r, obs, reach) {
    const b = firstBlock(r, obs);
    const w = this._wallAhead(r, Math.min(b ? b.at + STOP_GAP : Infinity, reach + STOP_GAP + 0.05));
    if (w != null && (!b || w - STOP_GAP < b.at)) return { at: Math.max(0, w - STOP_GAP), wall: true };
    return b;
  }
  // ... and it has stopped there: Stuck, until the thing is moved, the map fault is cleared, or it is moved by hand.
  _lostStop(r, m, t, block) {
    m.lost.stopped = true;
    const what = block.wall ? 'a wall' : block.o.obstacleID;
    r.state = 'Stuck'; r.blockedBy = block.wall ? [] : [block.o.obstacleID];
    const note = `Map did not switch: it is on ${r.level} but still using ${m.lost.map}'s map, and ${what} is in the way, so it stopped. Clear the map switch fault (it then plans again on the right map) or move it by hand.`;
    if (t) { t.status = 'Waiting'; t.note = note; this._pushTask(t); }
    this._pushRobot(r);
    this.emit('collision:event', { robotIDs: [r.robotID], type: block.wall ? 'wall' : 'obstacle', obstacleIDs: block.wall ? [] : [block.o.obstacleID],
      response: 'stop', message: note, level: r.level, position: clone(r.position) });
  }
  _faultText(r) {
    const list = [...FAULTS.filter((k) => r.faults[k] > 0).map((k) => `${k} fault ${r.faults[k]}%`), ...(r.faults.sensor ? ['sensor fault'] : []), ...(r.faults.map ? ['map switch fault'] : [])].join(', ');
    return list ? list[0].toUpperCase() + list.slice(1) : 'No fault';
  }
  _collided(r) { return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} has had a collision. Clear it with robot:start (it carries on), or move it by hand.`); }
  // What a robot with a sensor fault will drive into within the next `reach` metres of its route: an obstacle (where
  // its footprint touches it), or a wall off the nav graph's links (the links themselves are drivable, as for
  // detours). Returns { at, type, id, what } or null.
  _contactAhead(r, obs, reach) {
    const b = firstBlock(r, obs, 0), limit = Math.min(b ? b.at : Infinity, reach + 0.05);
    const w = this._wallAhead(r, limit);
    if (w != null) return { at: w, type: 'wall', what: 'a wall' };
    return b && b.at <= reach + 1e-6 ? { at: b.at, type: 'obstacle', id: b.o.obstacleID, what: b.o.obstacleID } : null;
  }
  // how far along its route ahead (up to limit) the robot's footprint first touches a wall, on the parts of the route
  // that are not nav graph links (a detour, or the way back onto the graph); null if it does not
  _wallAhead(r, limit) {
    const occ = this.nav && this.nav.occupancy[r.level], g = this.nav && this.nav.graph[r.level];
    if (!occ || !g) return null;
    let d = 0, at = r.position;
    for (let i = r.routeIndex; i < r.route.length && r.route[i].level === r.level && d <= limit; i++) {
      const p = r.route[i], a = i > 0 && r.route[i - 1].level === r.level ? r.route[i - 1] : null;
      const len = Math.hypot(p.x - at.x, p.y - at.y);
      const link = a && a.nodeID && p.nodeID && (g.adj.get(a.nodeID) || []).includes(p.nodeID) && (i > r.routeIndex || r.routeIndex > 0);
      if (!link) for (let s = 0; s <= len && d + s <= limit; s += 0.05) {
        const f = len ? s / len : 0, x = at.x + (p.x - at.x) * f, y = at.y + (p.y - at.y) * f;
        if (p.nodeID && Math.hypot(p.x - x, p.y - y) < ROBOT_RADIUS) continue;   // at a nav node: drivable too
        if (!occ.free(x, y, ROBOT_RADIUS)) return d + s;
      }
      d += len; at = p;
    }
    return null;
  }
  // A robot with a sensor fault drove into something it could not sense: it stops there, touching it (Collision).
  // A task stays on hold (Waiting) until robot:start (it carries on: with the sensor still broken and the thing
  // still there, it hits it again), or it is moved by hand, or the task is cancelled. m: its task motion (null for
  // robot:move, which ends).
  _crash(r, m, t, hit) {
    if (m) m.crash = true;
    r.state = 'Collision'; r.blockedBy = hit.id ? [hit.id] : [];
    const note = `Collision: it drove into ${hit.what} (sensor fault: it could not sense it). robot:start to carry on, or move it by hand.`;
    if (t) { t.status = 'Waiting'; t.note = note; this._pushTask(t); }
    this._pushRobot(r);
    this.emit('collision:event', { robotIDs: [r.robotID, ...(hit.type === 'robot' ? [hit.id] : [])], type: hit.type,
      obstacleIDs: hit.type === 'obstacle' ? [hit.id] : [], response: 'collision', message: note, level: r.level, position: clone(r.position) });
  }
  _cannotMove(r) { return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} cannot move (${this._faultText(r)}). Lower or clear the fault first (robot:fault).`); }
  // Sets the robot's state, or, while a fault stops it, what it goes back to once the fault is cleared.
  _setState(r, state, status) {
    const was = this.broken.get(r.robotID);
    if (was) Object.assign(was, { state, status }); else r.state = state;
  }
  // Position and planned path (draft 8.3).
  robotPosition(p) { const [r, e] = this._find(p); return e || ok({ robotID: r.robotID, level: r.level, position: clone(r.position), orientation: r.orientation }); }
  robotPath(p) { const [r, e] = this._find(p); return e || ok({ robotID: r.robotID, route: clone(r.route), routeIndex: r.routeIndex, routeProgress: r.routeProgress }); }
  // Set where the robot is (and where sim:reset puts it back).
  // A robot on a task can be moved too, like pushing it out of the way by hand, but only while it is not driving
  // (Waiting, Stuck or Paused, and not in a lift): it then plans its route again from where it is put down, and
  // sim:reset still puts it back at its start point.
  localize(p) {
    const [r, e] = this._find(p); if (e) return e;
    const pos = p.position;
    if (!pos || typeof pos !== 'object' || !isNum(pos.x) || !isNum(pos.y)) return fail(C.INVALID, 'position.x and position.y must be numbers.');
    if (p.orientation !== undefined && !isNum(p.orientation)) return fail(C.INVALID, 'orientation must be a number.');
    if (p.level !== undefined && this.nav && !this.nav.levels[p.level]) return fail(C.INVALID, 'level is not on the nav graph.');
    if (r.activeTask) return this._carry(r, p);
    if (r.activeMove) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is carrying out robot:move. Stop it first.`);
    if (p.level !== undefined) r.level = p.level;
    r.position = { x: pos.x, y: pos.y, z: this._z(r.level) ?? r.position.z };
    if (p.orientation !== undefined) r.orientation = p.orientation;
    r.mapLevel = null;   // put down by hand: it knows where it is again
    if (['Idle', 'Charging'].includes(r.state)) r.state = this._rest(r);
    else if (r.state === 'Offline' && this._rest(r) === 'Charging') this._recharge(r);
    this.starts.set(r.robotID, { level: r.level, position: clone(r.position), orientation: r.orientation });
    this._pushRobot(r);
    return ok(clone(r));
  }
  // Moving a robot on a task by hand (see localize).
  _carry(r, p) {
    const m = this.motion.get(r.robotID), t = this.tasks.get(r.activeTask);
    if (!m || !t || m.idleIn !== undefined) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is finishing ${r.activeTask}.`);
    if (!r.stopped && !this.broken.has(r.robotID) && !['Waiting', 'Stuck', 'Collision'].includes(r.state)) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is ${r.state} on ${r.activeTask}. Pause it (robot:stop) to move it by hand.`);
    if (m.lift != null) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is in a lift.`);
    const level = p.level ?? r.level, at = { level, x: p.position.x, y: p.position.y };
    // lost (map switch fault still on): moving it does not switch its map, it plans with the wrong map again
    if (m.lost && r.faults.map) {
      r.level = level;
      r.position = { x: at.x, y: at.y, z: this._z(level) ?? r.position.z };
      if (p.orientation !== undefined) r.orientation = p.orientation;
      Object.assign(r, { routeProgress: 0, blockedBy: [] });
      Object.assign(m, { travelled: 0, avoid: null, traffic: null, claim: null, evade: null, crash: false });
      this._lose(r, m, t, m.lost.map);
      t.note = `Moved by hand to (${at.x.toFixed(2)}, ${at.y.toFixed(2)}), but its map has still not switched: it is on ${level} and still follows ${m.lost.map}'s map. Clear the map switch fault to switch it.`;
      if (r.stopped) Object.assign(m.stopped, { state: 'Moving', status: 'Running' });
      else if (this.broken.has(r.robotID)) Object.assign(this.broken.get(r.robotID), { state: 'Moving', status: 'Running' });
      else { r.state = 'Moving'; t.status = 'Running'; }
      this._pushTask(t); this._pushRobot(r);
      return ok(clone(r));
    }
    // its route on from there (it must have one, or it is not moved)
    const lift = t.lift && t.level !== level && this.nav.lifts.some((l) => l.id === t.lift && l.levels.includes(level)) ? t.lift : null;
    const plan = planRoute(this.nav, at, { level: t.level, node: t.node }, lift);
    if (plan.error) return fail(C.NO_ROUTE, `No route from there to ${t.destination}: ${plan.error}`);
    r.level = level;
    r.position = { x: at.x, y: at.y, z: this._z(level) ?? r.position.z };
    if (p.orientation !== undefined) r.orientation = p.orientation;
    Object.assign(r, { route: plan.route.map((q) => ({ ...q, z: this._z(q.level) })), routeIndex: 0, routeProgress: 0, blockedBy: [] });
    r.mapLevel = null;
    Object.assign(m, { travelled: 0, total: routeLength(r), avoid: null, traffic: null, claim: null, evade: null, crash: false, lost: null,
      planned: [{ level, x: at.x, y: at.y }, ...r.route] });
    const note = `Moved by hand to (${at.x.toFixed(2)}, ${at.y.toFixed(2)}). Route planned again from there.`;
    t.steps = plan.steps; t.note = note;
    if (r.stopped) Object.assign(m.stopped, { state: 'Moving', status: 'Running' });   // still paused: carries on when resumed
    else if (this.broken.has(r.robotID)) Object.assign(this.broken.get(r.robotID), { state: 'Moving', status: 'Running' });   // still broken
    else { r.state = 'Moving'; t.status = 'Running'; }
    this._pushTask(t); this._pushRobot(r);
    return ok(clone(r));
  }

  // task:assign creates a job (Queued) and nothing moves: robot:navigate gives it to a robot and starts it.
  // robotID is optional: it reserves the job for that robot, so only that robot can navigate it.
  // lift is optional: the lift to take if the route changes level (checked against the robot's level at navigate).
  assignTask(p) {
    if (typeof p.destination !== 'string' || !p.destination.trim()) return fail(C.INVALID, 'destination is required.');
    if (p.taskID !== undefined && (typeof p.taskID !== 'string' || !p.taskID.trim() || this.tasks.has(p.taskID))) return fail(C.INVALID, 'taskID must be unused text.');
    if (p.robotID !== undefined) { const [, e] = this._find(p); if (e) return e; }
    if (!this.nav) return fail(C.NO_NAV_GRAPH, 'Import a nav graph first.');
    const poi = this.nav.findDestination(p.destination, p.level);
    if (!poi) return fail(C.DEST_NOT_FOUND, `"${p.destination}" is not a point of interest or node on the nav graph.`);
    if (p.lift !== undefined && (typeof p.lift !== 'string' || !p.lift.trim())) return fail(C.INVALID, 'lift must be a lift id.');
    if (p.lift !== undefined) {
      const l = this.nav.lifts.find((x) => x.id === p.lift);
      if (!l) return fail(C.INVALID, `No lift "${p.lift}" on the nav graph.`);
      if (!l.levels.includes(poi.level)) return fail(C.INVALID, `Lift ${p.lift} does not go to ${poi.level}.`);
    }
    let id = p.taskID;
    if (!id) do id = 'task_' + ++this.taskSeq; while (this.tasks.has(id));
    const t = { taskID: id, robotID: p.robotID ?? null, destination: poi.name, level: poi.level, z: this._z(poi.level), node: poi.node,
      lift: p.lift ?? null, status: 'Queued', createdAt: this.now(), startedAt: null, endedAt: null, outcome: null, error: null, note: null, steps: [] };
    this.tasks.set(id, t);
    this._pushTask(t);
    return ok(clone(t));
  }
  // robot:navigate { robotID, taskID }: gives a Queued job to the robot, plans the route (BFS on the nav graph, via a
  // lift if needed) and starts it driving. One active job per robot: the robot must be Idle (or just Completed).
  // With no route the job stays Queued (another robot, or this one from somewhere else, may still reach it).
  navigateRobot(p) {
    const [r, e] = this._find(p); if (e) return e;
    if (typeof p.taskID !== 'string') return fail(C.INVALID, 'taskID is required.');
    const t = this.tasks.get(p.taskID);
    if (!t) return fail(C.TASK_NOT_FOUND, `No task ${p.taskID}.`);
    if (t.status !== 'Queued') return fail(C.INVALID, `${t.taskID} is ${t.status}: only a Queued task can be started.`);
    if (t.robotID && t.robotID !== r.robotID) return fail(C.INVALID, `${t.taskID} is reserved for ${t.robotID}.`);
    if (r.activeTask) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} already has ${r.activeTask}. One task at a time.`);
    if (r.state === 'Offline') return this._offlineFail(r);
    if (this.broken.has(r.robotID)) return this._cannotMove(r);
    if (!['Idle', 'Charging', 'Completed'].includes(r.state)) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is ${r.state}. It must be Idle (or Charging) to start a task.`);
    if (!this.nav) return fail(C.NO_NAV_GRAPH, 'Import a nav graph first.');
    // the lift only matters when the route changes level; it must also serve the robot's level
    let lift = null;
    if (t.lift && t.level !== r.level) {
      const l = this.nav.lifts.find((x) => x.id === t.lift);
      if (!l || !l.levels.includes(r.level)) return fail(C.INVALID, `Lift ${t.lift} does not go between ${r.level} and ${t.level}.`);
      lift = l.id;
    }
    const plan = planRoute(this.nav, { level: r.level, x: r.position.x, y: r.position.y }, { level: t.level, node: t.node }, lift);
    if (plan.error) {
      t.note = `${r.robotID} has no route: ${plan.error}`; this._pushTask(t);
      return fail(C.NO_ROUTE, `No route for ${r.robotID} to ${t.destination}: ${plan.error}`);
    }
    Object.assign(t, { robotID: r.robotID, steps: plan.steps, status: 'Running', note: null, startedAt: this.now() });
    this._startRoute(r, t, plan.route);
    this._pushTask(t); this._pushRobot(r);
    return ok(clone(t));
  }
  // robot:goto { robotID, location, level?, lift? }: task:assign then robot:navigate in one call. Bad input fails before
  // a job is made. If the robot cannot start it (no route, busy ...) the job is cancelled with that failure as its
  // reason, so no Queued job is left behind, and the failure is returned.
  gotoLocation(p) {
    const [r, e] = this._find(p); if (e) return e;
    if (typeof p.location !== 'string' || !p.location.trim()) return fail(C.INVALID, 'location is required.');
    const job = this.assignTask({ destination: p.location, level: p.level, lift: p.lift, robotID: r.robotID });
    if (!job.success) return job;
    const res = this.navigateRobot({ robotID: r.robotID, taskID: job.data.taskID });
    if (!res.success) this.cancelTask({ taskID: job.data.taskID, reason: res.failureMessage, failureCode: res.failureCode });
    return res;
  }
  // Puts the robot on a planned route for task t; tick() then drives it (turn, drive, lifts, obstacles).
  _startRoute(r, t, route) {
    r.route = route.map((q) => ({ ...q, z: this._z(q.level) })); r.routeIndex = 0; r.routeProgress = 0;
    r.activeTask = t.taskID; r.state = 'Moving'; r.blockedBy = [];
    // planned: the route as first planned (from where the robot stood); reroutes are measured against it
    // prio: traffic priority (lower goes first): jobs started earlier go first
    this.motion.set(r.robotID, { travelled: 0, total: routeLength(r), lift: null, avoid: null, traffic: null, claim: null,
      prio: ++this.trafficSeq, planned: [{ level: r.level, x: r.position.x, y: r.position.y }, ...r.route] });
  }
  // One simulation step (called by the Simulation clock): move every robot on a task, finish tasks that arrive.
  // The Traffic Manager first decides how far each robot on a task may drive (its reservation), then every robot moves.
  tick(dt) {
    this._batteries(dt);
    const grants = this._trafficPlan();
    for (const [id, m] of this.motion) {
      if (m.stopped || m.crash || this.broken.has(id)) continue;   // paused by robot:stop, crashed, or a fault stops it
      const r = this.robots.get(id);
      if (!r) { this.motion.delete(id); continue; }
      if (m.move) { this._stepMove(r, m, dt); continue; }
      if (m.idleIn !== undefined) {
        if ((m.idleIn -= dt) <= 0) { this.motion.delete(id); if (r.state === 'Completed') { r.state = this._rest(r); this._pushRobot(r); } }
        continue;
      }
      const t = this.tasks.get(r.activeTask), before = r.state;
      const g = grants.get(id) || { allow: Infinity, waitFor: [], len: 0 };
      if (m.evade) {   // making way for other robots
        const arrived = r.routeIndex >= r.route.length;
        this._holding(r, m, t, dt, arrived);
        if (arrived && m.evade) continue;   // waiting at the node it made way to
      }
      if (this._yield(r, m, t, g, dt)) continue;                                // waiting for other robots
      const obs = [...this.obstacles.values()].filter((o) => o.level === r.level), blind = r.faults.sensor;
      if (blind && m.avoid) m.avoid = null;                                       // a sensor fault: it sees nothing
      const lost = m.lost && !blind;   // map switch fault: driving with the wrong floor's map (it still senses things)
      if (lost && m.avoid) m.avoid = null;
      const block = blind ? null : lost ? this._lostBlock(r, obs, r.speed * this._health(r) * dt) : firstBlock(r, obs);
      if (lost && m.lost.stopped) {   // stopped for something: carries on once it is gone
        if (block && block.at < 0.1) continue;
        m.lost.stopped = false; r.state = 'Moving'; r.blockedBy = [];
        if (t) { t.status = 'Running'; t.note = `The way is clear again. Still using ${m.lost.map}'s map.`; this._pushTask(t); }
      }
      if (!blind && !lost && this._avoid(r, m, t, block, dt, g.allow)) continue;
      const near = !blind && obs.some((o) => edgeDist(r, o) <= r.sensorRange + 1e-6);   // something in sensor range: slow down
      const hit = blind ? this._contactAhead(r, obs, r.speed * this._health(r) * dt) : null;   // what it will drive into
      const went = m.travelled, lv = r.level;
      const done = advance(r, m, dt, Math.min(block ? block.at : Infinity, hit ? hit.at : Infinity, g.allow), near ? SLOW_FACTOR : 1, (p) => this._exitClear(r, p), this._health(r));
      if (hit && m.travelled - went >= hit.at - 1e-6) { this._crash(r, m, t, hit); continue; }
      if (!done && r.level !== lv && r.faults.map && t) { this._lose(r, m, t, lv); this._live(r); continue; }   // out of a lift: map did not switch
      if (lost && !done && block && m.travelled - went >= block.at - 1e-6) { this._lostStop(r, m, t, block); continue; }
      if (done) {
        if (m.evade) { this._live(r); continue; }   // reached the node it made way to, not its destination
        if (t) Object.assign(t, { status: 'Completed', endedAt: this.now(), outcome: m.lost ? `Reached the spot of ${t.destination} on ${t.level}, using ${m.lost.map}'s map.` : `Reached ${t.destination} on ${t.level}.` });
        r.state = 'Completed'; r.activeTask = null; r.blockedBy = []; r.mapLevel = null;
        this.motion.set(id, { idleIn: DONE_SECONDS });
        if (t) this._pushTask(t);
        this._pushRobot(r);
        continue;
      }
      if (t && r.state !== before) { t.status = r.state === 'Waiting' ? 'Waiting' : 'Running'; this._pushTask(t); }
      this._live(r);
    }
  }
  // Hands every robot to the Traffic Manager: a robot driving a task route (not paused) with its route ahead on its
  // level, priority and current reservation; every other robot as a footprint the others keep clear of.
  // Remembers each new reservation as a distance along the route, so it carries over to the next tick.
  _trafficPlan() {
    const list = [];
    for (const r of this.robots.values()) {
      const m = this.motion.get(r.robotID), e = { id: r.robotID, level: r.level, x: r.position.x, y: r.position.y, prio: Infinity, speed: r.speed * this._health(r), path: null, held: 0 };
      const still = m && (m.stopped || m.crash || this.broken.has(r.robotID));   // paused, crashed, or a fault stops it
      const onTask = m && m.prio && r.activeTask && m.idleIn === undefined;
      const path = [{ x: r.position.x, y: r.position.y }];
      if (onTask) for (let i = r.routeIndex; i < r.route.length && r.route[i].level === r.level; i++) path.push(r.route[i]);
      if (onTask && !still) Object.assign(e, { prio: m.prio, path, held: m.claim && m.claim.route === r.route ? m.claim.end - m.travelled : 0 });
      else if (m) m.claim = null;   // paused: it gives up its reservation until it resumes ...
      if (onTask && still) Object.assign(e, { path, paused: true });   // ... but others keep out of its way
      if (onTask) e.corridors = this._corridors(r);   // a paused robot still holds the corridor it is in
      list.push(e);
    }
    const grants = this.traffic.plan(list);
    for (const [id, g] of grants) { const r = this.robots.get(id), m = this.motion.get(id); m.claim = { route: r.route, end: m.travelled + g.allow }; }
    return grants;
  }
  // The narrow corridors on the robot's route ahead on its level, as distances along it (from < 0: it is in one).
  _corridors(r) {
    const cm = corridorMap(this.nav, r.level), out = [];
    if (!cm.size) return out;
    const prev = r.routeIndex > 0 && r.route[r.routeIndex - 1].level === r.level ? r.route[r.routeIndex - 1] : null;
    let d = 0, at = r.position;
    for (let i = r.routeIndex; i < r.route.length && r.route[i].level === r.level; i++) {
      const p = r.route[i], a = i === r.routeIndex ? prev : r.route[i - 1], len = Math.hypot(p.x - at.x, p.y - at.y);
      const c = a && a.nodeID && p.nodeID && cm.get(`${a.nodeID}|${p.nodeID}`);
      // on the link it is driving now: how far it is past the node it came from (so from < 0 once it is in)
      if (c) out.push({ key: c.chain, dir: c.dir, from: i === r.routeIndex ? -Math.hypot(r.position.x - a.x, r.position.y - a.y) : d, to: d + len });
      d += len; at = p;
    }
    return out;
  }
  // A robot coming out of a lift waits in it while another robot is within SAFE_DIST of the lift door.
  _exitClear(r, p) {
    for (const o of this.robots.values()) if (o !== r && o.level === p.level && Math.hypot(o.position.x - p.x, o.position.y - p.y) < SAFE_DIST) return false;
    return true;
  }
  // Waiting for other robots (traffic.js). A robot that cannot reserve any of its route waits (Waiting, blockedBy
  // the robots in its way) and carries on by itself, on the same route, once it can reserve RESUME_GAP again (or the
  // rest of its route).
  // Give way: when robots on jobs block each other (a ring: it waits for one that waits ... for it) and none of them
  // has moved for GIVE_WAY_SECONDS, the lowest-priority one gives way: it goes round the others (the same detour /
  // nav graph reroute as for obstacles) or, if it cannot, makes way at a node off their path until they have passed
  // (_makeWay). If it cannot, the next one in the ring tries GIVE_WAY_STEP later, and so on, all before they are
  // Stuck: a Stuck robot never gives way. Nobody gives way to a robot that is not waiting for it: one that is only
  // passing is just waited for. A paused robot is just waited for (never Stuck).
  // A parked robot in its way (no job and not moving: Idle, Charging ...) will not move off by itself: after
  // PARKED_SECONDS it goes round it on the floor and rejoins its own route (_goRound), never by another route or by
  // turning back. No room to go round: it waits (Stuck), and you can drag one of them out of the way.
  // If the robots it waits for have stayed put for STUCK_SECONDS
  // it is Stuck: from then on it only waits there, it does not give way or turn round (you can drag one of them out
  // of the way), and it carries on once the way is clear.
  // Returns true while it waits.
  _yield(r, m, t, g, dt) {
    const tw = m.traffic;
    if (!tw) {
      if (m.avoid || g.len <= 1e-6 || g.allow > 1e-6) return false;   // free to drive (or handling an obstacle)
      m.traffic = { by: g.waitFor, stalled: 0, ring: 0, retry: 0, stuck: false, paused: '', why: '' };
      this._obstacleEvent(r, t, 'wait', null, `Waiting for ${this._names(g.waitFor)} to clear the way.`, g.waitFor);
      return true;
    }
    if (g.allow >= Math.min(RESUME_GAP, g.len) - 1e-9) {
      m.traffic = null;
      this._obstacleEvent(r, t, 'resume', null, 'The way is clear of other robots. Carrying on.', tw.by);
      return false;
    }
    if (g.waitFor.length && g.waitFor.join() !== tw.by.join()) {
      tw.by = g.waitFor;
      if (!tw.stuck) this._obstacleEvent(r, t, 'wait', null, `Waiting for ${this._names(tw.by)} to clear the way.`, tw.by);
    }
    const others = tw.by.map((id) => this.robots.get(id)).filter(Boolean);
    if (!others.length || others.some((o) => o.state === 'Moving')) { tw.stalled = 0; tw.ring = 0; return true; }   // they are on their way
    // a paused robot (robot:stop) carries on once it is resumed: just wait for it (never Stuck)
    const paused = others.filter((o) => o.state === 'Paused').map((o) => o.robotID);
    if (paused.length) {
      tw.stalled = 0; tw.ring = 0;
      if (tw.paused !== paused.join()) {
        tw.paused = paused.join();
        this._obstacleEvent(r, t, 'wait', null, `Waiting for ${this._names(tw.by)} to clear the way (${this._names(paused)} ${paused.length > 1 ? 'are' : 'is'} paused).`, tw.by);
      }
      return true;
    }
    tw.paused = '';
    tw.stalled += dt;
    // go round parked robots standing on its path ahead (before it is Stuck)
    const parked = others.filter((o) => !o.activeTask && !o.activeMove && o.level === r.level);
    if (parked.length && !m.evade && !tw.stuck) {
      tw.parked = (tw.parked || 0) + dt;
      if (tw.parked >= PARKED_SECONDS - 1e-9 && (tw.retryParked = (tw.retryParked || 0) - dt) <= 1e-9) {
        tw.retryParked = RETRY_SECONDS;
        const ahead = polyline([{ x: r.position.x, y: r.position.y }, ...r.route.slice(r.routeIndex).filter((p) => p.level === r.level)]);
        const inPath = parked.filter((o) => nearest(o.position, ahead).d < SAFE_DIST + 0.05);
        if (inPath.length) {
          const names = this._names(inPath.map((o) => o.robotID)), gr = this._goRound(r, m, inPath);
          if (gr.ok) {
            m.traffic = null;
            this._obstacleEvent(r, t, 'replan', null, `Going round ${names} (parked, no job), up to ${gr.dev.toFixed(1)} m off the planned path.`, tw.by);
            return true;   // drives the new route from the next tick, once the Traffic Manager has reserved it
          }
          tw.why = `no room to go round ${names}: ${gr.why}`;
        }
      }
    } else tw.parked = 0;
    const ring = this._ring(r);
    if (ring) tw.ring += dt; else { tw.ring = 0; tw.retry = 0; }
    // Give way, only before it is Stuck (once Stuck it stays put): the lowest priority in the ring tries first, at
    // GIVE_WAY_SECONDS, then the next one GIVE_WAY_STEP later if the ring is still there (it could not), and so on
    if (ring && !m.evade && !tw.stuck) {
      const rank = ring.members.filter((o) => this.motion.get(o.robotID).prio > m.prio).length;   // 0: lowest priority
      if (tw.ring >= GIVE_WAY_SECONDS + rank * GIVE_WAY_STEP - 1e-9 && (tw.retry -= dt) <= 1e-9) {
        tw.retry = RETRY_SECONDS;
        const mine = ring.blockers;   // the robots in the ring it waits for
        // go round the ones standing on its path ahead (as obstacles that keep SAFE_DIST between the two robots)
        const ahead = polyline([{ x: r.position.x, y: r.position.y }, ...r.route.slice(r.routeIndex).filter((p) => p.level === r.level)]);
        const inPath = mine.filter((o) => o.level === r.level && nearest(o.position, ahead).d < SAFE_DIST + 0.05);
        const rr = inPath.length ? this._reroute(r, m, t, inPath.map((o) => ({ obstacleID: o.robotID, level: o.level, x: o.position.x, y: o.position.y, radius: SAFE_DIST - ROBOT_RADIUS })))
          : { why: `${this._names(mine.map((o) => o.robotID))} ${mine.length > 1 ? 'are' : 'is'} not on its path, so there is nothing to go round` };
        if (rr.ok) {
          m.traffic = null;
          this._obstacleEvent(r, t, 'replan', null, `Giving way: going round ${this._names(inPath.map((o) => o.robotID))} (up to ${rr.dev.toFixed(1)} m off the planned path).`, tw.by);
          return true;   // drives the new route from the next tick, once the Traffic Manager has reserved it
        }
        const mw = this._makeWay(r, m, t, mine);
        if (mw.ok) {
          m.traffic = null;
          this._obstacleEvent(r, t, 'replan', null, `Giving way to ${this._names(mine.map((o) => o.robotID))}: making way at ${mw.node}.`, tw.by);
          return true;
        }
        tw.why = `no way to give way: ${rr.why}, and ${mw.why}`;
      }
    }
    if (!tw.stuck && tw.stalled >= STUCK_SECONDS - 1e-9) {
      tw.stuck = true;
      this._obstacleEvent(r, t, 'stuck', null, `Stuck: ${this._names(tw.by)} still in the way after ${STUCK_SECONDS} s${tw.why ? ` (${tw.why})` : ''}. Waiting here until the way is clear.`, tw.by);
    }
    return true;
  }
  // Go round robots parked on its path: a detour on the floor round them (kept SAFE_DIST away, the floor plan and
  // maxDetour respected, as for obstacles) that rejoins its route past them. Stopped the usual SAFE_DIST away, it
  // keeps at least that distance, so it can step straight aside. Closer than that (placed or dragged there), it first
  // steps back from it to SAFE_DIST: straight back, or up to 75° either side if that is not free (the spot nearest
  // where it is heading first). Returns { ok, dev } or { why }.
  _goRound(r, m, parked) {
    const level = r.level, here = { x: r.position.x, y: r.position.y }, occ = this.nav.occupancy[level] || null;
    const gap = SAFE_DIST + 0.06, MARGIN = 0.05;   // MARGIN: the detour planner's extra clearance
    const ahead = [];
    for (let i = r.routeIndex; i < r.route.length && r.route[i].level === level; i++) ahead.push(r.route[i]);
    // free floor for its footprint (its planned path counts as drivable, as for detours)
    const drivable = (p, rad = ROBOT_RADIUS) => !occ || distToPath({ level, ...p }, m.planned) <= 0.2 || occ.free(p.x, p.y, rad);
    // the straight move from p to q: on free floor (half its footprint, so floor plan speckles do not stop it; not
    // checked for its first ROBOT_RADIUS + 0.1 m, where it already stands), and never closer to a parked robot than
    // it is now (or than SAFE_DIST). The spot it steps back to is checked with its whole footprint.
    const straight = (p, q) => {
      const n = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 0.05), now = parked.map((o) => Math.min(SAFE_DIST, Math.hypot(p.x - o.position.x, p.y - o.position.y)));
      for (let k = 1; k <= n; k++) {
        const x = p.x + (q.x - p.x) * k / n, y = p.y + (q.y - p.y) * k / n;
        if (parked.some((o, i) => Math.hypot(x - o.position.x, y - o.position.y) < now[i] - 1e-6)) return false;
        if (Math.hypot(x - p.x, y - p.y) > ROBOT_RADIUS + 0.1 && !drivable({ x, y }, ROBOT_RADIUS / 2)) return false;
      }
      return true;
    };
    const close = parked.map((o) => ({ o, d: Math.hypot(here.x - o.position.x, here.y - o.position.y) })).sort((x, y) => x.d - y.d).find((c) => c.d < SAFE_DIST - 1e-3);
    let starts = [here];
    if (close) {
      const o = close.o.position, base = close.d > 1e-6 ? Math.atan2(here.y - o.y, here.x - o.x) : (r.orientation + 180) * Math.PI / 180;
      const goal = ahead.find((p) => Math.hypot(p.x - o.x, p.y - o.y) > gap) || ahead[ahead.length - 1] || here;   // where it is heading
      starts = [0, 25, -25, 50, -50, 75, -75].map((deg) => { const t = base + deg * Math.PI / 180; return { x: o.x + Math.cos(t) * gap, y: o.y + Math.sin(t) * gap }; })
        .filter((p) => drivable(p) && straight(here, p) && parked.every((q) => q === close.o || Math.hypot(p.x - q.position.x, p.y - q.position.y) >= gap - 1e-6))
        .sort((p, q) => Math.hypot(p.x - goal.x, p.y - goal.y) - Math.hypot(q.x - goal.x, q.y - goal.y));
      if (!starts.length) return { why: 'no room to step back from it' };
    }
    let why = '';
    for (const from of starts) {
      // how far to keep from each parked robot: SAFE_DIST, or (stopped just about that far away) the distance it is at
      const keep = (o) => Math.min(SAFE_DIST - ROBOT_RADIUS, Math.hypot(from.x - o.position.x, from.y - o.position.y) - ROBOT_RADIUS - MARGIN);
      const obstacles = [...[...this.obstacles.values()].filter((o) => o.level === level),
        ...parked.map((o) => ({ obstacleID: o.robotID, level, x: o.position.x, y: o.position.y, radius: keep(o) }))];
      const d = planDetour({ level, from, ahead, obstacles, occupancy: occ, planned: m.planned, maxDetour: r.maxDetour, clearance: ROBOT_RADIUS });
      if (d.why) { why = why || d.why; continue; }
      const z = this._z(level), step = from === here ? [] : [{ level, nodeID: null, x: from.x, y: from.y, z, detour: true }];
      r.route = [...step, ...d.points.map((p) => ({ level, nodeID: null, x: p.x, y: p.y, z, detour: true })), ...r.route.slice(r.routeIndex + d.rejoin)];
      r.routeIndex = 0;
      m.total = m.travelled + routeLength(r);
      return { ok: true, dev: d.dev };
    }
    return { why: why === 'nothing is in the way' ? 'it is not in the way of the route' : why };
  }
  // A deadlock ring through robot r: following who waits for whom (robots on jobs, waiting for traffic), it gets back
  // to r. Returns { members, blockers } (every robot in the ring, and the ones r itself waits for), or null.
  _ring(r) {
    const waits = (o) => { const om = this.motion.get(o.robotID); return om && om.prio && om.traffic && !om.crash && !this.broken.has(o.robotID) ? om.traffic.by : null; };
    const blockers = [], members = new Map();
    for (const id of waits(r) || []) {
      const seen = new Set([id]), queue = [id];
      let back = false;
      for (let i = 0; i < queue.length && !back; i++) {
        const o = this.robots.get(queue[i]), by = o && waits(o);
        if (!by) continue;
        for (const n of by) { if (n === r.robotID) { back = true; break; } if (!seen.has(n)) { seen.add(n); queue.push(n); } }
      }
      if (back) { blockers.push(this.robots.get(id)); for (const n of seen) if (waits(this.robots.get(n) || {})) members.set(n, this.robots.get(n)); }
    }
    return blockers.length ? { blockers, members: [...members.values()] } : null;
  }
  _names(ids) { return ids.length ? ids.join(', ') : 'other robots'; }
  // Low-level movement (draft 8.3 robot:move): forward / backward by a distance (m) along the robot's heading,
  // rotate by an angle (degrees, + is anticlockwise / left, - is clockwise / right) on the spot, or stop.
  // It drives at the robot's speed and turns at TURN_RATE over the following ticks (state Moving), then goes Idle.
  // It is not a task: a robot on a task, or in Error, cannot take one. A drive stops STOP_GAP short of an obstacle,
  // and short of a wall on the floor plan; the command then ends early with a collision:event (response stop).
  // Teleop (teleop:get / teleop:set { enabled }): manual driving with robot:move, for every robot. sim:reset and a new
  // map leave it as it is. Switching it OFF ends every manual move (a paused one too) the normal way (_endMove), so
  // the robot rests where it is; robots on a task are not touched. Emits teleop:update when the value changes.
  getTeleop() { return ok({ enabled: this.teleop }); }
  setTeleop(p) {
    if (typeof p.enabled !== 'boolean') return fail(C.INVALID, 'enabled must be true or false.');
    if (p.enabled === this.teleop) return ok({ enabled: this.teleop });
    this.teleop = p.enabled;
    if (!this.teleop) for (const r of this.robots.values()) if (r.activeMove && !r.activeTask) this._endMove(r);
    this.emit('teleop:update', { enabled: this.teleop });
    return ok({ enabled: this.teleop });
  }
  moveRobot(p) {
    // checked first, so every robot:move while Teleop is OFF (stop and an unknown robot too) gets the same answer
    if (!this.teleop) return fail(C.TELEOP_OFF, 'Teleop is OFF. robot:move commands are disabled.');
    const [r, e] = this._find(p); if (e) return e;
    const cmd = p.command;
    if (!['forward', 'backward', 'rotate', 'stop'].includes(cmd)) return fail(C.INVALID, 'command must be forward, backward, rotate or stop.');
    if (r.activeTask) return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is on ${r.activeTask}. Use robot:emergency-stop to stop it.`);
    if (r.state === 'Offline') return this._offlineFail(r);
    if (cmd === 'stop') {
      if (r.activeMove) this._endMove(r);
      return ok(clone(r));
    }
    if (this.broken.has(r.robotID)) return this._cannotMove(r);
    if (r.state === 'Error') return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is in Error. Clear it with robot:start first.`);
    if (r.state === 'Collision') return this._collided(r);
    if (cmd === 'rotate' && !(isNum(p.angle) && p.angle !== 0)) return fail(C.INVALID, 'angle must be a number of degrees, not 0 (+ turns left, - turns right).');
    if (cmd !== 'rotate' && !(isNum(p.distance) && p.distance > 0)) return fail(C.INVALID, 'distance must be a number of metres above 0.');
    const move = cmd === 'rotate' ? { command: cmd, angle: p.angle, done: 0 } : { command: cmd, distance: p.distance, done: 0 };
    // how much clearance from walls to keep: the robot's radius, or less if it already starts closer than that
    const occ = this.nav && this.nav.occupancy[r.level], at = r.position;
    const wall = !occ ? null : occ.free(at.x, at.y, ROBOT_RADIUS) ? ROBOT_RADIUS : occ.free(at.x, at.y, 0) ? 0 : null;
    this.motion.set(r.robotID, { move, wall });
    Object.assign(r, { activeMove: move, state: 'Moving', blockedBy: [], stopped: false });
    this._pushRobot(r);
    return ok(clone(r));
  }
  _stepMove(r, m, dt) {
    const mv = m.move;
    if (mv.command === 'rotate') {
      const turn = Math.min(Math.abs(mv.angle) - mv.done, TURN_RATE * this._health(r) * dt);
      r.orientation = norm(r.orientation + Math.sign(mv.angle) * turn); mv.done += turn;
      if (mv.done >= Math.abs(mv.angle) - 1e-9) return this._endMove(r);
      return this._live(r);
    }
    const a = r.orientation * Math.PI / 180, s = mv.command === 'backward' ? -1 : 1, ux = Math.cos(a) * s, uy = Math.sin(a) * s;
    const step = Math.min(r.speed * this._health(r) * dt, mv.distance - mv.done), from = { x: r.position.x, y: r.position.y };
    const to = { x: from.x + ux * step, y: from.y + uy * step };
    let go = step, hit = null;
    // other robots count as obstacles too: it stops SAFE_DIST (centre to centre) short of them. With a sensor fault
    // it senses none of it: it drives on until it touches something (Collision).
    const blind = r.faults.sensor, gap = blind ? 0 : STOP_GAP;
    const robots = [...this.robots.values()].filter((o) => o !== r && o.level === r.level)
      .map((o) => ({ robotID: o.robotID, level: o.level, x: o.position.x, y: o.position.y, radius: blind ? ROBOT_RADIUS : SAFE_DIST - ROBOT_RADIUS - STOP_GAP }));
    for (const o of [...this.obstacles.values(), ...robots]) {
      if (o.level !== r.level || (o.x - from.x) * ux + (o.y - from.y) * uy <= 0) continue;   // behind it: moving away is fine
      const d = entry(from, to, o, o.radius + ROBOT_RADIUS + gap) * step;
      if (d < go - 1e-9) { go = d; hit = o; }
    }
    const occ = this.nav && this.nav.occupancy[r.level];
    if (occ && m.wall != null) {
      for (let k = 1, n = Math.max(1, Math.ceil(go / 0.05)); k <= n; k++) {
        const d = (go * k) / n;
        if (!occ.free(from.x + ux * d, from.y + uy * d, m.wall)) { go = (go * (k - 1)) / n; hit = 'wall'; break; }
      }
    }
    r.position.x += ux * go; r.position.y += uy * go; mv.done += go;
    if (hit && blind) {
      this._endMove(r, true);
      return this._crash(r, null, null, hit === 'wall' ? { type: 'wall', what: 'a wall' }
        : { type: hit.robotID ? 'robot' : 'obstacle', id: hit.robotID || hit.obstacleID, what: hit.robotID || hit.obstacleID });
    }
    if (hit) {
      const what = hit === 'wall' ? 'a wall' : hit.robotID || hit.obstacleID, done = mv.done.toFixed(2);
      this.emit('collision:event', { robotIDs: [r.robotID, ...(hit.robotID ? [hit.robotID] : [])], type: hit === 'wall' ? 'wall' : hit.robotID ? 'robot' : 'obstacle',
        obstacleIDs: hit === 'wall' || hit.robotID ? [] : [hit.obstacleID],
        response: 'stop', message: `${mv.command} ${mv.distance} m stopped after ${done} m: ${what} is in the way.`, level: r.level, position: clone(r.position) });
      return this._endMove(r);
    }
    if (mv.done >= mv.distance - 1e-9) return this._endMove(r);
    this._live(r);
  }
  _endMove(r, quiet = false) {
    this.motion.delete(r.robotID);
    Object.assign(r, { activeMove: null, stopped: false });
    this._setState(r, this._rest(r), null);
    if (quiet) return;
    this._pushRobot(r);
  }
  _live(r) {
    this.emit('robot:update', { robotID: r.robotID, state: r.state, level: r.level, position: clone(r.position), orientation: r.orientation,
      activeTask: r.activeTask, routeIndex: r.routeIndex, routeProgress: r.routeProgress, activeMove: r.activeMove && clone(r.activeMove), battery: r.battery });
  }
  // Battery, every tick: full while it charges (Charging); otherwise it drains by dt / runtime of a full battery,
  // and at 0 the robot is Offline. A small change is sent about every 0.1 %.
  _batteries(dt) {
    for (const r of [...this.robots.values()]) {
      if (r.state === 'Offline') continue;
      const before = r.battery;
      if (r.state === 'Charging') r.battery = 100;
      else r.battery = Math.max(0, r.battery - (dt / r.runtime) * 100);
      if (r.battery <= 0) { this._offline(r); continue; }
      if (Math.round(before * 10) !== Math.round(r.battery * 10)) this._live(r);
    }
  }
  // The battery ran out: the robot stops where it is, its job (or move) ends, and it is Offline: it takes no commands
  // until it is put on a charging place (robot:localize), where it is charged to 100 % at once (_recharge).
  _offline(r) {
    const t = r.activeTask && this.tasks.get(r.activeTask);
    if (t) {
      Object.assign(t, { status: 'Failed', endedAt: this.now(), outcome: 'Not reached. The battery ran out.', note: null,
        error: { failureCode: C.BATTERY_EMPTY, failureMessage: 'Battery empty: the robot is offline.' } });
      this._pushTask(t);
    }
    Object.assign(r, { battery: 0, state: 'Offline', activeTask: null, route: [], routeIndex: 0, routeProgress: 0, blockedBy: [], activeMove: null, stopped: false, mapLevel: null });
    this.motion.delete(r.robotID);
    this._pushRobot(r);
  }
  // On a charging place: 100 % at once, back online as Charging (or Error, if a fault still stops it).
  _recharge(r) {
    r.battery = 100;
    const was = this.broken.get(r.robotID);
    if (was) { Object.assign(was, { state: 'Charging', status: null }); r.state = 'Error'; } else r.state = 'Charging';
  }
  _offlineFail(r) { return fail(C.ROBOT_UNAVAILABLE, `${r.robotID} is Offline: its battery is empty. Move it onto a charging place to charge it (robot:localize).`); }
  _badBattery(f) {
    if (f.runtime !== undefined && parseDuration(f.runtime) == null) return fail(C.INVALID, 'runtime must be how long a full battery lasts: seconds, or text such as "8 h", "1 day", "1h 30m", "5 mins".');
    if (f.battery !== undefined && !(isNum(f.battery) && f.battery >= 0 && f.battery <= 100)) return fail(C.INVALID, 'battery must be a number from 0 to 100 (%).');
    return null;
  }
  // Obstacle handling (draft 10.3). When an obstacle in the robot's way comes within its sensor range, the robot stops
  // (Waiting) and after DECIDE_SECONDS tries a reroute: first a detour round the obstacle on free floor, then another
  // route on the nav graph. Either is taken only if no point of it is more than maxDetour from the planned path.
  // Otherwise it drives up slowly, stops STOP_GAP short of the obstacle and waits there (Waiting), trying again every
  // RETRY_SECONDS. If it still has no way past STUCK_SECONDS after the first failed try, it is Stuck. Waiting or
  // Stuck, it keeps trying and carries on by itself once a reroute works or the way is clear.
  // Returns true when it handled this tick (the robot is not driving its route normally).
  // cap: how far the Traffic Manager lets it drive this tick.
  _avoid(r, m, t, block, dt, cap = Infinity) {
    const a = m.avoid;
    if (!a) {
      if (!block || edgeDist(r, block.o) > Math.max(r.sensorRange, ROBOT_RADIUS + STOP_GAP) + 1e-6) return false;
      m.avoid = { phase: 'deciding', timer: DECIDE_SECONDS };
      this._obstacleEvent(r, t, 'stop', block.o, `Stopped: ${block.o.obstacleID} is in the way. Looking for a way around.`);
      return true;
    }
    if (!block) {
      m.avoid = null;
      this._obstacleEvent(r, t, 'resume', null, 'The way is clear again. Carrying on.');
      return false;
    }
    if (a.phase !== 'deciding') a.failedFor += dt;
    if (a.phase === 'approach') {
      if (block.at > 1e-6) { advance(r, m, dt, Math.min(block.at, cap), SLOW_FACTOR, undefined, this._health(r)); this._live(r); return true; }
      Object.assign(a, { phase: 'waiting', timer: RETRY_SECONDS });
      this._obstacleEvent(r, t, 'wait', block.o, `Waiting at ${block.o.obstacleID}: ${a.why}.`);
      return true;
    }
    if (!a.stuck && a.failedFor >= STUCK_SECONDS - 1e-9) {
      a.stuck = true;
      this._obstacleEvent(r, t, 'stuck', block.o, `Stuck at ${block.o.obstacleID}: still no way past after ${STUCK_SECONDS} s (${a.why}).`);
      return true;
    }
    if ((a.timer -= dt) > 1e-9) return true;
    const rr = this._reroute(r, m, t);
    if (rr.ok) {
      m.avoid = null;
      this._obstacleEvent(r, t, 'replan', block.o, rr.how === 'detour'
        ? `Going round ${block.o.obstacleID} (up to ${rr.dev.toFixed(1)} m off the planned path).`
        : `Rerouted round ${block.o.obstacleID} on the nav graph (up to ${rr.dev.toFixed(1)} m off the planned path).`);
      return false;
    }
    if (a.phase === 'deciding') {
      Object.assign(a, { phase: 'approach', why: rr.why, failedFor: 0, stuck: false });
      this._obstacleEvent(r, t, 'approach', block.o, `No reroute: ${rr.why}. Moving up to ${block.o.obstacleID} to wait.`);
    } else Object.assign(a, { why: rr.why, timer: RETRY_SECONDS });
    return true;
  }
  // A way past the obstacle: a detour round it on free floor first, else another route on the nav graph.
  // When neither works, why says whether a way round is too far from the planned path or there is none at all.
  // extra: more things to keep clear of besides the obstacles (other robots, for a traffic deadlock).
  _reroute(r, m, t, extra = []) {
    if (!t) return { why: 'no task' };
    const d = this._detour(r, m, extra);
    if (d.ok) return d;
    const g = this._graphReroute(r, m, t, extra);
    return g.ok ? g : { why: `${d.why}, and ${g.why}` };
  }
  // Detour round the obstacle, off the nav graph (planDetour), rejoining the route once past it.
  _detour(r, m, extra = []) {
    const ahead = [];
    for (let i = r.routeIndex; i < r.route.length && r.route[i].level === r.level; i++) ahead.push(r.route[i]);
    const opts = { level: r.level, from: { x: r.position.x, y: r.position.y }, ahead,
      obstacles: [...this.obstacles.values(), ...extra].filter((o) => o.level === r.level), occupancy: this.nav.occupancy[r.level] || null,
      planned: m.planned, maxDetour: r.maxDetour, clearance: ROBOT_RADIUS };
    const d = planDetour(opts);
    if (d.why) {
      if (/destination/.test(d.why)) return d;
      // is there a way round further out? then it is only too far (wait), not impossible (stuck)
      const wider = planDetour({ ...opts, maxDetour: Math.max(FAR_DETOUR, r.maxDetour) });
      return wider.why ? { why: 'no space to go round it on the floor plan' }
        : { why: `the way round on the floor plan goes ${wider.dev.toFixed(2)} m from the planned path (limit ${r.maxDetour} m)` };
    }
    const z = this._z(r.level);
    r.route = [...d.points.map((p) => ({ level: r.level, nodeID: null, x: p.x, y: p.y, z, detour: true })), ...r.route.slice(r.routeIndex + d.rejoin)];
    r.routeIndex = 0;
    m.total = m.travelled + routeLength(r);
    return { ok: true, dev: d.dev, how: 'detour' };
  }
  // Another route on the nav graph to the task's destination that avoids every obstacle. It starts from a node the
  // robot can reach along its route: the next node if nothing is in the way, else the node it last passed. (A robot
  // not on the graph yet starts from the nearest node it can drive straight to.)
  _graphReroute(r, m, t, extra = []) {
    const here = { x: r.position.x, y: r.position.y }, blocked = this._blockedBy(extra), start = this._startNode(r, blocked);
    if (!start) return { why: 'no node it can reach' };
    const plan = planRoute(this.nav, { level: r.level, ...here }, { level: t.level, node: t.node }, t.lift, { start, blocked });
    if (plan.error) return { why: 'no other route on the nav graph' };
    const dev = Math.max(0, distToPath({ level: r.level, ...here }, m.planned), ...plan.route.map((p) => distToPath(p, m.planned)));
    if (dev > r.maxDetour) return { why: `the other route on the nav graph goes ${dev.toFixed(2)} m from the planned path (limit ${r.maxDetour} m)` };
    t.steps = plan.steps;
    this._setRoute(r, m, plan.route);
    return { ok: true, dev, how: 'graph' };
  }
  _setRoute(r, m, route) {
    r.route = route.map((q) => ({ ...q, z: this._z(q.level) })); r.routeIndex = 0;
    m.total = m.travelled + routeLength(r);
  }
  // link a-b on a level may not be used when it passes an obstacle (or one of extra)
  _blockedBy(extra = []) {
    const obs = [...this.obstacles.values(), ...extra];
    return (level, a, b) => obs.some((o) => o.level === level && blocks(o, a, b));
  }
  // The node a new route starts from: the next node on its route if nothing is in the way, else the node it last
  // passed; a robot not on the graph yet starts from the nearest node it can drive straight to.
  _startNode(r, blocked) {
    const here = { x: r.position.x, y: r.position.y }, g = this.nav.graph[r.level], onLevel = (p) => p.nodeID && p.level === r.level;
    const next = r.route.slice(r.routeIndex).find(onLevel), prev = r.route.slice(0, r.routeIndex).reverse().find(onLevel);
    const start = [next, prev].find((p) => p && !blocked(r.level, here, p));
    if (start) return start.nodeID;
    if (prev || !g) return null;
    const nodes = [...g.nodes].sort(([, a], [, b]) => Math.hypot(a.x - here.x, a.y - here.y) - Math.hypot(b.x - here.x, b.y - here.y));
    return (nodes.find(([, n]) => !blocked(r.level, here, n)) || [])[0] || null;
  }
  // Make way (a traffic deadlock with no way round, e.g. two robots that need each other's single-lane corridor):
  // drive to a nearby node (the shortest drive, within MAKE_WAY_METRES) that is off the paths of the robots it makes
  // way for and clear of every robot, wait there until they have passed, then plan on to its destination (_holding).
  _makeWay(r, m, t, others) {
    if (!t || !this.nav.graph[r.level]) return { why: 'nowhere to make way' };
    const here = { x: r.position.x, y: r.position.y }, mine = r.robotID;
    const robots = [...this.robots.values()].filter((o) => o.robotID !== mine && o.level === r.level);
    const paths = others.map((o) => this._pathAhead(o)).filter(Boolean);   // off the way of the robots it makes way for
    const blocked = this._blockedBy(robots.map((o) => ({ level: o.level, x: o.position.x, y: o.position.y, radius: SAFE_DIST - ROBOT_RADIUS })));
    const start = this._startNode(r, blocked);
    if (!start) return { why: 'nowhere to make way' };
    const spots = [...this.nav.graph[r.level].nodes].filter(([, n]) => paths.every((p) => nearest(n, p).d >= SAFE_DIST + 0.05)
      && robots.every((o) => Math.hypot(o.position.x - n.x, o.position.y - n.y) >= SAFE_DIST + 0.05))
      .filter(([, n]) => Math.hypot(n.x - here.x, n.y - here.y) <= MAKE_WAY_METRES)
      .sort(([, a], [, b]) => Math.hypot(a.x - here.x, a.y - here.y) - Math.hypot(b.x - here.x, b.y - here.y)).slice(0, 25);
    let best = null;
    for (const [node] of spots) {   // the one with the shortest drive there
      const plan = planRoute(this.nav, { level: r.level, ...here }, { level: r.level, node }, null, { start, blocked });
      if (plan.error) continue;
      const len = routeLength({ level: r.level, position: here, route: plan.route });
      if (len <= MAKE_WAY_METRES && (!best || len < best.len)) best = { node, plan, len };
    }
    if (!best) return { why: `nowhere within ${MAKE_WAY_METRES} m off the other robots' paths to make way` };
    this._setRoute(r, m, best.plan.route);
    m.evade = { node: best.node, for: others.map((o) => o.robotID), arrived: false, check: 1 };
    return { ok: true, node: best.node };
  }
  // the route a robot on a task still has to drive on its level, from where it is (null if none)
  _pathAhead(o) {
    const om = this.motion.get(o.robotID);
    if (!om || !om.prio || !o.activeTask) return null;
    const pts = [{ x: o.position.x, y: o.position.y }];
    for (let i = o.routeIndex; i < o.route.length && o.route[i].level === o.level; i++) pts.push(o.route[i]);
    return polyline(pts);
  }
  // Making way: once the robots it made way for no longer need to pass within SAFE_DIST of its way on to its
  // destination, it takes that way. It checks while it waits at the node it made way to (arrived), and about once a
  // second on its way there (they may have got past already).
  _holding(r, m, t, dt, arrived) {
    const ev = m.evade;
    if (arrived && !ev.arrived) {
      ev.arrived = true;
      this._obstacleEvent(r, t, 'wait', null, `Making way for ${this._names(ev.for)} at ${ev.node}: waiting for ${ev.for.length > 1 ? 'them' : 'it'} to pass.`, ev.for);
    }
    if (!t || (!arrived && (ev.check -= dt) > 1e-9)) return;
    ev.check = 1;
    const start = arrived ? ev.node : this._startNode(r, this._blockedBy());
    const plan = start && planRoute(this.nav, { level: r.level, x: r.position.x, y: r.position.y }, { level: t.level, node: t.node }, t.lift, { start });
    if (!plan || plan.error) return;
    const way = [{ x: r.position.x, y: r.position.y }];
    for (const p of plan.route) { if (p.level !== r.level) break; way.push(p); }
    const mine = polyline(way);
    const passed = ev.for.every((id) => { const o = this.robots.get(id), p = o && o.level === r.level && this._pathAhead(o); return !p || pathGap(p, mine) >= SAFE_DIST; });
    if (!passed) return;
    t.steps = plan.steps; this._setRoute(r, m, plan.route); m.evade = null; m.traffic = null;
    this._obstacleEvent(r, t, 'resume', null, `${this._names(ev.for)} ${ev.for.length > 1 ? 'have' : 'has'} passed. On the way to ${t.destination} again.`, ev.for);
  }
  // Applies an obstacle response to the robot and task and broadcasts it (collision:event, draft section 9).
  // response: stop | wait | replan (draft 10.3), stuck (still no way past after STUCK_SECONDS: robot Stuck, task Waiting),
  // resume (way clear again) or approach (moving up to the obstacle; not broadcast).
  // robots: for traffic (other robots in the way instead of obstacle o): type robot, and robotIDs lists them too.
  _obstacleEvent(r, t, response, o, note, robots = null) {
    const waiting = ['stop', 'wait', 'stuck'].includes(response);
    r.state = response === 'stuck' ? 'Stuck' : waiting ? 'Waiting' : 'Moving';
    r.blockedBy = ['replan', 'resume'].includes(response) ? [] : robots ? [...robots] : o ? [o.obstacleID] : [];
    if (t) { t.status = waiting ? 'Waiting' : 'Running'; t.note = note; this._pushTask(t); }
    this._pushRobot(r);
    if (response !== 'approach') this.emit('collision:event', { robotIDs: [r.robotID, ...(robots || [])], type: robots ? 'robot' : 'obstacle',
      obstacleIDs: !robots && o ? [o.obstacleID] : [], response, message: note, level: r.level, position: clone(r.position) });
  }
  // Obstacles (draft 10.3): circles on a level. For now robots only report them (robot:obstacles);
  // stop / wait / reroute when one is in the way comes later. They stay through sim:reset; a new nav graph clears them.
  obstacleList() { return [...this.obstacles.values()].map(clone); }
  _pushObstacles() { this.emit('obstacles:snapshot', this.obstacleList()); }
  addObstacle(p) {
    if (!this.nav) return fail(C.NO_NAV_GRAPH, 'Import a nav graph first.');
    if (typeof p.level !== 'string' || !this.nav.levels[p.level]) return fail(C.INVALID, 'level must be a level on the nav graph.');
    if (!isNum(p.x) || !isNum(p.y)) return fail(C.INVALID, 'x and y must be numbers.');
    if (p.radius !== undefined && !(isNum(p.radius) && p.radius > 0)) return fail(C.INVALID, 'radius must be a number above 0.');
    const id = 'obstacle_' + ++this.obstacleSeq;
    const o = { obstacleID: id, level: p.level, x: p.x, y: p.y, z: this._z(p.level), radius: p.radius ?? 0.5 };
    this.obstacles.set(id, o);
    this._pushObstacles();
    return ok(clone(o));
  }
  listObstacles() { return ok(this.obstacleList()); }
  removeObstacle(p) {
    if (typeof p.obstacleID !== 'string') return fail(C.INVALID, 'obstacleID is required.');
    if (!this.obstacles.delete(p.obstacleID)) return fail(C.OBSTACLE_NOT_FOUND, `No obstacle ${p.obstacleID}.`);
    this._pushObstacles();
    return ok();
  }
  // Obstacles on the part of the robot's route it has not driven yet (draft 8.3 robot:obstacles).
  robotObstacles(p) {
    const [r, e] = this._find(p); if (e) return e;
    const pts = [{ level: r.level, x: r.position.x, y: r.position.y }, ...r.route.slice(r.routeIndex)], hit = new Set();
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (a.level !== b.level) continue;
      for (const o of this.obstacles.values()) if (o.level === a.level && blocks(o, a, b)) hit.add(o.obstacleID);
    }
    return ok({ robotID: r.robotID, obstacles: [...hit].map((id) => clone(this.obstacles.get(id))) });
  }
  getTask(p) {
    const t = typeof p.taskID === 'string' && this.tasks.get(p.taskID);
    return t ? ok(clone(t)) : fail(C.TASK_NOT_FOUND, `No task ${p.taskID}.`);
  }
}
module.exports = { Engine, parseDuration };
