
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
        // 1. Get robot details
        const before = await api("robot:get", {
            robotID
        });

        if (!before.success) {
            console.log("ROBOT ERROR:", before);
            return;
        }

        console.log("Robot:", robotID);
        console.log("BEFORE:", before.data.state);
        console.log("Active task:", before.data.activeTask);

        // 2. Ensure the robot has an active job
        if (!before.data.activeTask) {
            console.log("\nNo active job found.");
            console.log("Start a Go To job first.");
            return;
        }

        // 3. Pause the robot
        console.log("\nSending robot:stop...");

        const result = await api("robot:stop", {
            robotID
        });

        console.log("STOP RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 4. Check whether robot is paused
        const paused = await api("robot:get", {
            robotID
        });

        console.log("\nAFTER:", paused.data.state);
        console.log("Stopped:", paused.data.stopped);
        console.log("Active task:", paused.data.activeTask);

        if (
            paused.data.state === "Paused" &&
            paused.data.stopped === true
        ) {
            console.log("PASSED: Robot is paused.");
        } else {
            console.log("FAILED: Robot is not paused.");
            return;
        }

        // 5. Wait 3 seconds
        console.log("\nWaiting 3 seconds...");

        await new Promise(resolve => setTimeout(resolve, 3000));

        // 6. Check whether it stayed still
        const after = await api("robot:get", {
            robotID
        });

        const a = paused.data.position;
        const b = after.data.position;

        const moved = Math.hypot(
            b.x - a.x,
            b.y - a.y
        );

        console.log("\n----- VERIFICATION -----");
        console.log("State:", after.data.state);
        console.log("Distance moved:", moved.toFixed(3), "m");
        console.log("Active task:", after.data.activeTask);

        if (
            after.data.state === "Paused" &&
            moved < 0.001 &&
            after.data.activeTask === before.data.activeTask
        ) {
            console.log("\nPASSED: Robot remains paused.");
            console.log("Original job is preserved.");
        } else {
            console.log("\nFAILED: Unexpected robot behaviour.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Disconnect only.
        // Do not resume, cancel or delete the robot.
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
