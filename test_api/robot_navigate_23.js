
const { io } = require("socket.io-client");

// Connect to the simulator
const socket = io("http://localhost:3000", {
    reconnection: false
});

// Function to call the API
async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THESE VALUES =====
const robotID = "robot_1";
const taskID = "task_2";
// Use the taskID from your task:assign test
// ===============================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Check the queued task
        const taskBefore = await api("task:get", {
            taskID
        });

        if (!taskBefore.success) {
            console.log("TASK ERROR:", taskBefore);
            return;
        }

        console.log("\n----- TASK BEFORE -----");
        console.log("Task ID:", taskID);
        console.log("Destination:", taskBefore.data.destination);
        console.log("Status:", taskBefore.data.status);

        if (taskBefore.data.status !== "Queued") {
            console.log("Task must be Queued to navigate.");
            return;
        }

        // 2. Check robot state and position
        const before = await api("robot:get", {
            robotID
        });

        if (!before.success) {
            console.log("ROBOT ERROR:", before);
            return;
        }

        console.log("\n----- ROBOT BEFORE -----");
        console.log("State:", before.data.state);
        console.log("Position:", before.data.position);
        console.log("Active task:", before.data.activeTask);

        // 3. Start navigation
        console.log("\nSending robot:navigate...");

        const result = await api("robot:navigate", {
            robotID,
            taskID
        });

        console.log("\nNAVIGATE RESPONSE:", result);

        if (!result.success) {
            console.log("\nNAVIGATION FAILED");
            console.log("Error code:", result.failureCode);
            console.log("Reason:", result.failureMessage);
            return;
        }

        // 4. Check that task started
        const taskAfter = await api("task:get", {
            taskID
        });

        console.log("\n----- TASK AFTER -----");
        console.log("Status:", taskAfter.data.status);
        console.log("Robot:", taskAfter.data.robotID);

        if (
            taskAfter.data.status === "Running" ||
            taskAfter.data.status === "Completed"
        ) {
            console.log("PASSED: Navigation task started.");
        } else {
            console.log("Unexpected task status.");
        }

        // 5. Retrieve planned route
        const path = await api("robot:path", {
            robotID
        });

        console.log("\n----- NAVIGATION PATH -----");
        console.log("Route points:", path.data?.route?.length);
        console.log("Route index:", path.data?.routeIndex);
        console.log("Route progress:", path.data?.routeProgress);

        // 6. Wait 3 seconds
        console.log("\nWaiting 3 seconds...");

        await new Promise(resolve => setTimeout(resolve, 3000));

        // 7. Check current position
        const after = await api("robot:position", {
            robotID
        });

        const status = await api("robot:status", {
            robotID
        });

        console.log("\n----- ROBOT AFTER -----");
        console.log("Position:", after.data?.position);
        console.log("State:", status.data?.state);

        // 8. Calculate distance travelled
        const a = before.data.position;
        const b = after.data.position;

        const distance = Math.hypot(
            b.x - a.x,
            b.y - a.y
        );

        console.log("Distance moved:",
            distance.toFixed(3), "m");

        // 9. Check final task status
        const finalTask = await api("task:get", {
            taskID
        });

        console.log("\nFinal task status:",
            finalTask.data?.status);

        if (distance > 0.001) {
            console.log("PASSED: Robot moved.");
        } else {
            console.log("Robot did not change position.");
            console.log("Check for rotation, obstacles or a completed job.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Leave navigation running
        // Do not stop or cancel the task
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
