// Open-RMF map import (src/importers): the YAML and ZIP readers, the conversion into the simulator's nav graph, and
// that robots run on the result with the usual engine (robot:goto, lifts, location:list, robot:path, robot:move).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { parseYaml } = require('../src/importers/yaml');
const { readZip } = require('../src/importers/zip');
const { convertRmf, RmfError } = require('../src/importers/rmf');
const { parseNavGraph } = require('../src/navgraph');
const { Engine } = require('../src/engine');
const F = require('./rmf-fixtures');
const { teleopOn } = require('./helpers');

const CGH = path.join(__dirname, 'fixtures', 'rmf', 'CGH_rmf.zip');
const siteOf = (map) => map.sites[map.activeSiteId];
const nodesOf = (map) => Object.assign({}, ...Object.values(siteOf(map).graphs));   // node id -> node, every level
const run = (e, seconds) => { for (let i = 0; i < Math.round(seconds * 10); i++) e.tick(0.1); };
const fails = (fn, re) => assert.throws(fn, (e) => e instanceof RmfError && re.test(e.message));

test('YAML: block and flow styles as Open-RMF tools write them; unsupported YAML is refused with the line', () => {
  assert.deepEqual(parseYaml('a:\n- - 1\n  - two words\n  - {}\n- x: 1\n  y: "q"\nb: [1, [2, 3],\n  {c: d}]\nc: ~\nd: \'it\'\'s\'  # note\ne: 1e3\n'),
    { a: [[1, 'two words', {}], { x: 1, y: 'q' }], b: [1, [2, 3], { c: 'd' }], c: null, d: "it's", e: 1000 });
  assert.deepEqual(parseYaml('k:\n  - [ 1.5, -2, 0, "Lift 1/3", { is_charger: [ 4, true ] } ]\n'), { k: [[1.5, -2, 0, 'Lift 1/3', { is_charger: [4, true] }]] });
  // "#" is a comment only after a space: level names such as 0#0#L1 are keys and values
  assert.deepEqual(parseYaml('reference_level_name: 0#0#L1  # the first floor\nlevels:\n  0#0#L1:\n    x: 1\n  B1#2: {}\nlifts:\n  "1":\n    level_doors:\n      0#0#L1: [ 1_door ]\n'),
    { reference_level_name: '0#0#L1', levels: { '0#0#L1': { x: 1 }, 'B1#2': {} }, lifts: { 1: { level_doors: { '0#0#L1': ['1_door'] } } } });
  for (const [bad, re] of [['a: &x 1', /anchors/], ['a: |\n  t', /block scalars/], ['a: [1, 2', /not closed/], ['a: 1\na: 2', /twice/], ['a:\n\tb: 1', /tabs/], ['---\na: 1\n---\nb: 2', /one document/]])
    assert.throws(() => parseYaml(bad), re);
});

test('ZIP: reads stored files; refuses unsafe names, damaged data and non-ZIP uploads', () => {
  const z = readZip(F.zip({ 'a/b.txt': 'hello', 'c.bin': Buffer.from([1, 2, 3]) }));
  assert.deepEqual(z.files.map((f) => f.name), ['a/b.txt', 'c.bin']);
  assert.equal(z.read('a/b.txt').toString(), 'hello');
  assert.throws(() => readZip(F.zip({ '../evil.yaml': 'x' })), /unsafe file name/);
  assert.throws(() => readZip(F.zip({ 'C:/evil.yaml': 'x' })), /unsafe file name/);
  assert.throws(() => readZip(F.zip({ '/etc/evil': 'x' })), /unsafe file name/);
  assert.throws(() => readZip(F.zip({ 'a.txt': 'data' }, { badCrc: 'a.txt' })).read('a.txt'), /checksum/);
  assert.throws(() => readZip(Buffer.from('not a zip')), /not a ZIP/);
});

test('CGH: the archive is read as an Open-RMF building; Level 3 with its lanes, places, chargers, lifts and floor plan', () => {
  const { map, warnings, report } = convertRmf(fs.readFileSync(CGH), { filename: 'CGH_rmf.zip' });
  assert.equal(report.format, 'open-rmf-building');
  assert.equal(report.building, 'CGH');
  assert.deepEqual(Object.keys(siteOf(map).graphs), ['L3_CGH']);
  const g = nodesOf(map), L = report.levels[0];
  assert.deepEqual([L.nodes, L.links, L.pois, L.chargers], [184, 187, 21, 2]);   // 186 vertices: the 2 measurement ends are on no lane
  // named waypoints stay places; positions in the robot frame (config.yaml: RMF (56.4024, -105.9316) is the robot's 0, 0)
  assert.deepEqual(g.IB_L3_BL01.pose, { x: 40.482, y: -181.03 });
  assert.equal(g.IB_L3_BL01.locationName, 'IB_L3_BL01');
  assert.deepEqual(Object.keys(g).filter((id) => /charg/i.test(id)).sort(), ['L3_CGH_charger_22', 'MC_3E (charger)']);
  assert.equal(g['MC_3E (charger)'].locationName, 'MC_3E');
  // every link is two-way
  for (const [id, n] of Object.entries(g)) for (const b of n.branches) assert.ok(g[b].branches.includes(id), `${id} - ${b}`);
  // the floor plan: the PNG from the archive, 0.05 m/px (the measurement), its bottom-left corner in the robot frame
  assert.equal(map.overlays.length, 1);
  assert.deepEqual(map.overlays[0].meta, { resolution: 0.05, origin: [-56.402, -187.018, 0], imageWidth: 3492, imageHeight: 5859 });
  assert.equal(Buffer.from(map.overlays[0].pngBase64, 'base64').length, 177673);
  assert.equal(L.floorPlan.onFreeFloor, 1);   // every waypoint lies on free floor in the plan: they line up
  assert.match(report.coordinates, /robot map frame/);
  // four lifts, each with its stop inside the cabin; on one floor only, so said so
  assert.deepEqual(report.lifts.map((l) => [l.id, l.levels]), [['1', ['L3_CGH']], ['3', ['L3_CGH']], ['6', ['L3_CGH']], ['15', ['L3_CGH']]]);
  assert.ok(warnings.some((w) => /Lift 1 has a stop on only one level/.test(w)));
  assert.ok(warnings.some((w) => /scale_a/.test(w)));
});

