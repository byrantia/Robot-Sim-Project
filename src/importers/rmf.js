// Open-RMF map import: reads an Open-RMF building map (a .building.yaml, the same structure as JSON, or a ZIP holding
// it with its floor-plan images and, optionally, a fleet config with reference_coordinates), or a generated RMF nav
// graph, and converts it into the simulator's own nav graph JSON (the Robohub "sites" format that parseNavGraph reads),
// with the floor plans embedded as overlays. The simulator then runs on it as on any other map: nothing here plans
// routes or moves robots. It only reads the files: nothing in an upload is run or written to disk.
//
// convertRmf(buffer, { filename, graph }) -> { map, warnings, report }; it throws RmfError (with .warnings) when the
// upload cannot be converted safely (no navigation data, missing scale, one-way lanes, ...).
const path = require('node:path');
const { parseYaml } = require('./yaml');
const { readZip, isZip } = require('./zip');
const { parseNavGraph } = require('../navgraph');
const { occupancyOf } = require('../occupancy');

class RmfError extends Error { constructor(message, warnings = []) { super(message); this.warnings = warnings; } }

const TEXT_LIMIT = 20 * 1024 * 1024;   // a YAML / JSON file read from an upload
const IMAGE_PIXELS = 200e6;            // a floor plan larger than this is not embedded
const ROT_TOLERANCE = 0.05 * Math.PI / 180;   // a floor plan may be drawn only if it needs no rotation

// ---- similarity transforms: x' = a x - b y + tx, y' = b x + a y + ty (rotation, uniform scale, translation)
const ID = { a: 1, b: 0, tx: 0, ty: 0 };
const apply = (T, p) => ({ x: T.a * p.x - T.b * p.y + T.tx, y: T.b * p.x + T.a * p.y + T.ty });
const compose = (T2, T1) => { const t = apply(T2, { x: T1.tx, y: T1.ty }); return { a: T2.a * T1.a - T2.b * T1.b, b: T2.a * T1.b + T2.b * T1.a, tx: t.x, ty: t.y }; };
const scaleOf = (T) => Math.hypot(T.a, T.b), angleOf = (T) => Math.atan2(T.b, T.a);
// least-squares fit of a similarity from points P to points Q (2 or more pairs) -> { T, rms } or null
function fit(P, Q) {
  if (P.length < 2 || P.length !== Q.length) return null;
  const c = (A) => ({ x: A.reduce((s, p) => s + p.x, 0) / A.length, y: A.reduce((s, p) => s + p.y, 0) / A.length });
  const cp = c(P), cq = c(Q);
  let S = 0, A = 0, B = 0;
  for (let i = 0; i < P.length; i++) {
    const px = P[i].x - cp.x, py = P[i].y - cp.y, qx = Q[i].x - cq.x, qy = Q[i].y - cq.y;
    S += px * px + py * py; A += px * qx + py * qy; B += px * qy - py * qx;
  }
  if (!(S > 1e-12)) return null;
  const a = A / S, b = B / S, T = { a, b, tx: cq.x - (a * cp.x - b * cp.y), ty: cq.y - (b * cp.x + a * cp.y) };
  const rms = Math.sqrt(P.reduce((s, p, i) => { const r = apply(T, p); return s + (r.x - Q[i].x) ** 2 + (r.y - Q[i].y) ** 2; }, 0) / P.length);
  return { T, rms };
}

// a traffic-editor parameter is [type, value]; rmf_site and nav graphs write the plain value
const param = (v) => (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && v[0] >= 1 && v[0] <= 4 ? v[1] : v);
const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const r3 = (v) => Math.round(v * 1000) / 1000;

// ---- reading the upload
function readText(buf, name) {
  if (buf.length > TEXT_LIMIT) throw new RmfError(`${name} is too large (${buf.length} bytes, at most ${TEXT_LIMIT}).`);
  const s = buf.toString('utf8');
  const t = s.replace(/^﻿/, '').trimStart();
  if (t[0] === '{' || t[0] === '[') {
    try { return JSON.parse(t); } catch (e) { if (/\.json$/i.test(name)) throw new RmfError(`${name} is not valid JSON: ${e.message}`); }
  }
  try { return parseYaml(s); } catch (e) { throw new RmfError(`${name} cannot be read as YAML or JSON: ${e.message}`); }
}
// what a parsed document is, from its structure (not its file name)
function kindOf(doc) {
  if (!isObj(doc)) return null;
  if (doc.navGraph || doc.sites || (isObj(doc.graphs) && Object.values(doc.graphs).some((g) => isObj(g) && Object.values(g).some((n) => n && n.pose)))) return 'robohub';
  if (isObj(doc.levels)) {
    const lv = Object.values(doc.levels).filter(isObj);
    const verts = lv.flatMap((l) => (Array.isArray(l.vertices) ? l.vertices : []));
    if (verts.length) {
      const building = 'coordinate_system' in doc || 'reference_level_name' in doc || isObj(doc.lifts) || lv.some((l) => 'elevation' in l || 'drawing' in l || 'measurements' in l)
        || verts.some((v) => Array.isArray(v) && v.length >= 4);
      if (building) return 'building';
      if ('building_name' in doc || verts.every((v) => Array.isArray(v) && v.length <= 3)) return 'navgraph';
    }
  }
  if (isObj(doc.reference_coordinates) || isObj(doc.referenceCoordinates)) return 'reference';
  return null;
}
// reference_coordinates (fleet config.yaml) or referenceCoordinates (an RMF export JSON): level -> { rmf, robot }
// A malformed entry is left out and said so (the level then keeps RMF coordinates): it is never guessed at.
function referencesOf(doc, warn = () => {}) {
  const r = doc.reference_coordinates || doc.referenceCoordinates, out = {};
  for (const [level, v] of Object.entries(isObj(r) ? r : {})) {
    const bad = (why) => warn(`the reference_coordinates of level ${level} ${why}, so they are not used and the level keeps RMF coordinates.`);
    if (!isObj(v) || !Array.isArray(v.rmf) || !Array.isArray(v.robot)) { bad('need "rmf" and "robot" lists of points'); continue; }
    if (v.rmf.length !== v.robot.length) { bad(`have ${v.rmf.length} RMF points but ${v.robot.length} robot points`); continue; }
    const pt = (p) => (Array.isArray(p) && p.length >= 2 && Number.isFinite(num(p[0])) && Number.isFinite(num(p[1])) ? { x: num(p[0]), y: num(p[1]) } : null);
    const rmf = v.rmf.map(pt), robot = v.robot.map(pt);
    if (rmf.every(Boolean) && robot.every(Boolean)) out[level] = { rmf, robot };
    else bad('have a point that is not a pair of numbers');
  }
  return out;
}

