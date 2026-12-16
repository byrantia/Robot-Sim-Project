
const { io } = require("socket.io-client");

const URL = "http://localhost:3000";

// Client 1: Monitor API traffic
const monitor = io(URL, {
    reconnection: false,
    autoConnect: false,
    auth: { client: "test-monitor" }
});

// Client 2: Simulate external software
const external = io(URL, {
    reconnection: false,
    autoConnect: false,
    auth: { client: "external-test" }
});

async function api(socket, event, data = {}) {
    return socket.timeout(5000).emitWithAck(event, data);
}

function connect(socket) {
    return new Promise((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("connect_error", reject);
        socket.connect();
    });
}

function waitForTrace(event, clientID) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            monitor.off("api:trace", handler);
            reject(new Error("No API trace received."));
        }, 5000);

        function handler(trace) {
            if (
                trace.event === event &&
                trace.client?.id === clientID
            ) {
                clearTimeout(timeout);
                monitor.off("api:trace", handler);
                resolve(trace);
            }
        }

        monitor.on("api:trace", handler);
    });
}

async function main() {
    try {
        await Promise.all([
            connect(monitor),
            connect(external)
        ]);

        console.log("Connected both clients!");

        // ===== TEST 1: SUBSCRIBE =====
        console.log("\n--- TEST 1: SUBSCRIBE ---");

        const sub = await api(
            monitor,
            "api:trace:subscribe"
        );

        console.log("Response:", sub);
        if (!sub.success) throw new Error("Subscribe failed");

        console.log("PASSED: Subscribed successfully.");
        console.log("History entries:", sub.data.history.length);

        // ===== TEST 2: RECEIVE API TRACE =====
        console.log("\n--- TEST 2: API TRACE ---");

        const tracePromise = waitForTrace(
            "teleop:get",
            external.id
        );

        const result = await api(external, "teleop:get");

        console.log("External API response:", result);

        const trace = await tracePromise;

        console.log("\nReceived API trace:");
        console.log("Event:", trace.event);
        console.log("Client:", trace.client);
        console.log("Request:", trace.payload);
        console.log("Response:", trace.reply);
        console.log("Duration:", trace.ms, "ms");

        if (JSON.stringify(trace.reply) !== JSON.stringify(result)) {
            throw new Error("Trace response does not match API response");
        }

        console.log("PASSED: External API request captured.");

        // ===== TEST 3: UNSUBSCRIBE =====
        console.log("\n--- TEST 3: UNSUBSCRIBE ---");

        const unsub = await api(
            monitor,
            "api:trace:unsubscribe"
        );

        console.log("Response:", unsub);
        if (!unsub.success) throw new Error("Unsubscribe failed");

        let receivedAfterUnsubscribe = false;

        function checkTrace(trace) {
            if (
                trace.event === "robot:get" &&
                trace.payload?.robotID === "__trace_test__"
            ) {
                receivedAfterUnsubscribe = true;
            }
        }

        monitor.on("api:trace", checkTrace);

        // Send an API request after unsubscribing
        await api(external, "robot:get", {
            robotID: "__trace_test__"
        });

        await new Promise(resolve => setTimeout(resolve, 500));

        monitor.off("api:trace", checkTrace);

        if (!receivedAfterUnsubscribe) {
            console.log("PASSED: No trace received after unsubscribe.");
        } else {
            console.log("FAILED: Trace still received after unsubscribe.");
        }

        console.log("\nAll tracing tests finished.");

    } catch (error) {
        console.error("TEST ERROR:", error.message);
    } finally {
        monitor.disconnect();
        external.disconnect();
    }
}

main();
