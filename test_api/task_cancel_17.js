
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    const robotID = "robot_1";

    try {
        // 1. Get robot information
        const before = await api("robot:get", {
            robotID
        });

        if (!before.success) {
            console.log("ROBOT ERROR:", before);
            return;
        }

        console.log("Robot:", robotID);
        console.log("State:", before.data.state);

        // 2. Find the robot's active task
        const taskID = before.data.activeTask;

        if (!taskID) {
            console.log("\nNo active task found.");
            console.log("Assign and start a job first.");
            return;
        }

        console.log("Task found:", taskID);

        // 3. Get task information before cancellation
        const taskBefore = await api("task:get", {
            taskID
        });

        if (!taskBefore.success) {
            console.log("TASK ERROR:", taskBefore);
            return;
        }

        console.log("\n----- BEFORE -----");
        console.log("Task ID:", taskBefore.data.taskID);
        console.log("Destination:", taskBefore.data.destination);
        console.log("Task status:", taskBefore.data.status);
        console.log("Robot state:", before.data.state);

        // 4. Cancel the task
        console.log("\nSending task:cancel...");

        const result = await api("task:cancel", {
            taskID
        });

        console.log("CANCEL RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 5. Get updated task information
        const taskAfter = await api("task:get", {
            taskID
        });

        // 6. Get updated robot information
        const robotAfter = await api("robot:get", {
            robotID
        });

        if (!taskAfter.success || !robotAfter.success) {
            console.log("Verification failed: Could not read results.");
            return;
        }

        console.log("\n----- AFTER -----");
        console.log("Task status:", taskAfter.data.status);
        console.log("Task outcome:", taskAfter.data.outcome);
        console.log("Task error:", taskAfter.data.error);
        console.log("Robot state:", robotAfter.data.state);
        console.log("Active task:", robotAfter.data.activeTask);
        console.log("Route:", robotAfter.data.route);

        // 7. Verify task cancellation
        const passed =
            taskAfter.data.status === "Failed" &&
            robotAfter.data.activeTask == null &&
            robotAfter.data.route.length === 0;

        if (passed) {
            console.log("\nPASSED: Task cancelled successfully.");
            console.log("Robot no longer has an active job.");
        } else {
            console.log("\nFAILED: Unexpected cancellation result.");
        }

        // 8. Try cancelling the same task again
        console.log("\n----- CANCEL AGAIN TEST -----");

        const again = await api("task:cancel", {
            taskID
        });

        console.log("SECOND RESPONSE:", again);

        if (!again.success) {
            console.log("PASSED: Completed cancellation cannot be repeated.");
        } else {
            console.log("FAILED: Already cancelled task accepted.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Do not delete or reset robot_1
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
