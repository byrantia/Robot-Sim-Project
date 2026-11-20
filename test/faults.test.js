const test = require('node:test'), assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { parseNavGraph } = require('../src/navgraph');
const { SAFE_DIST } = require('../src/traffic');

// L1: A(0,0) - B(10,0) "End", and a crossroads W(-10,0) - X(0,0) - E(10,0) "East", S(0,-10) - X - N(0,10) "North"
// (A is X, B is E: the robot on the line drives A -> B along the x axis).
const nav = () => parseNavGraph({ graphs: { L1: {
  W: { pose: { x: -10, y: 0 }, branches: ['X'] }, X: { pose: { x: 0, y: 0 }, branches: ['W', 'E', 'N', 'S'] },
  E: { pose: { x: 10, y: 0 }, locationName: 'East', branches: ['X'] },
  S: { pose: { x: 0, y: -10 }, branches: ['X'] }, N: { pose: { x: 0, y: 10 }, locationName: 'North', branches: ['X'] } } } });
const setup = () => {
  const e = new Engine(); e.setNav(nav());
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0, orientation: 0 } }).data.robotID;
  return { e, id };
};
const run = (e, seconds) => { for (let i = 0; i < Math.round(seconds * 10); i++) e.tick(0.1); };
const robot = (e, id) => e.getRobot({ robotID: id }).data;
const task = (e, taskID = 'task_1') => e.getTask({ taskID }).data;
const send = (e, id, destination) => e.navigateRobot({ robotID: id, taskID: e.assignTask({ destination }).data.taskID });
const fault = (e, robotID, type, severity) => e.setFault({ robotID, type, severity });
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);

test('a robot starts with no faults', () => {
  const { e, id } = setup();
  assert.deepEqual(robot(e, id).faults, { motor: 0, wheel: 0 });
});

test('a wheel fault slows it down: 50% drives at half speed', () => {
  const { e, id } = setup();
  assert.equal(fault(e, id, 'wheel', 50).data.faults.wheel, 50);
  send(e, id, 'East');                                         // 10 m at 1 m/s: 10 s when healthy
  run(e, 10);
  near(robot(e, id).position.x, 5);
  run(e, 10.1);
  assert.equal(task(e).status, 'Completed');
});

test('faults multiply, and turning is slower too (robot:move)', () => {
  const { e, id } = setup();
  fault(e, id, 'motor', 50); fault(e, id, 'wheel', 50);        // a quarter of its speed and turn rate
  e.moveRobot({ robotID: id, command: 'rotate', angle: 90 });  // 0.5 s when healthy
  run(e, 1);
  near(robot(e, id).orientation, 45);
  run(e, 1);
  assert.deepEqual([robot(e, id).state, Math.round(robot(e, id).orientation)], ['Idle', 90]);
  e.moveRobot({ robotID: id, command: 'forward', distance: 1 });   // 1 s when healthy
  run(e, 2);
  near(robot(e, id).position.y, 0.5);
});

test('at 100% it stops where it is (Error, task Waiting); lowered, it carries on by itself, slower', () => {
  const { e, id } = setup();
  send(e, id, 'East');
  run(e, 3);
  const broken = fault(e, id, 'motor', 100).data;
  assert.deepEqual([broken.state, task(e).status], ['Error', 'Waiting']);
  assert.match(task(e).note, /Motor fault 100%: it cannot move\. Lower or clear the fault/);
  run(e, 10);
  near(robot(e, id).position.x, 3);
  assert.equal(e.startRobot({ robotID: id }).failureCode, 1004);   // cannot just be restarted
  assert.match(e.startRobot({ robotID: id }).failureMessage, /cannot move \(Motor fault 100%\)/);
  assert.equal(e.stopRobot({ robotID: id }).failureCode, 1004);
  const eased = fault(e, id, 'motor', 50).data;                    // repaired a bit
  assert.deepEqual([eased.state, task(e).status], ['Moving', 'Running']);
  assert.match(task(e).note, /Motor fault 50%: carrying on at 50% speed/);
  run(e, 13.9);
  assert.equal(task(e).status, 'Running');                         // 7 m at 0.5 m/s: 14 s
  run(e, 0.2);
  assert.equal(task(e).status, 'Completed');
});

