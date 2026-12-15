// Checks that robot:move obeys Teleop on a running simulator, as an external Socket.IO client would use it.
// Run: node test-robot-move.js   (server already running; SIM_URL=http://host:port to point elsewhere)
// It needs no map. It creates its own robot, shows every robot:move command refused (1008) with Teleop OFF and valid
// ones working with Teleop ON, then puts Teleop back as it found it and deletes its robot.
const { io } = require('socket.io-client');

const URL = process.env.SIM_URL || 'http://localhost:3000';
const socket = io(URL, { reconnection: false, transports: ['websocket'] });
const api = (event, data = {}) => socket.timeout(5000).emitWithAck(event, data);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (ok, text) => { console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${text}`); if (!ok) failures++; };
const where = (r) => `(${r.position.x.toFixed(2)}, ${r.position.y.toFixed(2)}) heading ${Math.round(r.orientation)}°`;
const get = async (robotID) => (await api('robot:get', { robotID })).data;
// waits until the robot's manual move has finished (or 15 s)
async function settle(robotID) {
  for (let i = 0; i < 150; i++) { const r = await get(robotID); if (!r.activeMove) return r; await sleep(100); }
  return get(robotID);
}

socket.on('connect_error', (err) => { console.error(`Cannot connect to ${URL}: ${err.message}. Is the server running (npm start)?`); process.exit(1); });
socket.on('connect', async () => {
  console.log(`Connected to ${URL}`);
  let robotID, original;
  try {
    original = (await api('teleop:get')).data.enabled;
    console.log(`Teleop is ${original ? 'ON' : 'OFF'} (put back at the end).`);
    const created = await api('robot:create', { name: 'teleop-test', speed: 1, startPosition: { x: 0, y: 0, orientation: 0 } });
    if (!created.success) throw new Error(`robot:create failed: ${created.failureMessage}`);
    robotID = created.data.robotID;
    console.log(`Created ${robotID} at ${where(created.data)}.`);

    console.log('\n1. Teleop OFF: every robot:move is refused');
    await api('teleop:set', { enabled: false });
    const before = await get(robotID);
    for (const cmd of [{ command: 'forward', distance: 1 }, { command: 'backward', distance: 1 }, { command: 'rotate', angle: 90 }, { command: 'stop' }]) {
      const res = await api('robot:move', { robotID, ...cmd });
      check(!res.success && res.failureCode === 1008, `robot:move ${cmd.command} -> ${res.success ? 'accepted' : `${res.failureCode} ${res.failureMessage}`}`);
    }
    await sleep(1000);
    const after = await get(robotID);
    check(after.position.x === before.position.x && after.position.y === before.position.y && after.orientation === before.orientation && !after.activeMove,
      `the robot did not move: ${where(before)} -> ${where(after)}`);

    console.log('\n2. Teleop ON: valid commands work');
    const on = await api('teleop:set', { enabled: true });
    check(on.success && on.data.enabled === true, 'teleop:set { enabled: true }');
    let res = await api('robot:move', { robotID, command: 'forward', distance: 1 });
    check(res.success, `robot:move forward 1 m -> ${res.success ? 'accepted' : res.failureMessage}`);
    let r = await settle(robotID);
    check(Math.abs(r.position.x - before.position.x - 1) < 0.05, `moved forward to ${where(r)}`);
    res = await api('robot:move', { robotID, command: 'rotate', angle: 90 });
    check(res.success, `robot:move rotate 90° -> ${res.success ? 'accepted' : res.failureMessage}`);
    r = await settle(robotID);
    check(Math.abs(r.orientation - 90) < 1, `turned to ${where(r)}`);
    res = await api('robot:move', { robotID, command: 'rotate', angle: -90 });
    r = await settle(robotID);
    res = await api('robot:move', { robotID, command: 'backward', distance: 1 });
    check(res.success, `robot:move backward 1 m -> ${res.success ? 'accepted' : res.failureMessage}`);
    r = await settle(robotID);
    check(Math.abs(r.position.x - before.position.x) < 0.05, `moved back to ${where(r)}`);
    await api('robot:move', { robotID, command: 'forward', distance: 5 });
    await sleep(500);
    res = await api('robot:move', { robotID, command: 'stop' });
    const stopped = (await get(robotID));
    check(res.success && !stopped.activeMove, `robot:move stop (part way through 5 m) -> stopped at ${where(stopped)}`);

    console.log('\n3. Teleop switched OFF during a move: the server stops it');
    await api('robot:move', { robotID, command: 'forward', distance: 5 });
    await sleep(500);
    await api('teleop:set', { enabled: false });
    const cut = await get(robotID);
    await sleep(800);
    const later = await get(robotID);
    check(!cut.activeMove && cut.state !== 'Moving' && later.position.x === cut.position.x, `stopped at ${where(cut)} and stayed there (${cut.state})`);
  } catch (err) {
    failures++;
    console.error('ERROR:', err.message);
  } finally {
    try {
      if (original !== undefined) await api('teleop:set', { enabled: original });
      if (robotID) await api('robot:delete', { robotID });
      if (original !== undefined) console.log(`\nTeleop put back to ${original ? 'ON' : 'OFF'}${robotID ? `, ${robotID} deleted` : ''}.`);
      else console.log('\nNothing was changed on the server (teleop:get got no answer: is it an older server without Teleop?).');
    } catch (err) { console.error('Clean-up failed:', err.message); }
    console.log(failures ? `${failures} check(s) FAILED.` : 'All checks passed.');
    socket.close();
    process.exit(failures ? 1 : 0);
  }
});
