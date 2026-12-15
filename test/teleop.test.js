// Teleop: robot:move (manual driving) is accepted only while Teleop is ON. It is simulator-wide and starts OFF.
const test = require('node:test'), assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { parseNavGraph } = require('../src/navgraph');

// L1: A(0,0) - B(10,0) "End"
const nav = () => parseNavGraph({ graphs: { L1: {
  A: { pose: { x: 0, y: 0 }, branches: ['B'] }, B: { pose: { x: 10, y: 0 }, locationName: 'End', branches: ['A'] } } } });
const setup = () => {
  const e = new Engine(); e.setNav(nav());
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0, orientation: 0 } }).data.robotID;
  return { e, id };
};
const run = (e, seconds) => { for (let i = 0; i < Math.round(seconds * 10); i++) e.tick(0.1); };
const robot = (e, id) => e.getRobot({ robotID: id }).data;
const pose = (e, id) => { const r = robot(e, id); return { x: r.position.x, y: r.position.y, orientation: r.orientation, activeMove: r.activeMove, state: r.state }; };
const OFF = { success: false, failureCode: 1008, failureMessage: 'Teleop is OFF. robot:move commands are disabled.' };
const events = (e, name) => { const got = []; e.on(name, (d) => got.push(d)); return got; };

test('Teleop is OFF on a fresh engine', () => {
  const e = new Engine();
  assert.equal(e.teleop, false);
  assert.deepEqual(e.getTeleop(), { success: true, data: { enabled: false } });
});

test('Teleop OFF: forward, backward, rotate and stop are all refused with 1008', () => {
  const { e, id } = setup();
  assert.deepEqual(e.moveRobot({ robotID: id, command: 'forward', distance: 1 }), OFF);
  assert.deepEqual(e.moveRobot({ robotID: id, command: 'backward', distance: 1 }), OFF);
  assert.deepEqual(e.moveRobot({ robotID: id, command: 'rotate', angle: 90 }), OFF);
  assert.deepEqual(e.moveRobot({ robotID: id, command: 'stop' }), OFF);
});

test('Teleop OFF is checked first: an unknown robot or a bad command gets the same 1008', () => {
  const { e } = setup();
  assert.deepEqual(e.moveRobot({ robotID: 'robot_9', command: 'forward', distance: 1 }), OFF);
  assert.deepEqual(e.moveRobot({ command: 'jump' }), OFF);
  assert.deepEqual(e.moveRobot({}), OFF);
});

test('refused commands leave position, orientation and active movement as they were', () => {
  const { e, id } = setup();
  const before = pose(e, id);
  for (const p of [{ command: 'forward', distance: 2 }, { command: 'backward', distance: 2 }, { command: 'rotate', angle: 45 }, { command: 'stop' }])
    e.moveRobot({ robotID: id, ...p });
  run(e, 3);
  assert.deepEqual(pose(e, id), before);
  assert.deepEqual([before.activeMove, before.state], [null, 'Idle']);
});

test('Teleop ON: a valid manual move is accepted and carried out', () => {
  const { e, id } = setup();
  assert.deepEqual(e.setTeleop({ enabled: true }), { success: true, data: { enabled: true } });
  const res = e.moveRobot({ robotID: id, command: 'forward', distance: 2 });
  assert.equal(res.success, true);
  assert.equal(res.data.activeMove.command, 'forward');
  run(e, 4);
  const r = robot(e, id);
  assert.ok(Math.abs(r.position.x - 2) < 0.05, `moved to ${r.position.x}`);
  assert.deepEqual([r.activeMove, r.state], [null, 'Idle']);
});

test('switching Teleop OFF during a manual move stops the robot at once; ON again does not resume it', () => {
  const { e, id } = setup();
  const updates = events(e, 'teleop:update');
  e.setTeleop({ enabled: true });
  e.moveRobot({ robotID: id, command: 'forward', distance: 8 });
  run(e, 2);
  const mid = robot(e, id).position.x;
  assert.ok(mid > 0.5 && mid < 7, `part way: ${mid}`);
  assert.deepEqual(e.setTeleop({ enabled: false }), { success: true, data: { enabled: false } });
  let r = robot(e, id);
  const stopX = r.position.x;
  assert.deepEqual([r.activeMove, r.state, r.stopped], [null, 'Idle', false]);   // stopped there and then
  assert.ok(stopX - mid < 0.2, `stopped at once: ${mid} -> ${stopX}`);
  run(e, 3);
  assert.equal(robot(e, id).position.x, stopX);
  e.setTeleop({ enabled: true });                                               // back ON: the old move is gone
  run(e, 3);
  r = robot(e, id);
  assert.deepEqual([r.position.x, r.activeMove, r.state], [stopX, null, 'Idle']);
  assert.deepEqual(updates, [{ enabled: true }, { enabled: false }, { enabled: true }]);
});

