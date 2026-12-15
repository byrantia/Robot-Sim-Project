
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// Set true if you want to test pausing first.
// Default false preserves the current simulation
// until sim:resume is sent.
const PAUSE_FIRST = false;

// Listen for simulation state updates
socket.on("sim:state", state => {
    console.log("Simulation state:", state);
});

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Optional: pause the simulation
        if (PAUSE_FIRST) {
            console.log("\nSending sim:pause...");

            const paused = await api("sim:pause");

            if (!paused.success) {
                console.log("PAUSE FAILED:", paused);
                return;
            }

            console.log("Paused state:", paused.data.state);
        }

        // 2. Resume the simulation
        console.log("\nSending sim:resume...");

        const result = await api("sim:resume");

        console.log("\nAPI RESPONSE:", result);

        // 3. Verify success
        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        console.log("\n----- RESULT -----");
        console.log("Simulation state:", result.data.state);

        if (result.data.state === "running") {
            console.log("\nPASSED: Simulation is running.");
        } else {
            console.log("\nFAILED: Unexpected state.");
        }

        // Leave simulation running.
        // Do not reset or cancel any tasks.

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