test('CGH on the engine: location:list, robot:goto, invalid destinations, robot:path and robot:move', () => {
  const { map } = convertRmf(fs.readFileSync(CGH));
  const e = new Engine(); e.setNav(parseNavGraph(map));
  const locs = e.listLocations({}).data.locations;
  assert.ok(['MC_3A', 'MC_3B', 'Same_Day_Admission', 'IB_L3_BL01'].every((n) => locs.some((l) => l.name === n)));
  assert.deepEqual(locs.filter((l) => l.charger).map((l) => l.name).sort(), ['L3_CGH_charger_22', 'MC_3E']);
  const b = locs.find((l) => l.name === 'MC_3B');
  const id = e.createRobot({ speed: 1.5, startPosition: { level: 'L3_CGH', x: b.x, y: b.y, orientation: 0 } }).data.robotID;
  assert.equal(e.gotoLocation({ robotID: id, location: 'Nowhere' }).failureCode, 2002);
  assert.equal(e.gotoLocation({ robotID: id, location: 'MC_3A', level: 'L9' }).failureCode, 2002);
  const g = e.gotoLocation({ robotID: id, location: 'MC_3A' });
  assert.equal(g.success, true, g.failureMessage);
  assert.ok(e.robotPath({ robotID: id }).data.route.length > 1);
  run(e, 900);
  assert.equal(e.getTask({ taskID: g.data.taskID }).data.status, 'Completed');
  const a = locs.find((l) => l.name === 'MC_3A'), at = e.getRobot({ robotID: id }).data.position;
  assert.ok(Math.hypot(at.x - a.x, at.y - a.y) < 0.05);
  teleopOn(e);
  assert.equal(e.moveRobot({ robotID: id, command: 'rotate', angle: 90 }).success, true);
});

test('two floors: fiducials align the second floor, the lift joins them, and a robot rides it to the other floor', () => {
  const { map, warnings, report } = convertRmf(F.twoFloorsZip(), { filename: 'two.zip' });
  assert.deepEqual(Object.keys(siteOf(map).graphs), ['L1', 'L2']);   // by elevation
  const g = nodesOf(map);
  // L1 at 0.1 m/px with y up; L2 (0.05 m/px, shifted) lines up with it through its fiducials: both lift stops at (65, -30)
  assert.deepEqual(g.Pantry.pose, { x: 10, y: -30 });
  assert.deepEqual([g.L1_3.pose, g.L2_0.pose], [{ x: 65, y: -30 }, { x: 65, y: -30 }]);
  assert.deepEqual(g['Ward 2'].pose, { x: 45, y: -15 });
  assert.deepEqual(map.overlays.map((o) => [o.level, o.meta.resolution, o.meta.origin]), [['L1', 0.1, [0, -60, 0]], ['L2', 0.05, [-2, -62, 0]]]);
  assert.deepEqual(siteOf(map).liftConfig.lifts[0].details.map((d) => [d.mapName, d.liftPoint]), [['L1', 'L1_3'], ['L2', 'L2_0']]);
  // two opposite one-way lanes are one two-way link; graph 1 (another fleet) is left out, and said so
  assert.ok(g.Office.branches.includes('L1_1') && g.L1_1.branches.includes('Office'));
  assert.ok(!g.Pantry.branches.includes('Office'));
  assert.deepEqual(report.graphs, [{ graph: 0, lanes: 8 }, { graph: 1, lanes: 1 }]);
  assert.ok(warnings.some((w) => /2 nav graphs/.test(w)));
  assert.ok(warnings.some((w) => /parking spots/.test(w)));
  assert.ok(warnings.some((w) => /1 doors/.test(w)));
  // the engine routes through the lift
  const e = new Engine(); e.setNav(parseNavGraph(map));
  const id = e.createRobot({ speed: 2, startPosition: { level: 'L1', x: 10, y: -30, orientation: 0 } }).data.robotID;
  const go = e.gotoLocation({ robotID: id, location: 'Ward 2' });
  assert.equal(go.success, true, go.failureMessage);
  assert.ok(e.robotPath({ robotID: id }).data.route.some((p) => p.level === 'L2'));
  run(e, 600);
  assert.equal(e.getTask({ taskID: go.data.taskID }).data.status, 'Completed');
  assert.equal(e.getRobot({ robotID: id }).data.level, 'L2');
  // the other graph can be chosen instead
  const other = convertRmf(F.twoFloorsZip(), { graph: 1 });
  assert.deepEqual(Object.keys(siteOf(other.map).graphs), ['L1']);
  assert.ok(nodesOf(other.map).Pantry.branches.includes('Office'));
  fails(() => convertRmf(F.twoFloorsZip(), { graph: 7 }), /no nav graph 7/);
});

