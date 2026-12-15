
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    const robotID = "robot_1";//change name here to test error

    try {
        // 1. Check current robot status
        const before = await api("robot:status", { robotID });

        if (!before.success) {
            console.log("Robot not found:", before);
            return;
        }

        console.log("Robot:", robotID);
        console.log("BEFORE:", before.data.state);

        // 2. Activate Emergency Stop
        const result = await api("robot:emergency-stop", {
            robotID
        });

        console.log("\nE-STOP RESPONSE:", result);

        // 3. Verify robot is in Error state
        const after = await api("robot:status", { robotID });

        console.log("AFTER:", after.data?.state);

        if (result.success && after.data?.state === "Error") {
            console.log("\nPASSED: Emergency Stop activated.");
            console.log("Robot remains in E-Stop state.");
        } else {
            console.log("\nFAILED:", result.failureMessage || "Unexpected state");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Disconnect only. Robot remains in E-Stop.
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
