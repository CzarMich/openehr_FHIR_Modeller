import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { ProcessingWorkspace } from "../src/processing.mjs";
import { ManagedDelivery } from "../src/managed-delivery.mjs";
import { IntegrationCore } from "../src/integration-core.mjs";
import { createApplication } from "../src/server.mjs";
import { loadConfig } from "../src/config.mjs";
async function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), "managed-delivery-"));
    const session = {
        identity: "synthetic-operator",
        reviewIdentity: {
            issuer: "https://synthetic.invalid",
            subject: "operator",
            started: Math.floor(Date.now() / 1000),
            roles: ["modelling-administrator"],
        },
    };
    const subject = "a".repeat(64),
        mappingSha256 = "b".repeat(64);
    const config = {
        ...loadConfig(),
        enabled: true,
        dataDir: root,
        providerEncryptionKey: "ab".repeat(32),
        integrationEnabled: true,
        integrationAllowDelivery: true,
        allowWrites: true,
        origin: "http://127.0.0.1",
    };
    const core = {
        ready: true,
        configuration: {},
        keys: {},
        start: async () => {},
        stop: () => {},
        request: async (_session, method, path) =>
            path.includes("mappings/")
                ? { project: "lab", subject, mappingConfirmed: true, mappingSha256 }
                : { authorised: true },
    };
    let workspace = new ProcessingWorkspace(config, core);
    let service = new ManagedDelivery(config, core, workspace);
    const source = await service.createSource(session, {
        projectId: "lab",
        format: "json",
        identityDomain: "synthetic-authority",
        name: "NiFi synthetic",
    });
    const owner = workspace.owner(session),
        destination = {
            id: "synthetic-fhir",
            baseUrl: "https://synthetic.invalid/fhir",
            owners: [owner],
            projects: ["lab"],
            resourceTypes: ["Observation"],
        };
    config.integrationConnectionsFile = join(root, "connections.json");
    writeFileSync(config.integrationConnectionsFile, JSON.stringify({ sources: [], destinations: [destination] }));
    const ticket = await workspace.previewChannel(session, {
        name: "Synthetic delivery",
        projectId: "lab",
        subject,
        sourceId: source.id,
        mode: "deliver",
        destinationId: destination.id,
        pollSeconds: 5,
        failurePolicy: "pause",
        processingMode: "ready",
        maxQueued: 2,
    });
    const channel = await workspace.commitChannel(session, ticket.confirmation);
    await workspace.controlChannel(session, channel.id, "start");
    const access = await service.preview(session, { channelId: channel.id, expiresDays: 7 });
    const credential = await service.commit(session, access.confirmation);
    const grant = service.authenticate("Bearer " + credential.token, channel.id);
    const f = {
        root,
        config,
        core,
        session,
        subject,
        source,
        owner,
        channel,
        credential,
        grant,
        get workspace() {
            return workspace;
        },
        get service() {
            return service;
        },
        restart() {
            workspace.close();
            workspace = new ProcessingWorkspace(config, core);
            config.integrationConnectionsFile = join(root, "connections.json");
            writeFileSync(
                config.integrationConnectionsFile,
                JSON.stringify({ sources: [], destinations: [destination] }),
            );
            service = new ManagedDelivery(config, core, workspace);
        },
        finish(receipt, status = "COMPLETED", extra = {}) {
            writeFileSync(
                join(workspace.jobDirectory(owner, receipt.jobId), "state.json"),
                JSON.stringify({ status, read: 1, emitted: 1, ...extra }),
            );
            workspace.inbox.finish(
                owner + ":" + channel.id,
                receipt.sourceSha256,
                status === "COMPLETED" ? "COMPLETED" : status === "WAITING_DEPENDENCIES" ? "HELD" : "BLOCKED",
            );
        },
    };
    t.after(async () => {
        await workspace.close();
        rmSync(root, { recursive: true, force: true });
    });
    return f;
}
test("managed intake pins confirmed delivery, retains snapshots and replays one receipt across restart", async (t) => {
    const f = await fixture(t),
        bytes = Buffer.from('[{"patient":"SYNTHETIC-CANARY","value":12}]');
    const receipt = f.service.submit(f.grant, "source:7", bytes);
    assert.equal(
        f.workspace.files(f.session, "lab", f.source.id).items.some((item) => item.name === "source.json"),
        false,
    );
    assert.equal(receipt.status, "ACCEPTED");
    assert.equal(receipt.deliveryConfirmed, false);
    assert.equal(
        readFileSync(join(f.workspace.jobDirectory(f.owner, receipt.jobId), "source-snapshot.bin")).equals(bytes),
        true,
    );
    assert.equal(f.service.submit(f.grant, "source:7", bytes).submissionId, receipt.submissionId);
    assert.equal(f.service.submit(f.grant, "different-key", bytes).jobId, receipt.jobId);
    assert.throws(() => f.service.submit(f.grant, "source:7", Buffer.from("[]")), /different content/);
    assert.equal(f.workspace.inbox.summary(f.owner + ":" + f.channel.id).counts.QUEUED, 1);
    f.restart();
    const grant = f.service.authenticate("Bearer " + f.credential.token, f.channel.id);
    assert.equal(f.service.submit(grant, "source:7", bytes).replayed, true);
    assert.equal(f.service.receipt(grant, receipt.submissionId).channelStatus, "INTERRUPTED");
    f.finish(receipt);
    const result = f.service.receipt(grant, receipt.submissionId);
    assert.equal(result.status, "DELIVERED");
    assert.equal(result.deliveryConfirmed, true);
    assert.equal(JSON.stringify(result).includes("SYNTHETIC-CANARY"), false);
});
test("managed grant rotation, revocation, expiry, scope and assignment changes fail closed", async (t) => {
    const f = await fixture(t);
    assert.throws(() => f.service.authenticate("Bearer " + f.credential.token, "f".repeat(64)), /invalid/);
    assert.throws(
        () => f.service.authenticate("Bearer " + f.credential.token.slice(0, -1) + "Z", f.channel.id),
        /invalid/,
    );
    const receipt = f.service.submit(f.grant, "event", Buffer.from("[{}]"));
    const second = await f.service.commit(
        f.session,
        (await f.service.preview(f.session, { channelId: f.channel.id, expiresDays: 30 })).confirmation,
    );
    assert.throws(() => f.service.authenticate("Bearer " + f.credential.token, f.channel.id), /invalid/);
    const current = f.service.authenticate("Bearer " + second.token, f.channel.id);
    f.channel.revision++;
    f.workspace.persist(f.channel);
    assert.throws(() => f.service.submit(current, "next", Buffer.from("[{}]")), /Channel changed/);
    assert.equal(f.service.receipt(current, receipt.submissionId).submissionId, receipt.submissionId);
    await f.service.revoke(f.session, { channelId: f.channel.id });
    assert.throws(() => f.service.authenticate("Bearer " + second.token, f.channel.id), /invalid/);
    assert.equal(f.channel.status, "RUNNING");
    f.service.db.prepare("UPDATE managed_grants SET revoked=0,expires=0").run();
    assert.throws(() => f.service.authenticate("Bearer " + second.token, f.channel.id), /invalid/);
});
test("held and uncertain jobs never appear delivered; mixed failures stay visible", async (t) => {
    const f = await fixture(t),
        receipt = f.service.submit(f.grant, "event", Buffer.from("[{}]"));
    f.finish(receipt, "WAITING_DEPENDENCIES", { held: 1, emitted: 0 });
    assert.equal(f.service.receipt(f.grant, receipt.submissionId).status, "HELD");
    f.finish(receipt, "BLOCKED", { uncertain: 1 });
    assert.equal(f.service.receipt(f.grant, receipt.submissionId).status, "REQUIRES_REVIEW");
    assert.equal(f.service.submit(f.grant, "event", Buffer.from("[{}]")).deliveryConfirmed, false);
    f.finish(receipt, "COMPLETED_WITH_FAILURES", { rejected: 1 });
    assert.equal(f.service.receipt(f.grant, receipt.submissionId).status, "FAILED");
});
test("bounded intake rejects overload and disabled destinations but permits safe receipt replay", async (t) => {
    const f = await fixture(t),
        bytes = Buffer.from("[{}]");
    const first = f.service.submit(f.grant, "one", bytes);
    f.service.submit(f.grant, "two", Buffer.from('[{"n":2}]'));
    assert.throws(
        () => f.service.submit(f.grant, "three", Buffer.from('[{"n":3}]')),
        (e) => e.status === 429,
    );
    assert.equal(f.service.submit(f.grant, "one", bytes).submissionId, first.submissionId);
    assert.throws(() => f.service.submit(f.grant, "bad key", bytes), /stable/);
    assert.throws(
        () => f.service.submit(f.grant, "empty", Buffer.alloc(0)),
        (e) => e.status === 413,
    );
    f.config.integrationAllowDelivery = false;
    assert.throws(
        () => f.service.submit(f.grant, "four", bytes),
        (e) => e.status === 403,
    );
    assert.equal(f.service.receipt(f.grant, first.submissionId).deliveryConfirmed, false);
});
test("managed sources dispatch the durable inbox without polling orphan files; explicit restart required", async (t) => {
    const f = await fixture(t),
        bytes = Buffer.from("[{}]");
    writeFileSync(join(f.workspace.source(f.owner, "lab", f.source.id).root, "9".repeat(64) + ".json"), bytes);
    let launched = 0;
    f.workspace.launch = async (job) => {
        launched++;
        writeFileSync(join(job.directory, "state.json"), JSON.stringify({ status: "COMPLETED", read: 1, emitted: 1 }));
        return { status: "COMPLETED" };
    };
    await f.workspace.tick();
    assert.equal(launched, 0);
    const receipt = f.service.submit(f.grant, "one", bytes);
    await f.workspace.tick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(launched, 1);
    assert.equal(f.service.receipt(f.grant, receipt.submissionId).status, "DELIVERED");
    f.restart();
    assert.throws(
        () => f.service.submit(f.grant, "two", Buffer.from('[{"n":2}]')),
        (e) => e.status === 503,
    );
    await f.workspace.controlChannel(f.session, f.channel.id, "start");
    assert.equal(f.service.submit(f.grant, "two", Buffer.from('[{"n":2}]')).status, "ACCEPTED");
});
test("a changed review cannot issue a credential; non-managed and export sources cannot become managed delivery", async (t) => {
    const f = await fixture(t);
    const preview = await f.service.preview(f.session, { channelId: f.channel.id, expiresDays: 7 });
    f.channel.revision++;
    f.workspace.persist(f.channel);
    await assert.rejects(f.service.commit(f.session, preview.confirmation), /changed channel/);
    f.channel.mode = "export";
    assert.throws(() => f.service.channel(f.owner, f.channel.id), /delivery channel/);
    f.channel.mode = "deliver";
    f.core.request = async () => {
        throw Object.assign(new Error("Human administrator required"), { status: 403 });
    };
    await assert.rejects(
        f.service.createSource(f.session, {
            projectId: "lab",
            format: "json",
            identityDomain: "synthetic",
            name: "Denied",
        }),
        (e) => e.status === 403,
    );
});
test("actual managed HTTP adapter authenticates before intake, returns Location and never opens browser APIs", async (t) => {
    const f = await fixture(t);
    const auth = {
        identityStore: null,
        require: () => {
            throw Object.assign(new Error("Browser sign-in required"), { status: 401 });
        },
    };
    const server = createApplication(f.config, { auth, integrationCore: f.core, processing: f.workspace });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    f.config.origin = "http://127.0.0.1:" + server.address().port;
    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    });
    const path = "/chat/api/managed/v1/channels/" + f.channel.id + "/submissions";
    const headers = {
        Authorization: "Bearer " + f.credential.token,
        "Content-Type": "application/octet-stream",
        "Idempotency-Key": "SYNTHETIC-HTTP-1",
    };
    assert.equal((await fetch(f.config.origin + path, { method: "POST", body: "[{}]" })).status, 401);
    let response = await fetch(f.config.origin + path, { method: "POST", headers, body: "[{}]" });
    assert.equal(response.status, 202);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const receipt = await response.json();
    assert.equal(response.headers.get("location"), receipt.statusUrl);
    response = await fetch(f.config.origin + path, { method: "POST", headers, body: "[{}]" });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).replayed, true);
    assert.equal((await fetch(f.config.origin + path, { method: "POST", headers, body: "[]" })).status, 409);
    assert.equal((await fetch(receipt.statusUrl, { headers })).status, 200);
    assert.equal((await fetch(f.config.origin + "/chat/api/integration/jobs", { headers })).status, 401);
    assert.equal(
        (await fetch(f.config.origin + path + "?token=no", { method: "POST", headers, body: "[{}]" })).status,
        404,
    );
    assert.equal(
        (
            await fetch(f.config.origin + path, {
                method: "POST",
                headers: { ...headers, Origin: "https://other.invalid" },
                body: "[{}]",
            })
        ).status,
        403,
    );
    f.finish(receipt);
    assert.equal((await (await fetch(receipt.statusUrl, { headers })).json()).status, "DELIVERED");
});
test("real core adapter admits only the protected destination-access path with human proof", async () => {
    const now = Math.floor(Date.now() / 1000),
        config = {
            origin: "https://synthetic.invalid",
            reviewKeyId: "test",
            reviewSigningKey: "ab".repeat(32),
            sessionSeconds: 100,
            reviewSessionSeconds: 60,
        };
    let sent;
    const core = new IntegrationCore(config, {
        fetcher: async (url, options) => {
            sent = { url, options };
            return new Response(JSON.stringify({ authorised: true }), {
                headers: { "content-type": "application/json" },
            });
        },
    });
    core.ready = true;
    await core.request(
        {
            identity: "test",
            reviewIdentity: {
                issuer: "https://synthetic.invalid/identity",
                subject: "operator",
                started: now,
                roles: ["modelling-administrator"],
            },
        },
        "POST",
        "/api/v1/integration/projects/lab/destination-access",
        { action: "configure" },
    );
    assert.match(sent.url, /destination-access$/);
    assert.match(sent.options.headers.Authorization, /^Bearer /);
    await assert.rejects(
        core.request({ identity: "service" }, "POST", "/api/v1/integration/projects/lab/destination-access", {
            action: "configure",
        }),
        (e) => e.status === 401,
    );
});

