// robot:goto (task:assign + robot:navigate in one call) and location:list.
const test = require('node:test'), assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { parseNavGraph } = require('../src/navgraph');

// L1: A(0,0) - LIFT1(5,0) - "Charging Point1" at C(0,5), linked to A. "Island" is on L1 but linked to nothing.
// L2: LIFT2(5,0) - "Lab"(5,10); CHARGER_2 (an unnamed charging place) linked to Lab. Lift "L" stops at LIFT1 and LIFT2.
const nav = () => parseNavGraph({
  graphs: {
    L1: {
      A: { pose: { x: 0, y: 0 }, locationName: 'Dock', branches: ['LIFT1', 'C'] },
      LIFT1: { pose: { x: 5, y: 0 }, branches: ['A'] },
      C: { pose: { x: 0, y: 5 }, locationName: 'Charging Point1', branches: ['A'] },
      I: { pose: { x: 30, y: 30 }, locationName: 'Island', branches: [] },
    },
    L2: {
      LIFT2: { pose: { x: 5, y: 0 }, branches: ['Lab'] },
      Lab: { pose: { x: 5, y: 10 }, locationName: 'Lab', branches: ['LIFT2', 'CHARGER_2'] },
      CHARGER_2: { pose: { x: 8, y: 10 }, branches: ['Lab'] },
    },
  },
  liftConfig: { lifts: [{ id: 'L', details: [{ mapName: 'L1', liftPoint: 'LIFT1' }, { mapName: 'L2', liftPoint: 'LIFT2' }] }] },
});
const setup = () => {
  const e = new Engine(); e.setNav(nav());
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0, orientation: 0 } }).data.robotID;
  return { e, id };
};
const run = (e, seconds) => { for (let i = 0; i < Math.round(seconds * 10); i++) e.tick(0.1); };
const tasks = (e) => e.taskList().map((t) => [t.taskID, t.status]);

test('location:list gives every point of interest and charging place; level filters it', () => {
  const { e } = setup();
  assert.deepEqual(e.listLocations({}).data.locations, [
    { name: 'Dock', level: 'L1', nodeID: 'A', x: 0, y: 0, charger: false },
    { name: 'Charging Point1', level: 'L1', nodeID: 'C', x: 0, y: 5, charger: true },
    { name: 'Island', level: 'L1', nodeID: 'I', x: 30, y: 30, charger: false },
    { name: 'Lab', level: 'L2', nodeID: 'Lab', x: 5, y: 10, charger: false },
    { name: 'CHARGER_2', level: 'L2', nodeID: 'CHARGER_2', x: 8, y: 10, charger: true },   // unnamed: its node id
  ]);
  assert.deepEqual(e.listLocations({ level: 'L2' }).data.locations.map((l) => l.name), ['Lab', 'CHARGER_2']);
  assert.equal(e.listLocations({ level: 'L9' }).failureCode, 1001);
  assert.equal(new Engine().listLocations({}).failureCode, 2004);
});

test('robot:goto on the same level: one call makes the job and starts it; the robot gets there', () => {
  const { e, id } = setup();
  const res = e.gotoLocation({ robotID: id, location: 'Charging Point1' });
  assert.equal(res.success, true);
  assert.deepEqual([res.data.status, res.data.robotID, res.data.destination, res.data.level], ['Running', id, 'Charging Point1', 'L1']);
  assert.equal(e.getRobot({ robotID: id }).data.activeTask, res.data.taskID);
  run(e, 15);
  assert.equal(e.getTask({ taskID: res.data.taskID }).data.status, 'Completed');
});

test('robot:goto to another level goes by lift (a node id works as the location too)', () => {
  const { e, id } = setup();
  const res = e.gotoLocation({ robotID: id, location: 'CHARGER_2', level: 'L2', lift: 'L' });
  assert.equal(res.success, true);
  assert.deepEqual([res.data.status, res.data.level, res.data.lift], ['Running', 'L2', 'L']);
  assert.ok(res.data.steps.some((s) => s.lift === 'L'), 'the route uses lift L');
  run(e, 60);
  const r = e.getRobot({ robotID: id }).data;
  assert.equal(e.getTask({ taskID: res.data.taskID }).data.status, 'Completed');
  assert.equal(r.level, 'L2');
});

test('robot:goto with bad input fails before any job is made', () => {
  const { e, id } = setup();
  assert.equal(e.gotoLocation({ robotID: 'robot_9', location: 'Lab' }).failureCode, 1002);
  assert.equal(e.gotoLocation({ location: 'Lab' }).failureCode, 1001);                  // no robotID
  assert.equal(e.gotoLocation({ robotID: id }).failureCode, 1001);                     // no location
  assert.equal(e.gotoLocation({ robotID: id, location: '  ' }).failureCode, 1001);
  assert.equal(e.gotoLocation({ robotID: id, location: 'Nowhere' }).failureCode, 2002);
  assert.equal(e.gotoLocation({ robotID: id, location: 'Lab', level: 'L1' }).failureCode, 2002);   // Lab is on L2
  assert.equal(e.gotoLocation({ robotID: id, location: 'Lab', lift: 'X' }).failureCode, 1001);     // no such lift
  assert.deepEqual(tasks(e), []);
  const bare = new Engine();
  const b = bare.createRobot({}).data.robotID;
  assert.equal(bare.gotoLocation({ robotID: b, location: 'Lab' }).failureCode, 2004);
  assert.deepEqual(tasks(bare), []);
  assert.equal(e.getRobot({ robotID: id }).data.state, 'Idle');
});

test('robot:goto with no route leaves a Failed job ("Not started: ..."), not a Queued one', () => {
  const { e, id } = setup();
  const res = e.gotoLocation({ robotID: id, location: 'Island' });
  assert.equal(res.failureCode, 2003);
  assert.match(res.failureMessage, /^No route for robot_1 to Island/);
  const [t] = e.taskList();
  assert.equal(t.status, 'Failed');
  assert.equal(t.outcome, `Not started: ${res.failureMessage}`);
  assert.deepEqual(t.error, { failureCode: 2003, failureMessage: res.failureMessage });
  assert.ok(t.endedAt);
  assert.deepEqual([e.getRobot({ robotID: id }).data.state, e.getRobot({ robotID: id }).data.activeTask], ['Idle', null]);
});

test('robot:goto on a busy robot returns 1004; its first job keeps running', () => {
  const { e, id } = setup();
  const first = e.gotoLocation({ robotID: id, location: 'Lab', lift: 'L' }).data;
  run(e, 1);
  const res = e.gotoLocation({ robotID: id, location: 'Charging Point1' });
  assert.equal(res.failureCode, 1004);
  const second = e.taskList().find((t) => t.taskID !== first.taskID);
  assert.deepEqual([second.status, second.error.failureCode, second.outcome], ['Failed', 1004, `Not started: ${res.failureMessage}`]);
  const r = e.getRobot({ robotID: id }).data;
  assert.equal(r.activeTask, first.taskID);
  assert.equal(e.getTask({ taskID: first.taskID }).data.status, 'Running');
  run(e, 60);
  assert.equal(e.getTask({ taskID: first.taskID }).data.status, 'Completed');
});
