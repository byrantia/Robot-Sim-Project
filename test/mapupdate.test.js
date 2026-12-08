const test = require('node:test'), assert = require('node:assert/strict');
const { Engine } = require('../src/engine');
const { parseNavGraph } = require('../src/navgraph');
const { go } = require('./helpers');   // task:assign + robot:navigate

// L1: A(0,0) - B(10,0) - C(20,0) "End"; also A - D(10,6) - C, a way round. L2: E(0,0) on its own.
// The edited map (as saved in the dashboard) can move nodes, add or remove links and nodes, and reorder levels.
const MAP = () => ({ graphs: {
  L1: { A: { pose: { x: 0, y: 0 }, branches: ['B', 'D'] }, B: { pose: { x: 10, y: 0 }, branches: ['A', 'C'] },
    C: { pose: { x: 20, y: 0 }, locationName: 'End', branches: ['B', 'D'] }, D: { pose: { x: 10, y: 6 }, branches: ['A', 'C'] } },
  L2: { E: { pose: { x: 0, y: 0 }, locationName: 'Ward', branches: [] } } } });
const setup = () => {
  const e = new Engine(); e.setNav(parseNavGraph(MAP()));
  const id = e.createRobot({ speed: 1, startPosition: { level: 'L1', x: 0, y: 0, orientation: 0 } }).data.robotID;
  return { e, id };
};
const run = (e, seconds) => { for (let i = 0; i < Math.round(seconds * 10); i++) e.tick(0.1); };
const robot = (e, id) => e.getRobot({ robotID: id }).data;
const task = (e, taskID = 'task_1') => e.getTask({ taskID }).data;

test('after Save, a robot on a job plans again on the new map from where it is, and carries on', () => {
  const { e, id } = setup();
  go(e, { robotID: id, destination: 'End' });
  run(e, 4);                                                    // on A-B, 4 m along
  assert.deepEqual(robot(e, id).route.map((p) => p.nodeID), ['A', 'B', 'C']);
  const map = MAP();                                            // the edit: B-C removed, so it must go round by D
  map.graphs.L1.B.branches = ['A']; map.graphs.L1.C.branches = ['D'];
  const reply = e.updateNav(parseNavGraph(map));
  assert.equal(reply.success, true);
  const r = robot(e, id), t = task(e);
  assert.equal(r.robotID, id, 'the same robot (not reset)');
  assert.ok(Math.abs(r.position.x - 4) < 1e-6, 'it stays where it is');
  assert.deepEqual(r.route.map((p) => p.nodeID), ['A', 'D', 'C']);   // from the node it can reach, by the new way
  assert.deepEqual([r.state, t.status], ['Moving', 'Running']);
  assert.match(t.note, /The map was updated: route planned again on the new map/);
  run(e, 40);
  assert.equal(task(e).status, 'Completed');
});

test('robots without jobs, obstacles and settings stay; nothing is reset', () => {
  const { e, id } = setup();
  e.configureRobot({ robotID: id, fields: { name: 'Kept', speed: 0.7 } });
  e.addObstacle({ level: 'L1', x: 5, y: 3, radius: 0.4 });
  e.localize({ robotID: id, position: { x: 2, y: 0 } });
  e.updateNav(parseNavGraph(MAP()));
  assert.deepEqual([robot(e, id).name, robot(e, id).speed, robot(e, id).position.x, robot(e, id).state], ['Kept', 0.7, 2, 'Idle']);
  assert.deepEqual(e.listObstacles().data.map((o) => o.obstacleID), ['obstacle_1']);
});

test('if its destination was deleted, or there is no route any more, the job fails and the robot stays where it is', () => {
  const { e, id } = setup();
  go(e, { robotID: id, destination: 'End' });
  run(e, 3);
  const map = MAP(); delete map.graphs.L1.C; map.graphs.L1.B.branches = ['A']; map.graphs.L1.D.branches = ['A'];
  e.updateNav(parseNavGraph(map));
  assert.deepEqual([task(e).status, task(e).error.failureCode], ['Failed', 2003]);
  assert.match(task(e).outcome, /destination is no longer on the map/);
  assert.deepEqual([robot(e, id).state, robot(e, id).activeTask, Math.round(robot(e, id).position.x)], ['Idle', null, 3]);

  const b = setup();
  go(b.e, { robotID: b.id, destination: 'End' });
  run(b.e, 3);
  const cut = MAP(); cut.graphs.L1.A.branches = []; cut.graphs.L1.B.branches = ['C']; cut.graphs.L1.D.branches = ['C'];   // A cut off
  b.e.updateNav(parseNavGraph(cut));
  assert.equal(task(b.e).status, 'Failed');
  assert.match(task(b.e).outcome, /no route to its destination any more/);
});

test('a queued job whose destination was deleted fails; reordered levels update z', () => {
  const { e, id } = setup();
  const job = e.assignTask({ destination: 'Ward' }).data;
  assert.equal(job.z, 1);
  const map = MAP();
  e.updateNav(parseNavGraph({ graphs: { L2: map.graphs.L2, L1: map.graphs.L1 } }));   // L2 first now
  assert.deepEqual([robot(e, id).position.z, task(e, job.taskID).z, task(e, job.taskID).status], [1, 0, 'Queued']);
  e.updateNav(parseNavGraph({ graphs: { L1: map.graphs.L1, L2: { F: { pose: { x: 0, y: 0 }, branches: [] } } } }));   // Ward gone
  assert.equal(task(e, job.taskID).status, 'Failed');
});

test('a new map without a level a robot is on is refused, and the old map is kept', () => {
  const { e } = setup();
  const before = e.nav;
  const reply = e.updateNav(parseNavGraph({ graphs: { L2: MAP().graphs.L2 } }));
  assert.equal(reply.failureCode, 1001);
  assert.match(reply.failureMessage, /robot_1 is on a level that is not on the new map: L1/);
  assert.equal(e.nav, before);
});
