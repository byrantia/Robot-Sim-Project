const test = require('node:test'), assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { teleopOn } = require('./helpers');   // Teleop ON: these tests drive robots with robot:move
const { parseNavGraph } = require('../src/navgraph');
const { SAFE_DIST } = require('../src/traffic');

// L1: A(0,0) - B(10,0) "End", and a crossroads W(-10,0) - X(0,0) - E(10,0) "East", S(0,-10) - X - N(0,10) "North"
// (A is X, B is E: the robot on the line drives A -> B along the x axis).
const nav = () => parseNavGraph({ graphs: { L1: {
  W: { pose: { x: -10, y: 0 }, branches: ['X'] }, X: { pose: { x: 0, y: 0 }, branches: ['W', 'E', 'N', 'S'] },
  E: { pose: { x: 10, y: 0 }, locationName: 'East', branches: ['X'] },
  S: { pose: { x: 0, y: -10 }, branches: ['X'] }, N: { pose: { x: 0, y: 10 }, locationName: 'North', branches: ['X'] } } } });
const setup = () => {
  const e = teleopOn(new Engine()); e.setNav(nav());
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
  assert.deepEqual(robot(e, id).faults, { motor: 0, wheel: 0, sensor: false, map: false });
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
  assert.deepEqual([robot(e, id).state, robot(e, id).faults], ['Idle', { motor: 0, wheel: 0, sensor: false, map: false }]);
  send(e, id, 'East');
  run(e, 10.1);
  assert.equal(task(e).status, 'Completed');                   // full speed again
});

// Sensor fault: it cannot sense obstacles or walls, so it drives into them and stops (Collision).
const sensor = (e, robotID, active) => e.setFault({ robotID, type: 'sensor', active });
const events = (e) => { const list = []; e.on('collision:event', (ev) => list.push(ev)); return list; };

test('sensor fault: it drives into an obstacle at full speed (no slowing, stopping or going round) and stops touching it', () => {
  const { e, id } = setup(), ev = events(e);
  assert.equal(sensor(e, id, true).data.faults.sensor, true);
  e.addObstacle({ level: 'L1', x: 5, y: 0, radius: 0.5 });
  send(e, id, 'East');
  run(e, 4);
  near(robot(e, id).position.x, 4);                            // full speed: it did not slow down near it
  run(e, 1);
  const r = robot(e, id);
  near(r.position.x, 5 - 0.5 - 0.3);                           // its footprint touches the obstacle
  assert.deepEqual([r.state, r.blockedBy, task(e).status], ['Collision', ['obstacle_1'], 'Waiting']);
  assert.match(task(e).note, /Collision: it drove into obstacle_1 \(sensor fault: it could not sense it\)/);
  assert.deepEqual(ev.map((x) => [x.type, x.response, x.obstacleIDs]), [['obstacle', 'collision', ['obstacle_1']]]);
  run(e, 5);
  near(robot(e, id).position.x, 4.2);                          // and stays there
  assert.equal(e.stopRobot({ robotID: id }).failureCode, 1004);
});

test('after a collision robot:start carries on: into it again while blind and it is still there; once it is gone, it arrives', () => {
  const { e, id } = setup();
  sensor(e, id, true);
  e.addObstacle({ level: 'L1', x: 5, y: 0, radius: 0.5 });
  send(e, id, 'East');
  run(e, 6);
  assert.equal(e.startRobot({ robotID: id }).data.state, 'Moving');
  run(e, 0.1);
  assert.equal(robot(e, id).state, 'Collision');               // still blind, still there
  e.removeObstacle({ obstacleID: 'obstacle_1' });
  e.startRobot({ robotID: id });
  assert.match(task(e).note, /Collision cleared \(robot:start\)\. Carrying on, still with a sensor fault\./);
  run(e, 6);
  assert.equal(task(e).status, 'Completed');
});

test('sensor fault off: it works as normal (stops short of the obstacle and goes round it)', () => {
  const { e, id } = setup(), ev = events(e);
  sensor(e, id, true); sensor(e, id, false);
  e.addObstacle({ level: 'L1', x: 5, y: 0, radius: 0.5 });
  send(e, id, 'East');
  let crashed = false;
  for (let i = 0; i < 300; i++) { e.tick(0.1); crashed ||= robot(e, id).state === 'Collision'; }
  assert.equal(crashed, false);
  assert.equal(task(e).status, 'Completed');
  assert.deepEqual(ev.map((x) => x.response).slice(0, 2), ['stop', 'replan']);
});

test('a robot waiting at an obstacle that loses its sensors drives on into it', () => {
  const { e, id } = setup(), ev = events(e);
  e.nav.occupancy.L1 = { free: () => false };                  // no room to go round: it waits
  e.addObstacle({ level: 'L1', x: 5, y: 0, radius: 0.5 });
  send(e, id, 'East');
  run(e, 8);                                                   // stopped for it, waiting there
  assert.equal(robot(e, id).state, 'Waiting');
  sensor(e, id, true);
  assert.equal(robot(e, id).state, 'Moving');
  run(e, 1);
  assert.equal(robot(e, id).state, 'Collision');
  assert.equal(ev.at(-1).response, 'collision');
});

