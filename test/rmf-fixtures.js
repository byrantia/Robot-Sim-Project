// Small Open-RMF maps for the import tests, built in code: PNG floor plans, ZIP archives and building maps with
// different characteristics from the CGH map (two floors with a lift, fiducial alignment, two nav graphs, a lane pair
// that makes a two-way lane, cartesian_meters coordinates, a generated nav graph).
const zlib = require('node:zlib');
const { crc32 } = require('../src/importers/zip');

// an 8-bit grey PNG, all one shade (255: free floor)
function png(w, h, shade = 255) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h, shade); for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// a ZIP archive (deflated entries); entries: { name: Buffer | string }
function zip(entries, { badCrc } = {}) {
  const locals = [], central = []; let off = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content), comp = zlib.deflateRawSync(data), n = Buffer.from(name);
    const crc = badCrc === name ? (crc32(data) ^ 1) >>> 0 : crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, comp); central.push(ch, n); off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

// Two floors in reference_image coordinates (traffic-editor style, [type, value] params):
// L1 at 0.1 m/px (a 100 px measurement of 10 m), image 800 × 600. L2 at 0.05 m/px, drawn twice as big and shifted by
// (40, 60) px: its fiducials F1..F3 line it up with L1. Lift "LiftA" (2 × 2 m) at L1 px (650, 300) serves both.
// Graph 0: Pantry - B - Lobby (a charger) - lift, B <-> Office as two opposite one-way lanes, Pantry - Parking.
// Graph 1 (another fleet): Pantry - Office. On L2: lift - E - "Ward 2".
const BI = '{ bidirectional: [4, true], graph_idx: [2, 0] }', ONE = '{ bidirectional: [4, false], graph_idx: [2, 0] }';
function twoFloors({ oneWay = false, references = false, drawings = true } = {}) {
  const l2 = (x, y) => [2 * x + 40, 2 * y + 60];
  const yaml = `name: TwoFloors
coordinate_system: reference_image
reference_level_name: L1
graphs: {}
levels:
  L1:
    elevation: 0
    vertices:
      - [100, 300, 0, Pantry, {}]
      - [300, 300, 0, "", {}]
      - [500, 300, 0, Lobby, { is_charger: [4, true] }]
      - [650, 300, 0, "", {}]
      - [300, 100, 0, Office, {}]
      - [10, 580, 0, "", {}]
      - [110, 580, 0, "", {}]
      - [100, 100, 0, Parking, { is_parking_spot: [4, true] }]
    lanes:
      - [0, 1, ${BI}]
      - [1, 2, ${BI}]
      - [2, 3, ${BI}]
      - [1, 4, ${ONE}]
${oneWay ? '' : `      - [4, 1, ${ONE}]\n`}      - [0, 7, ${BI}]
      - [0, 4, { bidirectional: [4, true], graph_idx: [2, 1] }]
    measurements:
      - [5, 6, { distance: [3, 10] }]
    fiducials:
      - [100, 500, F1]
      - [700, 500, F2]
      - [700, 100, F3]
    doors:
      - [1, 2, { name: [1, door1], type: [1, hinged] }]
    ${drawings ? 'drawing:\n      filename: images/L1.png' : ''}
  L2:
    elevation: 4
    vertices:
      - [${l2(650, 300)}, 0, "", {}]
      - [${l2(450, 300)}, 0, "", {}]
      - [${l2(450, 150)}, 0, Ward 2, {}]
      - [0, 0, 0, "", {}]
      - [200, 0, 0, "", {}]
    lanes:
      - [0, 1, ${BI}]
      - [1, 2, ${BI}]
    measurements:
      - [3, 4, { distance: [3, 10] }]
    fiducials:
      - [${l2(100, 500)}, F1]
      - [${l2(700, 500)}, F2]
      - [${l2(700, 100)}, F3]
    ${drawings ? 'drawing:\n      filename: images/L2.png' : ''}
lifts:
  LiftA:
    x: 650
    y: 300
    yaw: 0
    width: 2
    depth: 2
    reference_floor_name: L1
    lowest_floor: L1
    highest_floor: L2
    doors:
      d1: { door_type: 2, motion_axis_orientation: 0, width: 1, x: 0, y: -1 }
    level_doors:
      L1: [d1]
      L2: [d1]
`;
  // the robot map: L1 shifted by (100, 200); L2 turned 90° (a floor plan cannot be drawn turned)
  const config = `reference_coordinates:
  L1:
    rmf: [[0, 0], [10, 0], [0, 10]]
    robot: [[100, 200], [110, 200], [100, 210]]
  L2:
    rmf: [[0, 0], [10, 0], [0, 10]]
    robot: [[0, 0], [0, 10], [-10, 0]]
`;
  return { yaml, config: references ? config : null };
}
function twoFloorsZip(opts = {}) {
  const { yaml, config } = twoFloors(opts);
  return zip({ 'site/maps/two.building.yaml': yaml, ...(opts.noImages ? {} : { 'site/maps/images/L1.png': png(800, 600), 'site/maps/images/L2.png': png(1700, 1300) }), ...(config ? { 'site/config.yaml': config } : {}) });
}

// rmf_site / serde style: block sequences only, plain parameter values, metres
const cartesian = `name: Plain
coordinate_system: cartesian_meters
levels:
  G:
    elevation: 0.0
    vertices:
    - - 0.0
      - 0.0
      - 0.0
      - start
      - {}
    - - 6.0
      - 0.0
      - 0.0
      - ''
      - {}
    - - 6.0
      - 8.0
      - 0.0
      - goal
      - is_charger: true
    lanes:
    - - 0
      - 1
      - bidirectional: true
        graph_idx: 0
    - - 1
      - 2
      - bidirectional: true
        graph_idx: 0
`;

// a generated nav graph (building_map_generator nav): metres, directed lanes listed both ways
const navgraph = `building_name: generated
levels:
  L1:
    lanes:
    - [0, 1, {speed_limit: 0.5}]
    - [1, 0, {speed_limit: 0.5}]
    - [1, 2, {}]
    - [2, 1, {}]
    vertices:
    - [0, 0, {name: a}]
    - [3, 0, {name: b, is_charger: true}]
    - [3, 4, {name: c}]
`;

module.exports = { png, zip, twoFloors, twoFloorsZip, cartesian, navgraph };
