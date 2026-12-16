const test = require('node:test'), assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { parseNavGraph } = require('../src/navgraph');
const { go, teleopOn } = require('./helpers');   // task:assign + robot:navigate

// L1: A(0,0) - B(5,0) "Charging Point1" - C(10,0) "Lab"; L2 has its own charging place, found by its node id.
const nav = () => parseNavGraph({ graphs: {
  L1: { A: { pose: { x: 0, y: 0 }, branches: ['B'] }, B: { pose: { x: 5, y: 0 }, locationName: 'Charging Point1', branches: ['A', 'C'] },
    C: { pose: { x: 10, y: 0 }, locationName: 'Lab', branches: ['B'] } },
  L2: { CHARGER_2: { pose: { x: 1, y: 1 }, branches: [] } } } });
const setup = (x = 0) => {
  const e = teleopOn(new Engine()); e.setNav(nav());
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x, y: 0, orientation: 0 } }).data.robotID;
  return { e, id };
};
const run = (e, seconds) => { for (let i = 0; i < Math.round(seconds * 10); i++) e.tick(0.1); };
const state = (e, id) => e.getRobot({ robotID: id }).data.state;

test('charging places are the nodes with "charg" in their name or id', () => {
  assert.deepEqual(nav().chargers.map((c) => [c.level, c.node, c.name]), [['L1', 'B', 'Charging Point1'], ['L2', 'CHARGER_2', 'CHARGER_2']]);
  assert.deepEqual(nav().summary().levels.map((l) => l.chargers), [1, 1]);
});

test('a robot placed at a charging place is Charging; elsewhere it is Idle', () => {
  assert.equal(state(setup(5).e, 'robot_1'), 'Charging');
  assert.equal(state(setup(5.4).e, 'robot_1'), 'Charging');       // within 0.5 m
  assert.equal(state(setup(0).e, 'robot_1'), 'Idle');
  const e = teleopOn(new Engine()); e.setNav(nav());
  assert.equal(e.createRobot({ startPosition: { level: 'L2', x: 1, y: 1 } }).data.state, 'Charging');
  assert.equal(e.createRobot({ startPosition: { level: 'L2', x: 5, y: 5 } }).data.state, 'Idle');
});

test('a job that ends at a charging place: Completed, then Charging', () => {
  const { e, id } = setup(0);
  go(e, { robotID: id, destination: 'Charging Point1' });
  run(e, 5.1);
  assert.equal(state(e, id), 'Completed');
  run(e, 2.1);
  assert.equal(state(e, id), 'Charging');
});

test('a Charging robot takes a job and drives off; it is Idle where the job ends', () => {
  const { e, id } = setup(5);
  assert.equal(go(e, { robotID: id, destination: 'Lab' }).data.status, 'Running');
  assert.equal(state(e, id), 'Moving');
  run(e, 8);
  assert.equal(state(e, id), 'Idle');
});

test('dragged onto a charging place it is Charging, and Idle again off it', () => {
  const { e, id } = setup(0);
  assert.equal(e.localize({ robotID: id, position: { x: 5, y: 0.3 } }).data.state, 'Charging');
  assert.equal(e.localize({ robotID: id, position: { x: 7, y: 0 } }).data.state, 'Idle');
});

test('robot:move off and back onto a charging place', () => {
  const { e, id } = setup(5);
  e.moveRobot({ robotID: id, command: 'forward', distance: 2 });
  assert.equal(state(e, id), 'Moving');
  run(e, 2.1);
  assert.equal(state(e, id), 'Idle');
  e.moveRobot({ robotID: id, command: 'backward', distance: 2 });
  run(e, 2.1);
  assert.equal(state(e, id), 'Charging');
});

test('cancelled or emergency-stopped at a charging place, it goes back to Charging', () => {
  const { e, id } = setup(5);
  go(e, { robotID: id, destination: 'Lab' });
  e.cancelTask({ taskID: 'task_1' });                             // still at the charger
  assert.equal(state(e, id), 'Charging');
  go(e, { robotID: id, destination: 'Lab' });
  e.emergencyStop({ robotID: id });
  assert.equal(state(e, id), 'Error');
  assert.equal(e.startRobot({ robotID: id }).data.state, 'Charging');
});

test('sim:reset puts a robot that started at a charging place back to Charging', () => {
  const { e, id } = setup(5);
  go(e, { robotID: id, destination: 'Lab' });
  run(e, 3);
  e.reset();
  assert.equal(state(e, id), 'Charging');
});

test('a map without charging places: robots are never Charging', () => {
  const e = teleopOn(new Engine());
  e.setNav(parseNavGraph({ graphs: { L1: { A: { pose: { x: 0, y: 0 }, branches: [] } } } }));
  assert.deepEqual([e.nav.chargers, e.createRobot({ startPosition: { level: 'L1', x: 0, y: 0 } }).data.state], [[], 'Idle']);
});
