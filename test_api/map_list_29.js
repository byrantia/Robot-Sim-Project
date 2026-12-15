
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
        // 1. Request available map files
        console.log("\nSending map:list...");

        const result = await api("map:list");

        console.log("\nAPI RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            console.log("Error code:", result.failureCode);
            return;
        }

        // 2. Extract the map list
        const maps = result.data?.maps;

        if (!Array.isArray(maps)) {
            console.log("FAILED: Expected a maps array.");
            return;
        }

        console.log("\n----- AVAILABLE MAPS -----");
        console.log("Total maps:", maps.length);

        // 3. Display every map
        if (maps.length === 0) {
            console.log("No JSON map files found.");
        }

        for (const map of maps) {
            console.log("\n----------------------");
            console.log("Filename:", map.name);
            console.log("Edited copy:", map.edited);
        }

        // 4. Separate original and edited maps
        const originals = maps.filter(
            map => map.edited === false
        );

        const editedMaps = maps.filter(
            map => map.edited === true
        );

        console.log("\n----- SUMMARY -----");
        console.log("Original maps:", originals.length);
        console.log("Edited maps:", editedMaps.length);

        // 5. Check response format
        const valid = maps.every(map =>
            typeof map.name === "string" &&
            typeof map.edited === "boolean"
        );

        if (valid) {
            console.log("\nPASSED: Valid map list returned.");
        } else {
            console.log("\nFAILED: Invalid map entry.");
        }

        // 6. Check that filenames are sorted
        const sorted = [...maps]
            .map(map => map.name)
            .sort();

        const actual = maps.map(map => map.name);

        if (JSON.stringify(actual) === JSON.stringify(sorted)) {
            console.log("PASSED: Maps are sorted.");
        } else {
            console.log("FAILED: Map order is incorrect.");
        }

        // 7. Retrieve map list again
        const again = await api("map:list");

        if (
            again.success &&
            JSON.stringify(again.data.maps) === JSON.stringify(maps)
        ) {
            console.log("PASSED: Map list unchanged.");
        } else {
            console.log("Map list changed between requests.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Read-only test
        // No map is loaded, changed or deleted
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
