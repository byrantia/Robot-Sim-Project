
const { io } = require("socket.io-client");

// Connect to your simulator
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
        // 1. Retrieve the robot's planned path
        const result = await api("robot:path", {
            robotID
        });

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 2. Extract route information
        const path = result.data;

        console.log("\n----- ROBOT PATH -----");
        console.log("Robot ID:", path.robotID);
        console.log("Total route points:", path.route.length);
        console.log("Current route index:", path.routeIndex);
        console.log("Route progress:",
            (path.routeProgress * 100).toFixed(1) + "%"
        );

        // 3. Display every route point
        console.log("\n----- ROUTE POINTS -----");

        if (path.route.length === 0) {
            console.log("No active navigation route.");
        } else {
            path.route.forEach((point, index) => {
                console.log(`\nPoint ${index + 1}:`);
                console.log("X:", point.x);
                console.log("Y:", point.y);
                console.log("Level:", point.level);
                console.log("Node ID:", point.nodeID);
            });
        }

        // 4. Wait 3 seconds
        console.log("\nWaiting 3 seconds...");

        await new Promise(resolve => setTimeout(resolve, 3000));

        // 5. Check route progress again
        const after = await api("robot:path", {
            robotID
        });

        if (!after.success) {
            console.log("SECOND READ FAILED:", after);
            return;
        }

        console.log("\n----- PROGRESS COMPARISON -----");
        console.log("Before:",
            (path.routeProgress * 100).toFixed(1) + "%"
        );
        console.log("After:",
            (after.data.routeProgress * 100).toFixed(1) + "%"
        );

        if (after.data.routeProgress > path.routeProgress) {
            console.log("Robot made progress along its route.");
        } else {
            console.log("No increase in route progress.");
        }

        // 6. Check current robot status
        const status = await api("robot:status", { robotID });

        if (status.success) {
            console.log("\nRobot state:", status.data.state);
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