// the upload -> { kind: 'building' | 'navgraph', doc, file, dir, readFile(name) -> Buffer | null, references }
function openUpload(buf, filename) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new RmfError('The upload is empty.');
  const label = filename || 'the upload';
  if (isZip(buf)) {
    let zip;
    try { zip = readZip(buf); } catch (e) { throw new RmfError(`${label}: ${e.message}`); }
    // every YAML / JSON file is looked at and recognised by its contents, wherever it is and whatever it is called
    const docs = [], unreadable = [];
    for (const f of zip.files) {
      if (!/\.(ya?ml|json)$/i.test(f.name)) continue;
      const building = /\.building\.ya?ml$/i.test(f.name);
      let doc;
      try {
        if (f.size > TEXT_LIMIT) throw new RmfError(`${f.name} is too large (${f.size} bytes, at most ${TEXT_LIMIT})`);
        doc = readText(zip.read(f.name), f.name);
      } catch (e) {
        // a file named as a building map must be read; other YAML / JSON in a project need not be ours
        if (building) throw new RmfError(`${label}: ${e.message}`);
        unreadable.push(`${f.name} (${e.message})`); continue;
      }
      const kind = kindOf(doc);
      if (kind) docs.push({ kind, doc, file: f.name });
      else if (building) throw new RmfError(`${label}: ${f.name} has no levels with vertices, so it is not an Open-RMF building map that can be imported.`);
    }
    const pick = (k) => docs.filter((d) => d.kind === k);
    const main = pick('building').length ? pick('building') : pick('navgraph');
    if (!main.length) {
      if (pick('robohub').length) throw new RmfError(`${label} holds a Robohub nav graph (${pick('robohub')[0].file}), not an Open-RMF map: open that JSON file directly.`);
      const seen = zip.files.filter((f) => /\.(ya?ml|json)$/i.test(f.name)).map((f) => f.name);
      throw new RmfError(`${label} has no Open-RMF building map (.building.yaml) or nav graph in it`
        + (seen.length ? ` (YAML / JSON files looked at: ${seen.slice(0, 6).join(', ')}${seen.length > 6 ? ' …' : ''})` : ' (it has no YAML or JSON files)')
        + (unreadable.length ? `. Could not be read: ${unreadable.slice(0, 3).join('; ')}` : '') + '.');
    }
    if (main.length > 1) throw new RmfError(`${label} has more than one Open-RMF map (${main.map((d) => d.file).join(', ')}): put one in the archive.`);
    const notes = [];
    if (main[0].kind === 'building' && pick('navgraph').length) notes.push(`The generated nav graphs in ${label} (${pick('navgraph').map((d) => d.file).join(', ')}) are not used: ${main[0].file} is imported, with its floor plans and lifts.`);
    const references = {};
    for (const d of pick('reference')) Object.assign(references, referencesOf(d.doc, (m) => notes.push(`${d.file}: ${m}`)));
    const names = new Map(zip.files.map((f) => [f.name.toLowerCase(), f.name]));
    const readFile = (name) => {
      const want = [path.posix.join(path.posix.dirname(main[0].file), name.replace(/\\/g, '/')), name.replace(/\\/g, '/')].map((n) => path.posix.normalize(n).toLowerCase());
      for (const w of want) if (names.has(w)) return { name: names.get(w), data: zip.read(names.get(w)) };
      const base = path.posix.basename(name.replace(/\\/g, '/')).toLowerCase(), same = zip.files.filter((f) => path.posix.basename(f.name).toLowerCase() === base);
      return same.length === 1 ? { name: same[0].name, data: zip.read(same[0].name) } : null;
    };
    return { ...main[0], references, readFile, zipped: true, notes };
  }
  const doc = readText(buf, label);
  const kind = kindOf(doc);
  if (kind === 'robohub') throw new RmfError(`${label} is a Robohub nav graph, not an Open-RMF map: open it as a normal map.`);
  if (kind === 'reference') throw new RmfError(`${label} only holds reference coordinates (no vertices or lanes). Upload the building map, or a ZIP with both.`);
  if (kind !== 'building' && kind !== 'navgraph') throw new RmfError(`${label} is not an Open-RMF map: no levels with vertices and lanes were found.`);
  return { kind, doc, file: label, references: {}, readFile: () => null, zipped: false, notes: [] };
}

