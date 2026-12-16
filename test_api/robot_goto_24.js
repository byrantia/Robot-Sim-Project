
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THESE VALUES =====
const robotID = "robot_1";
const location = "L4A DLDO";

// Optional: set to a valid map level
const level = undefined;

// Optional: specific lift ID
const lift = undefined;
// ===============================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Get robot information
        const before = await api("robot:get", {
            robotID
        });

        if (!before.success) {
            console.log("ROBOT ERROR:", before);
            return;
        }

        console.log("\n----- BEFORE -----");
        console.log("Robot:", robotID);
        console.log("State:", before.data.state);
        console.log("Position:", before.data.position);
        console.log("Active task:", before.data.activeTask);

        // 2. Robot must be available
        if (
            !["Idle", "Completed","Charging"].includes(before.data.state) ||
            before.data.activeTask
        ) {
            console.log("\nRobot is not available.");
            console.log("Finish or cancel its current job first.");
            return;
        }

        // 3. Send Go To command
        console.log("\nSending robot:goto...");

        const result = await api("robot:goto", {
            robotID,
            location,
            ...(level ? { level } : {}),
            ...(lift ? { lift } : {})
        });

        console.log("\nGOTO RESPONSE:", result);

        if (!result.success) {
            console.log("\nGOTO FAILED");
            console.log("Error code:", result.failureCode);
            console.log("Reason:", result.failureMessage);
            return;
        }

        // 4. Get the generated task ID
        const taskID = result.data?.taskID;

        console.log("\n----- JOB CREATED -----");
        console.log("Task ID:", taskID);
        console.log("Destination:", location);

        if (!taskID) {
            console.log("No taskID in response.");
            console.log("Check response structure above.");
            return;
        }

        // 5. Retrieve task information
        const task = await api("task:get", {
            taskID
        });

        if (task.success) {
            console.log("Task status:", task.data.status);
            console.log("Assigned robot:", task.data.robotID);
        }

        // 6. Retrieve planned route
        const path = await api("robot:path", {
            robotID
        });

        if (path.success) {
            console.log("\n----- ROUTE -----");
            console.log("Route points:", path.data.route.length);
            console.log("Route index:", path.data.routeIndex);
            console.log("Route progress:", path.data.routeProgress);
        }

        // 7. Observe movement
        console.log("\nWaiting 3 seconds...");

        await new Promise(resolve => setTimeout(resolve, 3000));

        const after = await api("robot:get", {
            robotID
        });

        if (!after.success) {
            console.log("VERIFICATION ERROR:", after);
            return;
        }

        const a = before.data.position;
        const b = after.data.position;

        const distance = Math.hypot(
            b.x - a.x,
            b.y - a.y
        );

        console.log("\n----- AFTER -----");
        console.log("State:", after.data.state);
        console.log("Position:", after.data.position);
        console.log("Distance moved:", distance.toFixed(3), "m");

        // 8. Verify task status
        const finalTask = await api("task:get", {
            taskID
        });

        if (finalTask.success) {
            console.log("Final task status:", finalTask.data.status);

            if (
                ["Running", "Waiting", "Completed"]
                    .includes(finalTask.data.status)
            ) {
                console.log("\nPASSED: Go To task started.");
            } else {
                console.log("\nCheck task outcome:", finalTask.data);
            }
        }

        if (distance > 0.001) {
            console.log("PASSED: Robot changed position.");
        } else {
            console.log("No position change detected.");
            console.log("It may be turning, waiting or already at the goal.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Leave navigation running
        // Do not reset or delete the robot
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