test('a broken idle robot cannot take a job or move; cleared, it can', () => {
  const { e, id } = setup();
  assert.equal(fault(e, id, 'wheel', 100).data.state, 'Error');
  const job = e.assignTask({ destination: 'East' }).data.taskID;
  assert.equal(e.navigateRobot({ robotID: id, taskID: job }).failureCode, 1004);
  assert.equal(e.moveRobot({ robotID: id, command: 'forward', distance: 1 }).failureCode, 1004);
  assert.equal(e.startRobot({ robotID: id }).failureCode, 1004);
  assert.equal(fault(e, id, 'wheel', 0).data.state, 'Idle');
  assert.equal(e.navigateRobot({ robotID: id, taskID: job }).data.status, 'Running');
});

test('task:cancel and emergency stop still work on a broken robot; it stays in Error until the fault is cleared', () => {
  const { e, id } = setup();
  send(e, id, 'East');
  run(e, 2);
  fault(e, id, 'motor', 100);
  assert.equal(e.cancelTask({ taskID: 'task_1' }).data.status, 'Failed');
  assert.deepEqual([robot(e, id).state, robot(e, id).activeTask], ['Error', null]);
  assert.equal(fault(e, id, 'motor', 0).data.state, 'Idle');

  send(e, id, 'East');
  run(e, 1);
  fault(e, id, 'wheel', 100);
  e.emergencyStop({ robotID: id });
  assert.equal(task(e, 'task_2').status, 'Failed');
  assert.equal(fault(e, id, 'wheel', 0).data.state, 'Error');      // still the emergency stop's Error
  assert.equal(e.startRobot({ robotID: id }).data.state, 'Idle');
});

test('a broken robot on a job can be moved by hand; it replans, and carries on once repaired', () => {
  const { e, id } = setup();
  send(e, id, 'East');
  run(e, 3);
  fault(e, id, 'motor', 100);
  const moved = e.localize({ robotID: id, position: { x: 3, y: 4 } });
  assert.deepEqual([moved.success, moved.data.state], [true, 'Error']);   // still broken
  run(e, 5);
  assert.deepEqual([robot(e, id).position.x, robot(e, id).position.y], [3, 4]);
  fault(e, id, 'motor', 0);
  assert.equal(robot(e, id).state, 'Moving');
  run(e, 20);
  assert.equal(task(e).status, 'Completed');
});

test('other robots keep out of a broken robot\'s way and wait for it; they carry on once it is repaired', () => {
  const { e, id: a } = setup();
  e.localize({ robotID: a, position: { x: -10, y: 0 } });
  const b = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: -10, orientation: 90 } }).data.robotID;
  send(e, a, 'East'); send(e, b, 'North');                     // they would meet at the crossroads
  run(e, 9.5);                                                 // a is about to cross
  fault(e, a, 'motor', 100);
  let closest = Infinity;
  for (let i = 0; i < 300; i++) {
    e.tick(0.1);
    const p = robot(e, a).position, q = robot(e, b).position;
    closest = Math.min(closest, Math.hypot(p.x - q.x, p.y - q.y));
  }
  assert.ok(closest >= SAFE_DIST - 0.06, `came within ${closest.toFixed(3)} m`);
  assert.deepEqual([robot(e, a).state, robot(e, b).blockedBy], ['Error', [a]]);
  assert.ok(['Waiting', 'Stuck'].includes(robot(e, b).state));
  fault(e, a, 'motor', 0);
  run(e, 30);
  assert.deepEqual([task(e, 'task_1').status, task(e, 'task_2').status], ['Completed', 'Completed']);
});

test('bad fault requests are refused', () => {
  const { e, id } = setup();
  assert.equal(fault(e, id, 'battery', 50).failureCode, 1001);
  for (const s of [-1, 101, '50', undefined]) assert.equal(fault(e, id, 'motor', s).failureCode, 1001);
  assert.equal(fault(e, 'robot_9', 'motor', 50).failureCode, 1002);
});

test('sim:reset clears every fault', () => {
  const { e, id } = setup();
  fault(e, id, 'motor', 100);
  e.reset();
  assert.deepEqual([robot(e, id).state, robot(e, id).faults], ['Idle', { motor: 0, wheel: 0 }]);
  send(e, id, 'East');
  run(e, 10.1);
  assert.equal(task(e).status, 'Completed');                   // full speed again
});
