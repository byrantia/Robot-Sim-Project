# Generalised Robot Simulator — API Connection & Reference Guide

**Project:** Autovex generalised robot simulator  
**Verified source:** (`server.js`, `src/engine.js`, `src/protocol.js`, `public/api.js`)  
**Reference updated:** 16 December 2026  
**Scope:** 33 implemented Socket.IO command events; 2 monitoring subscription commands; 1 monitoring event stream; 9 general live event types; HTTP map endpoints.  
**Purpose:** How an external program connects, what to send to each API, what it does, and what it returns.

> **Important:** This document describes the project's **generalised simulator API**

---

## 1. Connect to the simulator

### Requirements

- Node.js **18 or later**.
- Start the simulator in its project directory with `npm install` followed by `npm start`.
- The default Socket.IO / dashboard address is **`http://localhost:3000`**. By default the server binds to `127.0.0.1` (localhost).
- For an external JavaScript client, install **`socket.io-client`** in that client's project if it is not already available. In the simulator project, `npm install` includes it as a development dependency.
- Navigation requires a NavGraph to be imported first. The dashboard's Open Map / Map Selector / Apply Map controls can import it, or use `POST /api/map/import`.

### Smallest working external client

Save this as `api_example.js` **inside the simulator project folder**, then run `node api_example.js`.

```js
const { io } = require('socket.io-client');

const socket = io('http://localhost:3000', {
  reconnection: false,
  auth: { client: 'api-example' }
});

const api = (event, data = {}) => socket.timeout(5000).emitWithAck(event, data);

socket.on('connect', async () => {
  console.log('Connected:', socket.id);
  try {
    const maps = await api('map:list');
    console.log('map:list response:', maps);

    const robots = await api('robot:list');
    console.log('robot:list response:', robots);
  } catch (error) {
    console.error('API transport error:', error.message);
  } finally {
    socket.disconnect();
  }
});

socket.on('connect_error', (error) => {
  console.error('Could not connect:', error.message);
  socket.disconnect();
});
```

### Standard acknowledgement format

Every implemented **Socket.IO command** returns an acknowledgement. Always check `success` before accessing `data`.

```js
// Successful command (data may be omitted for commands with no payload)
{ success: true, data: { /* result */ } }

// Rejected command
{ success: false, failureCode: 1002, failureMessage: 'No robot robot_99.' }
```

**A client-side timeout is not the same as a backend rejection.** A missing acknowledgement does not prove the backend did not execute the command. For potentially state-changing commands, verify using `robot:get` / `task:get` if the reply is lost.

### Recommended order for a first navigation test

1. Call `map:list` to see which JSON maps exist, then load a map via the dashboard or HTTP import.
2. Call `map:get` and `location:list` to check the active map and available POIs.
3. Create a robot with `robot:create`, or find an existing ID with `robot:list`.
4. Call `robot:goto` using a POI's `name` and, preferably, its `level`.
5. Watch `task:update` / `robot:update`, or query `task:get` / `robot:get`.

**Example Go To (after a map and robot exist):**

```js
const result = await api('robot:goto', {
  robotID: 'robot_1',
  location: 'L5A DLDO',
  level: '0#0#L5' // example from the SJH map; check location:list for your map
});

if (!result.success) console.error(result.failureCode, result.failureMessage);
else console.log('Created and started:', result.data.taskID, result.data.status);
```

`robot:goto` works when the robot is **Idle, Charging, or Completed** and has no active task. It does not require Teleop ON.

---

## 2. At-a-glance: all 33 implemented command APIs

Conventions: **Required** means fields you must put inside the event's payload object. **Optional** means supported fields you may omit. An empty `{}` is valid for events with no required fields. All parameter names are **case-sensitive**.

### 2A. Robot creation, information and configuration (10 commands)

