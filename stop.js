
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // Find the first robot
        const list = await api("robot:list");

        if (!list.success || !list.data?.length) {
            console.log("No robots found.");
            return;
        }

        const robotID = list.data[0].robotID;
        console.log("Robot found:", robotID);

        // Check state before pausing
        const before = await api("robot:get", { robotID });
        console.log("BEFORE:", before.data.state);

        // Pause the robot
        const result = await api("robot:stop", { robotID });
        console.log("STOP RESPONSE:", result);

        // Check state after pausing
        const after = await api("robot:get", { robotID });
        console.log("AFTER:", after.data.state);

        if (result.success && after.data.state === "Paused") {
            console.log("SUCCESS: Robot is now paused.");
        } else {
            console.log("Robot was not paused:", result.failureMessage);
        }

    } catch (error) {
        console.error("ERROR:", error.message);
    } finally {
        socket.disconnect();
        console.log("Test finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
