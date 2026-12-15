
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THIS VALUE =====
const levelFilter = "0#0#L2";
// Change to a valid level from your map
// =============================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Get all available locations
        console.log("\nSending location:list...");

        const result = await api("location:list");

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 2. Extract the locations array
        const locations = result.data.locations;

        console.log("\n----- ALL LOCATIONS -----");
        console.log("Total locations:", locations.length);

        // 3. Display each location
        for (const location of locations) {
            console.log("\n--------------------");
            console.log("Name:", location.name);
            console.log("Level:", location.level);
            console.log("Node ID:", location.nodeID);
            console.log("X:", location.x);
            console.log("Y:", location.y);
            console.log("Charger:", location.charger);
        }

        // 4. Find charging locations
        const chargers = locations.filter(
            location => location.charger === true
        );

        console.log("\n----- CHARGING LOCATIONS -----");
        console.log("Total chargers:", chargers.length);

        for (const charger of chargers) {
            console.log(
                charger.name,
                "| Level:",
                charger.level,
                "| Node:",
                charger.nodeID
            );
        }

        // 5. Test filtering by map level
        console.log("\n----- LEVEL FILTER TEST -----");

        const filtered = await api("location:list", {
            level: levelFilter
        });

        if (!filtered.success) {
            console.log("FILTER FAILED:", filtered.failureMessage);
            return;
        }

        console.log("Requested level:", levelFilter);
        console.log(
            "Locations found:",
            filtered.data.locations.length
        );

        for (const location of filtered.data.locations) {
            console.log("-", location.name);
        }

        // 6. Verify the filtering
        const correctLevel = filtered.data.locations.every(
            location => location.level === levelFilter
        );

        const expectedCount = locations.filter(
            location => location.level === levelFilter
        ).length;

        const correctCount =
            filtered.data.locations.length === expectedCount;

        if (correctLevel && correctCount) {
            console.log("\nPASSED: Location filtering works.");
        } else {
            console.log("\nFAILED: Unexpected filter result.");
        }

        // 7. Test an invalid level
        console.log("\n----- INVALID LEVEL TEST -----");

        const invalid = await api("location:list", {
            level: "INVALID_LEVEL"
        });

        if (!invalid.success) {
            console.log("PASSED: Invalid level rejected.");
            console.log("Error code:", invalid.failureCode);
            console.log("Reason:", invalid.failureMessage);
        } else {
            console.log("FAILED: Invalid level was accepted.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Read-only test
        // No robots or map locations are changed
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