| Event | Required payload fields | Optional payload fields | Purpose / reply (`data`) |
|---|---|---|---|
| `robot:create` | None | `name`, `speed`, `sensorRange`, `maxDetour`, `runtime`, `battery`, `startPosition` | Create a robot. Reply: complete robot object including generated `robotID`. |
| `robot:list` | None | None | Get all robots. Reply: array of robot objects. |
| `robot:get` | `robotID` | None | Get full robot details, including level, position, orientation, battery, faults, current task, route and movement state. |
| `robot:status` | `robotID` | None | Lightweight status only. Reply: `{ robotID, state }` **(does not contain battery/errors)**. |
| `robot:configure` | `robotID`, `fields` | Supported keys inside `fields`: `name`, `speed`, `sensorRange`, `maxDetour`, `runtime`, `battery`, `orientation` | Update robot configuration. Reply: full updated robot. Heading can only be adjusted when stationary/available. |
| `robot:delete` | `robotID` | None | Delete robot and associated task records. Robot must have no active task. Reply: `success`, usually no `data`. |
| `robot:position` | `robotID` | None | Get position. Reply: `{ robotID, level, position, orientation }`. |
| `robot:path` | `robotID` | None | Get current path/progress. Reply: `{ robotID, route, routeIndex, routeProgress }`. |
| `robot:localize` | `robotID`, `position: { x, y }` | `orientation`, `level` | Reposition/relocalise a robot. Reply: updated robot. If idle, it **also updates its saved reset start position**. |
| `robot:obstacles` | `robotID` | None | List simulated obstacles intersecting the remaining route. Reply: `{ robotID, obstacles: [...] }`. |

### 2B. Robot control, Teleop, safety and faults (8 commands)

| Event | Required payload fields | Optional payload fields | Purpose / reply (`data`) |
|---|---|---|---|
| `robot:start` | `robotID` | None | Resume a paused robot/job/manual move, or clear an applicable Error/Completed state. Reply: robot object. **Not** the global simulation start command. |
| `robot:stop` | `robotID` | None | Pause an active job or manual move at its current position; it may later be resumed with `robot:start`. Reply: robot object. **Not** task cancellation. |
| `robot:emergency-stop` | `robotID` | None | Hard-stop robot, end its running job as Failed, clear movement and put robot into Error. Works with Teleop ON or OFF. Reply: robot object. |
| `robot:fault` | `robotID`, `type`; plus `severity` or `active` according to type | None | Inject or clear a simulated motor, wheel, sensor or map fault. Reply: updated robot. Details below. |
| `teleop:get` | None | None | Check whether manual driving is globally enabled. Reply: `{ enabled: boolean }`. |
| `teleop:set` | `enabled` (boolean) | None | Turn Teleop ON/OFF globally; OFF ends manual moves. Reply: `{ enabled }`. |
| `robot:move` | `robotID`, `command`; `distance` for `forward`/`backward`; `angle` for `rotate` | None | Manual forward/backward/rotation/stop. Requires Teleop ON and an available robot. Reply: robot object. |
| `robot:goto` | `robotID`, `location` | `level`, `lift` | **One-step autonomous Go To:** creates a job, plans a route and immediately starts it. Reply: task object (usually `Running`). |

### 2C. Task lifecycle and navigation (4 commands)

| Event | Required payload fields | Optional payload fields | Purpose / reply (`data`) |
|---|---|---|---|
| `task:assign` | `destination` | `robotID`, `level`, `lift`, `taskID` | Create a **Queued** job; does not move the robot. Reply: task object. `robotID` reserves it for that robot. |
| `robot:navigate` | `robotID`, `taskID` | None | Start an existing Queued job, provided the robot is available and a route exists. Reply: Running task object. |
| `task:get` | `taskID` | None | Retrieve one task, including status, timing, destination, steps, note, outcome and errors. |
| `task:cancel` | `taskID` | `reason`, `failureCode` (integer) | Cancel an unfinished task; its status becomes `Failed` with a cancellation outcome. Reply: updated task. |

### 2D. Obstacles (3 commands)

| Event | Required payload fields | Optional payload fields | Purpose / reply (`data`) |
|---|---|---|---|
| `obstacle:add` | `level`, `x`, `y` | `radius` (default 0.5 m) | Add a circular obstacle. Reply: object with generated `obstacleID`. |
| `obstacle:list` | None | None | List all obstacles. Reply: array of obstacle objects. |
| `obstacle:remove` | `obstacleID` | None | Remove one obstacle. Reply: success, normally no `data`. |

### 2E. Maps and locations (4 commands)

| Event | Required payload fields | Optional payload fields | Purpose / reply (`data`) |
|---|---|---|---|
| `map:list` | None | None | List `.json` files in the server's `data/` folder. Reply: `{ maps: [{ name, edited }] }`. **Does not load a map.** |
| `map:get` | None | None | Get **active map summary**: `site`, `levels` (counts, etc.) and `lifts`. Needs an imported map. Not the full JSON map. |
| `location:list` | None | `level` | Get valid named POIs/charging places for the active map. Reply: `{ locations: [{ name, level, nodeID, x, y, charger }] }`. |
| `map:level-order` | `levels` (array of all level names, in chosen order) | None | Reorder active map floors and update corresponding z values. Reply: map summary. |

