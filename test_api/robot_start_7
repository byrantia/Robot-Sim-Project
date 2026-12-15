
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
        // 1. Get all robots
        const list = await api("robot:list");

        if (!list.success) {
            console.log("FAILED:", list);
            return;
        }

        // 2. Find a robot with a paused job
        const robot = list.data.find(r =>
            r.state === "Paused" && r.activeTask
        );

        if (!robot) {
            console.log("No paused Go To job found.");
            console.log("Start a job in the UI and press Pause first.");
            return;
        }

        const robotID = robot.robotID;

        console.log("Robot found:", robotID);
        console.log("BEFORE:", robot.state);
        console.log("Task ID:", robot.activeTask);

        // 3. Resume the robot
        console.log("\nSending robot:start...");

        const result = await api("robot:start", {
            robotID
        });

        console.log("API RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 4. Check the robot state
        const after = await api("robot:get", {
            robotID
        });

        console.log("\nAFTER:", after.data.state);
        console.log("Paused:", after.data.stopped);
        console.log("Active task:", after.data.activeTask);

        if (
            after.data.state !== "Paused" &&
            after.data.stopped === false
        ) {
            console.log("\nPASSED: Robot resumed successfully.");
        } else {
            console.log("\nFAILED: Robot is still paused.");
        }

        // 5. Test invalid robot ID
        console.log("\n----- INVALID ID TEST -----");

        const invalid = await api("robot:start", {
            robotID: "robot_99999"
        });

        console.log("INVALID RESPONSE:", invalid);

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
