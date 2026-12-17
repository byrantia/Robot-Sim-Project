// The two real Open-RMF archives (test/fixtures/rmf), imported as they are, with the same checks for each. What a check
// expects comes from the archive's own building map and config (vertices, lanes, measurement, reference_coordinates),
// so the same code holds for any archive; a few known facts per archive pin the result down further.
// Then: negative cases built from test_rmf.zip (bad ZIP, no building map, no images, a one-way lane, bad coordinates).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { parseYaml } = require('../src/importers/yaml');
const { readZip, isZip } = require('../src/importers/zip');
const { convertRmf, RmfError } = require('../src/importers/rmf');
const { parseNavGraph } = require('../src/navgraph');
const { Engine } = require('../src/engine');
const F = require('./rmf-fixtures');

const DIR = path.join(__dirname, 'fixtures', 'rmf');
const ARCHIVES = [
  { file: 'CGH_rmf.zip', building: 'CGH', yaml: 'maps/CGH.building.yaml', levels: ['L3_CGH'], nodes: 184, links: 187, lifts: ['1', '3', '6', '15'] },
  { file: 'test_rmf.zip', building: 'test', yaml: 'maps/test.building.yaml', levels: ['0#0#L1'], nodes: 140, links: 139, lifts: ['1', '2'] },
];
const entries = (buf) => { const z = readZip(buf); return Object.fromEntries(z.files.map((f) => [f.name, z.read(f.name)])); };
const siteOf = (map) => map.sites[map.activeSiteId];
const fails = (fn, re) => assert.throws(fn, (e) => e instanceof RmfError && re.test(e.message), `expected an RmfError matching ${re}`);

// what the archive itself says, read independently of the importer's own steps
function source(buf) {
  const files = entries(buf);
  const yamlName = Object.keys(files).find((n) => /\.building\.ya?ml$/i.test(n));
  const b = parseYaml(files[yamlName].toString());
  const cfgName = Object.keys(files).find((n) => /(^|\/)config\.ya?ml$/i.test(n));
  const refs = cfgName ? parseYaml(files[cfgName].toString()).reference_coordinates : null;
  return { files, yamlName, b, refs };
}

