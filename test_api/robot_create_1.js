
const { io } = require("socket.io-client");

// Connect to your simulator
const socket = io("http://localhost:3000", {
    reconnection: false
});

// Send an API request and wait for its response
async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Create a new robot
        const result = await api("robot:create", {
            name: "t ",
            speed: 0.5,
            sensorRange: 2,
            maxDetour: 5,
            battery: 100,
            runtime: "8 hours",
            startPosition: {
                x: 0,
                y: 0,
                orientation: 0
            }
        });

        // 2. Display the API response
        console.log("\nCREATE RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 3. Display important robot information
        const robot = result.data;

        console.log("\nRobot created successfully!");
        console.log("Robot ID:", robot.robotID);
        console.log("Name:", robot.name);
        console.log("State:", robot.state);
        console.log("Position:", robot.position);
        console.log("Speed:", robot.speed);
        console.log("Battery:", robot.battery + "%");

        // 4. Verify that the robot exists
        const list = await api("robot:list");

        const found = list.success &&
            list.data.some(r => r.robotID === robot.robotID);

        console.log("\nVERIFICATION:",
            found ? "PASSED - Robot exists" : "FAILED");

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
