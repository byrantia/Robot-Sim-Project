
const { io } = require("socket.io-client");

// Connect to the simulator
const socket = io("http://localhost:3000", {
    reconnection: false
});

// Function to call the API
async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Get all existing robots
        const list = await api("robot:list");

        if (!list.success || !list.data?.length) {
            console.log("No robots found. Create one first.");
            return;
        }

        // 2. Select the first robot
        const robotID = list.data[0].robotID;
        console.log("Robot found:", robotID);

        // 3. Call robot:status
        const result = await api("robot:status", {
            robotID: robotID
        });

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 4. Display the current state
        console.log("\n----- ROBOT STATUS -----");
        console.log("Robot ID:", result.data.robotID);
        console.log("Current State:", result.data.state);

        // 5. Test an invalid robot ID
        console.log("\n----- INVALID ID TEST -----");

        const invalid = await api("robot:status", {
            robotID: "robot_99999"
        });

        console.log("INVALID RESPONSE:", invalid);

        if (!invalid.success && invalid.failureCode === 1002) {
            console.log("PASSED: Unknown robot rejected.");
        } else {
            console.log("Unexpected response:", invalid);
        }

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