// ---- conversion
function convertRmf(buf, opts = {}) {
  const up = openUpload(buf, opts.filename);
  const warnings = [];
  const warn = (m) => { if (!warnings.includes(m)) warnings.push(m); };
  for (const m of up.notes) warn(m);
  const conv = up.kind === 'building' ? buildingLevels(up, warn) : navgraphLevels(up, warn);
  return toNavGraph(up, conv, opts, warn, warnings);
}

// building map -> levels with their vertices and lanes in level-local metres, and each level's transform to the
// building frame (the reference level's), from measurements and fiducials, as Open-RMF's building_map_tools does
function buildingLevels(up, warn) {
  const b = up.doc, cs = String(b.coordinate_system || 'reference_image');
  if (cs === 'web_mercator' || cs === 'wgs84') throw new RmfError(`The building map uses geographic coordinates (${cs}), which the simulator cannot convert. Save it with cartesian_meters or reference_image coordinates.`);
  if (cs !== 'reference_image' && cs !== 'cartesian_meters') throw new RmfError(`Unknown coordinate_system "${cs}".`);
  const image = cs === 'reference_image';
  const names = Object.keys(b.levels).filter((n) => isObj(b.levels[n]));
  const elev = (n) => (Number.isFinite(num(b.levels[n].elevation)) ? num(b.levels[n].elevation) : 0);
  names.sort((x, y) => elev(x) - elev(y) || (x < y ? -1 : x > y ? 1 : 0));
  const refName = b.reference_level_name && b.levels[b.reference_level_name] ? b.reference_level_name : names[0];
  if (b.reference_level_name && !b.levels[b.reference_level_name]) warn(`reference_level_name "${b.reference_level_name}" is not a level; ${refName} is used as the reference level.`);
  const levels = new Map();
  for (const name of names) {
    const l = b.levels[name];
    const verts = (Array.isArray(l.vertices) ? l.vertices : []).map((v, i) => {
      if (!Array.isArray(v) || v.length < 2) return null;
      const x = num(v[0]), y = num(v[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      const nm = v.length >= 4 ? v[3] : typeof v[2] === 'string' ? v[2] : '';
      const params = v.length >= 5 && isObj(v[4]) ? v[4] : isObj(v[v.length - 1]) ? v[v.length - 1] : {};
      return { i, raw: { x, y }, name: typeof nm === 'string' ? nm.trim() : nm == null ? '' : String(nm), params };
    });
    // the ends of measurements are calibration marks, not places (unless a lane uses them)
    const calib = new Set();
    for (const m of Array.isArray(l.measurements) ? l.measurements : []) for (const k of Array.isArray(m) ? [m[0], m[1]] : []) if (verts[k]) calib.add(k);
    // scale (metres per pixel) from the level's measurements; reference_image coordinates have y pointing down
    let scale = 1, scaled = !image;
    if (image) {
      const ratios = [];
      for (const m of Array.isArray(l.measurements) ? l.measurements : []) {
        const a = verts[m && m[0]], c = verts[m && m[1]], d = num(param(isObj(m && m[2]) ? m[2].distance : undefined));
        const px = a && c ? Math.hypot(a.raw.x - c.raw.x, a.raw.y - c.raw.y) : 0;
        if (px > 0 && d > 0) ratios.push(d / px); else warn(`Level ${name}: a measurement could not be used (its vertices or distance are missing).`);
      }
      if (ratios.length) {
        scale = ratios.reduce((s, r) => s + r, 0) / ratios.length; scaled = true;
        if (ratios.some((r) => Math.abs(r / scale - 1) > 0.02)) warn(`Level ${name}: its measurements disagree by more than 2% (${ratios.map((r) => r.toFixed(4)).join(', ')} m/px); their average, ${scale.toFixed(4)} m/px, is used.`);
      }
    }
    const local = (p) => (image ? { x: p.x * scale, y: -p.y * scale } : { x: p.x, y: p.y });
    const allFids = Array.isArray(l.fiducials) ? l.fiducials : [];
    const fids = allFids.filter((f) => Array.isArray(f) && Number.isFinite(num(f[0])) && Number.isFinite(num(f[1])) && f[2] != null && String(f[2]).trim())
      .map((f) => ({ name: String(f[2]).trim(), raw: { x: num(f[0]), y: num(f[1]) } }));
    if (fids.length < allFids.length) warn(`Level ${name}: ${allFids.length - fids.length} fiducial(s) have no valid position or name and are not used for alignment.`);
    const extra = Object.keys(l).filter((k) => !LEVEL_KEYS.has(k) && l[k] != null && !(Array.isArray(l[k]) && !l[k].length) && !(isObj(l[k]) && !Object.keys(l[k]).length));
    if (extra.length) warn(`Level ${name}: these settings are not used by the simulator: ${extra.join(', ')}.`);
    levels.set(name, { name, elevation: elev(name), l, verts, calib, scale, scaled, image, local, fids, T: null });
  }
  // the reference level defines the building frame; the others are fitted to it by fiducials with the same names
  const ref = levels.get(refName);
  if (ref.image && !ref.scaled) throw new RmfError(`The reference level ${refName} has no measurement, so its scale (metres per pixel) is unknown. Add a measurement in traffic-editor.`);
  ref.T = ID;
  for (const L of levels.values()) {
    if (L === ref) continue;
    const pairs = L.fids.map((f) => [f, ref.fids.find((g) => g.name === f.name)]).filter((p) => p[1]), own = L.scaled;
    // without its own measurement the fit also gives the level's scale (its local frame is then in pixels)
    const local = L.scaled ? L.local : (p) => (L.image ? { x: p.x, y: -p.y } : p);
    const F = fit(pairs.map((p) => local(p[0].raw)), pairs.map((p) => apply(ref.T, ref.local(p[1].raw))));
    if (F) {
      L.T = F.T; L.local = local; L.scaled = true;
      if (own && Math.abs(scaleOf(F.T) - 1) > 0.02) warn(`Level ${L.name}: its measurements and its fiducials disagree on the scale by ${Math.round(Math.abs(scaleOf(F.T) - 1) * 100)}%; the fiducials are used.`);
      if (F.rms > 0.1) warn(`Level ${L.name}: its fiducials match the reference level's only to ${F.rms.toFixed(2)} m.`);
    } else {
      if (!L.scaled) throw new RmfError(`Level ${L.name} has no measurement and fewer than 2 fiducials shared with ${refName}, so its scale is unknown. Add a measurement or fiducials in traffic-editor.`);
      L.T = ID;
      if (levels.size > 1) warn(`Level ${L.name} has fewer than 2 fiducials shared with ${refName}: it is not aligned with it, so lift positions on it may not match.`);
    }
  }
  // lanes; graph_idx says which nav graph (fleet) a lane belongs to
  for (const L of levels.values()) {
    L.lanes = [];
    for (const [k, lane] of (Array.isArray(L.l.lanes) ? L.l.lanes : []).entries()) {
      const p = Array.isArray(lane) && isObj(lane[2]) ? lane[2] : {};
      const g = Number.isFinite(num(param(p.graph_idx))) ? num(param(p.graph_idx)) : 0;
      L.lanes.push({ k, from: lane && lane[0], to: lane && lane[1], two: param(p.bidirectional) === true, graph: g, params: p });
    }
  }
  const lifts = [];
  for (const [id, lf] of Object.entries(isObj(b.lifts) ? b.lifts : {})) {
    if (!isObj(lf)) continue;
    const at = levels.get(lf.reference_floor_name) || ref;
    const c = apply(at.T, at.local({ x: num(lf.x), y: num(lf.y) }));
    const w = num(lf.width), d = num(lf.depth);
    if (![c.x, c.y, w, d].every(Number.isFinite)) { warn(`Lift ${id}: its position or size is missing, so it is not imported.`); continue; }
    const yaw = (Number.isFinite(num(lf.yaw)) ? num(lf.yaw) : 0) * (at.image ? -1 : 1) + angleOf(at.T);   // y points down in image coordinates
    const doors = isObj(lf.level_doors) ? Object.keys(lf.level_doors) : [];
    let serves = doors.filter((n) => isObj(lf.level_doors[n]) || Array.isArray(lf.level_doors[n]));
    if (!serves.length && levels.has(lf.lowest_floor) && levels.has(lf.highest_floor)) {
      const lo = levels.get(lf.lowest_floor).elevation, hi = levels.get(lf.highest_floor).elevation;
      serves = [...levels.values()].filter((L) => L.elevation >= lo && L.elevation <= hi).map((L) => L.name);
    }
    for (const n of serves) if (!levels.has(n)) warn(`Lift ${id} serves "${n}", which is not a level.`);
    lifts.push({ id: String(id), name: String(lf.name || id), center: c, yaw, width: w, depth: d, serves: serves.filter((n) => levels.has(n)), doors: doors.length > 0 });
  }
  // what the simulator does not model
  const count = (key) => names.reduce((s, n) => s + (Array.isArray(b.levels[n][key]) ? b.levels[n][key].length : isObj(b.levels[n][key]) ? Object.keys(b.levels[n][key]).length : 0), 0);
  const skipped = [['doors', 'doors (robots pass them as if open)'], ['walls', 'walls'], ['floors', 'floor polygons'], ['holes', 'holes'], ['models', 'models'], ['cameras', 'cameras'], ['layers', 'extra drawing layers']]
    .map(([k, t]) => [count(k), t]).filter(([c]) => c > 0).map(([c, t]) => `${c} ${t}`);
  if (skipped.length) warn(`Not imported (the simulator does not model them): ${skipped.join(', ')}.`);
  if (lifts.some((l) => l.doors)) warn('Lift doors are not simulated: a lift ride takes the same time whatever its doors do.');
  const extra = Object.keys(b).filter((k) => !BUILDING_KEYS.has(k) && b[k] != null && !(Array.isArray(b[k]) && !b[k].length) && !(isObj(b[k]) && !Object.keys(b[k]).length));
  if (extra.length) warn(`Not imported (the simulator does not model them): ${extra.join(', ')}.`);
  return { building: b.name ? String(b.name) : null, levels, ref: refName, lifts, frame: image ? 'reference_image' : 'cartesian_meters' };
}

// a generated nav graph (building_map_generator nav): vertices [x, y, {params}] in metres, lanes directed
function navgraphLevels(up, warn) {
  const g = up.doc, levels = new Map();
  for (const [name, l] of Object.entries(g.levels)) {
    if (!isObj(l)) continue;
    const verts = (Array.isArray(l.vertices) ? l.vertices : []).map((v, i) => {
      if (!Array.isArray(v) || v.length < 2 || !Number.isFinite(num(v[0])) || !Number.isFinite(num(v[1]))) return null;
      const params = isObj(v[2]) ? v[2] : {};
      return { i, raw: { x: num(v[0]), y: num(v[1]) }, name: typeof params.name === 'string' ? params.name.trim() : '', params };
    });
    const lanes = (Array.isArray(l.lanes) ? l.lanes : []).map((lane, k) => ({ k, from: lane && lane[0], to: lane && lane[1], two: false, graph: 0, params: Array.isArray(lane) && isObj(lane[2]) ? lane[2] : {} }));
    levels.set(name, { name, elevation: 0, verts, lanes, calib: new Set(), scale: 1, scaled: true, image: false, local: (p) => p, T: ID, l });
  }
  warn('This is a generated nav graph: it has no floor plans, and its lift transitions are not converted. Import the building map (.building.yaml, or a ZIP with it and its images) for those.');
  return { building: g.building_name ? String(g.building_name) : null, levels, ref: [...levels.keys()][0], lifts: [], frame: 'navgraph' };
}

// what a building map holds that the importer reads, or reports through its own notes; anything else is named in a
// warning rather than dropped without a word
const LEVEL_KEYS = new Set(['elevation', 'robot_map', 'vertices', 'lanes', 'measurements', 'fiducials', 'drawing', 'flattened_x_offset', 'flattened_y_offset',
  'walls', 'doors', 'floors', 'holes', 'models', 'cameras', 'layers']);
const BUILDING_KEYS = new Set(['name', 'coordinate_system', 'reference_level_name', 'levels', 'lifts', 'graphs', 'parameters']);
const VERTEX_KNOWN = new Set(['is_charger', 'name']);
const LANE_KNOWN = new Set(['bidirectional', 'graph_idx', 'speed_limit', 'orientation', 'orientation_constraint', 'mutex', 'demo_mock_lift_name', 'demo_mock_floor_name', 'dock_name', 'entry_event', 'exit_event']);
const VERTEX_SKIP = { is_parking_spot: 'parking spots', is_holding_point: 'holding points', dock_name: 'docks', pickup_dispenser: 'dispensers', dropoff_ingestor: 'ingestors', spawn_robot_type: 'robot spawn points', is_cleaning_zone: 'cleaning zones', is_passthrough_point: 'pass-through points' };
const truthy = (v) => { v = param(v); return v === true || (typeof v === 'string' && v.trim() !== '') || (typeof v === 'number' && v !== 0); };

function toNavGraph(up, conv, opts, warn, warnings) {
  const { levels } = conv;
  const label = path.posix.basename(String(up.file || opts.filename || 'map'));
  // which nav graph: graph_idx (one per fleet in Open-RMF). Lanes of different graphs are not mixed into one.
  const graphs = new Map();
  for (const L of levels.values()) for (const ln of L.lanes) graphs.set(ln.graph, (graphs.get(ln.graph) || 0) + 1);
  if (!graphs.size) throw new RmfError(`${label} has no lanes: there is nothing for robots to drive on.`);
  const avail = [...graphs.keys()].sort((a, b) => a - b);
  let graph = opts.graph != null && opts.graph !== '' ? Number(opts.graph) : avail.includes(0) ? 0 : avail[0];
  if (!avail.includes(graph)) throw new RmfError(`${label} has no nav graph ${opts.graph}; it has ${avail.join(', ')}.`);
  if (avail.length > 1) warn(`${label} has ${avail.length} nav graphs (${avail.map((g) => `${g}: ${graphs.get(g)} lanes`).join(', ')}). Graph ${graph} is imported; the others are not mixed in. Import again with another graph to use it.`);

  // robot frame: reference_coordinates for a level map the building (RMF) frame onto the robot's own map
  const robotT = new Map(), frames = {};
  const known = new Set([...levels.values()].flatMap((L) => [L.name, L.l && L.l.robot_map].filter(Boolean).map(String)));
  for (const k of Object.keys(up.references)) if (!known.has(k)) warn(`reference_coordinates are given for "${k}", which is not a level (or robot_map) of the building map; they are not used.`);
  for (const L of levels.values()) {
    const r = up.references[L.name] || (L.l && L.l.robot_map && up.references[L.l.robot_map]);
    frames[L.name] = 'rmf';
    if (!r) continue;
    const F = fit(r.rmf, r.robot);
    const extent = Math.max(...r.robot.map((p) => Math.hypot(p.x - r.robot[0].x, p.y - r.robot[0].y)), 1);
    if (!F) warn(`Level ${L.name}: its reference_coordinates do not define a transform (fewer than 2 distinct points); RMF coordinates are kept.`);
    else if (F.rms > Math.max(0.05, extent * 0.002)) warn(`Level ${L.name}: its reference_coordinates do not fit a rotation, scale and shift (error ${F.rms.toFixed(3)} m; mirrored?); RMF coordinates are kept.`);
    else if (Math.abs(angleOf(F.T)) > ROT_TOLERANCE && L.l && L.l.drawing) warn(`Level ${L.name}: its robot map is rotated ${(angleOf(F.T) * 180 / Math.PI).toFixed(2)}° from the RMF map, and a floor plan cannot be drawn rotated; RMF coordinates are kept.`);
    else { robotT.set(L.name, F.T); frames[L.name] = 'robot'; }
  }
  const outT = (L) => compose(robotT.get(L.name) || ID, L.T);

  // vertices and lanes of the chosen graph
  const used = new Map(), edges = new Map(), oneWay = [], badLanes = [], otherLaneParams = new Set();
  let selfLanes = 0;
  const vname = (L, v) => (v.name ? `"${v.name}"` : `vertex ${v.i}`) + ` on ${L.name}`;
  for (const L of levels.values()) {
    const directed = new Map();
    for (const ln of L.lanes) {
      if (ln.graph !== graph) continue;
      const a = L.verts[ln.from], c = L.verts[ln.to];
      // a lane that does not join two vertices with valid positions would change what connects to what: refused
      const end = (k) => (!Number.isInteger(k) ? `"${k}" is not a vertex number` : k < 0 || k >= L.verts.length ? `vertex ${k} does not exist` : !L.verts[k] ? `vertex ${k} has no valid position` : null);
      const why = end(ln.from) || end(ln.to);
      if (why) { badLanes.push(`lane ${ln.k} on ${L.name} (${why})`); continue; }
      if (ln.from === ln.to) { selfLanes++; continue; }
      for (const k of Object.keys(ln.params)) if (!LANE_KNOWN.has(k) && truthy(ln.params[k])) otherLaneParams.add(k);
      const key = `${L.name}|${Math.min(ln.from, ln.to)}|${Math.max(ln.from, ln.to)}`;
      if (ln.two) edges.set(key, { L, a, c, ln });
      else { directed.set(`${ln.from}>${ln.to}`, ln); }
      for (const v of [a, c]) used.set(`${L.name}|${v.i}`, { L, v });
      const p = ln.params;
      if (num(param(p.speed_limit)) > 0) warn('Some lanes have speed limits; they are ignored (each robot drives at its own speed).');
      if (truthy(p.orientation) || truthy(p.orientation_constraint)) warn('Some lanes have orientation constraints (forward or backward only); they are ignored.');
      if (truthy(p.mutex)) warn('Some lanes have mutex groups; they are ignored (the simulator\'s own traffic rules apply).');
      if (truthy(p.demo_mock_lift_name) || truthy(p.demo_mock_floor_name)) warn('Some lanes have mock lift settings; they are ignored.');
      if (truthy(p.dock_name) || truthy(p.entry_event) || truthy(p.exit_event)) warn('Some lanes have docking or lift events; they are ignored.');
    }
    // two opposite one-way lanes are one two-way lane; a lane one way only cannot be represented
    for (const [k, ln] of directed) {
      const back = `${ln.to}>${ln.from}`, key = `${L.name}|${Math.min(ln.from, ln.to)}|${Math.max(ln.from, ln.to)}`;
      if (directed.has(back) || edges.has(key)) edges.set(key, edges.get(key) || { L, a: L.verts[ln.from], c: L.verts[ln.to], ln });
      else oneWay.push(`${vname(L, L.verts[ln.from])} → ${vname(L, L.verts[ln.to])}`);
    }
  }
  if (badLanes.length) {
    throw new RmfError(`${label} has ${badLanes.length} malformed lane(s) in nav graph ${graph}: ${badLanes.slice(0, 4).join('; ')}${badLanes.length > 4 ? ' …' : ''}. `
      + 'The map is not imported, because leaving them out would change which places connect. Fix them in traffic-editor.', [...warnings]);
  }
  if (selfLanes) warn(`${selfLanes} lane(s) start and end at the same vertex and were skipped.`);
  if (otherLaneParams.size) warn(`Lane settings the simulator does not use are ignored: ${[...otherLaneParams].join(', ')}.`);
  if (oneWay.length) {
    throw new RmfError(`${label} has ${oneWay.length} one-way lane(s) in nav graph ${graph}, for example ${oneWay.slice(0, 3).join('; ')}. `
      + 'The simulator plans routes, detours and giving way on two-way links only, so it cannot keep robots to one direction. '
      + 'The map is not imported rather than letting robots drive these lanes the wrong way. Make them bidirectional in traffic-editor (or add the reverse lanes) if robots may use them both ways.', [...warnings]);
  }
  if (!edges.size) throw new RmfError(`Nav graph ${graph} of ${label} has no usable lanes.`);

  // vertex params the simulator does not model, and vertices left out (not on a lane of this graph)
  const skippedKinds = new Set(), otherVertexParams = new Set();
  for (const L of levels.values()) for (const v of L.verts) if (v) for (const [k, val] of Object.entries(v.params)) {
    if (VERTEX_SKIP[k]) { if (truthy(val)) skippedKinds.add(VERTEX_SKIP[k]); }
    else if (!VERTEX_KNOWN.has(k) && truthy(val)) otherVertexParams.add(k);
  }
  if (skippedKinds.size) warn(`Vertex roles the simulator does not model are kept as plain waypoints: ${[...skippedKinds].join(', ')}.`);
  if (otherVertexParams.size) warn(`Vertex settings the simulator does not use are ignored: ${[...otherVertexParams].join(', ')}.`);
  // vertices on no lane: measurement ends are calibration marks; any other is a place robots cannot reach
  const calib = [], left = [];
  let leftCount = 0;
  for (const L of levels.values()) for (const v of L.verts) {
    if (!v || used.has(`${L.name}|${v.i}`)) continue;
    if (L.calib.has(v.i)) { calib.push(v.name || `vertex ${v.i}`); continue; }
    leftCount++;
    if (v.name) left.push(`${v.name} (${L.name})`);
  }
  if (calib.length) warn(`${calib.length} calibration vertex(es) (measurement ends: ${calib.slice(0, 6).join(', ')}${calib.length > 6 ? ' …' : ''}) set the scale only and are not waypoints.`);
  if (leftCount) warn(`${leftCount} vertex(es) are on no lane of nav graph ${graph}, so robots cannot reach them, and are not imported${left.length ? `, including named ones: ${left.slice(0, 8).join(', ')}${left.length > 8 ? ` and ${left.length - 8} more` : ''}` : ''}.`);
  const badVerts = [...levels.values()].reduce((s, L) => s + L.verts.filter((v) => v === null).length, 0);
  if (badVerts) warn(`${badVerts} vertex(es) have no valid position and were skipped.`);

  // node ids: the vertex name when it is unique in the building, otherwise level + index; a charger's id says so
  const nameCount = new Map();
  for (const { v } of used.values()) if (v.name) nameCount.set(v.name, (nameCount.get(v.name) || 0) + 1);
  const dupNames = [...nameCount].filter(([, c]) => c > 1).map(([n]) => n);
  if (dupNames.length) warn(`Some place names are used more than once (${dupNames.slice(0, 5).join(', ')}): give a level with them (location, level) to pick one.`);
  const ids = new Set(), idOf = new Map();
  const site = { id: 'rmf-' + String(conv.building || label).replace(/[^\w-]+/g, '_'), name: conv.building || label.replace(/\.[^.]*$/, ''), graphs: {}, liftConfig: { liftGroups: [], lifts: [] } };
  let chargers = 0;
  for (const L of levels.values()) {
    const T = outT(L), nodes = {};
    for (const v of L.verts) {
      if (!v || !used.has(`${L.name}|${v.i}`)) continue;
      const charger = param(v.params.is_charger) === true;
      let id = v.name && nameCount.get(v.name) === 1 ? v.name : `${L.name}_${charger ? 'charger_' : ''}${v.i}`;
      if (charger && !/charg/i.test(id)) id = `${id} (charger)`;
      while (ids.has(id)) id += '_';
      ids.add(id); idOf.set(`${L.name}|${v.i}`, id);
      if (charger) chargers++;
      const p = apply(T, L.local(v.raw));
      nodes[id] = { actions: { values: [] }, branches: [], nodeDisplayName: v.name || id, pose: { x: r3(p.x), y: r3(p.y) }, ...(v.name ? { locationName: v.name } : {}) };
    }
    if (Object.keys(nodes).length) site.graphs[L.name] = nodes;
    else if (L.lanes.length || L.verts.length) warn(`Level ${L.name} has no lanes in nav graph ${graph} and is not imported.`);
  }
  for (const { L, a, c } of edges.values()) {
    const g = site.graphs[L.name], ia = idOf.get(`${L.name}|${a.i}`), ic = idOf.get(`${L.name}|${c.i}`);
    if (!g[ia].branches.includes(ic)) g[ia].branches.push(ic);
    if (!g[ic].branches.includes(ia)) g[ic].branches.push(ia);
  }
  // places drawn at the same spot (say a drop-off and a pick-up point) stay separate places, but they are one spot on
  // the floor: robots sent to both at once will meet there
  const same = [];
  for (const [name, nodes] of Object.entries(site.graphs)) {
    const at = new Map();
    for (const [id, n] of Object.entries(nodes)) { const k = `${Math.round(n.pose.x * 100)},${Math.round(n.pose.y * 100)}`; at.set(k, [...(at.get(k) || []), id]); }
    for (const ids of at.values()) if (ids.length > 1) same.push(`${ids.join(' = ')} (${name})`);
  }
  if (same.length) warn(`${same.length} group(s) of waypoints are at the same position, for example ${same.slice(0, 3).join('; ')}. They are kept as separate places, but they are one spot: a robot sent to one while another robot stands at the other waits for it to leave.`);
  // separate parts of a level: places in different parts cannot reach each other (the planner says so: 2003)
  for (const [name, nodes] of Object.entries(site.graphs)) {
    const seen = new Set(), parts = [];
    for (const id of Object.keys(nodes)) {
      if (seen.has(id)) continue;
      const part = [], stack = [id]; seen.add(id);
      while (stack.length) { const x = stack.pop(); part.push(x); for (const y of nodes[x].branches) if (!seen.has(y)) { seen.add(y); stack.push(y); } }
      parts.push(part);
    }
    if (parts.length > 1) {
      parts.sort((p, q) => q.length - p.length);
      const small = parts.slice(1).map((p) => p.filter((id) => nodes[id].locationName).map((id) => nodes[id].locationName)).flat();
      warn(`Level ${name} has ${parts.length} separate parts (${parts.map((p) => p.length).join(', ')} waypoints); robots cannot drive between them${small.length ? `. Places off the main part: ${small.slice(0, 8).join(', ')}${small.length > 8 ? ' …' : ''}` : ''}.`);
    }
  }

  // lifts: on each level a lift serves, its stop is the waypoint inside the cabin (the nearest to its centre)
  const report = { format: up.kind === 'building' ? 'open-rmf-building' : 'open-rmf-navgraph', file: up.file, building: site.name, graph, graphs: avail.map((g) => ({ graph: g, lanes: graphs.get(g) })), levels: [], lifts: [], warnings };
  for (const lf of conv.lifts) {
    const c = Math.cos(lf.yaw), s = Math.sin(lf.yaw), m = 0.25;
    const inside = (P) => { const dx = P.x - lf.center.x, dy = P.y - lf.center.y; return Math.abs(dx * c + dy * s) <= lf.width / 2 + m && Math.abs(-dx * s + dy * c) <= lf.depth / 2 + m; };
    const details = [];
    for (const n of lf.serves) {
      const L = levels.get(n);
      if (!site.graphs[n]) continue;
      let best = null;
      for (const v of L.verts) {
        if (!v || !idOf.has(`${n}|${v.i}`)) continue;
        const P = apply(L.T, L.local(v.raw));   // building frame
        if (inside(P)) { const d = Math.hypot(P.x - lf.center.x, P.y - lf.center.y); if (!best || d < best.d) best = { v, d }; }
      }
      if (!best) { warn(`Lift ${lf.name}: no waypoint of nav graph ${graph} is inside its cabin on ${n}, so robots cannot use it there.`); continue; }
      const id = idOf.get(`${n}|${best.v.i}`), nodes = site.graphs[n];
      const wait = nodes[id].branches.find((b) => { const v = L.verts.find((x) => x && idOf.get(`${n}|${x.i}`) === b); return v && !inside(apply(L.T, L.local(v.raw))); });
      details.push({ floor: n, mapName: n, liftPoint: id, ...(wait ? { liftWaitPoint: wait } : {}) });
    }
    if (!details.length) { warn(`Lift ${lf.name} is not imported: it has no stop on a lane.`); continue; }
    if (details.length < 2) warn(`Lift ${lf.name} has a stop on only one level (${details[0].mapName}): it is kept, but no route can ride it.`);
    site.liftConfig.lifts.push({ id: lf.id, name: lf.name, alias: lf.id, details });
    report.lifts.push({ id: lf.id, name: lf.name, levels: details.map((d) => d.mapName), stops: details.map((d) => d.liftPoint) });
  }

  // floor plans: the level's drawing, placed with the same transform as its vertices (no rotation allowed)
  const overlays = [];
  for (const L of levels.values()) {
    if (!site.graphs[L.name]) continue;
    const info = { name: L.name, nodes: Object.keys(site.graphs[L.name]).length, links: 0, pois: Object.values(site.graphs[L.name]).filter((n) => n.locationName).length,
      chargers: Object.keys(site.graphs[L.name]).filter((id) => /charg/i.test(id)).length, frame: frames[L.name], floorPlan: null };
    info.links = Object.values(site.graphs[L.name]).reduce((s, n) => s + n.branches.length, 0) / 2;
    report.levels.push(info);
    const file = L.l && L.l.drawing && (typeof L.l.drawing === 'string' ? L.l.drawing : L.l.drawing.filename);
    if (!file) { if (up.kind === 'building') warn(`Level ${L.name} has no floor-plan drawing.`); continue; }
    if (!L.image) { warn(`Level ${L.name}: its drawing is not placed by reference_image coordinates, so it is not shown.`); continue; }
    const img = up.readFile(String(file));
    if (!img) { warn(up.zipped ? `Level ${L.name}: its floor plan "${file}" is not in the archive, so no background is shown.` : `Level ${L.name}: its floor plan "${file}" is a separate file. Upload a ZIP holding the building map and its images to see it.`); continue; }
    const d = img.data;
    if (!(d.length > 24 && d.readUInt32BE(0) === 0x89504e47 && d.toString('latin1', 12, 16) === 'IHDR')) { warn(`Level ${L.name}: its floor plan "${file}" is not a PNG image; only PNG floor plans can be shown.`); continue; }
    const W = d.readUInt32BE(16), H = d.readUInt32BE(20);
    if (!W || !H || W * H > IMAGE_PIXELS) { warn(`Level ${L.name}: its floor plan is too large (${W} × ${H}) to embed.`); continue; }
    const T = outT(L), res = L.scale * scaleOf(T);
    if (Math.abs(angleOf(T)) > ROT_TOLERANCE) { warn(`Level ${L.name}: its floor plan would have to be rotated ${(angleOf(T) * 180 / Math.PI).toFixed(2)}° to line up with the lanes, which the simulator cannot draw; it is not shown.`); continue; }
    const o = apply(T, L.local({ x: 0, y: H }));   // the bottom-left corner of the image
    const overlay = { level: L.name, meta: { resolution: Number(res.toPrecision(10)), origin: [r3(o.x), r3(o.y), 0], imageWidth: W, imageHeight: H }, pngBase64: d.toString('base64') };
    // how well the lanes sit on the plan: the share of waypoints on free (white) floor
    let free = null;
    try { const occ = occupancyOf(overlay); if (occ) { const ns = Object.values(site.graphs[L.name]); free = ns.filter((n) => occ.free(n.pose.x, n.pose.y, 0)).length / ns.length; } } catch {}
    if (free === null) warn(`Level ${L.name}: the floor plan is shown, but its PNG type is not one the simulator can read for obstacle detours.`);
    else if (free < 0.6) warn(`Level ${L.name}: only ${Math.round(free * 100)}% of its waypoints lie on free floor in the floor plan; check that the drawing and lanes line up.`);
    overlays.push(overlay);
    info.floorPlan = { file: img.name, width: W, height: H, resolution: overlay.meta.resolution, origin: overlay.meta.origin, onFreeFloor: free === null ? null : Math.round(free * 1000) / 1000 };
  }
  const frameNote = Object.values(frames).includes('robot') ? 'the robot map frame (from reference_coordinates)' : 'the RMF building frame';
  report.coordinates = frameNote;
  // chargers as the simulator sees them (a charger's id or name says "charg"); RMF's is_charger ones are among them
  report.chargers = report.levels.reduce((s, l) => s + l.chargers, 0);
  report.rmfChargers = chargers;

  const map = {
    format: 'nav-graph-tool/full-backup', version: 1, exportedAt: new Date().toISOString(),
    importedFrom: { format: report.format, file: up.file, building: site.name, graph, coordinates: frameNote },
    sites: { [site.id]: site }, activeSiteId: site.id, activeGraphId: Object.keys(site.graphs)[0], overlays,
  };
  // the simulator's own parser must accept it
  try { const nav = parseNavGraph(map); report.summary = nav.summary(); }
  catch (e) { throw new RmfError(`The converted map is not valid: ${e.message}`, [...warnings]); }
  return { map, warnings, report };
}

module.exports = { convertRmf, RmfError, kindOf, fit };
