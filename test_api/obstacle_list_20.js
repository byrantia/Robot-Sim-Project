
const { io } = require("socket.io-client");

// Connect to simulator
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
        // 1. Request all obstacles
        console.log("\nSending obstacle:list...");

        const result = await api("obstacle:list");

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 2. Extract the obstacle array
        const obstacles = result.data;

        console.log("\n----- OBSTACLE LIST -----");
        console.log("Total obstacles:", obstacles.length);

        // 3. Display each obstacle
        if (obstacles.length === 0) {
            console.log("No obstacles found.");
        }

        for (const obstacle of obstacles) {
            console.log("\n----------------------");
            console.log("Obstacle ID:", obstacle.obstacleID);
            console.log("Level:", obstacle.level);
            console.log("X:", obstacle.x);
            console.log("Y:", obstacle.y);
            console.log("Z:", obstacle.z);
            console.log("Radius:", obstacle.radius, "m");
        }

        // 4. Verify the response format
        if (Array.isArray(obstacles)) {
            console.log("\nPASSED: Valid obstacle list returned.");
        } else {
            console.log("\nFAILED: Expected an array.");
        }

        // 5. Retrieve the list again
        const again = await api("obstacle:list");

        if (
            again.success &&
            again.data.length === obstacles.length
        ) {
            console.log("PASSED: Obstacle count unchanged.");
        } else {
            console.log("Obstacle count changed between requests.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Read-only API: no obstacles are changed
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
