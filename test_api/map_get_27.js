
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
        // 1. Retrieve the currently loaded map
        console.log("\nSending map:get...");

        const result = await api("map:get");

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("MAP ERROR:", result.failureMessage);
            return;
        }

        // 2. Extract map information
        const map = result.data;

        console.log("\n----- MAP INFORMATION -----");
        console.log("Site:", map.site);
        console.log("Total levels:", map.levels.length);
        console.log("Total lifts:", map.lifts.length);

        // 3. Display all map levels
        console.log("\n----- MAP LEVELS -----");

        for (const level of map.levels) {
            console.log("\n--------------------");
            console.log("Level:", level.name);
            console.log("Navigation nodes:", level.nodes);
            console.log("Points of Interest:", level.pois);
        }

        // 4. Calculate total nodes and POIs
        const totalNodes = map.levels.reduce(
            (sum, level) => sum + level.nodes,
            0
        );

        const totalPOIs = map.levels.reduce(
            (sum, level) => sum + level.pois,
            0
        );

        console.log("\n----- TOTALS -----");
        console.log("Total navigation nodes:", totalNodes);
        console.log("Total POIs:", totalPOIs);

        // 5. Display all configured lifts
        console.log("\n----- LIFTS -----");

        if (map.lifts.length === 0) {
            console.log("No lifts configured.");
        }

        for (const lift of map.lifts) {
            console.log("\n--------------------");
            console.log("Lift ID:", lift.id);
            console.log("Lift name:", lift.name);
            console.log("Serves levels:", lift.levels.join(", "));
        }

        // 6. Verify the response structure
        console.log("\n----- VERIFICATION -----");

        const valid =
            Array.isArray(map.levels) &&
            Array.isArray(map.lifts);

        if (valid) {
            console.log("PASSED: Valid map response.");
        } else {
            console.log("FAILED: Unexpected map structure.");
        }

        // 7. Retrieve the map again
        const again = await api("map:get");

        if (
            again.success &&
            JSON.stringify(again.data) === JSON.stringify(map)
        ) {
            console.log("PASSED: Map summary unchanged.");
        } else {
            console.log("Map changed between requests.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Read-only test
        // Do not change, reload or reset the map
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
