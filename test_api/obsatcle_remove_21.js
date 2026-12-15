
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THIS VALUE =====
const obstacleID = "obstacle_3";
// =============================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Retrieve all existing obstacles
        const before = await api("obstacle:list");

        if (!before.success) {
            console.log("LIST FAILED:", before);
            return;
        }

        console.log("\n----- BEFORE -----");
        console.log("Total obstacles:", before.data.length);

        // 2. Find the obstacle we want to remove
        const obstacle = before.data.find(
            o => o.obstacleID === obstacleID
        );

        if (!obstacle) {
            console.log("Obstacle not found:", obstacleID);

            console.log("\nAvailable obstacle IDs:");
            before.data.forEach(o => {
                console.log(o.obstacleID);
            });

            return;
        }

        console.log("Obstacle found:", obstacle.obstacleID);
        console.log("Level:", obstacle.level);
        console.log("Position:", obstacle.x, obstacle.y);
        console.log("Radius:", obstacle.radius);

        // 3. Remove the obstacle
        console.log("\nSending obstacle:remove...");

        const result = await api("obstacle:remove", {
            obstacleID
        });

        console.log("REMOVE RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 4. Retrieve the obstacle list again
        const after = await api("obstacle:list");

        if (!after.success) {
            console.log("VERIFICATION FAILED:", after);
            return;
        }

        console.log("\n----- AFTER -----");
        console.log("Total obstacles:", after.data.length);

        // 5. Verify the obstacle was removed
        const stillExists = after.data.some(
            o => o.obstacleID === obstacleID
        );

        if (!stillExists) {
            console.log("\nPASSED: Obstacle removed successfully.");
        } else {
            console.log("\nFAILED: Obstacle still exists.");
        }

        // 6. Try removing the same obstacle again
        console.log("\n----- REMOVE AGAIN TEST -----");

        const again = await api("obstacle:remove", {
            obstacleID
        });

        console.log("SECOND RESPONSE:", again);

        if (!again.success) {
            console.log("PASSED: Unknown obstacle rejected.");
            console.log("Error code:", again.failureCode);
        } else {
            console.log("FAILED: Removed obstacle was accepted again.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Disconnect only.
        // Do not modify robots or other obstacles.
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
