const test = require('node:test'), assert = require('node:assert/strict');
const { Engine, parseDuration } = require('../src/engine');
const { parseNavGraph } = require('../src/navgraph');
const { go, teleopOn } = require('./helpers');   // task:assign + robot:navigate

// L1: A(0,0) - B(5,0) "Charging Point1" - C(10,0) "Lab"
const nav = () => parseNavGraph({ graphs: { L1: {
  A: { pose: { x: 0, y: 0 }, branches: ['B'] }, B: { pose: { x: 5, y: 0 }, locationName: 'Charging Point1', branches: ['A', 'C'] },
  C: { pose: { x: 10, y: 0 }, locationName: 'Lab', branches: ['B'] } } } });
const setup = (robot = {}) => {
  const e = teleopOn(new Engine()); e.setNav(nav());
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0, orientation: 0 }, ...robot }).data.robotID;
  return { e, id };
};
const run = (e, seconds) => { for (let i = 0; i < Math.round(seconds * 10); i++) e.tick(0.1); };
const robot = (e, id) => e.getRobot({ robotID: id }).data;
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);

test('runtimes can be typed as text: 1 day, 1hr, 5 mins, 1h 30m ...', () => {
  for (const [text, s] of [['1 day', 86400], ['2 days', 172800], ['1hr', 3600], ['1 hr', 3600], ['3 hours', 10800], ['5 mins', 300],
    ['5 min', 300], ['90m', 5400], ['1h 30m', 5400], ['1 hour and 30 minutes', 5400], ['45 s', 45], ['1d 2h', 93600], [90, 90]]) assert.equal(parseDuration(text), s, String(text));
  for (const bad of ['abc', '10', '0 min', '-5 min', '5 parsecs', '', null, -1, 0]) assert.equal(parseDuration(bad), null, String(bad));
});

test('a robot starts with a full battery and an 8 h runtime, or the runtime it is given', () => {
  const { e, id } = setup();
  assert.deepEqual([robot(e, id).battery, robot(e, id).runtime], [100, 8 * 3600]);
  assert.equal(e.createRobot({ runtime: '5 mins' }).data.runtime, 300);
  assert.equal(e.createRobot({ runtime: 'soon' }).failureCode, 1001);
  assert.equal(e.createRobot({ battery: 120 }).failureCode, 1001);
});

test('the battery drains over its runtime, whatever the robot is doing; on a charger it stays full', () => {
  const { e, id } = setup({ runtime: '100 s' });
  const charging = e.createRobot({ runtime: 100, startPosition: { level: 'L1', x: 5, y: 0 } }).data.robotID;
  run(e, 25);
  near(robot(e, id).battery, 75, 1e-6);                         // idle, it drains too
  go(e, { robotID: id, destination: 'Lab' });
  run(e, 5);
  near(robot(e, id).battery, 70, 1e-6);
  assert.deepEqual([robot(e, charging).state, robot(e, charging).battery], ['Charging', 100]);
});

test('at 0 % it goes Offline where it is: its job fails, and it takes no commands', () => {
  const { e, id } = setup({ runtime: '6 s' });
  go(e, { robotID: id, destination: 'Lab' });
  run(e, 6.1);
  const r = robot(e, id), t = e.getTask({ taskID: 'task_1' }).data;
  assert.deepEqual([r.state, r.battery, r.activeTask, t.status, t.error.failureCode], ['Offline', 0, null, 'Failed', 3007]);
  assert.match(t.outcome, /battery ran out/);
  const x = r.position.x;
  run(e, 5);
  near(robot(e, id).position.x, x);                             // does not move
  const job = e.assignTask({ destination: 'Lab' }).data.taskID;
  for (const reply of [e.navigateRobot({ robotID: id, taskID: job }), e.moveRobot({ robotID: id, command: 'forward', distance: 1 }),
    e.startRobot({ robotID: id }), e.stopRobot({ robotID: id }), e.emergencyStop({ robotID: id }),
    e.setFault({ robotID: id, type: 'motor', severity: 50 }), e.configureRobot({ robotID: id, fields: { battery: 50 } })]) {
    assert.equal(reply.failureCode, 1004);
    assert.match(reply.failureMessage, /Offline: its battery is empty/);
  }
  assert.equal(robot(e, id).state, 'Offline');
  assert.equal(e.configureRobot({ robotID: id, fields: { runtime: '1 day' } }).data.runtime, 86400);   // settings still change
});