### 2F. Global simulation controls (4 commands)

| Event | Required payload fields | Optional payload fields | Purpose / reply (`data`) |
|---|---|---|---|
| `sim:reset` | None | None | Reset robots to saved start positions, clear jobs/faults/movement, recharge batteries. **Keep** active map, obstacles and Teleop setting. |
| `sim:start` | None | None | Start the global simulation clock. Reply: `{ state: 'running' }`. |
| `sim:resume` | None | None | Resume/start the global simulation clock, preserving existing robots/tasks. Reply: `{ state: 'running' }`. |
| `sim:pause` | None | None | Freeze the global simulation clock without deleting jobs or positions. Reply: `{ state: 'paused' }`. |

**Count:** 10 + 8 + 4 + 3 + 4 + 4 = **33 command APIs**.

---

## 3. Payload examples and validation rules

### Create a robot

```js
await api('robot:create', {
  name: 'Robot 1',
  speed: 0.5,            // metres per second; must be > 0
  sensorRange: 2,       // metres; must be > 0
  maxDetour: 5,         // metres; must be >= 0
  runtime: '8 h',       // or positive seconds (e.g. 28800)
  battery: 100,         // 0..100
  startPosition: {
    level: '0#0#L1',     // existing level if a map is loaded
    x: -4.4301,
    y: 11.79,
    orientation: 90      // degrees
  }
});
```

Defaults when omitted: `speed: 0.5`, `sensorRange: 2`, `maxDetour: 5`, `runtime: 8 hours`, `battery: 100`, `position x/y: 0`, and `orientation: 0`. If a map exists and no level is provided, the robot uses the map's first level. A robot created at a charging location can start in state **`Charging`**, not `Idle`. A map is needed for useful navigation, but `robot:create` itself is able to create a robot without a map.

### Update configuration and heading

```js
await api('robot:configure', {
  robotID: 'robot_1',
  fields: { speed: 0.8, sensorRange: 3, orientation: 180 }
});
```

Allowed `fields` keys: `name` (nonempty text), `speed` (>0), `sensorRange` (>0), `maxDetour` (>=0), `runtime` (valid positive duration), `battery` (0–100), `orientation` (finite degree number). Heading is normalised to the simulator's approximately −180° to +180° convention. Manual heading changes are rejected while the robot is moving, has an active job, is Offline, or is otherwise unavailable. **Changing heading via `robot:configure` does not change the saved starting orientation.**

### Manual Teleop

```js
await api('teleop:set', { enabled: true });
await api('robot:move', { robotID: 'robot_1', command: 'forward', distance: 1 });
await api('robot:move', { robotID: 'robot_1', command: 'backward', distance: 0.5 });
await api('robot:move', { robotID: 'robot_1', command: 'rotate', angle: 90 }); // positive = left
await api('robot:move', { robotID: 'robot_1', command: 'stop' });
await api('teleop:set', { enabled: false });
```

`robot:move` accepts only `forward`, `backward`, `rotate` and `stop`. Forward/backward distances must be positive numbers in metres. Rotation angle must be nonzero degrees; negative turns right. Teleop is simulator-wide, not per-robot. While Teleop is OFF, `robot:move` is rejected with `1008`. Starting a job uses autonomous navigation instead and does not require Teleop.

**Known Version 19 issue:** after `robot:stop` pauses a manual move, a new `robot:move` forward/backward/rotate can override that paused move without calling `robot:start`. This is a confirmed backend pause-state bug to fix; this guide records actual behaviour, not the desired behaviour.

### Pause versus cancel versus emergency stop

```js
await api('robot:stop', { robotID: 'robot_1' });      // pause an active task/move
await api('robot:start', { robotID: 'robot_1' });     // resume it
await api('task:cancel', { taskID: 'task_1' });        // end a task (Failed/Cancelled)
await api('robot:emergency-stop', { robotID: 'robot_1' }); // hard stop; Error
```

- **`robot:stop`** is a pause, not a delete or cancellation.
- **`task:cancel`** operates on a task ID, not directly on a robot ID.
- **`robot:emergency-stop`** is the hard-stop control; clearing the resulting Error state typically involves `robot:start` when appropriate and when no blocking fault remains.
- **`sim:pause`** pauses the entire simulation clock and should not be confused with `robot:stop`.