test('robot:move with a sensor fault drives into a wall, or another robot (Collision); robot:start clears it', () => {
  const { e, id } = setup(), ev = events(e);
  e.nav.occupancy.L1 = { free: (x, y, rad) => x + rad <= 3 };  // a wall at x = 3
  sensor(e, id, true);
  e.moveRobot({ robotID: id, command: 'forward', distance: 5 });
  run(e, 4);
  let r = robot(e, id);
  assert.deepEqual([r.state, r.activeMove], ['Collision', null]);
  assert.ok(r.position.x > 2.6 && r.position.x <= 2.7 + 1e-9, `x ${r.position.x}`);   // its footprint at the wall
  assert.deepEqual([ev.at(-1).type, ev.at(-1).response], ['wall', 'collision']);
  assert.equal(e.moveRobot({ robotID: id, command: 'backward', distance: 1 }).failureCode, 1004);   // clear it first
  assert.equal(e.startRobot({ robotID: id }).data.state, 'Idle');

  e.nav.occupancy.L1 = null;
  e.localize({ robotID: id, position: { x: 0, y: 0 } });
  const other = e.createRobot({ startPosition: { level: 'L1', x: 3, y: 0 } }).data.robotID;
  e.moveRobot({ robotID: id, command: 'forward', distance: 5 });
  run(e, 4);
  r = robot(e, id);
  assert.equal(r.state, 'Collision');
  near(r.position.x, 3 - 0.6);                                  // the two footprints touch
  assert.deepEqual([ev.at(-1).type, ev.at(-1).robotIDs], ['robot', [id, other]]);
});

test('on its route, a robot with a sensor fault drives into a wall off the nav graph', () => {
  const { e } = setup(), ev = events(e);
  e.nav.occupancy.L1 = { free: (x, y, rad) => Math.abs(y - 2.5) >= 0.2 + rad };   // a wall along y = 2.5
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 6, y: 5 } }).data.robotID;   // off the graph
  sensor(e, id, true);
  send(e, id, 'East');                                          // straight to E(10, 0), through the wall
  run(e, 10);
  const r = robot(e, id);
  assert.equal(r.state, 'Collision');
  assert.ok(Math.abs(r.position.y - 3) < 0.06, `stops with its footprint at the wall (y ${r.position.y})`);
  assert.equal(ev.at(-1).type, 'wall');
});

test('moving a crashed robot by hand clears the collision; it plans again from there', () => {
  const { e, id } = setup();
  sensor(e, id, true);
  e.addObstacle({ level: 'L1', x: 5, y: 0, radius: 0.5 });
  send(e, id, 'East');
  run(e, 6);
  const moved = e.localize({ robotID: id, position: { x: 7, y: 1 } });
  assert.deepEqual([moved.success, moved.data.state], [true, 'Moving']);
  run(e, 6);
  assert.equal(task(e).status, 'Completed');
});

test('bad sensor fault requests are refused; sim:reset clears the sensor fault', () => {
  const { e, id } = setup();
  assert.equal(e.setFault({ robotID: id, type: 'sensor' }).failureCode, 1001);
  assert.equal(e.setFault({ robotID: id, type: 'sensor', active: 'yes' }).failureCode, 1001);
  sensor(e, id, true);
  e.reset();
  assert.equal(robot(e, id).faults.sensor, false);
});

// Map switch fault. Two floors joined by lift X (K1 on L1, K2 on L2), laid out differently:
// L1: A(0,0) - K1(5,0), A - E(0,5).   L2: K2(5,0) - P(5,5) - D(0,5) "Ward".
// From the lift, L1's map says go west along y = 0 then north; on the real L2 the way is north then west.
const FLOORS = () => parseNavGraph({ graphs: {
  L1: { A: { pose: { x: 0, y: 0 }, branches: ['K1', 'E'] }, K1: { pose: { x: 5, y: 0 }, branches: ['A'] }, E: { pose: { x: 0, y: 5 }, branches: ['A'] } },
  L2: { K2: { pose: { x: 5, y: 0 }, branches: ['P'] }, P: { pose: { x: 5, y: 5 }, branches: ['K2', 'D'] }, D: { pose: { x: 0, y: 5 }, locationName: 'Ward', branches: ['P'] } } },
  liftConfig: { lifts: [{ id: 'X', details: [{ mapName: 'L1', liftPoint: 'K1' }, { mapName: 'L2', liftPoint: 'K2' }] }] } });
const WALL_L2 = { free: (x, y, rad) => !(y - rad < 2 && x + rad > 2 && x - rad < 3) };   // a wall across y = 0 on L2, x 2..3
const floors = (wall = true) => {
  const e = teleopOn(new Engine()), nav = FLOORS(); if (wall) nav.occupancy.L2 = WALL_L2; e.setNav(nav);
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0, orientation: 0 } }).data.robotID;
  return { e, id, ev: events(e) };
};
const mapFault = (e, robotID, active) => e.setFault({ robotID, type: 'map', active });

