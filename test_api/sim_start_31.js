
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// Listen for simulation state changes
socket.on("sim:state", state => {
    console.log("Simulation state event:", state);
});

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Start the simulation
        console.log("\nSending sim:start...");

        const result = await api("sim:start");

        console.log("\nAPI RESPONSE:", result);

        // 2. Verify response
        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        console.log("\n----- SIMULATION STATE -----");
        console.log("State:", result.data?.state);

        if (result.data?.state === "running") {
            console.log("\nPASSED: Simulation is running.");
        } else {
            console.log("\nFAILED: Unexpected simulation state.");
        }

        // No reset, stop or task cancellation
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