### Go To versus Assign Job

```js
// Immediate Go To: task creation + navigation in ONE request
const direct = await api('robot:goto', {
  robotID: 'robot_1',
  location: 'L5A DLDO',
  level: '0#0#L5',
  // lift: '1' // optional; must match a real lift ID in map:get
});

// Two-step workflow: task creation, then explicit start
const queued = await api('task:assign', {
  robotID: 'robot_1',
  destination: 'L5A DLDO',
  level: '0#0#L5'
});
if (queued.success) {
  const started = await api('robot:navigate', {
    robotID: 'robot_1',
    taskID: queued.data.taskID
  });
  console.log(started);
}
```

These are **alternative** examples: do not run both against the same already-busy robot at once. `task:assign` can create multiple Queued task records, but `robot:navigate` accepts only one **active** task per robot. A second `robot:goto` while the first is active will be rejected; the internally created second task is marked Failed rather than left Queued. For an invalid POI, the request fails before task creation. Tasks have statuses such as `Queued`, `Running`, `Waiting`, `Completed`, `Failed`.

**POI names are map-specific.** Use `location:list` rather than assuming `'L5A DLDO'` exists on every map. Supply `level` when names might repeat on multiple floors. If `lift` is omitted, the route planner can select an available lift connection; if supplied, the lift must serve the relevant floors.

### Inject and clear faults

```js
// Motor/wheel: severity 0..100; 0 clears, 100 prevents movement
await api('robot:fault', { robotID: 'robot_1', type: 'motor', severity: 50 });
await api('robot:fault', { robotID: 'robot_1', type: 'motor', severity: 0 });

// Sensor/map: active boolean; false clears
await api('robot:fault', { robotID: 'robot_1', type: 'sensor', active: true });
await api('robot:fault', { robotID: 'robot_1', type: 'sensor', active: false });
await api('robot:fault', { robotID: 'robot_1', type: 'map', active: true });
await api('robot:fault', { robotID: 'robot_1', type: 'map', active: false });
```

Fault meanings: motor/wheel reduce speed; severity 100 can stop the robot in Error; sensor faults disable obstacle/wall sensing; map faults can make the robot use the wrong floor's map after a lift journey. Check `robot:get` for `faults` and `state`.

### Obstacles and location lists

```js
const places = await api('location:list', { level: '0#0#L1' });
const added = await api('obstacle:add', { level: '0#0#L1', x: 2, y: 3, radius: 0.6 });
const allObstacles = await api('obstacle:list');
if (added.success) await api('obstacle:remove', { obstacleID: added.data.obstacleID });
```

### Battery and charging status

```js
const status = await api('robot:status', { robotID: 'robot_1' });
const full = await api('robot:get', { robotID: 'robot_1' });
if (status.success) console.log(status.data.state); // possibly 'Charging'
if (full.success) console.log(full.data.battery, full.data.faults);
```

`robot:status` returns **only** `robotID` and `state`. Use `robot:get` for battery and fault details. Charging places can appear in `location:list` with `charger: true`. `robot:return-to-dock` is **not implemented**; `robot:goto` can instead target an existing charger location. A robot that reaches a charging place recharges according to the simulator's simplified charging behaviour.

### Reset the simulation

```js
await api('sim:pause');  // freezes all movement
await api('sim:resume'); // resumes the clock
await api('sim:reset');  // resets robots/jobs/faults, retains obstacles and Teleop ON/OFF
```

Dashboard refresh and active map replacement are intentionally designed to reset simulation state. `robots:snapshot` is a **live broadcast**, not a saved snapshot file or restore API.

---

## 4. Map files and HTTP endpoints (separate from Socket.IO)

Version 19's Map Selector uses existing Socket.IO `map:list` **plus** HTTP file retrieval and import. The server exposes these HTTP routes:

| HTTP method / path | Request | What it does | Response |
|---|---|---|---|
| `POST /api/map/import` | JSON body containing a valid NavGraph (limit 50 MB) | Parse and **apply** NavGraph to backend; clears robots/tasks and resets map-dependent state. | Standard `{ success, data }` or 400 + failure object. |
| `GET /api/default` | None | Find a default normal `.json` file inside `data/`. | `{ file: 'filename.json' }` or a 404 failure. |
| `GET /:name` | URL-encoded allowed `.json` filename | Retrieve the raw JSON file from `data/`. | File contents. |
| `PUT /:name` | Raw JSON text body; filename must end `_edited.json` (limit 50 MB) | **Save** edited map to disk; does **not** apply it to running simulation. | `{ success: true }` or an error. |

