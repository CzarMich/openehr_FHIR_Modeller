// Synthetic transport fixture only; never packaged or deployed.
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { loadConfig } from "../src/config.mjs";
import { ProcessingWorkspace } from "../src/processing.mjs";
import { ManagedDelivery } from "../src/managed-delivery.mjs";
import { createApplication } from "../src/server.mjs";
const root = mkdtempSync(join(tmpdir(), "nifi-managed-server-"));
const config = {
    ...loadConfig(),
    enabled: true,
    integrationEnabled: true,
    integrationAllowDelivery: true,
    allowWrites: true,
    dataDir: root,
    providerEncryptionKey: "ab".repeat(32),
};
const session = {
    identity: "synthetic-nifi-operator",
    reviewIdentity: {
        issuer: "https://synthetic.invalid",
        subject: "operator",
        started: Math.floor(Date.now() / 1000),
        roles: ["modelling-administrator"],
    },
};
const core = {
    ready: true,
    configuration: {},
    keys: {},
    start: async () => {},
    stop: () => {},
    request: async (s, m, path) =>
        path.includes("mappings/")
            ? { project: "lab", mappingConfirmed: true, mappingSha256: "b".repeat(64), direction: "source-to-fhir" }
            : { authorised: true },
};
const processing = new ProcessingWorkspace(config, core);
const managed = new ManagedDelivery(config, core, processing);
const source = await managed.createSource(session, {
    projectId: "lab",
    format: "json",
    identityDomain: "synthetic-fixture",
    name: "NiFi fixture",
});
const owner = processing.owner(session);
config.integrationConnectionsFile = join(root, "connections.json");
writeFileSync(
    config.integrationConnectionsFile,
    JSON.stringify({
        sources: [],
        destinations: [
            {
                id: "fixture",
                owners: [owner],
                projects: ["lab"],
                baseUrl: "https://synthetic.invalid",
                resourceTypes: ["Observation"],
            },
        ],
    }),
);
const channel = await processing.commitChannel(
    session,
    (
        await processing.previewChannel(session, {
            name: "NiFi fixture",
            projectId: "lab",
            subject: "a".repeat(64),
            sourceId: source.id,
            mode: "deliver",
            destinationId: "fixture",
            pollSeconds: 5,
            failurePolicy: "pause",
        })
    ).confirmation,
);
await processing.controlChannel(session, channel.id, "start");
let workerCalls = 0,
    postAttempts = 0,
    reads = 0;
// This fixture tests actual NiFi transport with the real private inbox/HTTP adapter.
// Mapping/validation/destination HTTP semantics have separate packaged C# tests.
processing.launch = async (job) => {
    workerCalls++;
    writeFileSync(
        join(job.directory, "state.json"),
        JSON.stringify({ status: "COMPLETED", read: 1, emitted: 1, created: 1 }),
    );
    return { status: "COMPLETED" };
};
const auth = {
    identityStore: null,
    require: () => {
        throw Object.assign(new Error("Browser authentication required"), { status: 401 });
    },
};
const server = createApplication(config, { auth, integrationCore: core, processing });
const handler = server.listeners("request")[0];
server.removeAllListeners("request");
server.on("request", (req, res) => {
    if (req.url === "/fixture/evidence") {
        res.setHeader("Content-Type", "application/json");
        res.end(
            JSON.stringify({
                workerCalls,
                postAttempts,
                reads,
                receipts: managed.db.prepare("SELECT count(*) AS n FROM managed_receipts").get().n,
            }),
        );
        return;
    }
    if (req.method === "POST" && req.url.startsWith("/chat/api/managed/")) {
        postAttempts++;
        if (postAttempts === 1) {
            res.writeHead(503, { "Retry-After": "1" });
            res.end('{"error":"Synthetic temporary unavailability"}');
            return;
        }
    }
    if (req.method === "GET" && req.url.startsWith("/chat/api/managed/")) reads++;
    handler(req, res);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
config.origin = "http://127.0.0.1:" + server.address().port;
const access = await managed.commit(
    session,
    (await managed.preview(session, { channelId: channel.id, expiresDays: 7 })).confirmation,
);
writeFileSync(process.argv[2], JSON.stringify({ origin: config.origin, channel: channel.id, token: access.token }), {
    mode: 0o600,
});
process.on("SIGTERM", () => {
    server.closeAllConnections();
    server.close(async () => {
        await processing.close();
        rmSync(root, { recursive: true, force: true });
        process.exit(0);
    });
});
