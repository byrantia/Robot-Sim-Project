
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THESE VALUES =====
const robotID = "robot_1";

// Must match a POI or node on your imported map
const destination = "DLDO L5A";
// ===============================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Get robot information before assignment
        const before = await api("robot:get", {
            robotID
        });

        if (!before.success) {
            console.log("ROBOT ERROR:", before);
            return;
        }

        console.log("Robot:", robotID);

        console.log("\n----- BEFORE -----");
        console.log("State:", before.data.state);
        console.log("Position:", before.data.position);
        console.log("Active task:", before.data.activeTask);

        // 2. Create a navigation task
        console.log("\nSending task:assign...");

        const result = await api("task:assign", {
            robotID,
            destination
        });

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("ASSIGNMENT FAILED");
            console.log("Error code:", result.failureCode);
            console.log("Reason:", result.failureMessage);
            return;
        }

        // 3. Extract the generated task ID
        const taskID = result.data.taskID;

        console.log("\n----- CREATED TASK -----");
        console.log("Task ID:", taskID);
        console.log("Robot ID:", result.data.robotID);
        console.log("Destination:", result.data.destination);
        console.log("Level:", result.data.level);
        console.log("Status:", result.data.status);

        // 4. Retrieve the task using task:get
        const task = await api("task:get", {
            taskID
        });

        console.log("\n----- TASK VERIFICATION -----");

        if (!task.success) {
            console.log("TASK GET FAILED:", task);
            return;
        }

        console.log("Saved task status:", task.data.status);

        // 5. Check that the robot did not start moving
        const after = await api("robot:get", {
            robotID
        });

        if (!after.success) {
            console.log("ROBOT GET FAILED:", after);
            return;
        }

        console.log("\n----- ROBOT AFTER ASSIGNMENT -----");
        console.log("State:", after.data.state);
        console.log("Position:", after.data.position);
        console.log("Active task:", after.data.activeTask);

        // 6. Verify expected behaviour
        const queued = task.data.status === "Queued";

        const unchanged =
            after.data.state === before.data.state &&
            after.data.activeTask === before.data.activeTask;

        if (queued && unchanged) {
            console.log("\nPASSED: Task created successfully.");
            console.log("PASSED: Robot was not started by task:assign.");
        } else {
            console.log("\nFAILED: Unexpected task or robot state.");
        }

        // Save this ID for the next API
        console.log("\nUSE THIS TASK ID FOR robot:navigate:");
        console.log(taskID);

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Do not navigate or cancel the queued task
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
