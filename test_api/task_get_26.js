
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THIS VALUE =====
const taskID = "task_2";
// Use a task ID from your previous tests
// =============================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Retrieve task information
        console.log("\nSending task:get...");

        const result = await api("task:get", {
            taskID
        });

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 2. Extract task information
        const task = result.data;

        console.log("\n----- TASK INFORMATION -----");
        console.log("Task ID:", task.taskID);
        console.log("Robot ID:", task.robotID);
        console.log("Destination:", task.destination);
        console.log("Level:", task.level);
        console.log("Status:", task.status);
        console.log("Created at:", task.createdAt);
        console.log("Started at:", task.startedAt);
        console.log("Ended at:", task.endedAt);
        console.log("Outcome:", task.outcome);
        console.log("Error:", task.error);
        console.log("Navigation steps:", task.steps);

        // 3. Verify that the correct task was returned
        if (task.taskID === taskID) {
            console.log("\nPASSED: Correct task retrieved.");
        } else {
            console.log("\nFAILED: Task ID mismatch.");
        }

        // 4. Wait and check its latest status
        console.log("\nWaiting 3 seconds...");

        await new Promise(resolve => setTimeout(resolve, 3000));

        const updated = await api("task:get", {
            taskID
        });

        if (updated.success) {
            console.log("\n----- UPDATED TASK -----");
            console.log("Previous status:", task.status);
            console.log("Current status:", updated.data.status);
            console.log("Outcome:", updated.data.outcome);
        }

        // 5. Test an invalid task ID
        console.log("\n----- INVALID ID TEST -----");

        const invalid = await api("task:get", {
            taskID: "task_99999"
        });

        console.log("INVALID RESPONSE:", invalid);

        if (!invalid.success) {
            console.log("PASSED: Unknown task rejected.");
            console.log("Error code:", invalid.failureCode);
        } else {
            console.log("FAILED: Unknown task accepted.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Read-only: don't modify or cancel the task
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
