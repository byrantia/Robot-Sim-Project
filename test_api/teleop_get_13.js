
const { io } = require("socket.io-client");

// Connect to the simulator
const socket = io("http://localhost:3000", {
    reconnection: false
});

// Function to call an API
async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Get current Teleop setting
        const result = await api("teleop:get");

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 2. Display Teleop status
        const enabled = result.data.enabled;

        console.log("\n----- TELEOP STATUS -----");
        console.log("Teleop enabled:", enabled);

        if (enabled === true) {
            console.log("Teleop is ON.");
            console.log("Manual robot:move commands are permitted.");
        } else {
            console.log("Teleop is OFF.");
            console.log("Manual robot:move commands are blocked.");
        }

        // 3. Verify response format
        if (typeof enabled === "boolean") {
            console.log("\nPASSED: Valid Teleop status returned.");
        } else {
            console.log("\nFAILED: Invalid Teleop response.");
        }

        // 4. Check that Teleop status is unchanged
        const again = await api("teleop:get");

        if (again.success && again.data.enabled === enabled) {
            console.log("PASSED: Teleop setting unchanged.");
        } else {
            console.log("Teleop setting changed between reads.");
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
