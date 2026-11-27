
const { io } = require("socket.io-client");

// ==========================================
// 1. CONFIGURATION — EDIT HERE
// ==========================================

const SERVER_URL = "http://localhost:3000";

// Robot to navigate
const ROBOT_ID = "robot_1";

// Task ID returned by queue-robot1.js
// Change this to whichever task you want to run
const TASK_ID = "task_1";

// ==========================================
// 2. CONNECT TO SIMULATOR
// ==========================================

const socket = io(SERVER_URL, {
    reconnection: false,
    timeout: 5000
});

// ==========================================
// 3. START NAVIGATION
// ==========================================

socket.on("connect", () => {

    console.log("Connected to simulator!");

    // Send navigation command
    socket.timeout(5000).emit("robot:navigate", {
        robotID: ROBOT_ID,
        taskID: TASK_ID
    }, (err, response) => {

        if (err) {
            console.error("No response from simulator.");
            socket.disconnect();
            return;
        }

        if (!response.success) {
            console.log(
                "FAILED:",
                response.failureCode,
                response.failureMessage
            );
        } else {
            console.log("Navigation started!");
            console.log("Robot:", ROBOT_ID);
            console.log("Task:", TASK_ID);
            console.log("Response:", response);
        }

        socket.disconnect();
    });
});

// Handle connection errors
socket.on("connect_error", (err) => {
    console.error("Connection failed:", err.message);
    socket.disconnect();
});
