
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // Pause the entire simulation
        const result = await socket
            .timeout(5000)
            .emitWithAck("sim:pause", {});

        if (result.success) {
            console.log("PASSED: Simulation paused.");
            console.log("State:", result.data.state);
        } else {
            console.log("FAILED:", result.failureMessage);
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        socket.disconnect();
        console.log("Test finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