test("no-output completion and already-present resources have distinct final outcomes", async (t) => {
    const f = await fixture(t),
        receipt = f.service.submit(f.grant, "one", Buffer.from("[{}]"));
    f.finish(receipt, "COMPLETED", { emitted: 0 });
    assert.equal(f.service.receipt(f.grant, receipt.submissionId).status, "COMPLETED_NO_OUTPUT");
    assert.equal(f.service.receipt(f.grant, receipt.submissionId).deliveryConfirmed, false);
    f.finish(receipt, "COMPLETED", { emitted: 0, alreadyPresent: 1 });
    const result = f.service.receipt(f.grant, receipt.submissionId);
    assert.equal(result.status, "DELIVERED");
    assert.equal(result.counts.alreadyPresent, 1);
    assert.equal(result.counts.emitted, 0);
});

test("changed channel assignments cannot relabel previously processed bytes as a new mapping", async (t) => {
    const f = await fixture(t),
        bytes = Buffer.from("[{}]");
    const receipt = f.service.submit(f.grant, "one", bytes);
    f.finish(receipt);
    f.channel.subject = "f".repeat(64);
    f.channel.mappingSha256 = "e".repeat(64);
    f.channel.revision++;
    f.workspace.persist(f.channel);
    const current = { ...f.grant, revision: f.channel.revision };
    assert.throws(() => f.service.submit(current, "new-key", bytes), /different reviewed assignment/);
    assert.equal(f.service.receipt(current, receipt.submissionId).mappingSubject, f.subject);
});
