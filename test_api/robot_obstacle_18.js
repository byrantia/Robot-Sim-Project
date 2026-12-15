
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
        // 1. Check the robot exists
        const robot = await api("robot:get", {
            robotID
        });

        if (!robot.success) {
            console.log("ROBOT ERROR:", robot);
            return;
        }

        console.log("Robot found:", robotID);
        console.log("State:", robot.data.state);
        console.log("Active task:", robot.data.activeTask);

        // 2. Check the robot's current route
        const path = await api("robot:path", {
            robotID
        });

        if (!path.success) {
            console.log("PATH ERROR:", path);
            return;
        }

        console.log("\n----- ROUTE -----");
        console.log("Route points:", path.data.route.length);
        console.log("Route index:", path.data.routeIndex);

        // 3. Retrieve obstacles affecting the route
        console.log("\nSending robot:obstacles...");

        const result = await api("robot:obstacles", {
            robotID
        });

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 4. Display detected route obstacles
        const obstacles = result.data.obstacles;

        console.log("\n----- ROBOT OBSTACLES -----");
        console.log("Total obstacles:", obstacles.length);

        if (obstacles.length === 0) {
            console.log("No obstacles intersect the remaining route.");
        }

        for (const obstacle of obstacles) {
            console.log("\n--------------------");
            console.log("Obstacle ID:", obstacle.obstacleID);
            console.log("Level:", obstacle.level);
            console.log("X:", obstacle.x);
            console.log("Y:", obstacle.y);
            console.log("Z:", obstacle.z);
            console.log("Radius:", obstacle.radius, "m");
        }

        // 5. Compare against all added obstacles
        const all = await api("obstacle:list");

        if (all.success) {
            console.log("\n----- COMPARISON -----");
            console.log("Total map obstacles:", all.data.length);
            console.log("Obstacles on robot route:", obstacles.length);
        }

        // 6. Verify response format
        if (
            result.data.robotID === robotID &&
            Array.isArray(obstacles)
        ) {
            console.log("\nPASSED: Valid obstacle response.");
        } else {
            console.log("\nFAILED: Unexpected response format.");
        }

        // 7. Test an invalid robot ID
        console.log("\n----- INVALID ID TEST -----");

        const invalid = await api("robot:obstacles", {
            robotID: "robot_99999"
        });

        console.log("INVALID RESPONSE:", invalid);

        if (!invalid.success && invalid.failureCode === 1002) {
            console.log("PASSED: Unknown robot rejected.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Read-only test: nothing is changed
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
