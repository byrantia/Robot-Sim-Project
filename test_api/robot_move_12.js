
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THESE VALUES =====
const robotID = "robot_1";

const command = "forward";
// Options: forward, backward, rotate, stop

const distance = 1;  // Metres
const angle = 90;    // Degrees
// ===============================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Check Teleop status
        const teleop = await api("teleop:get");

        console.log("Teleop enabled:", teleop.data?.enabled);

        // 2. Check robot state
        const status = await api("robot:status", {
            robotID
        });

        if (!status.success) {
            console.log("ROBOT ERROR:", status);
            return;
        }

        console.log("Robot:", robotID);
        console.log("State:", status.data.state);

        // 3. Get original position
        const before = await api("robot:position", {
            robotID
        });

        console.log("\nBEFORE:", before.data);

        // 4. Prepare movement request
        const payload = {
            robotID,
            command
        };

        if (command === "rotate") {
            payload.angle = angle;
        } else if (command !== "stop") {
            payload.distance = distance;
        }

        // 5. Send robot:move
        console.log("\nSending robot:move...");
        console.log("COMMAND:", payload);

        const result = await api("robot:move", payload);

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("\nMOVEMENT REJECTED");
            console.log("Error code:", result.failureCode);
            console.log("Reason:", result.failureMessage);

            if (result.failureCode === 1008) {
                console.log("Teleop is OFF.");
            }

            if (result.failureCode === 1004) {
                console.log("Robot is unavailable for movement.");
            }

            return;
        }

        console.log("\nCommand accepted successfully.");

        // 6. Wait for movement
        await new Promise(resolve => setTimeout(resolve, 3000));

        // 7. Get updated position
        const after = await api("robot:position", {
            robotID
        });

        const current = await api("robot:status", {
            robotID
        });

        if (!after.success || !current.success) {
            console.log("Could not read updated robot information.");
            return;
        }

        console.log("\n----- RESULTS -----");
        console.log("AFTER:", after.data);
        console.log("State:", current.data.state);

        // 8. Calculate distance travelled
        const a = before.data.position;
        const b = after.data.position;

        const moved = Math.hypot(
            b.x - a.x,
            b.y - a.y
        );

        console.log("Distance moved:", moved.toFixed(3), "m");

        console.log(
            "Orientation changed:",
            before.data.orientation,
            "->",
            after.data.orientation
        );

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Disconnect only.
        // Do not clear E-Stop or cancel movement.
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
