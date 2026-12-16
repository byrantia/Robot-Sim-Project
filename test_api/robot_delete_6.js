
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

        const robotID = "robot_1";
        console.log("Created robot:", robotID);

        // 2. Verify the robot exists
        const before = await api("robot:get", {
            robotID
        });

        console.log("\nBEFORE DELETE:", before);

        // 3. Delete the robot
        const result = await api("robot:delete", {
            robotID
        });

        console.log("\nDELETE RESPONSE:", result);

        if (!result.success) {
            console.log("DELETE FAILED:", result.failureMessage);
            return;
        }

        // 4. Check if the robot still exists
        const after = await api("robot:get", {
            robotID
        });

        console.log("\nAFTER DELETE:", after);

        if (!after.success && after.failureCode === 1002) {
            console.log("\nPASSED: Robot successfully deleted.");
        } else {
            console.log("\nFAILED: Robot still exists.");
        }

        // 5. Try deleting the same robot again
        const again = await api("robot:delete", {
            robotID
        });

        console.log("\nDELETE AGAIN:", again);

        if (!again.success && again.failureCode === 1002) {
            console.log("PASSED: Unknown robot correctly rejected.");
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