test('map switch fault: out of the lift it follows the old floor\'s map route on the real floor, and stops for a real wall', () => {
  const { e, id, ev } = floors();
  assert.equal(mapFault(e, id, true).data.faults.map, true);
  send(e, id, 'Ward');
  run(e, 20);
  const r = robot(e, id);
  assert.deepEqual([r.level, r.mapLevel, r.state, task(e).status], ['L2', 'L1', 'Stuck', 'Waiting']);
  near(r.position.y, 0); near(r.position.x, 3 + 0.3 + 0.2, 0.06);   // 0.2 m short of touching the wall
  assert.ok(r.route.every((p) => p.level === 'L2' && p.lost), 'it drives L1\'s route on L2');
  assert.match(task(e).note, /Map did not switch: it is on L2 but still using L1's map, and a wall is in the way, so it stopped/);
  assert.deepEqual([ev.at(-1).type, ev.at(-1).response], ['wall', 'stop']);
  run(e, 10);
  near(robot(e, id).position.x, 3.5, 0.06);                      // stays there: no reroute
  mapFault(e, id, false);                                        // the map switches: it plans again on L2
  assert.deepEqual([robot(e, id).state, robot(e, id).mapLevel], ['Moving', null]);
  assert.match(task(e).note, /Map switched to L2: route planned again from here/);
  run(e, 20);
  assert.deepEqual([task(e).status, task(e).outcome], ['Completed', 'Reached Ward on L2.']);
});

test('map switch fault off: the map switches at the lift and it works as normal', () => {
  const { e, id } = floors();
  send(e, id, 'Ward');
  let stuck = false;
  for (let i = 0; i < 250; i++) { e.tick(0.1); stuck ||= robot(e, id).state === 'Stuck'; }
  assert.equal(stuck, false);
  assert.deepEqual([task(e).status, task(e).outcome], ['Completed', 'Reached Ward on L2.']);
});

test('with nothing in the way, it reaches the destination\'s spot using the old map', () => {
  const { e, id } = floors(false);                               // no floor plan on L2: open floor
  mapFault(e, id, true);
  send(e, id, 'Ward');
  run(e, 25);
  assert.equal(task(e).status, 'Completed');
  assert.match(task(e).outcome, /Reached the spot of Ward on L2, using L1's map/);
  near(robot(e, id).position.x, 0); near(robot(e, id).position.y, 5);
  assert.equal(robot(e, id).mapLevel, null);
});

test('it stops for a real obstacle too (no crash, no reroute), and carries on once it is removed', () => {
  const { e, id, ev } = floors(false);
  mapFault(e, id, true);
  e.addObstacle({ level: 'L2', x: 2.5, y: 0, radius: 0.3 });
  send(e, id, 'Ward');
  run(e, 20);
  const r = robot(e, id);
  assert.deepEqual([r.state, r.blockedBy], ['Stuck', ['obstacle_1']]);
  near(r.position.x, 2.5 + 0.3 + 0.3 + 0.2);
  assert.deepEqual([ev.at(-1).type, ev.at(-1).response], ['obstacle', 'stop']);
  e.removeObstacle({ obstacleID: 'obstacle_1' });
  run(e, 15);
  assert.match(task(e).outcome, /using L1's map/);
});

test('moving a lost robot by hand does not fix its map: it follows the old map again; clearing the fault does', () => {
  const { e, id, ev } = floors();
  mapFault(e, id, true);
  send(e, id, 'Ward');
  run(e, 20);
  assert.deepEqual([robot(e, id).state, robot(e, id).mapLevel], ['Stuck', 'L1']);
  const moved = e.localize({ robotID: id, position: { x: 5, y: 4 } });          // carried somewhere else on L2
  assert.deepEqual([moved.success, moved.data.state, moved.data.mapLevel], [true, 'Moving', 'L1']);
  assert.ok(moved.data.route.every((p) => p.lost), 'still L1\'s route');
  assert.match(task(e).note, /its map has still not switched: it is on L2 and still follows L1's map/);
  run(e, 20);                                                                    // L1's way: back to y = 0, then west into the wall
  assert.deepEqual([robot(e, id).state, robot(e, id).mapLevel, task(e).status], ['Stuck', 'L1', 'Waiting']);
  near(robot(e, id).position.x, 3.5, 0.06);
  assert.equal(ev.at(-1).type, 'wall');
  mapFault(e, id, false);                                                        // only this switches its map
  run(e, 20);
  assert.deepEqual([task(e).status, task(e).outcome], ['Completed', 'Reached Ward on L2.']);

});

test('bad map switch fault requests are refused', () => {
  const { e, id } = floors();
  assert.equal(e.setFault({ robotID: id, type: 'map' }).failureCode, 1001);
  assert.equal(e.setFault({ robotID: id, type: 'map', active: 1 }).failureCode, 1001);
});
