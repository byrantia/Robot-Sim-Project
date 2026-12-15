
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THIS VALUE =====
const enabled = true;
// true  = Teleop ON
// false = Teleop OFF
// =============================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Get current Teleop setting
        const before = await api("teleop:get");

        if (!before.success) {
            console.log("GET FAILED:", before);
            return;
        }

        console.log("\nBEFORE:", before.data.enabled);

        // 2. Change the Teleop setting
        console.log("\nSending teleop:set...");

        const result = await api("teleop:set", {
            enabled: enabled
        });

        console.log("API RESPONSE:", result);

        if (!result.success) {
            console.log("SET FAILED:", result.failureMessage);
            return;
        }

        // 3. Check the updated setting
        const after = await api("teleop:get");

        if (!after.success) {
            console.log("VERIFICATION FAILED:", after);
            return;
        }

        console.log("\nAFTER:", after.data.enabled);

        // 4. Verify that the setting changed
        if (after.data.enabled === enabled) {
            console.log("\nPASSED: Teleop setting updated.");
            console.log(
                "Teleop is now",
                enabled ? "ON" : "OFF"
            );
        } else {
            console.log("\nFAILED: Teleop setting mismatch.");
        }

        // 5. Check that Teleop remains in this state
        console.log("\nTeleop will remain:",
            after.data.enabled ? "ON" : "OFF"
        );

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Disconnect only.
        // Do not restore the previous setting.
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