test('robot frame from reference_coordinates; a turned frame keeps RMF coordinates (a floor plan cannot be turned)', () => {
  const { map, warnings, report } = convertRmf(F.twoFloorsZip({ references: true }));
  assert.deepEqual(report.levels.map((l) => [l.name, l.frame]), [['L1', 'robot'], ['L2', 'rmf']]);
  assert.deepEqual(nodesOf(map).Pantry.pose, { x: 110, y: 170 });
  assert.deepEqual(map.overlays[0].meta.origin, [100, 140, 0]);   // the plan moves with the lanes
  assert.ok(warnings.some((w) => /L2: its robot map is rotated 90\.00°/.test(w)));
});

test('one-way lanes are refused, not turned into two-way ones', () => {
  fails(() => convertRmf(F.twoFloorsZip({ oneWay: true })), /1 one-way lane\(s\).*vertex 1 on L1 → "Office" on L1.*not imported/s);
});

test('floor plans: a building map alone, or a ZIP without its images, imports with a warning and no background', () => {
  const alone = convertRmf(Buffer.from(F.twoFloors().yaml), { filename: 'two.building.yaml' });
  assert.equal(alone.map.overlays.length, 0);
  assert.ok(alone.warnings.some((w) => /"images\/L1\.png" is a separate file/.test(w)));
  const noImg = convertRmf(F.twoFloorsZip({ noImages: true }));
  assert.ok(noImg.warnings.some((w) => /not in the archive/.test(w)));
  const jpeg = convertRmf(F.zip({ 'b.building.yaml': F.twoFloors().yaml, 'images/L1.png': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), 'images/L2.png': F.png(1700, 1300) }));
  assert.ok(jpeg.warnings.some((w) => /L1: its floor plan "images\/L1\.png" is not a PNG/.test(w)));
  assert.equal(jpeg.map.overlays.length, 1);
});

test('cartesian_meters (rmf_site style YAML) and a generated nav graph also convert', () => {
  const c = convertRmf(Buffer.from(F.cartesian), { filename: 'plain.building.yaml' });
  assert.deepEqual(Object.entries(siteOf(c.map).graphs.G).map(([id, n]) => [id, n.pose]), [['start', { x: 0, y: 0 }], ['G_1', { x: 6, y: 0 }], ['goal (charger)', { x: 6, y: 8 }]]);
  const n = convertRmf(Buffer.from(F.navgraph));
  assert.equal(n.report.format, 'open-rmf-navgraph');
  assert.deepEqual(nodesOf(n.map)['b (charger)'].branches.sort(), ['a', 'c']);   // b is a charger
  assert.ok(n.warnings.some((w) => /speed limits/.test(w)));
  // the same building as JSON
  const j = convertRmf(Buffer.from(JSON.stringify(parseYaml(F.twoFloors().yaml))), { filename: 'two.json' });
  assert.equal(Object.keys(siteOf(j.map).graphs).length, 2);
});

test('what cannot be converted safely is refused with a reason', () => {
  const y = F.twoFloors().yaml;
  fails(() => convertRmf(Buffer.from(y.replace('      - [5, 6, { distance: [3, 10] }]\n', ''))), /reference level L1 has no measurement/);
  fails(() => convertRmf(Buffer.from(y.replace('reference_image', 'web_mercator'))), /geographic coordinates/);
  fails(() => convertRmf(Buffer.from(JSON.stringify({ graphs: { L1: { A: { pose: { x: 0, y: 0 } } } } }))), /Robohub nav graph/);
  fails(() => convertRmf(fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'rmf', 'CGH_rmf.zip')).subarray(0, 4000)), /damaged|central directory/);
  fails(() => convertRmf(F.zip({ 'readme.txt': 'nothing here' })), /no Open-RMF building map/);
  fails(() => convertRmf(F.zip({ 'a.building.yaml': y, 'b.building.yaml': y })), /more than one Open-RMF map/);
  fails(() => convertRmf(F.zip({ '../a.building.yaml': y })), /unsafe file name/);
  fails(() => convertRmf(Buffer.from('{"reference_coordinates": {}}')), /only holds reference coordinates/);
  fails(() => convertRmf(Buffer.from('just: text\n')), /not an Open-RMF map/);
  fails(() => convertRmf(Buffer.alloc(0)), /empty/);
});