test('switching Teleop OFF ends manual moves on every robot, and leaves robots on a task alone', () => {
  const { e, id } = setup();
  const b = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 3, orientation: 0 } }).data.robotID;
  const c = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: -3, orientation: 0 } }).data.robotID;
  e.setTeleop({ enabled: true });
  e.moveRobot({ robotID: b, command: 'forward', distance: 5 });
  e.moveRobot({ robotID: c, command: 'rotate', angle: 360 });
  const job = e.gotoLocation({ robotID: id, location: 'End' }).data;
  run(e, 1);
  e.setTeleop({ enabled: false });
  assert.deepEqual([robot(e, b).activeMove, robot(e, b).state], [null, 'Idle']);
  assert.deepEqual([robot(e, c).activeMove, robot(e, c).state], [null, 'Idle']);
  assert.equal(robot(e, id).activeTask, job.taskID);
  assert.equal(e.getTask({ taskID: job.taskID }).data.status, 'Running');
});

test('Teleop OFF: robot:stop, robot:start and robot:emergency-stop still work on a robot doing a robot:goto job', () => {
  const { e, id } = setup();
  const job = e.gotoLocation({ robotID: id, location: 'End' }).data;
  run(e, 2);
  const s = e.stopRobot({ robotID: id });
  assert.deepEqual([s.success, s.data.state], [true, 'Paused']);
  const at = robot(e, id).position.x;
  run(e, 2);
  assert.equal(robot(e, id).position.x, at);
  const g = e.startRobot({ robotID: id });
  assert.deepEqual([g.success, g.data.state], [true, 'Moving']);
  run(e, 1);
  assert.ok(robot(e, id).position.x > at, 'resumed');
  const x = e.emergencyStop({ robotID: id });
  assert.deepEqual([x.success, x.data.state], [true, 'Error']);
  assert.equal(e.getTask({ taskID: job.taskID }).data.error.failureCode, 3005);
  assert.equal(e.teleop, false);
});

test('Teleop OFF does not touch automatic navigation: a robot:goto job switched OFF mid-way completes', () => {
  const { e, id } = setup();
  e.setTeleop({ enabled: true });
  const job = e.gotoLocation({ robotID: id, location: 'End' });
  assert.equal(job.success, true);
  run(e, 3);
  e.setTeleop({ enabled: false });
  assert.deepEqual([robot(e, id).state, e.getTask({ taskID: job.data.taskID }).data.status], ['Moving', 'Running']);
  run(e, 20);
  assert.equal(e.getTask({ taskID: job.data.taskID }).data.status, 'Completed');
  assert.ok(Math.abs(robot(e, id).position.x - 10) < 0.05);
});

test('Teleop OFF: task:assign and robot:navigate work as before', () => {
  const { e, id } = setup();
  const t = e.assignTask({ destination: 'End' });
  assert.deepEqual([t.success, t.data.status], [true, 'Queued']);
  const n = e.navigateRobot({ robotID: id, taskID: t.data.taskID });
  assert.deepEqual([n.success, n.data.status], [true, 'Running']);
  run(e, 20);
  assert.equal(e.getTask({ taskID: t.data.taskID }).data.status, 'Completed');
});

test('robot:start cannot resume a paused manual move after Teleop went OFF', () => {
  const { e, id } = setup();
  e.setTeleop({ enabled: true });
  e.moveRobot({ robotID: id, command: 'forward', distance: 6 });
  run(e, 2);
  assert.equal(e.stopRobot({ robotID: id }).data.state, 'Paused');
  e.setTeleop({ enabled: false });                                    // the paused move is cancelled
  const at = robot(e, id);
  assert.deepEqual([at.activeMove, at.stopped, at.state], [null, false, 'Idle']);
  const s = e.startRobot({ robotID: id });
  assert.deepEqual([s.success, s.data.state], [true, 'Idle']);
  run(e, 3);
  const r = robot(e, id);
  assert.deepEqual([r.position.x, r.position.y, r.orientation, r.activeMove, r.state], [at.position.x, at.position.y, at.orientation, null, 'Idle']);
});

test('teleop:set: enabled must be true or false; the same value again succeeds without an update', () => {
  const { e } = setup();
  const updates = events(e, 'teleop:update');
  for (const enabled of ['true', 1, null, undefined]) assert.equal(e.setTeleop({ enabled }).failureCode, 1001);
  assert.deepEqual(e.setTeleop({ enabled: false }), { success: true, data: { enabled: false } });
  assert.deepEqual(updates, []);
  e.setTeleop({ enabled: true });
  e.setTeleop({ enabled: true });
  assert.deepEqual(updates, [{ enabled: true }]);
});

test('sim:reset and loading a map do not change Teleop', () => {
  const { e } = setup();
  e.setTeleop({ enabled: true });
  e.reset();
  assert.equal(e.getTeleop().data.enabled, true);
  e.setNav(nav());
  assert.equal(e.getTeleop().data.enabled, true);
  e.setTeleop({ enabled: false });
  e.reset(); e.setNav(nav());
  assert.equal(e.getTeleop().data.enabled, false);
});
