
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== TEST SETTINGS =====
const robotID = "robot_1";

const offsetX = 2;  // 2 metres from robot
const offsetY = 0;
const radius = 0.5;
// =========================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Get robot position and map level
        const position = await api("robot:position", {
            robotID
        });

        if (!position.success) {
            console.log("ROBOT ERROR:", position);
            return;
        }

        const level = position.data.level;

        // 2. Calculate obstacle position
        const x = position.data.position.x + offsetX;
        const y = position.data.position.y + offsetY;

        console.log("Robot:", robotID);
        console.log("Level:", level);
        console.log("Robot position:", position.data.position);

        console.log("\nObstacle position:");
        console.log("X:", x);
        console.log("Y:", y);
        console.log("Radius:", radius);

        // 3. Add the obstacle
        console.log("\nSending obstacle:add...");

        const result = await api("obstacle:add", {
            level,
            x,
            y,
            radius
        });

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 4. Retrieve the created obstacle
        const obstacle = result.data;

        console.log("\n----- CREATED OBSTACLE -----");
        console.log("Obstacle ID:", obstacle.obstacleID);
        console.log("Level:", obstacle.level);
        console.log("X:", obstacle.x);
        console.log("Y:", obstacle.y);
        console.log("Z:", obstacle.z);
        console.log("Radius:", obstacle.radius);

        // 5. Verify using obstacle:list
        const list = await api("obstacle:list");

        if (!list.success) {
            console.log("LIST ERROR:", list);
            return;
        }

        const found = list.data.some(
            o => o.obstacleID === obstacle.obstacleID
        );

        console.log("\n----- VERIFICATION -----");
        console.log("Total obstacles:", list.data.length);

        if (found) {
            console.log("PASSED: Obstacle created successfully.");
        } else {
            console.log("FAILED: Obstacle not found.");
        }

        // 6. Test invalid radius
        console.log("\n----- INVALID INPUT TEST -----");

        const invalid = await api("obstacle:add", {
            level,
            x,
            y,
            radius: -1
        });

        console.log("INVALID RESPONSE:", invalid);

        if (!invalid.success && invalid.failureCode === 1001) {
            console.log("PASSED: Invalid radius rejected.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Keep the obstacle in the simulator
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
