const { io } = require("socket.io-client");


// Connect to the existing simulator
const socket = io("http://localhost:3000", {
reconnection: false
});

// Function to send an API command and receive the response
async function api(event, data = {}) {
return socket.timeout(5000).emitWithAck(event, data);
}

socket.on("connect", async () => {
console.log("Connected to simulator!");

let robotID;

try {
// 1. Find an existing robot
const list = await api("robot:list");

if (!list.success || !list.data?.length) {
console.log("No robots found. Add a robot in the UI first.");
return;
}

robotID = list.data[0].robotID;
console.log("Robot found:", robotID);

// 2. Get original position
const before = await api("robot:position", { robotID });

console.log("BEFORE:", before.data.position);

// 3. Send robot:move while Teleop is OFF
console.log("\nSending robot:move (forward 1 metre)...");

const result = await api("robot:move", {
robotID: robotID,
command: "backward",
distance: 10
});

console.log("API RESPONSE:", result);

// 4. Give the simulator time to move
await new Promise(resolve => setTimeout(resolve, 3000));

// 5. Check the new position
const after = await api("robot:position", { robotID });

console.log("AFTER:", after.data.position);

// 6. Compare positions
const a = before.data.position;
const b = after.data.position;

const moved = Math.hypot(b.x - a.x, b.y - a.y);

console.log("\nDistance moved:", moved.toFixed(3), "metres");

if (moved > 0.001) {
console.log("BUG CONFIRMED: Robot moved while Teleop was OFF!");
} else if (!result.success) {
console.log("Move rejected:", result.failureMessage);
} else {
console.log("Command accepted, but robot did not move.");
console.log("Check for obstacles, walls or simulation pause.");
}

} catch (error) {
console.error("TEST ERROR:", error.message);
} finally {
// Stop any movement before disconnecting
if (robotID) {
try {
await api("robot:move", {
robotID,
command: "stop"
});
} catch (error) {
console.log("Could not send stop:", error.message);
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