
const { io } = require("socket.io-client");

// ==========================================
// 1. CONFIGURATION — EDIT HERE
// ==========================================

// Simulator server address
const SERVER_URL = "http://localhost:3000";

// Robot that receives all jobs
const ROBOT_ID = "robot_1";

// EDIT YOUR DESTINATIONS HERE
// Use actual POI names or node IDs from your NavGraph
const JOBS = [
    { destination: "FDO A", level: "0#0#L1" },
];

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
// 3. ASSIGN JOBS ONLY
// ==========================================

async function assignJobs() {

    try {

        // Check whether robot_1 exists
        const robot = await call("robot:get", {
            robotID: ROBOT_ID
        });

        if (!robot.success) {
            throw new Error(robot.failureMessage);
        }

        console.log("Robot found:", robot.data.name);

        // Send each job to the simulator
        for (const job of JOBS) {

            const response = await call("task:assign", {
                robotID: ROBOT_ID,
                destination: job.destination,
                level: job.level,

                // Optional lift selection
                ...(job.lift ? { lift: job.lift } : {})
            });

            // Check whether task creation failed
            if (!response.success) {
                console.log(
                    "FAILED:",
                    job.destination,
                    "| Code:",
                    response.failureCode,
                    "| Reason:",
                    response.failureMessage
                );

                continue;
            }

            // Show the successfully created task
            console.log(
                "Task created:",
                response.data.taskID,
                "| Destination:",
                response.data.destination,
                "| Status:",
                response.data.status
            );
        }

        console.log("---------------------------");
        console.log("Finished assigning all jobs.");
        console.log("No navigation commands were sent.");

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

    assignJobs();
});

// Handle connection errors
socket.on("connect_error", (err) => {

    console.error("Connection failed:", err.message);

    socket.disconnect();
});
