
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
        // 1. Find an existing robot
        const list = await api("robot:list");

        if (!list.success || !list.data?.length) {
            console.log("No robots found. Create one first.");
            return;
        }

        const robotID = list.data[0].robotID;
        console.log("Robot found:", robotID);

        // 2. Display original settings
        const before = await api("robot:get", { robotID });

        console.log("\n----- BEFORE -----");
        console.log("Name:", before.data.name);
        console.log("Speed:", before.data.speed);
        console.log("Sensor range:", before.data.sensorRange);
        console.log("Max detour:", before.data.maxDetour);
        console.log("Battery:", before.data.battery);
        console.log("Runtime:", before.data.runtime);

        // 3. Change robot settings
        const result = await api("robot:configure", {
            robotID: robotID,
            fields: {
                name: "Configured Robot",
                speed: 0.8,
                sensorRange: 3,
                maxDetour: 6,
                battery: 80,
                runtime: "10 hours"
            }
        });

        console.log("\nCONFIGURE RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 4. Retrieve the updated settings
        const after = await api("robot:get", { robotID });

        console.log("\n----- AFTER -----");
        console.log("Name:", after.data.name);
        console.log("Speed:", after.data.speed);
        console.log("Sensor range:", after.data.sensorRange);
        console.log("Max detour:", after.data.maxDetour);
        console.log("Battery:", after.data.battery);
        console.log("Runtime:", after.data.runtime);

        // 5. Verify the changes
        const r = after.data;

        const passed =
            r.name === "Configured Robot" &&
            r.speed === 0.8 &&
            r.sensorRange === 3 &&
            r.maxDetour === 6 &&
            r.battery === 80 &&
            r.runtime === 36000;

        console.log("\nVERIFICATION:",
            passed ? "PASSED" : "FAILED");

        // 6. Test an invalid setting
        console.log("\n----- INVALID SPEED TEST -----");

        const invalid = await api("robot:configure", {
            robotID,
            fields: {
                speed: -1
            }
        });

        console.log("INVALID RESPONSE:", invalid);

        if (!invalid.success && invalid.failureCode === 1001) {
            console.log("PASSED: Invalid speed rejected.");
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
