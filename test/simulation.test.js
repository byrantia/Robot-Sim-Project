const test = require('node:test'), assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { parseNavGraph } = require('../src/navgraph');
const { go } = require('./helpers');   // task:assign + robot:navigate
const { LIFT_SECONDS } = require('../src/simulation');

// L1: A(0,0) - B(4,0) - C(4,3) "Lab", D(9,9) on its own. Lifts X (at B) and Y (at A) both go to L2, where E(0,0) - F(0,2) "Ward".
const nav = () => parseNavGraph({
  graphs: {
    L1: { A: { pose: { x: 0, y: 0 }, branches: ['B'] }, B: { pose: { x: 4, y: 0 }, branches: ['C'] }, C: { pose: { x: 4, y: 3 }, locationName: 'Lab', branches: [] },
      D: { pose: { x: 9, y: 9 }, locationName: 'Island', branches: [] } },
    L2: { E: { pose: { x: 0, y: 0 }, branches: ['F'] }, F: { pose: { x: 0, y: 2 }, locationName: 'Ward', branches: [] } },
  },
  liftConfig: { lifts: [{ id: 'X', details: [{ mapName: 'L1', liftPoint: 'B' }, { mapName: 'L2', liftPoint: 'E' }] },
    { id: 'Y', details: [{ mapName: 'L1', liftPoint: 'A' }, { mapName: 'L2', liftPoint: 'E' }] }] },
});
const setup = () => {
  const e = new Engine({ now: () => 'T0' }); e.setNav(nav());
  const r = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0, orientation: 0 } }).data;
  return { e, id: r.robotID };
};
const run = (e, seconds) => { for (let i = 0; i < Math.round(seconds * 10); i++) e.tick(0.1); };
const robot = (e, id) => e.getRobot({ robotID: id }).data;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test('robot drives its route at its speed, turns at corners, then completes', () => {
  const { e, id } = setup();
  const t = go(e, { robotID: id, destination: 'Lab' }).data;
  assert.deepEqual(robot(e, id).route.map((p) => p.nodeID), ['A', 'B', 'C']);
  assert.deepEqual([t.status, robot(e, id).state], ['Running', 'Moving']);
  run(e, 1);
  near(robot(e, id).position.x, 1); near(robot(e, id).position.y, 0);
  run(e, 3.2);                                    // reaches B at 4 s, then turns 90° at 180°/s
  near(robot(e, id).orientation, 36);
  run(e, 3.4);                                    // 4 + 0.5 + 3 = 7.5 s in all
  const r = robot(e, id);
  assert.deepEqual([r.state, r.activeTask, r.routeProgress], ['Completed', null, 1]);
  near(r.position.x, 4); near(r.position.y, 3); near(r.orientation, 90);
  assert.deepEqual([e.getTask({ taskID: t.taskID }).data.status, e.getTask({ taskID: t.taskID }).data.outcome], ['Completed', 'Reached Lab on L1.']);
  run(e, 2);
  assert.equal(robot(e, id).state, 'Idle');
});

test('a route to another level waits in the lift, then carries on there', () => {
  const { e, id } = setup();
  const t = go(e, { robotID: id, destination: 'Ward', lift: 'X' }).data;
  assert.deepEqual(t.steps.map((s) => s.type), ['drive', 'lift', 'drive']);
  assert.equal(t.steps[1].lift, 'X');
  run(e, 4.1);                                    // at the lift point B
  assert.deepEqual([robot(e, id).state, e.getTask({ taskID: t.taskID }).data.status], ['Waiting', 'Waiting']);
  run(e, LIFT_SECONDS);
  const r = robot(e, id);
  assert.deepEqual([r.level, r.position.z, r.state, e.getTask({ taskID: t.taskID }).data.status], ['L2', 1, 'Moving', 'Running']);
  run(e, 5);
  assert.equal(e.getTask({ taskID: t.taskID }).data.status, 'Completed');
  near(robot(e, id).position.y, 2);
});

test('without a lift choice the nearest lift is used; a chosen lift is honoured', () => {
  const a = setup();
  assert.equal(go(a.e, { robotID: a.id, destination: 'Ward' }).data.steps[1].lift, 'Y');
  const b = setup();
  assert.equal(go(b.e, { robotID: b.id, destination: 'Ward', lift: 'X' }).data.steps[1].lift, 'X');
});

test('no route: robot:navigate fails with 2003, the robot stays Idle and the job stays Queued', () => {
  const { e, id } = setup();
  const res = go(e, { robotID: id, destination: 'Island' });
  assert.equal(res.failureCode, 2003);
  const t = e.getTask({ taskID: 'task_1' }).data;
  assert.deepEqual([t.status, t.robotID], ['Queued', null]);
  assert.match(t.note, /robot_1 has no route/);
  assert.deepEqual([robot(e, id).state, robot(e, id).activeTask], ['Idle', null]);
});

test('emergency stop halts the robot where it is', () => {
  const { e, id } = setup();
  go(e, { robotID: id, destination: 'Lab' });
  run(e, 2);
  e.emergencyStop({ robotID: id });
  run(e, 3);
  const r = robot(e, id);
  assert.deepEqual([r.state, r.route.length], ['Error', 0]);
  near(r.position.x, 2);
});

test('pausing is just not ticking; reset puts robots back at their start', () => {
  const { e, id } = setup();
  go(e, { robotID: id, destination: 'Lab' });
  run(e, 2);
  e.reset();
  const r = robot(e, id);
  assert.deepEqual([r.state, r.position.x, r.activeTask], ['Idle', 0, null]);
  run(e, 2);
  assert.equal(robot(e, id).position.x, 0);
});