**Switching maps with existing interfaces:**

```js
const BASE = 'http://localhost:3000';
const maps = await api('map:list');
if (!maps.success) throw new Error(maps.failureMessage);

const filename = maps.data.maps[0]?.name; // choose the desired filename in a real app
if (!filename) throw new Error('No maps in data/');

const fileReply = await fetch(`${BASE}/${encodeURIComponent(filename)}`);
if (!fileReply.ok) throw new Error('Could not read ' + filename);
const navGraph = await fileReply.json();

// Warning: this applies a new map and resets existing robots/tasks.
const importReply = await fetch(`${BASE}/api/map/import`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(navGraph)
});
console.log(await importReply.json());
```

**Save ≠ Apply:** `PUT /:name` writes a file; `POST /api/map/import` replaces the active backend map. In the UI, confirm before switching because existing robot/job state will be reset. The HTTP map import is also included in the backend API trace logs.

**Filename rule:** the server accepts filenames made from letters, digits, underscore, space, period, parentheses and hyphen, ending in `.json`. The save endpoint requires `_edited.json` specifically.

---

## 5. Additional monitoring API introduced in Version 17

These are **not new robot-control commands**. They allow a dashboard/debugger to see commands from external Socket.IO clients.

| Event | Direction | Payload needed | Purpose / response |
|---|---|---|---|
| `api:trace:subscribe` | Client → server, with acknowledgement | None / `{}` | Subscribe this client to API traces. Reply: `{ success: true, data: { clientID, history } }`, with recent history (up to 200 records). |
| `api:trace` | Server → subscribed client | N/A (listen, do not emit) | Live trace: `{ id, at, ms, client, event, payload, reply }`. Shows the backend-observed request and response. |
| `api:trace:unsubscribe` | Client → server, with acknowledgement | None / `{}` | Stop receiving tracing events. Reply: `{ success: true }`. |

**Example monitoring client:**

```js
socket.on('api:trace', (trace) => {
  console.log(trace.client?.name, trace.event, trace.payload, trace.reply);
});

const sub = await api('api:trace:subscribe');
if (sub.success) console.log('Historical events:', sub.data.history.length);

// Later: await api('api:trace:unsubscribe');
```

Trace records include frontend and external clients and (for imports) HTTP map operations. Subscribe/unsubscribe themselves are excluded from traces to avoid recursive monitoring. Secret-looking fields are masked, but **subscriptions currently have no access control**: keep this development server on localhost or a trusted network. The dashboard's Faults Network/API Console can display these traces.

The included Version 19 test file is `test_api/api_trace_test_34_35_36.js`. No update to the original 33 robot-control test scripts is necessary to use tracing.

---

## 6. Live events (server → client; no command needed)

Listen with `socket.on('event:name', callback)`; these are broadcasts, **not** API calls that you send expecting an acknowledgement.

| Live event | Typical payload | Meaning |
|---|---|---|
| `robots:snapshot` | Array of robots | Current robot list on connection/reset/change; **not persistent storage**. |
| `robot:update` | Robot object (sometimes shorter while moving) | Robot position, state or configuration changed. |
| `task:update` | Task object | Task created or its status/outcome changed. |
| `task:removed` | `{ taskID, robotID }` | Task removed, e.g. associated robot deleted. |
| `obstacles:snapshot` | Array of obstacles | Obstacle list changed, or initial snapshot. |
| `collision:event` | `{ robotIDs, type, obstacleIDs, response, message, level, position }` | Obstacle, wall or robot interaction. |
| `map:loaded` | Active map summary | New NavGraph applied. |
| `sim:state` | `'running'`, `'paused'` or `'reset'` | Simulation clock/reset state changed. |
| `teleop:update` | `{ enabled: boolean }` | Teleop setting changed. |

On connection the server also sends the current robot snapshot, obstacle snapshot, Teleop state, sim state and existing tasks.

```js
socket.on('robot:update', (robot) => console.log('Robot changed:', robot));
socket.on('task:update', (task) => console.log('Task:', task.taskID, task.status));
socket.on('collision:event', (event) => console.log('Collision:', event.message));
```

---

## 7. Common error codes