for (const A of ARCHIVES) {
  const buf = fs.readFileSync(path.join(DIR, A.file));

  test(`${A.file}: recognised, building map found, vertices and lanes converted, floor plan placed and aligned, POIs listed`, () => {
    assert.ok(isZip(buf));                                             // ZIP recognised
    const { map, warnings, report } = convertRmf(buf, { filename: A.file });
    const src = source(buf);
    assert.equal(report.format, 'open-rmf-building');
    assert.equal(report.file, A.yaml);                                 // the .building.yaml was found inside the archive
    assert.equal(src.yamlName, A.yaml);
    assert.equal(report.building, A.building);
    const site = siteOf(map);
    assert.deepEqual(Object.keys(site.graphs), A.levels);              // level names as in the map, "#" included

    for (const name of A.levels) {
      const lv = src.b.levels[name], nodes = site.graphs[name], info = report.levels.find((l) => l.name === name);
      // vertices: every vertex on a lane is a waypoint; the measurement ends are calibration marks, not waypoints
      const onLane = new Set(lv.lanes.flatMap((l) => [l[0], l[1]]));
      const calib = new Set(lv.measurements.flatMap((m) => [m[0], m[1]]).filter((i) => !onLane.has(i)));
      assert.equal(Object.keys(nodes).length, onLane.size);
      assert.equal(Object.keys(nodes).length, A.nodes);
      assert.equal(onLane.size + calib.size, lv.vertices.length);
      assert.ok(warnings.some((w) => /calibration vertex/.test(w) && [...calib].every((i) => w.includes(lv.vertices[i][3]))));
      // lanes: each is one two-way link (none are one-way in these maps), and the links are exactly the lanes
      const links = Object.values(nodes).reduce((s, n) => s + n.branches.length, 0) / 2;
      assert.equal(links, lv.lanes.length);
      assert.equal(links, A.links);
      for (const [id, n] of Object.entries(nodes)) for (const x of n.branches) assert.ok(nodes[x].branches.includes(id), `${id} - ${x} is two-way`);

      // floor plan: the level's drawing from the archive, at the scale of its measurement
      const ov = map.overlays.find((o) => o.level === name);
      assert.ok(ov, 'floor plan embedded');
      const png = src.files[Object.keys(src.files).find((f) => path.posix.basename(f) === lv.drawing.filename)];
      assert.ok(Buffer.from(ov.pngBase64, 'base64').equals(png));
      const m = lv.measurements[0], va = lv.vertices[m[0]], vb = lv.vertices[m[1]];
      const scale = m[2].distance[1] / Math.hypot(va[0] - vb[0], va[1] - vb[1]);   // metres per pixel
      assert.ok(Math.abs(ov.meta.resolution - scale) < 1e-9);
      assert.deepEqual([ov.meta.imageWidth, ov.meta.imageHeight], [png.readUInt32BE(16), png.readUInt32BE(20)]);
      // alignment, checked through the image: a vertex's pixel, placed by the overlay's origin and resolution, is
      // where its waypoint is
      const toWorld = (px, py) => ({ x: ov.meta.origin[0] + px * ov.meta.resolution, y: ov.meta.origin[1] + (ov.meta.imageHeight - py) * ov.meta.resolution });
      let checked = 0;
      for (const v of lv.vertices) {
        const n = v[3] && nodes[v[3]];
        if (!n) continue;
        const w = toWorld(v[0], v[1]);
        assert.ok(Math.hypot(w.x - n.pose.x, w.y - n.pose.y) < 0.002, `${v[3]} sits on its pixel in the floor plan`);
        checked++;
      }
      assert.ok(checked > 10);
      // ... and the robot frame is the one config.yaml gives: each RMF reference point lands on its robot point
      const r = src.refs && (src.refs[name] || src.refs[lv.robot_map]);
      assert.ok(r, 'the archive has reference_coordinates for the level');
      for (let i = 0; i < r.rmf.length; i++) {
        const w = toWorld(r.rmf[i][0] / scale, -r.rmf[i][1] / scale);
        assert.ok(Math.hypot(w.x - r.robot[i][0], w.y - r.robot[i][1]) < 0.01, `reference point ${i}`);
      }
      assert.equal(info.frame, 'robot');
      assert.equal(info.floorPlan.onFreeFloor, 1);                     // every waypoint is on free floor in the plan

      // named places: every named vertex on a lane is a place (calibration marks are not)
      const named = lv.vertices.filter((v, i) => onLane.has(i) && typeof v[3] === 'string' && v[3].trim()).map((v) => v[3].trim());
      assert.equal(info.pois, named.length);
      const e = new Engine(); e.setNav(parseNavGraph(map));
      const locs = e.listLocations({ level: name }).data.locations.map((l) => l.name);
      for (const p of named) assert.ok(locs.includes(p), `${p} in location:list`);
      for (const i of calib) assert.ok(!locs.includes(lv.vertices[i][3]));
      // chargers: RMF's is_charger vertices are charging places
      const rmfChargers = lv.vertices.filter((v, i) => onLane.has(i) && v[4] && v[4].is_charger && v[4].is_charger[1] === true).length;
      assert.ok(rmfChargers > 0 && report.rmfChargers === rmfChargers);
      assert.ok(e.listLocations({ level: name }).data.locations.filter((l) => l.charger).length >= rmfChargers);
    }
    // lifts: ids kept, each stop is a waypoint of the map; one floor only, so no lift route is made up
    assert.deepEqual(site.liftConfig.lifts.map((l) => l.id), A.lifts);
    for (const lf of site.liftConfig.lifts) {
      assert.equal(lf.details.length, 1);
      for (const d of lf.details) assert.ok(site.graphs[d.mapName][d.liftPoint], `lift ${lf.id} stop ${d.liftPoint} is a waypoint`);
      assert.ok(warnings.some((w) => w.includes(`Lift ${lf.name} has a stop on only one level`)));
    }
  });

  test(`${A.file}: robot:goto, then task:assign + robot:navigate, drive along the map's links to the destination`, () => {
    const { map } = convertRmf(buf, { filename: A.file });
    const nav = parseNavGraph(map), e = new Engine(); e.setNav(nav);
    const level = A.levels[0], nodes = siteOf(map).graphs[level];
    const locs = e.listLocations({ level }).data.locations;
    // from the first place to the place farthest from it (in links): a long route through the map
    const start = locs[0], hops = new Map([[start.nodeID, 0]]), queue = [start.nodeID];
    while (queue.length) { const x = queue.shift(); for (const y of nodes[x].branches) if (!hops.has(y)) { hops.set(y, hops.get(x) + 1); queue.push(y); } }
    const far = locs.filter((l) => hops.has(l.nodeID)).sort((p, q) => hops.get(q.nodeID) - hops.get(p.nodeID))[0];
    assert.ok(hops.get(far.nodeID) >= 10, 'a route of 10 links or more');

    const drive = (robotID, taskID, dest) => {
      const route = e.robotPath({ robotID }).data.route;
      assert.equal(route.at(-1).nodeID, dest.nodeID, 'the route ends at the destination');
      for (let i = 1; i < route.length; i++) {
        const p = route[i - 1], q = route[i];
        if (p.nodeID && q.nodeID && p.nodeID !== q.nodeID) assert.ok(nodes[p.nodeID].branches.includes(q.nodeID), `${p.nodeID} → ${q.nodeID} is a link of the map`);
      }
      // the robot keeps to the route's segments while it drives, and stops on the destination
      const seg = (P, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((P.x - a.x) * dx + (P.y - a.y) * dy) / l)) : 0; return Math.hypot(P.x - a.x - t * dx, P.y - a.y - t * dy); };
      let worst = 0, status;
      for (let s = 0; s < 3600 * 10; s++) {
        e.tick(0.1);
        const P = e.getRobot({ robotID }).data.position;
        worst = Math.max(worst, Math.min(...route.slice(1).map((q, i) => seg(P, route[i], q))));
        status = e.getTask({ taskID }).data.status;
        if (status === 'Completed' || status === 'Failed') break;
      }
      assert.equal(status, 'Completed');
      assert.ok(worst < 0.1, `the robot stayed on its route (off by at most ${worst.toFixed(3)} m)`);
      const at = e.getRobot({ robotID }).data.position;
      assert.ok(Math.hypot(at.x - dest.x, at.y - dest.y) < 0.05, 'the robot stopped on the destination');
      return route;
    };

    const id = e.createRobot({ speed: 2, startPosition: { level, x: start.x, y: start.y, orientation: 0 } }).data.robotID;
    const go = e.gotoLocation({ robotID: id, location: far.name });
    assert.equal(go.success, true, go.failureMessage);
    assert.equal(go.data.status, 'Running');
    assert.ok(drive(id, go.data.taskID, far).length > hops.get(far.nodeID));

    // back again with the two-step job API
    const job = e.assignTask({ robotID: id, destination: start.name, level });
    assert.equal(job.success, true, job.failureMessage);
    const nv = e.navigateRobot({ robotID: id, taskID: job.data.taskID });
    assert.equal(nv.success, true, nv.failureMessage);
    drive(id, job.data.taskID, start);
    assert.equal(e.gotoLocation({ robotID: id, location: 'No such place' }).failureCode, 2002);
  });
}

