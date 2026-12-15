
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    let originalOrder = null;
    let changed = false;

    try {
        // 1. Get the current map
        const map = await api("map:get");

        if (!map.success) {
            console.log("MAP ERROR:", map.failureMessage);
            return;
        }

        // 2. Extract the original level order
        originalOrder = map.data.levels.map(
            level => level.name
        );

        console.log("\n----- ORIGINAL ORDER -----");

        originalOrder.forEach((level, index) => {
            console.log(`z=${index}: ${level}`);
        });

        if (originalOrder.length < 2) {
            console.log("\nAt least 2 levels are needed.");
            return;
        }

        // 3. Avoid changing order during active movement
        const robots = await api("robot:list");

        if (!robots.success) {
            console.log("ROBOT LIST ERROR:", robots);
            return;
        }

        const busy = robots.data.some(
            robot => robot.activeTask || robot.activeMove
        );

        if (busy) {
            console.log("\nSome robots are executing operations.");
            console.log("Run this test when they are finished.");
            return;
        }

        // 4. Reverse the existing level order
        const newOrder = [...originalOrder].reverse();

        console.log("\n----- REQUESTED ORDER -----");

        newOrder.forEach((level, index) => {
            console.log(`z=${index}: ${level}`);
        });

        // 5. Send map:level-order
        console.log("\nSending map:level-order...");

        const result = await api("map:level-order", {
            levels: newOrder
        });

        console.log("API RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        changed = true;

        // 6. Verify the updated map order
        const updated = await api("map:get");

        if (!updated.success) {
            console.log("GET FAILED:", updated);
            return;
        }

        const actualOrder = updated.data.levels.map(
            level => level.name
        );

        console.log("\n----- UPDATED ORDER -----");

        actualOrder.forEach((level, index) => {
            console.log(`z=${index}: ${level}`);
        });

        const matches = JSON.stringify(actualOrder) ===
            JSON.stringify(newOrder);

        if (matches) {
            console.log("\nPASSED: Level order updated.");
        } else {
            console.log("\nFAILED: Unexpected level order.");
        }

        // 7. Test an invalid level list
        console.log("\n----- INVALID INPUT TEST -----");

        const invalid = await api("map:level-order", {
            levels: ["mkdo"]
        });

        if (!invalid.success) {
            console.log("PASSED: Invalid level list rejected.");
            console.log("Error code:", invalid.failureCode);
        } else {
            console.log("FAILED: Invalid list accepted.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);

    } finally {
        // 8. Restore original level order
        if (changed && originalOrder) {
            console.log("\nRestoring original order...");

            try {
                const restore = await api(
                    "map:level-order",
                    { levels: originalOrder }
                );

                if (restore.success) {
                    console.log("PASSED: Original order restored.");
                } else {
                    console.log("RESTORE FAILED:", restore);
                }

            } catch (error) {
                console.error(
                    "RESTORE ERROR:",
                    error.message
                );
            }
        }

        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
