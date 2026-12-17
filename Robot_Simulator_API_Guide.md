# Generalised Robot Simulator — API Connection & Reference Guide (Version 21)

**Project:** Autovex generalised robot simulator  
**Verified source:** Version 21 (`server.js`, `src/engine.js`, `src/navgraph.js`, `src/protocol.js`, `src/importers/rmf.js`, `src/importers/yaml.js`, `src/importers/zip.js`, `public/api.js`, `public/index.html`)  
**Reference updated:** 17 December 2026  
**Scope:** 33 implemented Socket.IO robot/simulation command events; 2 tracing subscription commands; 1 trace event stream; 9 other live event types; HTTP NavGraph and Open-RMF import endpoints.  
**Purpose:** How an external program connects, what to send to each API, what it does, and what it returns.

> **Important:** This documents the project's own **generalised simulator API**. Importing an Open-RMF map does **not** mean the simulator is using Open-RMF's planner, traffic scheduler, ROS 2, or fleet adapters.

---

## 1. Connect to the simulator

### Requirements

- Node.js **18 or later**.
- Start the simulator in its project directory with `npm install` followed by `npm start`.
- The default Socket.IO / dashboard address is **`http://localhost:3000`**. By default the server binds to `127.0.0.1` (localhost).
- For an external JavaScript client, install **`socket.io-client`** in that client's project if it is not already available. In the simulator project, `npm install` includes it as a development dependency.
- Navigation requires a map to be imported first. Use **Open Map** for Robohub NavGraph JSON or supported Open-RMF ZIP/YAML/JSON. The dashboard converts RMF to NavGraph automatically, or external clients can call `POST /api/map/import-rmf`. Saved converted maps can be selected through the Map Selector.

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

1. Load a Robohub JSON or supported Open-RMF map using Open Map; or call the relevant HTTP import endpoint. `map:list` lists **saved JSON maps**, including converted RMF maps saved to `data/`, but does not list arbitrary ZIP uploads or activate a map.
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

**Known Version 21 issue (confirmed in source audit):** after `robot:stop` pauses a manual move, a new `robot:move` forward/backward/rotate can override that paused move without calling `robot:start`. This is a confirmed backend pause-state bug to fix; this guide records actual behaviour, not the desired behaviour.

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

## 4. Map import: Robohub JSON and Open-RMF (HTTP, separate from Socket.IO)

**Version 21 supports two map-import workflows and one internal navigation representation.** Once imported, `robot:goto`, `task:assign`, `robot:navigate`, `robot:move`, `map:get` and `location:list` behave the same regardless of the source map type.

| Feature | Robohub NavGraph JSON | Supported Open-RMF map |
|---|---|---|
| Uploaded file | `.json` (plain NavGraph, `{ navGraph }`, or a `sites` backup) | ZIP containing building YAML and images; standalone building YAML; compatible RMF building JSON or generated RMF nav graph |
| Source navigation data | `graphs` → nodes with `pose`, `branches` and `locationName` | `levels`, `vertices`, `lanes`, `graph_idx`, lift and map metadata |
| Server conversion | Directly parsed with `parseNavGraph()` | `convertRmf()` transforms RMF data into a compatible NavGraph; then `parseNavGraph()` validates it |
| Floor-plan background | Existing NavGraph overlays | Extracted from ZIP and embedded as overlays if a compatible PNG and alignment are available |
| HTTP import | `POST /api/map/import` | `POST /api/map/import-rmf` |
| Routing after import | Existing simulator planner and traffic manager | **Exactly the same existing simulator planner and traffic manager** |

**Important distinction:** This is **RMF map compatibility**, not execution of the actual Open-RMF path planner or ROS 2 traffic negotiation. No separate `rmf:goto` or `rmf:navigate` API exists.

### 4A. All map-related HTTP endpoints

