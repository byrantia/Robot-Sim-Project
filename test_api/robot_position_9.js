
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
        // 1. Get the robot's current position
        const before = await api("robot:position", {
            robotID
        });

        console.log("\nAPI RESPONSE:", before);

        if (!before.success) {
            console.log("FAILED:", before.failureMessage);
            return;
        }

        // 2. Display position information
        console.log("\n----- ROBOT POSITION -----");
        console.log("Robot ID:", before.data.robotID);
        console.log("Level:", before.data.level);
        console.log("X:", before.data.position.x, "m");
        console.log("Y:", before.data.position.y, "m");
        console.log("Z:", before.data.position.z, "m");
        console.log("Orientation:", before.data.orientation, "degrees");

        // 3. Wait for 3 seconds
        console.log("\nWaiting 3 seconds...");

        await new Promise(resolve => setTimeout(resolve, 3000));

        // 4. Get the position again
        const after = await api("robot:position", {
            robotID
        });

        if (!after.success) {
            console.log("SECOND READ FAILED:", after);
            return;
        }

        // 5. Calculate distance travelled
        const a = before.data.position;
        const b = after.data.position;

        const distance = Math.hypot(
            b.x - a.x,
            b.y - a.y
        );

        console.log("\n----- POSITION COMPARISON -----");
        console.log("BEFORE:", a);
        console.log("AFTER:", b);
        console.log("Distance moved:", distance.toFixed(3), "m");

        if (distance < 0.001) {
            console.log("Robot remained stationary.");
        } else {
            console.log("Robot changed position.");
        }

        // 6. Check robot's operating state
        const status = await api("robot:status", {
            robotID
        });

        if (status.success) {
            console.log("\nRobot state:", status.data.state);
        }

        // 7. Test invalid robot ID
        const invalid = await api("robot:position", {
            robotID: "robot_99999"
        });

        console.log("\nINVALID ID RESPONSE:", invalid);

        if (!invalid.success && invalid.failureCode === 1002) {
            console.log("PASSED: Unknown robot rejected.");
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
