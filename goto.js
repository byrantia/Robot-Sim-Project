const { io } = require("socket.io-client");

// ==========================================
// 1. CONFIGURATION — EDIT HERE
// ==========================================

// Simulator server address
const SERVER_URL = process.env.SIM_URL || "http://localhost:3000";

// Robot to send
const ROBOT_ID = "robot_1";

// Where to send it: a point-of-interest name (or node ID) from your nav graph
const LOCATION = "FDO A";

// Level of that place. Only needed when the same name exists on more than one level.
// Leave "" to let the simulator find it.
const LEVEL = "0#0#L1";

// Give up watching after this many seconds (the robot keeps going)
const MAX_WATCH_SECONDS = 300;

// ==========================================
// 2. CONNECT TO SIMULATOR
// ==========================================

const socket = io(SERVER_URL, {
    reconnection: false,
    timeout: 5000
});

// Send an API command and wait for its response
function call(event, payload = {}) {
    return new Promise((resolve, reject) => {

        socket.timeout(5000).emit(
            event,
            payload,
            (err, response) => {

                if (err) {
                    return reject(
                        new Error(`${event}: No response from simulator`)
                    );
                }

                resolve(response);
            }
        );
    });
}

// ==========================================
// 3. GO TO THE LOCATION (ONE CALL)
// ==========================================

async function goTo() {

    try {

        // Check that the robot exists
        const robot = await call("robot:get", { robotID: ROBOT_ID });

        if (!robot.success) {
            throw new Error(robot.failureMessage);
        }

        console.log("Robot found:", robot.data.name, "| State:", robot.data.state);

        // Show progress while the robot drives
        let taskID = null;
        let finished;
        const done = new Promise((resolve) => { finished = resolve; });

        socket.on("task:update", (t) => {
            if (taskID && t.taskID !== taskID) return;
            console.log(
                "Task:", t.taskID,
                "|", t.status,
                t.note ? "| " + t.note : ""
            );
            if (taskID && (t.status === "Completed" || t.status === "Failed")) {
                finished(t);
            }
        });

        socket.on("robot:update", (r) => {
            if (r.robotID !== ROBOT_ID) return;
            if (r.state !== lastState) {
                lastState = r.state;
                console.log("Robot:", r.robotID, "| State:", r.state);
            }
        });

        let lastState = robot.data.state;

        // THE ONE CALL: task:assign + robot:navigate together
        const response = await call("robot:goto", {
            robotID: ROBOT_ID,
            location: LOCATION,
            ...(LEVEL ? { level: LEVEL } : {})
        });

        if (!response.success) {
            console.log(
                "FAILED:",
                response.failureCode,
                response.failureMessage
            );

            // Unknown name: show the names that do exist
            if (response.failureCode === 2002) {
                const list = await call("location:list");
                if (list.success) {
                    console.log("Places on this map:");
                    for (const l of list.data.locations) {
                        console.log("  -", l.name, "(" + l.level + ")");
                    }
                }
            }
            return;
        }

        taskID = response.data.taskID;

        console.log("---------------------------");
        console.log("Go to started!");
        console.log("Task:", taskID);
        console.log("Destination:", response.data.destination, "| Level:", response.data.level);
        console.log("Status:", response.data.status);
        console.log("---------------------------");

        // Wait for the job to end
        const timer = new Promise((resolve) =>
            setTimeout(() => resolve(null), MAX_WATCH_SECONDS * 1000)
        );
        const result = await Promise.race([done, timer]);

        console.log("---------------------------");
        if (!result) {
            console.log("Stopped watching. The robot is still on its way.");
        } else if (result.status === "Completed") {
            console.log("Arrived:", result.outcome);
        } else {
            console.log("Job failed:", result.outcome || (result.error && result.error.failureMessage));
        }

    } catch (error) {

        console.error("Error:", error.message);

    } finally {

        socket.disconnect();

    }
}

// ==========================================
// 4. START WHEN CONNECTED
// ==========================================

socket.on("connect", () => {

    console.log("Connected to simulator!");

    goTo();
});

// Handle connection errors
socket.on("connect_error", (err) => {

    console.error("Connection failed:", err.message);

    socket.disconnect();
});