| Failure code | Meaning / likely cause |
|---|---|
| `1001` | Invalid/missing field, invalid value or unacceptable request. |
| `1002` | Robot not found. May happen after map switch/reset or incorrect ID. |
| `1003` | Task not found. |
| `1004` | Robot unavailable / wrong state, busy, paused, faulty, etc. |
| `1006` | API exists only as a Not Implemented stub. |
| `1008` | Teleop OFF: `robot:move` not allowed. |
| `1099` | Server-side internal exception. |
| `2002` | Destination name/node ID not recognised on active map. |
| `2003` | No valid route found to destination. |
| `2004` | No NavGraph imported. |
| `2005` | Obstacle ID not found. |
| `3005` | Emergency stop ended task. |
| `3006` | Task cancelled. |
| `3007` | Battery empty / robot Offline. |

If a command fails, print both `failureCode` and `failureMessage`. Do not assume a failure code reveals the entire reason: the detailed message gives the actionable context.

### Basic troubleshooting

| Symptom | What to check |
|---|---|
| `ECONNREFUSED` | Is `npm start` running at `http://localhost:3000`? |
| `robot:get` returns 1002 | Run `robot:list`; map switching and dashboard refresh may clear robots. |
| `robot:goto` returns 2002 | Run `location:list` and use exact `name` and `level`. |
| `robot:goto` returns 1004 | Use `robot:get` to check `state` and `activeTask`. `Charging` is an allowed starting state. |
| Go To returns Running but does not move | Query `sim:state` live update or run `sim:resume` if paused; check faults, collisions and route. |
| `robot:move` returns 1008 | Call `teleop:set` with `{ enabled: true }`. |
| Heading UI differs from backend | Confirm `robot:configure` sends `{ fields: { orientation: ... } }` and inspect `robot:get`. |
| Map selector lists files but Go To cannot find destination | `map:list` lists files only; make sure the chosen map was actually **imported**. |
| Browser API Console misses external calls | Make sure `api:trace:subscribe` succeeded and listener is active. |

---

## 8. Events that are NOT implemented

These handlers explicitly return failure code **`1006`** rather than performing an action:

- `robot:pause` — use `robot:stop` to pause an active move/task instead.
- `robot:return-to-dock` — not built; use `robot:goto` to a valid charging POI if appropriate.
- `test:list`, `test:run`, `test:get` — not built and outside the approved Version 1 testing scope.

The implemented `sim:start` event exists, even though it is not mandatory in the user's Version 1 requirements.

---

## 9. Existing test scripts and safe verification

In Version 19, the simulator's `test_api/` directory has 33 original one-event scripts, plus the tracing test `api_trace_test_34_35_36.js` covering the three trace-related events. You can run one script at a time after starting the server and creating the necessary test state.

```bash
npm install
npm start
# In a second terminal, with the appropriate map/robot prepared:
node test_api/robot_goto_24.js
node test_api/api_trace_test_34_35_36.js
```

Run `npm test` for the project's automated suite. Some tests in `test_api/` intentionally alter robot state, add faults or obstacles, pause the simulation, etc.; they are not all safe to run indiscriminately against an important active test session. Always review each test's editable input values before running it.

**Connection shortcut:** see the accompanying `Robot_Simulator_API_Quick_Test_v19.js` to test an arbitrary implemented command by editing only `EVENT` and `PAYLOAD`. It defaults to the read-only `map:list` event.

---

## 10. Design boundaries / future enhancements

- **Map:** NavGraph JSON, current map loaded into server memory.
- **Robot state:** Live in-memory simulation; browser refresh/active-map changes intentionally reset in this project.
- **`robots:snapshot`:** An event that sends current robots, **not** a save-to-disk snapshot function.
- **Job queue:** The engine permits multiple **Queued** task records, but each robot runs only one active job at a time. It does **not** implement automatic task queue scheduling for Version 1.
- **Charging/errors:** Exposed via `robot:get` / `robot:status` / `task:get` / collision events rather than consolidated specialised endpoints.
- **Manufacturer SDKs:** Features intentionally generalised; event names are not guaranteed to match a real Pudu or OrionStar SDK.
- **Known pause bug:** See Section 3's note about paused Teleop moves, pending correction in Version 19.
- **Access control:** Command and trace interfaces are for trusted local development; no production authentication system is present.

**Source of truth:** if an API changes after Version 19, update this guide and its tests from the actual `server.js` handlers and `src/engine.js` implementations. Do not rely on the older Version 12 guide for current `robot:configure` or tracing behaviour.
