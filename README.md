# Robot simulator: Socket.IO API, simulation engine and traffic manager

## Install and run
1. Install Node.js 18 or newer (20 LTS is fine): https://nodejs.org
2. In this folder:
   ```
   npm install
   npm start
   ```
3. Open http://localhost:3000 (not the .html file directly: the page must come from the server).
4. Tests: `npm test` (no server needed).
5. Server terminal log: `LOG=all` (PowerShell: `$env:LOG='all'`) for every movement update, `LOG=off` for none.

## What to try
The page has two modes, switched at the top left: **Test** (robots, obstacles, jobs) and **Edit map** (the map itself).
A bar over the map always says what a click on the map will do.
1. Open a map with **Open map** (a nav graph JSON, or an Open-RMF map: see [Open-RMF maps](#open-rmf-maps)), or put one
   in `data/` to load it automatically. The top bar shows **● Connected**
   once the server has it. The **map selector** (between View and Open map) lists the maps in `data/` (`map:list`,
   edited ones included). Picking one asks first, then the server loads it (`POST /api/map/import`, as Open map and
   Apply map do) and the simulation starts fresh: robots, jobs and obstacles are removed. The page shows the new map
   only once the server has taken it; a file that is not valid JSON or not a nav graph, or that the server refuses,
   changes nothing and the error shows. A page reload still loads the default map (the first in `data/`).
2. In **Test** mode, press **Add robot** in the top bar, then click on the map. The bar over the map holds its name,
   speed and heading. The server creates it and gives it its ID.
3. In the **Assign job** panel on the right, choose the robot (or select it in the left panel or on the map), a
   destination (and a lift, if it is on another level), then press **Start job**, or use **Pick on map**. The page
   sends `task:assign`, then `robot:navigate`. While the robot is on a job, the panel shows the job and its route.
   **Places** (every point of interest, with a search box) is under it: click one to find it on the map.
4. **Job history**, at the bottom of the left panel, lists every job: status, robot, destination, progress, what it is
   doing now, and when it started and ended. Active jobs have Pause, Cancel and Locate buttons; a Queued job that
   could not start has Cancel, and keeps the reason. Filter Active or All; the arrow next to the title folds it away.
   A job that fails to start shows the real reason (for example "No route for robot_1 to …").
5. Click a robot's card in the left panel (the arrow on it) to open or close its details, right under the card.
   They have **Pause** / **Resume**, **Cancel** and **E-stop** while it is on a job or a move; while Teleop is ON a
   manual move has none of these there (use the Drive tab's E-stop and stop). Under them is the **Drive** tab.
   **Drive** (`robot:move`, for a robot without a job) is an arrow pad: ↑ / ↓ drive 1 m, ⟲ / ⟳
   turn 90°, and the middle button stops the move. **E-stop** is at its top left. The pad only works while **Teleop**
   (top right) is ON; then the keyboard drives the selected robot too: hold ↑ / ↓ to drive, ← / → to turn, and let go
   to stop. Teleop is a server setting for every robot and every client (see [Teleop](#teleop)): with it OFF, every
   `robot:move` is refused, stop included, and switching it OFF stops every manual move at once. E-stop, Pause /
   Resume and jobs work either way. Under the pad is **Go To**: pick a floor and a place (from `location:list`) and press **Go now** (`robot:goto`: it
   makes the job and starts it at once; one job per robot). **Assign job** stays the two-step way (`task:assign`, then
   `robot:navigate`). Under Go To, two buttons each open a panel beside the robot on the map (on whichever side has
   room, clear of the Assign job panel; X, Esc or a click elsewhere closes it):
   - **Hardware settings**: name, speed, sensor range, max detour, heading, path colour and battery (`robot:configure`).
     The heading is sent when you leave the box or press Enter (`orientation`); the robot turns only when the server
     accepts it, which it does only while the robot stands still with no job (Idle, Charging or Completed). Otherwise
     the error shows and the box goes back to its real heading.
   - **Faults**: the fault controls and **Clear all faults** (`robot:fault`), with the result of the last one; and the
     **Network / API console**: every command any client sends (see [API trace](#api-trace-who-sent-what)), with its
     payload, the server's reply (`success`, `failureCode`, `failureMessage`) and how long it took. It keeps the last 200; **Clear logs** only clears the list.
6. Press **Add obstacle** in the top bar, then click on the map. Add a second robot and send both across the same
   crossing or corridor: one waits (Waiting) and carries on by itself.
7. In **Edit map** mode, the top bar has Select & move, Add node, Connect and Delete, then Undo, Redo, Save and Apply
   map. You can drag levels into a new order in the level bar. **Esc** goes back to Select & move. A selected node's
   **Place name** makes it a place (POI) robots can be sent to; empty, it is a waypoint.
   - **Save** only writes the map to its JSON file (`<name>_edited.json`). The simulator keeps the map it has.
   - **Apply map** makes the simulator use the map as it is in the editor now, saved or not, through the same map
     import as opening a file (`POST /api/map/import`). It asks first, because it resets the simulation: every robot,
     job and obstacle is removed. "Applied to the simulator" shows only once the server has taken it; if it refuses
     the map (or cannot be reached), the reason shows in the left panel and the simulator keeps the map it had. After
     that, `map:get`, `location:list`, `robot:goto` and `robot:navigate` use the applied map.
   - Reloading the page still loads its map file again and resets the simulation, as before.
8. The button at the top left hides or shows the left panel; the arrow tab in the top right corner of the map hides
   or shows the Assign job panel.
9. Levels are in the **level bar** on the right of the map, highest at the top: click one (or use the arrow keys).
   It shows 4 levels at a time; with more, ▲ / ▼ (or the mouse wheel) scroll it. A small number shows how many
   robots are on a level. In **Edit map** mode, drag a level up or down in the bar (or Alt+↑ / Alt+↓) to change the
   order; "Order changed" shows until you Save, and Undo puts it back.
10. **View** in the top bar (left of Open map) chooses what the map shows: waypoints, place names, robot sensor
    ranges (Test mode) and the floor plan.

## Replies (draft 7.5)
`{ success: true, data }` or `{ success: false, failureCode, failureMessage }`

| Code | Meaning |
|---|---|
| 1001 | Missing or wrong field |
| 1002 / 1003 | Robot / task not found |
| 1004 | Robot not in the right state (for example it already has a job) |
| 1006 | Event is in the draft but not built yet |
| 1008 | Teleop is OFF: `robot:move` is refused |
| 2002 | Destination is not a point of interest or node on the nav graph |
| 2003 | No route to the destination |
| 2004 | No nav graph imported yet |
| 2005 | Obstacle not found |
| 3005 | Emergency stop |
| 3006 | Task cancelled |
| 3007 | Battery empty (the robot is Offline) |

These codes are placeholders (`src/protocol.js`).

## Jobs
- `task:assign { destination, level?, lift?, robotID?, taskID? }` creates a job (Queued). Nothing moves.
  With `robotID` the job is reserved for that robot.
- `robot:navigate { robotID, taskID }` gives a Queued job to the robot: it plans the route (BFS on the nav graph, by
  lift if needed) and starts driving. One active job per robot. No route: 2003, and the job stays Queued.
- `robot:goto { robotID, location, level?, lift? }` does both in one call (`location` is a point of interest name or
  node id) and replies with the Task, Running. Bad input fails before a job is made (1002, 1001, 2002, 2004). If the
  robot cannot start it (2003 no route, 1004 busy ...), the job is cancelled with that failure as its reason, so it
  is Failed ("Not started: ..."), never left Queued, and the reply is the original failure.
- `task:cancel { taskID, reason?, failureCode? }` ends a job (Failed). Without a reason it says "Cancelled
  (task:cancel)" (3006). With one, the job keeps it: "Not started: <reason>" for a Queued job, with `failureCode`.
- `location:list { level? }` gives `{ locations: [{ name, level, nodeID, x, y, charger }] }`: every point of interest
  and charging place (an unnamed charging place under its node id), in level order. 1001 for an unknown level, 2004
  with no map.
- `map:list` gives `{ maps: [{ name, edited }] }`: the `.json` files in `data/`, sorted; `edited` is true for
  `*_edited.json` (the dashboard's Save).
- Each job has `createdAt` (task:assign), `startedAt` (robot:navigate) and `endedAt`: when it was Completed or Failed
  (cancelled, emergency stop). The Tasks list shows the end time; hover over a job for the full date and how long it took.

## Teleop
Manual driving (`robot:move`) is allowed only while Teleop is ON. It is one setting on the server, for every robot and
every client, and it starts OFF when the server starts (`sim:reset` and loading a map leave it as it is).
- `teleop:get` gives `{ enabled }`. `teleop:set { enabled: true | false }` changes it and replies `{ enabled }`; anything
  but true or false fails with 1001. Every client gets `teleop:update { enabled }` when it changes (setting the value it
  already has sends nothing), and once when it connects.
- While it is OFF, every `robot:move` (forward, backward, rotate and stop, for any robot) is refused with
  `{ success: false, failureCode: 1008, failureMessage: "Teleop is OFF. robot:move commands are disabled." }`.
- Switching it OFF ends every manual move on every robot at once, a paused one too: the robot stays where it is, Idle
  (or Charging). Switching it ON again does not resume them, and neither does `robot:start`.
- It does not affect jobs (`task:assign`, `robot:navigate`, `robot:goto`), `robot:stop` / `robot:start` on a job, or
  `robot:emergency-stop`.
- The dashboard's Teleop button sends `teleop:set` and shows what the server says. `node test-robot-move.js` checks a
  running server (`SIM_URL`, default `http://localhost:3000`) from outside.

## API trace (who sent what)
The server records every command any client sends (the dashboard, a Node script, several clients at once) with its
payload, the client, the reply it acknowledged and how long it took. It sends the record only to clients that ask for it:
- `api:trace:subscribe` replies `{ clientID, history }`: this connection's id and the last 200 records (oldest first).
  From then on the client gets `api:trace` for each command: `{ id, at, ms, client: { id, name }, event, payload, reply }`.
  `api:trace:unsubscribe` stops it. Neither is itself recorded.
- `client.name` is the optional `auth: { client: 'my script' }` a client connects with (the dashboard is `dashboard`),
  otherwise null. The nav graph upload is recorded as `POST /api/map/import` with `{ bytes }` and client name `HTTP`.
- Fields named like password, token, secret, auth, credential or api key are shown as `[hidden]`; a payload or reply
  over 64 KB is shown as `{ truncated, bytes }`. The commands and their replies are unchanged.
- The dashboard's Faults callout (Drive tab) shows the records in its Network/API console, each with who sent it
  ("this page", the client name and the end of its id, or HTTP). It keeps the last 200, collects them while the callout
  is closed, and Clear logs empties only the list. A command that never reached the server (not connected, or no reply
  within 5 s) is shown once, marked page-side.

## Robot states
Idle, Moving, Waiting (working out a way past an obstacle or another robot, or in a lift), Stuck (still no way past
after a while; it keeps trying), Paused (`robot:stop`), Collision (a sensor fault: it drove into something),
Charging, Offline (battery empty), Completed, Error.

**Charging:** a robot with no job or move, standing at a charging place, is Charging instead of Idle. A charging place
is a node whose name or id has "charg" in it (for example "Charging", "Charging Point1"), and the robot must be within
0.5 m of it. That happens when it is placed or dragged there, ends a job or a `robot:move` there, or is cancelled or
reset there. A Charging robot can take a job straight away. When it drives off it is Moving, and it is Idle where it stops.

## Traffic (several robots)
`src/traffic.js` is a central Traffic Manager. Every tick it looks at every robot's route, position, speed and
priority, and decides how far along its route each robot may drive. The movement engine then moves the robot as usual,
no further than that.
- **Reservations.** A robot on a job reserves the stretch of route it will drive in the next 3 s. Reservations and
  robots always stay 1 m apart (centre to centre: 0.3 m robot radius each side plus a 0.4 m gap). A robot that drives
  only inside its own reservation cannot hit another robot.
- **Priority.** The job started first (by `robot:navigate`) goes first.
- **Crossings.** A lower-priority robot may not stop in the path a higher-priority robot will drive in the next 6 s.
  So at a crossing it waits short of it (Waiting) and carries on once the other has passed. It may still cross in one
  go when that robot is held up itself. Robots going the same way just follow each other.
- **Narrow corridors.** These are worked out from the floor plan: links with no room for two robots to pass. A robot
  in one holds it in its direction. A robot coming the other way waits 1 m before the way in.
- **Giving way.** Sometimes robots on jobs block each other. Two robots can be head-on, or several can wait in a
  ring, each for the next. If none of them has moved for 5 s, the one whose job started last gives way:
  1. It goes round the others, with the same detour or nav graph reroute used for obstacles.
  2. If it cannot, it makes way: it drives to a nearby node off their path, waits there until they have passed,
     then carries on to its destination.
  If it can do neither, the next robot in the ring tries 2 s later, and so on. All of this happens before they are
  Stuck (10 s). A Stuck robot never gives way or turns round: it stays put until you drag one of them away.
- **Going round a parked robot.** A robot with no job and not moving (Idle, Charging ...) will not move off by
  itself. After 2 s the robot whose way it is in goes round it on the floor, keeping 1 m from it, and rejoins its own
  route past it (the same detour as for obstacles). It never takes another route on the nav graph and never turns
  back. If it was placed or dragged closer than 1 m, it first steps back to 1 m, at an angle if straight back is not
  free. No room to go round (narrow corridor, walls, or more than its max detour off its route): it waits and shows
  Stuck, and you can drag one of them out of the way.
- **Waiting, not turning.** Nobody gives way to a robot that is only passing or is paused. The robot waits where it
  is, on its route, and carries on along that same route once the way is clear. If the robots it waits for have not
  moved for 10 s it shows Stuck, but it is still waiting there. You can drag a robot out of the way to help.
- **Paused robots.** A paused robot (`robot:stop`) keeps its right of way: others keep out of its path, so it can carry
  on when it is resumed. A robot waiting for a paused robot stays Waiting (never Stuck).
- `collision:event` with `type: 'robot'` reports `wait`, `resume`, `replan` and `stuck`. `robotIDs` lists the robot,
  then the robots in its way. `blockedBy` on the robot lists them too.
- `robot:move` stops 1 m short of another robot. A robot coming out of a lift waits in it while the way out is taken.

## Faults (motor / wheel / sensor / map switch failure)
`robot:fault { robotID, type: 'motor' | 'wheel', severity: 0-100 }`, or the **Motor fault** and **Wheel fault** sliders in the **Faults** callout (the Faults button on the robot's Drive tab; sent when you let go).
- **1–99 %:** the robot still works, but drives and turns slower: 40 % means 60 % of its speed. Faults multiply, so
  motor 50 % and wheel 50 % means a quarter of its speed.
- **100 %:** it cannot move.
  - It stops where it is (state Error). Its job stays on hold (Waiting) with a note saying why.
  - Other robots keep out of its way and wait for it.
  - `robot:start`, `robot:stop`, `robot:move` and `robot:navigate` are refused. `task:cancel` and
    `robot:emergency-stop` still work, and it can still be dragged by hand.
- **Lower or clear the fault** (severity 0): it carries on by itself with what it was doing, at the speed the
  faults still allow.
- **Sensor fault** (yes / no): `robot:fault { robotID, type: 'sensor', active: true | false }`, or the **Sensor fault**
  checkbox. With it the robot keeps moving but cannot sense obstacles or walls.
  - It does not slow down, stop or go round them. It drives into them and stops there, touching it: state **Collision**,
    with its job on hold (Waiting) and a `collision:event` with response `collision`.
  - **Clear collision** (`robot:start`) makes it carry on. With the fault still on and the thing still there, it drives
    into it again. Dragging it away, `task:cancel` and `robot:emergency-stop` also work.
  - On its route it can hit walls only off the nav graph's links (a detour, or the way back onto the graph), as the
    links themselves are drivable. With `robot:move` it can hit obstacles, walls and other robots.
  - Robots on jobs are still kept apart by the Traffic Manager, which does not rely on the robot's own sensors.
  - Without the fault (no) it works as normal.
- **Map switch fault** (yes / no): `robot:fault { robotID, type: 'map', active: true | false }`, or the **Map switch
  fault** checkbox. With it, when the robot comes out of a lift its map does not switch to the new floor.
  - It thinks it is at the same spot on the floor it came from. It drives the route that floor's map gives it (to
    where the destination is) on the real floor. The robot panel shows **Map in use**, and the map draws that route.
  - Its sensors still work. When a real wall or obstacle is in the way, it stops in front of it (Stuck) and does not
    reroute. If the obstacle is removed, it carries on. If nothing is in the way, it reaches the destination's spot.
  - Clear the fault (no) and the map switches: it plans again on the right floor's map and carries on. Dragging it by
    hand does not: it plans again from where it is put, still with the old floor's map.
  - Without the fault, the map switches at the lift as normal.
- The map shows an amber `!` on a slowed robot or one with a sensor fault, and a red `!` on one that cannot move.
  `sim:reset` clears all faults.

## Battery
- Every robot has a battery, **100 %** when it is created. **Runs for** is how long a full battery lasts (8 h unless
  you change it). On the page it has four boxes, days, hours, minutes and seconds: scroll the mouse wheel over a box
  (or use the arrow keys, or type a number) to change it, and the line below says how long the battery lasts. It is in
  the bar over the map when you add a robot, and in the robot's **Hardware settings** (sent when you stop scrolling). Over
  the API it is `runtime` in `robot:create` / `robot:configure`: seconds, or text such as `1 day`, `1h 30m` or
  `5 mins`.
- The battery drains steadily over that time while the simulation runs, whatever the robot is doing, except while it
  is Charging. The robot list, the robot's card (with the time left) and a small bar under each robot on the map show
  it. For testing, the **Battery** slider in Hardware settings (`battery` in `robot:configure`) sets it directly.
- **At 0 %** the robot is **Offline**. It stops where it is, its job ends as Failed (3007, "the battery ran out"), and
  it takes no commands: `robot:navigate`, `robot:move`, `robot:start`, `robot:stop`, `robot:emergency-stop` and
  `robot:fault` are refused. Other robots treat it as parked and go round it.
- **To fix it**, carry it to a charging place: on its card, press **Carry to <charging place>** (one button per
  charging place, on any level), or drag it onto one on the map. Over the API this is `robot:localize` with the
  charging place's `level` and position. It charges to **100 % at once** and comes back online
  as **Charging**, and everything works as before. Any robot that arrives at a charging place is charged to 100 %
  at once too. `sim:reset` gives every robot a full battery.

## Moving a robot by hand
Drag a robot on the map, which sends `robot:localize`.
- To another level: the **Level** dropdown in the robot's Drive tab (for a robot without a job, Offline ones too;
  not while it is moving). It is put on the nearest node there and the map follows it; then drag it where you want.
- A robot with no job just moves there, and that becomes its start point for `sim:reset`.
- A robot on a job can be moved while it is Waiting, Stuck or Paused, like pushing it out of the way in real life.
  - It plans its route again from where you drop it, and carries on (a paused robot stays paused until Resume).
  - A robot that was waiting for it carries on by itself as soon as its way is clear.
  - Its `sim:reset` start point does not change.
- Refused while the robot is driving (pause it first), in a lift, or when there is no route from the drop point.

## Open-RMF maps
**Open map** also takes Open-RMF maps: a ZIP holding a `.building.yaml` and its floor-plan images (and, optionally, a
fleet `config.yaml` with `reference_coordinates`, or an RMF export JSON with `referenceCoordinates`), a
`.building.yaml` alone, the same building map as JSON, or a generated RMF nav graph. The format is read from the file's
contents, not its name: inside a ZIP the building map is found wherever it is and whatever it is called, and a
`.building.yaml` that cannot be read is reported with its line. The server converts it (`src/importers/rmf.js`) into the simulator's own nav graph, with the
floor plans embedded as usual, and robots then run on it with the same engine and the same commands as any other map
(`robot:goto`, `task:assign`, `robot:navigate`, `robot:move`, `location:list`, ...).

To import an archive such as `CGH_rmf.zip` or `test_rmf.zip`: press **Open map** (or drop the file on the map), pick
the ZIP as it is, read what it found (levels, waypoints, places, chargers, lifts, floor plan, and any notes) and press
OK. It asks first, because like any map load it starts a fresh simulation. It then offers to save the converted map in
`data/` as `<building>_rmf.json` (`CGH_rmf.json`, `test_rmf.json`), so that the map selector lists it; a saved map is an ordinary nav graph JSON from then on. The
notes stay in the left panel after the import.

How it converts:
- **Levels**, in elevation order, with their names as in the map (`L3_CGH`, `0#0#L1`). In `reference_image` coordinates (pixels, y down) each level's scale comes from its
  measurements; other levels are lined up with the reference level by fiducials with the same names, as Open-RMF does.
  `cartesian_meters` maps are already in metres. A level with no way to tell its scale is refused (nothing is guessed).
- **Coordinates**: the RMF building frame, or the robot's own map frame when `reference_coordinates` for the level
  are in the upload (CGH: RMF (56.4024, -105.9316) is the robot's (0, 0)).
- **Waypoints and lanes**: every vertex on a lane of the chosen nav graph becomes a node, every lane a link. Named
  vertices are places; `is_charger` vertices are charging places (their node id says "charger"). The ends of a
  measurement (`scale_a`, `scale_b`) are calibration marks, not waypoints. Other vertices on no lane, and lanes from
  a vertex to itself, are left out with a note. A lane to a vertex that does not exist or has no valid position is
  refused, with the lanes listed: leaving it out would change which places connect. Places drawn at the same spot
  (say a drop-off and a pick-up point) stay separate places, with a note.
- **Nav graphs**: Open-RMF keeps one per fleet (`graph_idx`). One is imported (0 by default; the page asks when there
  are several, the API takes `graph=`); lanes of different graphs are never mixed.
- **One-way lanes are refused.** The simulator's route planning, detours and giving way all use two-way links, so a
  lane robots may only drive one way cannot be kept safe; the import stops with the lanes listed. Two opposite one-way
  lanes between the same vertices are one two-way lane, and are imported as such.
- **Lifts**: on each level a lift serves (its `level_doors`, else lowest to highest floor), its stop is the waypoint
  inside its cabin. Lifts with stops on two or more levels carry robots between them; others are kept with a note.
- **Floor plans**: each level's `drawing` PNG from the ZIP, placed with the same transform as its waypoints
  (resolution and bottom-left origin). A plan that would need rotating, a non-PNG image or a missing file gives a note
  and no background. The report says how many waypoints lie on free floor in the plan (CGH: all of them).

Not supported, and reported when present: one-way lanes (refused), lane speed limits, orientation constraints and
mutex groups (ignored), doors and lift doors (robots pass as if open), parking spots, holding points, docks,
dispensers and ingestors (kept as plain waypoints), walls, floor polygons, models and extra drawing layers, any other vertex,
lane, level or building setting (named in a note),
`web_mercator` coordinates (refused), lift transitions in a generated nav graph, and anything of RMF traffic
negotiation or task dispatch.

`POST /api/map/import-rmf` does the same for scripts: send the file as the body (any content type, up to 60 MB).
`?dryRun=1` converts and reports without changing anything (the reply holds the converted map); without it the map is
applied as `POST /api/map/import` would. `?saveAs=<name>.json` also writes it to `data/` (`overwrite=1` to replace),
`?graph=<n>` picks a nav graph, `?filename=` names the upload in messages. The reply is the usual envelope with
`{ applied, savedAs, warnings, report }`; a file that cannot be converted gets HTTP 400 and 1001, with `data.warnings`,
and leaves the simulator as it was. ZIP entries are checked (no absolute paths or `..`), sizes and compression
ratios are limited, and nothing in an upload is run.

## Files
- `src/engine.js`: robots, jobs and rules, movement each tick, obstacle and traffic responses. No network code, so it
  can be tested alone.
- `src/simulation.js`: driving along a route (turning, lifts), obstacle checks, and the clock.
- `src/traffic.js`: the Traffic Manager (reservations, priority, corridors).
- `src/planner.js`: BFS route planning and detours round obstacles.
- `src/navgraph.js`, `src/occupancy.js`: the nav graph reader and its floor plans.
- `src/importers/rmf.js`: Open-RMF map conversion (with `yaml.js` and `zip.js`, small readers for its files).
- `src/protocol.js`: reply format and failure codes. `src/terminal-log.js`: the server terminal log.
- `server.js`: Express and Socket.IO adapter.
- `public/index.html`: the viewer. `public/api.js`: connects it to the server.
- `data/`: nav graph files. The page's Save writes `*_edited.json` here.

## Known limits
- Loading a nav graph (including a page reload) resets the server's robots and tasks.
- A robot that has finished its job stays where it stopped. If that is on another robot's route, the other robot
  waits there (Stuck) until you drag one of them out of the way (see Moving a robot by hand).
- Giving way needs room to go round, or a node within 20 m that is off the other robots' path. Without either (say,
  head-on in a single dead-end corridor), both stay Stuck until you drag one away.
- Not built yet (they reply 1006): `robot:pause`, `robot:return-to-dock`, `test:list` / `test:run` / `test:get`.
- Local development only: the server listens on 127.0.0.1 and has no login.
