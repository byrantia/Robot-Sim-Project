// Heading set by hand (robot:configure fields.orientation, from Hardware settings): the server's heading is the real one.
const test = require('node:test'), assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { parseNavGraph } = require('../src/navgraph');
const { go, teleopOn } = require('./helpers');   // task:assign + robot:navigate

// L1: A(0,0) - B(10,0) "End"
const setup = () => {
  const e = teleopOn(new Engine());
  e.setNav(parseNavGraph({ graphs: { L1: { A: { pose: { x: 0, y: 0 }, branches: ['B'] }, B: { pose: { x: 10, y: 0 }, locationName: 'End', branches: [] } } } }));
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 2, y: 3, orientation: 30 } }).data.robotID;
  return { e, id };
};
const run = (e, seconds) => { for (let i = 0; i < Math.round(seconds * 10); i++) e.tick(0.1); };
const robot = (e, id) => e.getRobot({ robotID: id }).data;
const heading = (e, id, orientation) => e.configureRobot({ robotID: id, fields: { orientation } });

test('an Idle robot turns on the spot: robot:get and robot:update give the new heading; position, state and start point stay', () => {
  const { e, id } = setup();
  const updates = []; e.on('robot:update', (d) => updates.push(d));
  const res = heading(e, id, 90);
  assert.equal(res.success, true);
  assert.equal(res.data.orientation, 90);
  const r = robot(e, id);
  assert.equal(r.orientation, 90);
  assert.deepEqual(r.position, { x: 2, y: 3, z: 0 });
  assert.equal(r.level, 'L1');
  assert.equal(r.state, 'Idle');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].orientation, 90);
  assert.deepEqual(e.starts.get(id), { level: 'L1', position: { x: 2, y: 3, z: 0 }, orientation: 30 });   // start point unchanged
});

test('headings are kept as -180..180 like every other heading: 360, negative and large angles', () => {
  const { e, id } = setup();
  for (const [given, kept] of [[360, 0], [-90, -90], [270, -90], [180, -180], [-180, -180], [450, 90], [725, 5], [-540, -180], [-1000, 80], [12.5, 12.5]]) {
    assert.equal(heading(e, id, given).data.orientation, kept, `${given}°`);
    assert.equal(robot(e, id).orientation, kept);
  }
});

test('not a number: refused with 1001, and nothing else in the same request is changed', () => {
  const { e, id } = setup();
  for (const bad of ['90', null, NaN, Infinity, true, {}]) {
    const res = heading(e, id, bad);
    assert.equal(res.success, false); assert.equal(res.failureCode, 1001);
  }
  assert.equal(e.configureRobot({ robotID: id, fields: { name: 'New', orientation: 'x' } }).failureCode, 1001);
  assert.equal(robot(e, id).name, 'Robot 1');
  assert.equal(robot(e, id).orientation, 30);
});

test('refused (1004) while it has a job: the route keeps turning it, and the job carries on', () => {
  const { e, id } = setup();
  assert.equal(go(e, { robotID: id, destination: 'End' }).success, true);
  run(e, 0.5);
  const before = robot(e, id);
  const res = heading(e, id, 90);
  assert.equal(res.success, false); assert.equal(res.failureCode, 1004);
  assert.equal(robot(e, id).orientation, before.orientation);
  e.stopRobot({ robotID: id });   // paused on the job: still refused
  assert.equal(heading(e, id, 90).failureCode, 1004);
  e.startRobot({ robotID: id });
  run(e, 40);
  assert.equal(robot(e, id).activeTask, null);   // the job finished as normal
  assert.equal(heading(e, id, 90).success, true);   // free again
});

test('allowed just after a job ends (Completed): it stays Completed and then goes Idle as usual', () => {
  const { e, id } = setup();
  go(e, { robotID: id, destination: 'End' });
  for (let i = 0; i < 600 && robot(e, id).state !== 'Completed'; i++) e.tick(0.1);
  assert.equal(robot(e, id).state, 'Completed');
  assert.equal(heading(e, id, -45).success, true);
  assert.equal(robot(e, id).state, 'Completed');
  assert.equal(robot(e, id).position.x, 10);
  run(e, 10);
  assert.equal(robot(e, id).state, 'Idle');
  assert.equal(robot(e, id).orientation, -45);
});

test('refused (1004) during a robot:move, paused or not; the move carries on as it was', () => {
  const { e, id } = setup();
  e.moveRobot({ robotID: id, command: 'rotate', angle: 90 });
  run(e, 0.2);
  const mid = robot(e, id).orientation;
  assert.equal(heading(e, id, 0).failureCode, 1004);
  assert.equal(robot(e, id).orientation, mid);
  e.stopRobot({ robotID: id });
  assert.equal(heading(e, id, 0).failureCode, 1004);
  e.startRobot({ robotID: id });
  run(e, 5);
  assert.equal(robot(e, id).orientation, 120);   // 30 + the whole 90° turn
  assert.equal(heading(e, id, 0).success, true);
});

test('refused (1004) after an emergency stop (Error) until it is cleared, and while Offline', () => {
  const { e, id } = setup();
  e.emergencyStop({ robotID: id });
  assert.equal(robot(e, id).state, 'Error');
  assert.equal(heading(e, id, 90).failureCode, 1004);
  e.startRobot({ robotID: id });   // Clear error
  assert.equal(heading(e, id, 90).success, true);
  e.configureRobot({ robotID: id, fields: { battery: 0 } });
  assert.equal(robot(e, id).state, 'Offline');
  assert.equal(heading(e, id, 0).failureCode, 1004);
  assert.equal(robot(e, id).orientation, 90);
});

test('the other settings still work as before, and robot:create still takes its heading', () => {
  const { e, id } = setup();
  assert.equal(robot(e, id).orientation, 30);
  const res = e.configureRobot({ robotID: id, fields: { name: 'R', speed: 2 } });
  assert.equal(res.success, true);
  assert.equal(res.data.orientation, 30);
  assert.equal(e.configureRobot({ robotID: id, fields: { position: { x: 0, y: 0 } } }).failureCode, 1001);   // still refused
});