// ---- what cannot be imported is refused with a reason; what is missing is said
const TEST = fs.readFileSync(path.join(DIR, 'test_rmf.zip'));
const parts = () => entries(TEST);
const withYaml = (edit) => { const p = parts(); p['maps/test.building.yaml'] = edit(p['maps/test.building.yaml'].toString()); return F.zip(p); };
const once = (s, a, b) => { assert.equal(s.split(a).length, 2, `"${a}" occurs once`); return s.replace(a, b); };

test('invalid ZIP files are refused', () => {
  fails(() => convertRmf(TEST.subarray(0, TEST.length - 100), { filename: 'cut.zip' }), /damaged|central directory/);
  fails(() => convertRmf(F.zip({ 'maps/test.building.yaml': 'x' }, { badCrc: 'maps/test.building.yaml' })), /checksum/);
  fails(() => convertRmf(F.zip({ '../maps/test.building.yaml': parts()['maps/test.building.yaml'] })), /unsafe file name/);
  fails(() => convertRmf(Buffer.from('PK\x03\x04 not really a zip'), { filename: 'fake.zip' }), /./);
});

test('an archive without a building map says which files it looked at', () => {
  const p = parts(); delete p['maps/test.building.yaml'];
  fails(() => convertRmf(F.zip(p), { filename: 'noyaml.zip' }), /noyaml\.zip has no Open-RMF building map .*config\.yaml.*rmf_export\.json/);
  fails(() => convertRmf(F.zip({ 'maps/0_0_L1.png': p['maps/0_0_L1.png'] })), /it has no YAML or JSON files/);
  // a building map that cannot be read is reported with its line, not passed over
  fails(() => convertRmf(withYaml((y) => y.replace('levels:\n', 'levels:\n   bad indent\n'))), /maps\/test\.building\.yaml cannot be read as YAML or JSON: YAML line \d+: unexpected indentation/);
});

