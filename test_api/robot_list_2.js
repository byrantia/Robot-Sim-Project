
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
        // 1. Request all robots
        const result = await api("robot:list");

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 2. Extract the robots
        const robots = result.data;

        console.log("\nTotal robots:", robots.length);

        // 3. Display information about each robot
        for (const robot of robots) {
            console.log("\n----------------------");
            console.log("Robot ID:", robot.robotID);
            console.log("Name:", robot.name);
            console.log("State:", robot.state);
            console.log("Position:", robot.position);
            console.log("Battery:", robot.battery + "%");
            console.log("Speed:", robot.speed, "m/s");
            console.log("Active task:", robot.activeTask || "None");
        }

        if (robots.length === 0) {
            console.log("\nNo robots found.");
            console.log("Create a robot first using robot:create.");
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
