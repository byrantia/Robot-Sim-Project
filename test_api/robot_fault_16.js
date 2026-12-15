
const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false
});

async function api(event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

// ===== CHANGE THESE VALUES =====
const robotID = "robot_1";

const faultType = "wheel";
// Options: motor, wheel

const severity = 100;
// 0 = No fault
// 50 = Half speed (if the other fault is 0)
// 100 = Cannot move
// ===============================

socket.on("connect", async () => {
    console.log("Connected to simulator!");

    try {
        // 1. Get the robot's original information
        const before = await api("robot:get", {
            robotID
        });

        if (!before.success) {
            console.log("ROBOT ERROR:", before);
            return;
        }

        console.log("Robot:", robotID);

        console.log("\n----- BEFORE -----");
        console.log("State:", before.data.state);
        console.log("Speed:", before.data.speed, "m/s");
        console.log("Faults:", before.data.faults);

        // 2. Apply the hardware fault
        console.log("\nSending robot:fault...");

        const result = await api("robot:fault", {
            robotID,
            type: faultType,
            severity: severity
        });

        console.log("API RESPONSE:", result);

        if (!result.success) {
            console.log("FAILED:", result.failureMessage);
            return;
        }

        // 3. Retrieve the updated robot information
        const after = await api("robot:get", {
            robotID
        });

        if (!after.success) {
            console.log("GET FAILED:", after);
            return;
        }

        const robot = after.data;

        console.log("\n----- AFTER -----");
        console.log("State:", robot.state);
        console.log("Speed setting:", robot.speed, "m/s");
        console.log("Motor fault:", robot.faults.motor + "%");
        console.log("Wheel fault:", robot.faults.wheel + "%");

        // 4. Calculate effective movement speed
        const motorFactor = 1 - robot.faults.motor / 100;
        const wheelFactor = 1 - robot.faults.wheel / 100;

        const effectiveSpeed =
            robot.speed * motorFactor * wheelFactor;

        console.log(
            "Effective speed:",
            effectiveSpeed.toFixed(3),
            "m/s"
        );

        // 5. Verify the fault was applied
        if (robot.faults[faultType] === severity) {
            console.log("\nPASSED: Fault applied successfully.");
        } else {
            console.log("\nFAILED: Fault value mismatch.");
        }

        // 6. Check invalid severity
        console.log("\n----- INVALID INPUT TEST -----");

        const invalid = await api("robot:fault", {
            robotID,
            type: "motor",
            severity: 150
        });

        console.log("INVALID RESPONSE:", invalid);

        if (!invalid.success && invalid.failureCode === 1001) {
            console.log("PASSED: Invalid severity rejected.");
        }

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        // Leave the fault applied.
        // Do not clear the fault or change the robot state.
        socket.disconnect();
        console.log("\nTest finished.");
    }
});

socket.on("connect_error", error => {
    console.error("Connection failed:", error.message);
    socket.disconnect();
});
