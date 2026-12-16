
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
        // 1. Get original position
        const before = await api("robot:position", {
            robotID
        });

        if (!before.success) {
            console.log("FAILED:", before.failureMessage);
            return;
        }

        const original = before.data;

        console.log("\n----- BEFORE -----");
        console.log("Position:", original.position);
        console.log("Orientation:", original.orientation);
        console.log("Level:", original.level);

        // 2. Calculate the new position
        // Move 0.5 metres along the X-axis
        // Rotate the heading by 90 degrees
        const target = {
            x: original.position.x + 0.5,
            y: original.position.y,
        };

        const heading = (original.orientation + 90) % 360;

        // 3. Send localization command
        console.log("\nSending robot:localize...");

        const result = await api("robot:localize", {
            robotID,
            position: target,
            orientation: heading,
            level: original.level
        });

        console.log("API RESPONSE:", result);

        if (!result.success) {
            console.log("LOCALIZATION FAILED:", result.failureMessage);
            return;
        }

        // 4. Retrieve updated position
        const after = await api("robot:position", {
            robotID
        });

        if (!after.success) {
            console.log("POSITION READ FAILED:", after);
            return;
        }

        console.log("\n----- AFTER -----");
        console.log("Position:", after.data.position);
        console.log("Orientation:", after.data.orientation);
        console.log("Level:", after.data.level);

        // 5. Verify position and heading
        const distance = Math.hypot(
            after.data.position.x - target.x,
            after.data.position.y - target.y
        );

        const positionCorrect = distance < 0.001;
        const orientationCorrect =
            after.data.orientation === heading;

        if (positionCorrect && orientationCorrect) {
            console.log("\nPASSED: Robot localized successfully.");
        } else {
            console.log("\nFAILED: Position or orientation mismatch.");
        }

        // 6. Check robot status
        const status = await api("robot:status", {
            robotID
        });

        if (status.success) {
            console.log("\nRobot state:", status.data.state);
        }

        // 7. Test invalid coordinates
        console.log("\n----- INVALID INPUT TEST -----");

        const invalid = await api("robot:localize", {
            robotID,
            position: {
                x: "invalid",
                y: 10
            }
        });

        console.log("INVALID RESPONSE:", invalid);

        if (!invalid.success && invalid.failureCode === 1001) {
            console.log("PASSED: Invalid coordinates rejected.");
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