test('missing floor-plan images: the map imports without a background, and says so', () => {
  const p = parts(); delete p['maps/0_0_L1.png'];
  const { map, warnings, report } = convertRmf(F.zip(p));
  assert.equal(map.overlays.length, 0);
  assert.equal(report.levels[0].floorPlan, null);
  assert.ok(warnings.some((w) => /0#0#L1: its floor plan "0_0_L1\.png" is not in the archive/.test(w)));
  assert.equal(report.levels[0].nodes, 140);   // the navigation data is all there
});

test('a one-way lane is refused, not turned into a two-way one', () => {
  fails(() => convertRmf(withYaml((y) => once(y, '[ 0, 119, { bidirectional: [ 4, true ]', '[ 0, 119, { bidirectional: [ 4, false ]'))),
    /1 one-way lane\(s\) in nav graph 0, for example "O2" on 0#0#L1 → vertex 119 on 0#0#L1/);
});

test('malformed coordinates: a lane to a bad or missing vertex is refused; bad reference coordinates are not used', () => {
  fails(() => convertRmf(withYaml((y) => once(y, '[ 460.265, 580.216, 0, O2', '[ abc, 580.216, 0, O2'))), /malformed lane\(s\).*vertex 0 has no valid position/);
  fails(() => convertRmf(withYaml((y) => once(y, '- [ 0, 119, {', '- [ 0, 999, {'))), /malformed lane\(s\).*vertex 999 does not exist/);
  // a measurement on vertices without positions leaves the reference level without a scale
  fails(() => convertRmf(withYaml((y) => once(y, '[ 0, 0, 0, scale_a', '[ x, 0, 0, scale_a'))), /reference level 0#0#L1 has no measurement/);
  // reference_coordinates that are not pairs of numbers: RMF coordinates are kept (lanes and plan still agree), said so
  const p = parts();
  for (const f of ['config.yaml', 'rmf_export.json']) delete p[f];
  p['config.yaml'] = 'reference_coordinates:\n  "0#0#L1":\n    rmf: [[39.8833, -28.3508], [49.8833, -28.3508]]\n    robot: [[0, zero], [10, 0]]\n';
  const r = convertRmf(F.zip(p));
  assert.equal(r.report.levels[0].frame, 'rmf');
  assert.ok(r.warnings.some((w) => /config\.yaml: the reference_coordinates of level 0#0#L1 have a point that is not a pair of numbers/.test(w)));
  assert.equal(r.report.levels[0].floorPlan.onFreeFloor, 1);
  // reference_coordinates for a level the map does not have are named
  p['config.yaml'] = 'reference_coordinates:\n  L9:\n    rmf: [[0, 0], [1, 0]]\n    robot: [[0, 0], [1, 0]]\n';
  assert.ok(convertRmf(F.zip(p)).warnings.some((w) => /"L9", which is not a level/.test(w)));
});