| HTTP endpoint | Required request | Behaviour / response |
|---|---|---|
| `POST /api/map/import` | JSON NavGraph body; limit 50 MB | Validates and applies an existing NavGraph. Replaces the active map and resets robots/tasks. Response: standard `{ success, data: mapSummary }`, or HTTP 400 with a failure envelope. |
| **`POST /api/map/import-rmf` — new in Version 21** | Raw RMF ZIP, YAML, or supported RMF JSON as request body; limit 60 MB | Converts and validates RMF input. With no `dryRun`, applies it and resets simulation state. Response: `{ success, data: { applied, savedAs, warnings, report, map? } }`, or HTTP 400 with `failureCode: 1001`. |
| `GET /api/default` | None | Returns a default normal JSON filename from `data/`: `{ file }`. |
| `GET /:name` | URL-encoded valid `.json` filename | Retrieves a JSON map saved under `data/`. |
| `PUT /:name` | Raw JSON text; filename must end `_edited.json`; limit 50 MB | **Saves** edited JSON to disk but **does not apply** it to the current simulator. |

**RMF HTTP query parameters** (for `POST /api/map/import-rmf`):

| Query | Required? | What it does |
|---|---|---|
| `filename=CGH_rmf.zip` | No | Labels the uploaded file for diagnostics. Map detection uses file **contents**, not just the name. |
| `dryRun=1` | No | Convert and validate; **do not apply** the converted map. The response includes `data.map` so the frontend can preview it. |
| `saveAs=CGH_rmf.json` | No | Writes the converted JSON map to `data/`, making it visible via `map:list`. |
| `overwrite=1` | No | Permits `saveAs` to replace a saved map with the same filename. Without this, an existing file causes an error. |
| `graph=0` | No | Selects one RMF navigation graph (`graph_idx`) if the source contains several. The default is generally graph 0. |

**Important `dryRun` clarification:** `dryRun=1` means **do not apply** the map to the active simulation. If `saveAs` is also provided, Version 21 **still writes the converted JSON to disk**. For a true no-side-effects preview, omit `saveAs`.

### 4B. Import a Robohub NavGraph JSON

```js
const BASE = 'http://localhost:3000';
const fs = require('node:fs');
const jsonText = fs.readFileSync('SJH.json', 'utf8'); // use your real file name

const response = await fetch(`${BASE}/api/map/import`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: jsonText
});
const result = await response.json();
if (!result.success) throw new Error(result.failureMessage);
console.log('Loaded levels:', result.data.levels.map(l => l.name));
```

This directly loads the NavGraph. It does not need RMF conversion.

### 4C. Import an Open-RMF ZIP directly

The browser **Open Map** button detects supported RMF inputs, previews the conversion, asks for confirmation, and applies the resulting NavGraph. It optionally saves a converted copy in `data/` for the Map Selector.

An external Node.js program can do the same:

```js
// Node.js 18+. Put this inside an async function or use an async main().
const fs = require('node:fs');
const BASE = 'http://localhost:3000';
const zip = fs.readFileSync('CGH_rmf.zip'); // or test_rmf.zip

// Step 1: Preview without applying or saving anything.
const previewResponse = await fetch(
  `${BASE}/api/map/import-rmf?dryRun=1&filename=CGH_rmf.zip`,
  { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: zip }
);
const preview = await previewResponse.json();
if (!preview.success) throw new Error(preview.failureMessage);
console.log('Building:', preview.data.report.building);
console.log('Levels:', preview.data.report.levels);
console.log('Warnings:', preview.data.warnings);
console.log('Applied?', preview.data.applied); // false

// Step 2: Apply to the active simulator and save reusable JSON to data/.
// WARNING: application resets existing robots and tasks.
const applyResponse = await fetch(
  `${BASE}/api/map/import-rmf?filename=CGH_rmf.zip&saveAs=CGH_rmf.json&overwrite=1`,
  { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: zip }
);
const applied = await applyResponse.json();
if (!applied.success) throw new Error(applied.failureMessage);
console.log('Applied:', applied.data.applied);
console.log('Saved file:', applied.data.savedAs);
```

`dryRun=1` returns the converted `data.map`; a successful normal import returns `report`, `warnings`, `applied`, and `savedAs` (if requested), plus active map-summary fields. Errors are reported using the same API failure format, generally HTTP 400 with failure code `1001`.

### 4D. What the RMF importer converts