test('moved by hand onto a charging place, it charges to 100 % at once and is back online (Charging)', () => {
  const { e, id } = setup({ runtime: '3 s' });
  run(e, 3.1);
  assert.equal(robot(e, id).state, 'Offline');
  assert.deepEqual([e.localize({ robotID: id, position: { x: 2, y: 0 } }).data.state, robot(e, id).battery], ['Offline', 0]);   // not a charger
  const back = e.localize({ robotID: id, position: { x: 5, y: 0.2 } }).data;
  assert.deepEqual([back.state, back.battery], ['Charging', 100]);
  e.configureRobot({ robotID: id, fields: { runtime: '1 day' } });
  assert.equal(go(e, { robotID: id, destination: 'Lab' }).data.status, 'Running');   // works as normal again
  run(e, 10);
  assert.equal(e.getTask({ taskID: 'task_1' }).data.status, 'Completed');
});

test('a robot that ends a job at a charging place is charged to 100 % at once', () => {
  const { e, id } = setup({ runtime: '100 s' });
  go(e, { robotID: id, destination: 'Charging Point1' });
  run(e, 5.1);
  assert.ok(robot(e, id).battery < 96);
  run(e, 2.2);                                                  // Completed, then Charging
  assert.deepEqual([robot(e, id).state, robot(e, id).battery], ['Charging', 100]);
});

test('setting the battery (for testing): 0 makes it Offline at once; bad values are refused', () => {
  const { e, id } = setup();
  assert.equal(e.configureRobot({ robotID: id, fields: { battery: 30 } }).data.battery, 30);
  assert.equal(e.configureRobot({ robotID: id, fields: { battery: 101 } }).failureCode, 1001);
  assert.equal(e.configureRobot({ robotID: id, fields: { runtime: '10' } }).failureCode, 1001);
  assert.equal(e.configureRobot({ robotID: id, fields: { battery: 0 } }).data.state, 'Offline');
});

test('another robot goes round an Offline robot in its way (it is parked)', () => {
  const { e, id } = setup({ runtime: '1 day' });
  const dead = e.createRobot({ startPosition: { level: 'L1', x: 7, y: 0 } }).data.robotID;
  e.configureRobot({ robotID: dead, fields: { battery: 0 } });
  go(e, { robotID: id, destination: 'Lab' });
  run(e, 40);
  assert.deepEqual([e.getTask({ taskID: 'task_1' }).data.status, robot(e, dead).state], ['Completed', 'Offline']);
});

test('sim:reset gives every robot a full battery again', () => {
  const { e, id } = setup({ runtime: '2 s' });
  run(e, 3);
  assert.equal(robot(e, id).state, 'Offline');
  e.reset();
  assert.deepEqual([robot(e, id).state, robot(e, id).battery], ['Idle', 100]);
});

test('an Offline robot on another level can be carried to the charging place on its level, and charges there', () => {
  const e = teleopOn(new Engine());
  e.setNav(parseNavGraph({ graphs: {
    L1: { A: { pose: { x: 0, y: 0 }, branches: ['B'] }, B: { pose: { x: 5, y: 0 }, locationName: 'Charging Point1', branches: ['A'] } },
    L2: { C: { pose: { x: 20, y: 20 }, branches: [] } } } }));
  const id = e.createRobot({ startPosition: { level: 'L2', x: 20, y: 20 } }).data.robotID;
  e.configureRobot({ robotID: id, fields: { battery: 0 } });
  assert.deepEqual([robot(e, id).state, robot(e, id).level], ['Offline', 'L2']);
  const moved = e.localize({ robotID: id, level: 'L1', position: { x: 5, y: 0 } }).data;   // carried down to the charger
  assert.deepEqual([moved.level, moved.position.z, moved.state, moved.battery], ['L1', 0, 'Charging', 100]);
  const other = e.createRobot({ startPosition: { level: 'L2', x: 20, y: 20 } }).data.robotID;
  e.configureRobot({ robotID: other, fields: { battery: 0 } });
  assert.deepEqual([e.localize({ robotID: other, level: 'L1', position: { x: 1, y: 0 } }).data.state, robot(e, other).level], ['Offline', 'L1']);   // carried, but not onto a charger
});
