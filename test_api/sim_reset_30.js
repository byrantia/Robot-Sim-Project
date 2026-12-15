
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THIS TO true TO RESET =====
const RUN_RESET = true;
// ========================================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Retrieve robots before resetting
        const before = await api("robot:list");

        if (!before.success) {
            console.log("ROBOT LIST FAILED:", before);
            return;
        }

        console.log("\n----- BEFORE RESET -----");
        console.log("Total robots:", before.data.length);

        for (const robot of before.data) {
            console.log("\nRobot:", robot.robotID);
            console.log("State:", robot.state);
            console.log("Position:", robot.position);
            console.log("Active task:", robot.activeTask);
        }

        // 2. Retrieve obstacles before resetting
        const obstacleBefore = await api("obstacle:list");

        if (obstacleBefore.success) {
            console.log(
                "\nObstacles before:",
                obstacleBefore.data.length
            );
        }

        // 3. Safety switch
        if (!RUN_RESET) {
            console.log("\nRESET NOT EXECUTED.");
            console.log("Change RUN_RESET to true to perform reset.");
            return;
        }

        // 4. Reset simulator
        console.log("\nSending sim:reset...");

        const result = await api("sim:reset");

        console.log("RESET RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        console.log("\nPASSED: Reset command accepted.");

        // 5. Retrieve robots after resetting
        const after = await api("robot:list");

        if (!after.success) {
            console.log("VERIFICATION FAILED:", after);
            return;
        }

        console.log("\n----- AFTER RESET -----");

        for (const robot of after.data) {
            console.log("\nRobot:", robot.robotID);
            console.log("State:", robot.state);
            console.log("Position:", robot.position);
            console.log("Active task:", robot.activeTask);
            console.log("Route points:", robot.route?.length);
        }

        // 6. Verify robot states
        const allIdle = after.data.every(robot =>
            robot.state === "Idle" &&
            robot.activeTask == null &&
            robot.route.length === 0
        );

        if (allIdle) {
            console.log("\nPASSED: All robots reset to Idle.");
        } else {
            console.log("\nFAILED: Unexpected robot state.");
        }

        // 7. Verify robot count
        if (after.data.length === before.data.length) {
            console.log("PASSED: Existing robots retained.");
        } else {
            console.log("FAILED: Robot count changed.");
        }

        // 8. Verify obstacles remain
        const obstacleAfter = await api("obstacle:list");

        if (
            obstacleBefore.success &&
            obstacleAfter.success
        ) {
            const sameObstacles =
                JSON.stringify(obstacleBefore.data) ===
                JSON.stringify(obstacleAfter.data);

            if (sameObstacles) {
                console.log("PASSED: Obstacles retained.");
            } else {
                console.log("Obstacle list changed.");
            }
        }

        console.log("\nReset verification completed.");

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