| RMF source information | How Version 21 handles it |
|---|---|
| Building levels and coordinates | Converts `reference_image` coordinates using documented calibration, or uses `cartesian_meters` directly; refuses unknown essential scale rather than guessing. |
| Navigation vertices and lanes | Turns valid vertices into NavGraph nodes and supported lane connections into NavGraph branches. |
| Multiple RMF graphs | Converts one chosen `graph_idx` at a time; does not mix fleet graphs. |
| Named waypoints | Exposes recognised destinations through `location:list`. |
| Charging waypoints | Preserves supported charger information for simulator charging behaviour. |
| Lifts | Converts supported lift stops and floor connections; cannot invent a second floor where the source has only one. |
| Floor-plan PNGs | Embeds supported images in NavGraph overlays with the map transform so the background can be displayed. |
| Conversion warnings | Returns `warnings` and `report` for the frontend and test scripts to inspect. |

**Known RMF limitations:** One-way lanes are rejected unless a safe equivalent two-way representation exists. Unsupported or unrepresentable features such as lane speed limits, orientation constraints, certain door/door-lift interactions, mutex groups, unsupported geographic coordinates, and Open-RMF scheduling/task dispatch are not simulated as full RMF behaviour. Missing or incompatible floor-plan images can cause a warning and a map without a background; invalid navigation geometry can cause import rejection. Consult `README.md` for the complete limitation list.

### 4E. Switch among maps already saved on the server

`map:list` is a Socket.IO call that lists **JSON files in `data/`**, including converted RMF maps saved using `saveAs`. It does not itself switch maps, and it does not list ZIPs simply because they were uploaded.

```js
const maps = await api('map:list');
if (!maps.success) throw new Error(maps.failureMessage);
const filename = maps.data.maps[0]?.name; // select the desired saved JSON
if (!filename) throw new Error('No maps in data/');

const fileReply = await fetch(`${BASE}/${encodeURIComponent(filename)}`);
if (!fileReply.ok) throw new Error('Could not read ' + filename);
const navGraph = await fileReply.json();

const imported = await fetch(`${BASE}/api/map/import`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(navGraph)
}).then(r => r.json());
if (!imported.success) throw new Error(imported.failureMessage);
```

**Save is not Apply.** `PUT /:name` only saves edited JSON. Importing or applying a new map intentionally resets the simulation. Neither operation saves/restores robots and tasks as persistent snapshots.

**Filename rules:** Saved map names may contain letters, digits, `_`, spaces, `.`, `(`, `)`, and `-`, and must end in `.json`. Only the editor's `PUT /:name` route specifically requires `_edited.json`.

---

## 5. Additional monitoring API introduced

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

Trace records include frontend and external clients and (for imports) HTTP map operations. Subscribe/unsubscribe themselves are excluded from traces to avoid recursive monitoring. Secret-looking fields are masked, but **subscriptions currently have no access control**: keep this development server on localhost or a trusted network. The dashboard's Network/API Console under Faults can display these traces.

The included Version 21 tracing test file is `test_api/api_trace_test_34_35_36.js`. No update to the original 33 robot-control test scripts is necessary to use tracing.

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

---

## 9. Version 21 compatibility and verification

- The existing **33 robot-control/simulation Socket.IO command event contracts are unchanged** compared with Version 19; no RMF-specific robot command was added.
- The separate tracing controls remain `api:trace:subscribe`, `api:trace:unsubscribe`, and the server-to-client stream `api:trace`.
- **New HTTP endpoint:** `POST /api/map/import-rmf`. It is not a Socket.IO event, so existing `test_api` robot-control scripts do not need changing to use RMF maps.
- For `robot:goto` and `task:assign` on an RMF-derived map, use exact destination names from `location:list`, not SJH-only names such as `L5A DLDO`.
- The importer has automated fixtures for both `CGH_rmf.zip` and `test_rmf.zip`; the Version 21 RMF converter test file (`test/rmf-import.test.js`) passed **10/10** in a direct run for this guide update.
- Running `node --test test/*.test.js` in this environment reported **160 passed and 4 unable to start** because server-integration dependencies were not installed in the extracted copy. Run `npm install && npm test` locally for the complete suite. The four blocked tests should **not** be reported as application failures without running them with dependencies.
- Known paused-manual-Teleop issue remains documented in §3; this is separate from RMF import.

**RMF map compatibility does not mean Open-RMF route planning.** Both map formats still use the simulator's existing route planner, simulated lift motion and multi-robot traffic manager; ROS 2 / RMF traffic negotiation is not integrated.

