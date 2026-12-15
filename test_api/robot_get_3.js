
const { io } = require("socket.io-client");

// Connect to the simulator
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
        // 1. Get all existing robots
        const list = await api("robot:list");

        if (!list.success || !list.data?.length) {
            console.log("No robots found. Create a robot first.");
            return;
        }

        // 2. Select the first robot
        const robotID = list.data[0].robotID;

        console.log("Getting details for:", robotID);

        // 3. Call robot:get
        const result = await api("robot:get", {
            robotID: robotID
        });

        console.log("\nFULL API RESPONSE:");
        console.log(result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 4. Extract the robot information
        const robot = result.data;

        console.log("\n----- ROBOT DETAILS -----");

        console.log("Robot ID:", robot.robotID);
        console.log("Name:", robot.name);
        console.log("State:", robot.state);
        console.log("Level:", robot.level);
        console.log("Position:", robot.position);
        console.log("Orientation:", robot.orientation);
        console.log("Speed:", robot.speed, "m/s");
        console.log("Battery:", robot.battery + "%");
        console.log("Sensor range:", robot.sensorRange, "m");
        console.log("Max detour:", robot.maxDetour, "m");
        console.log("Active task:", robot.activeTask || "None");
        console.log("Active move:", robot.activeMove || "None");
        console.log("Paused:", robot.stopped);
        console.log("Faults:", robot.faults);

        // 5. Test an invalid robot ID
        console.log("\n----- INVALID ID TEST -----");

        const invalid = await api("robot:get", {
            robotID: "robot_03k232foemf"
        });

        console.log("INVALID RESPONSE:", invalid);

        if (!invalid.success && invalid.failureCode === 1002) {
            console.log("PASSED: Unknown robot correctly rejected.");
        } else {
            console.log("Unexpected response:", invalid);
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