test('localize moves an idle robot (and its reset point), not one driving a task', () => {
  const { e, id } = setup();
  assert.equal(e.localize({ robotID: id, position: { x: 4, y: 0 } }).success, true);
  e.reset();
  assert.equal(robot(e, id).position.x, 4);
  go(e, { robotID: id, destination: 'Lab' });
  assert.equal(e.localize({ robotID: id, position: { x: 0, y: 0 } }).failureCode, 1004);
});

// Like some real maps: the lift hold points are also linked across levels (where the robot calls the lift), and
// liftConfig puts the lift itself at separate lift points. L1: A(0,0) - H(5,0) "hold" - K(5,3) "lift point".
const HOLD_MAP = () => parseNavGraph({ graphs: {
  L1: { A: { pose: { x: 0, y: 0 }, branches: ['H', 'K'] }, H: { pose: { x: 5, y: 0 }, branches: ['A', 'H2'] }, K: { pose: { x: 5, y: 3 }, branches: ['A'] } },
  L2: { H2: { pose: { x: 5, y: 0 }, branches: ['H', 'G'] }, K2: { pose: { x: 5, y: 3 }, branches: ['G'] }, G: { pose: { x: 0, y: 0 }, locationName: 'Goal', branches: ['H2', 'K2'] } } },
  liftConfig: { lifts: [{ id: 'L', details: [{ mapName: 'L1', liftPoint: 'K' }, { mapName: 'L2', liftPoint: 'K2' }] }] } });

test('with no lift chosen, a real lift (liftConfig) is taken, not a plain link between the hold points', () => {
  const e = new Engine(); e.setNav(HOLD_MAP());
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0 } }).data.robotID;
  const t = go(e, { robotID: id, destination: 'Goal' }).data;
  assert.deepEqual(t.steps.map((s) => (s.type === 'lift' ? `lift ${s.lift} at ${s.at}` : s.path.join('>'))), ['A>K', 'lift L at K', 'K2>G']);
});

test('a map with only plain links between levels (no liftConfig) still changes level there', () => {
  const nav = HOLD_MAP(); nav.graph.L1.out.get('K').length = 0;   // no lift: only the H - H2 link is left
  const e = new Engine(); e.setNav(nav);
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0 } }).data.robotID;
  const t = go(e, { robotID: id, destination: 'Goal' }).data;
  assert.deepEqual(t.steps.map((s) => (s.type === 'lift' ? `lift ${s.lift} at ${s.at}` : s.path.join('>'))), ['A>H', 'lift null at H', 'H2>G']);
});

test('a job records when it ended: completed, cancelled or emergency-stopped (not while it runs)', () => {
  let clock = 0;
  const e = new Engine({ now: () => `T${clock}` }); e.setNav(nav());
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0, orientation: 0 } }).data.robotID;
  const job = go(e, { robotID: id, destination: 'Lab' }).data;   // created and started at T0
  assert.deepEqual([job.createdAt, job.startedAt, job.endedAt], ['T0', 'T0', null]);
  clock = 5; run(e, 3);
  assert.equal(e.getTask({ taskID: job.taskID }).data.endedAt, null, 'still running');
  clock = 9; run(e, 10);
  assert.deepEqual([e.getTask({ taskID: job.taskID }).data.status, e.getTask({ taskID: job.taskID }).data.endedAt], ['Completed', 'T9']);
  run(e, 3);                                                     // Completed, then Idle again
  const cancelled = go(e, { robotID: id, destination: 'Lab' }).data;
  clock = 12; e.cancelTask({ taskID: cancelled.taskID });
  assert.deepEqual([e.getTask({ taskID: cancelled.taskID }).data.status, e.getTask({ taskID: cancelled.taskID }).data.endedAt], ['Failed', 'T12']);
  const stopped = go(e, { robotID: id, destination: 'Lab' }).data;
  clock = 15; e.emergencyStop({ robotID: id });
  assert.equal(e.getTask({ taskID: stopped.taskID }).data.endedAt, 'T15');
});

test('a job cancelled because it could not start keeps the real reason (not just "Cancelled")', () => {
  const { e, id } = setup();
  const job = e.assignTask({ destination: 'Island' }).data;      // D is not linked to anything: no route
  const nav = e.navigateRobot({ robotID: id, taskID: job.taskID });
  assert.equal(nav.failureCode, 2003);
  const t = e.cancelTask({ taskID: job.taskID, reason: nav.failureMessage, failureCode: nav.failureCode }).data;
  assert.deepEqual([t.status, t.error.failureCode, t.error.failureMessage], ['Failed', 2003, nav.failureMessage]);
  assert.match(t.outcome, /^Not started: No route for robot_1 to Island/);
  const plain = e.assignTask({ destination: 'Lab' }).data;          // a plain cancel is still "Cancelled"
  assert.deepEqual(Object.values(e.cancelTask({ taskID: plain.taskID }).data.error), [3006, 'Cancelled (task:cancel).']);
  const bad = e.assignTask({ destination: 'Lab' }).data;
  assert.equal(e.cancelTask({ taskID: bad.taskID, reason: '' }).failureCode, 1001);
  assert.equal(e.cancelTask({ taskID: bad.taskID, reason: 'x', failureCode: 'no' }).failureCode, 1001);
});
