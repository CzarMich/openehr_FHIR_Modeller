import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
    mkdirSync,
    writeFileSync,
    renameSync,
    openSync,
    closeSync,
    fsyncSync,
    existsSync,
    readFileSync,
    statSync,
} from "node:fs";
import { join, dirname, resolve } from "node:path";
import { problem } from "./personal-http.mjs";
const hash = (v) => createHash("sha256").update(v).digest("hex");
const hex = /^[a-f0-9]{64}$/;
const formats = ["csv", "json", "fhir-json", "openehr-json", "xml", "xlsx", "hl7-v2", "hl7-v2-xml", "hl7-v3", "cda"];
function save(file, bytes) {
    const temp = file + "." + randomBytes(8).toString("hex") + ".tmp";
    writeFileSync(temp, bytes, { mode: 0o600, flag: "wx" });
    const fd = openSync(temp, "r");
    try {
        fsyncSync(fd);
    } finally {
        closeSync(fd);
    }
    renameSync(temp, file);
    const parent = openSync(join(file, ".."), "r");
    try {
        fsyncSync(parent);
    } finally {
        closeSync(parent);
    }
}
function syncParents(directory, root) {
    let current = resolve(directory);
    const boundary = resolve(root);
    for (;;) {
        const fd = openSync(current, "r");
        try {
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        if (current === boundary) return;
        const parent = dirname(current);
        if (parent === current) throw problem("Private durability boundary is unavailable.", 503);
        current = parent;
    }
}
function fields(input, names) {
    if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        Object.keys(input).some((k) => !names.includes(k))
    )
        throw problem("Invalid managed delivery request.");
}
export class ManagedDelivery {
    constructor(config, core, processing, { clock = Date.now } = {}) {
        this.config = config;
        this.core = core;
        this.processing = processing;
        this.clock = clock;
        this.db = processing.inbox.db;
        this.db.exec(`CREATE TABLE IF NOT EXISTS managed_grants (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, channel TEXT NOT NULL, revision INTEGER NOT NULL,
            issuer TEXT NOT NULL, digest TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL, revoked_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE IF NOT EXISTS managed_receipts (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, channel TEXT NOT NULL, revision INTEGER NOT NULL,
            event TEXT NOT NULL, source TEXT NOT NULL, job TEXT NOT NULL, subject TEXT NOT NULL,
            mapping TEXT NOT NULL, destination TEXT NOT NULL, received INTEGER NOT NULL,
            UNIQUE(owner,channel,event));
            CREATE INDEX IF NOT EXISTS managed_grant_scope ON managed_grants(owner,channel);`);
    }
    async authorise(session, project) {
        await this.core.request(session, "POST", "/api/v1/integration/projects/" + project + "/destination-access", {
            action: "configure",
        });
    }
    async createSource(session, input) {
        fields(input, ["projectId", "format", "identityDomain", "name"]);
        if (
            !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(input.projectId || "") ||
            !formats.includes(input.format) ||
            typeof input.identityDomain !== "string" ||
            !input.identityDomain.trim() ||
            input.identityDomain.length > 256 ||
            /[\r\n\0]/.test(input.identityDomain) ||
            typeof input.name !== "string" ||
            !input.name.trim() ||
            input.name.length > 100 ||
            /[\r\n\0]/.test(input.name)
        )
            throw problem("Choose a source name, format and stable identity domain.");
        await this.authorise(session, input.projectId);
        this.processing.checkQuota(session);
        const id = randomBytes(32).toString("hex"),
            directory = join(this.processing.directory(session, "sources"), id);
        mkdirSync(directory, { mode: 0o700 });
        save(join(directory, "source.json"), JSON.stringify({ ...input, displayName: input.name, managed: true }));
        syncParents(directory, this.config.dataDir);
        return { id, format: input.format, managed: true };
    }
    channel(owner, id) {
        const channel = this.processing.channels.get(owner + ":" + id);
        if (!channel || channel.mode !== "deliver") throw problem("Choose a managed delivery channel.", 409);
        const source = this.processing.source(owner, channel.projectId, channel.sourceId);
        if (!source.managed) throw problem("The channel must use a dedicated managed API source.", 409);
        if (
            [...this.processing.channels.values()].some(
                (c) => c.owner === owner && c.sourceId === channel.sourceId && c.id !== id,
            )
        )
            throw problem("A managed source belongs to exactly one channel.", 409);
        return { channel, source };
    }
    async preview(session, input) {
        fields(input, ["channelId", "expiresDays"]);
        if (!hex.test(input.channelId || "") || ![7, 30, 90].includes(input.expiresDays))
            throw problem("Choose a channel and credential lifetime.");
        const owner = this.processing.owner(session),
            { channel } = this.channel(owner, input.channelId);
        await this.authorise(session, channel.projectId);
        const mapping = await this.processing.selection(session, channel.projectId, channel.subject);
        if (mapping.mappingSha256 !== channel.mappingSha256) throw problem("Channel mapping changed.", 409);
        return this.processing.ticket(owner, "managed-access", {
            ...input,
            revision: channel.revision,
            projectId: channel.projectId,
            mappingSha256: channel.mappingSha256,
            destinationId: channel.destinationId,
        });
    }
    async commit(session, confirmation) {
        const input = this.processing.take(session, confirmation, "managed-access"),
            owner = this.processing.owner(session);
        await this.authorise(session, input.projectId);
        const mapping = await this.processing.selection(
            session,
            input.projectId,
            this.channel(owner, input.channelId).channel.subject,
        );
        if (mapping.mappingSha256 !== input.mappingSha256)
            throw problem("Mapping changed; review managed access again.", 409);
        const { channel } = this.channel(owner, input.channelId);
        if (
            channel.revision !== input.revision ||
            channel.mappingSha256 !== input.mappingSha256 ||
            channel.destinationId !== input.destinationId
        )
            throw problem("Review the changed channel again.", 409);
        if (this.db.prepare("SELECT count(*) AS n FROM managed_grants WHERE owner=?").get(owner).n >= 10000)
            throw problem("Managed access history limit reached; contact the operator.", 413);
        const id = randomBytes(32).toString("hex"),
            token = "mng_" + id + "." + randomBytes(32).toString("hex"),
            expires = this.clock() + input.expiresDays * 86400000;
        this.db.exec("BEGIN IMMEDIATE");
        try {
            this.db
                .prepare("UPDATE managed_grants SET revoked=1,revoked_at=? WHERE owner=? AND channel=? AND revoked=0")
                .run(this.clock(), owner, channel.id);
            this.db
                .prepare(
                    "INSERT INTO managed_grants(id,owner,channel,revision,issuer,digest,expires,created) VALUES(?,?,?,?,?,?,?,?)",
                )
                .run(
                    id,
                    owner,
                    channel.id,
                    channel.revision,
                    session.reviewIdentity.issuer,
                    hash(token),
                    expires,
                    this.clock(),
                );
            this.db.exec("COMMIT");
        } catch (e) {
            this.db.exec("ROLLBACK");
            throw e;
        }
        return {
            token,
            channelId: channel.id,
            expires,
            endpoint: this.config.origin + "/chat/api/managed/v1/channels/" + channel.id + "/submissions",
            credentialsShownOnce: true,
        };
    }
    async revoke(session, input) {
        fields(input, ["channelId"]);
        const owner = this.processing.owner(session),
            channel = this.processing.channels.get(owner + ":" + input.channelId);
        if (!channel) throw problem("Channel not found.", 404);
        await this.authorise(session, channel.projectId);
        this.db
            .prepare("UPDATE managed_grants SET revoked=1,revoked_at=? WHERE owner=? AND channel=? AND revoked=0")
            .run(this.clock(), owner, channel.id);
        return { revoked: true, acceptedWorkContinues: true };
    }
    authenticate(authorization, channelId) {
        const token =
            typeof authorization === "string"
                ? /^Bearer (mng_[a-f0-9]{64}\.[a-f0-9]{64})$/.exec(authorization)?.[1]
                : null;
        const grant = token && this.db.prepare("SELECT * FROM managed_grants WHERE id=?").get(token.slice(4, 68));
        if (
            !grant ||
            (this.canOperateOwner && !this.canOperateOwner(grant.owner, grant.issuer)) ||
            grant.revoked ||
            grant.expires <= this.clock() ||
            grant.channel !== channelId ||
            !timingSafeEqual(Buffer.from(hash(token)), Buffer.from(grant.digest))
        )
            throw problem("Managed delivery credential is invalid or expired.", 401);
        return grant;
    }
    submit(grant, key, bytes) {
        if (typeof key !== "string" || !/^[\x21-\x7e]{1,160}$/.test(key))
            throw problem("Provide a stable Idempotency-Key of 1 to 160 printable ASCII characters.");
        if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 16777216)
            throw problem("Provide a nonempty source payload within 16 MiB.", 413);
        const event = hash(key),
            digest = hash(bytes),
            scope = grant.owner + ":" + grant.channel;
        const prior = this.db
            .prepare("SELECT * FROM managed_receipts WHERE owner=? AND channel=? AND event=?")
            .get(grant.owner, grant.channel, event);
        if (prior) {
            if (prior.source !== digest || prior.revision !== grant.revision)
                throw problem(
                    "Idempotency key is already bound to different content or a different channel revision.",
                    409,
                );
            return { ...this.receipt(grant, prior.id), replayed: true };
        }
        if (
            [this.processing.inbox.file, this.processing.inbox.file + "-wal"]
                .filter(existsSync)
                .reduce((n, file) => n + statSync(file).size, 0) >
                256 * 1048576 ||
            this.db.prepare("SELECT count(*) AS n FROM managed_receipts WHERE owner=?").get(grant.owner).n >= 100000
        )
            throw problem("Managed receipt storage limit reached; contact the operator.", 413);
        const { channel, source } = this.channel(grant.owner, grant.channel);
        if (channel.revision !== grant.revision) throw problem("Channel changed; renew managed access.", 409);
        if (!this.config.integrationAllowDelivery || !this.config.allowWrites)
            throw problem("Managed delivery is disabled.", 403);
        if (!this.core.ready || channel.status !== "RUNNING")
            throw problem("Start or recover the reviewed channel before submitting.", 503);
        if (
            !this.processing
                .connections(grant.owner, channel.projectId)
                .destinations.some((d) => d.id === channel.destinationId)
        )
            throw problem("Destination access is unavailable.", 403);
        const queued = Object.entries(this.processing.inbox.summary(scope).counts)
            .filter(([s]) => !["COMPLETED", "QUARANTINED"].includes(s))
            .reduce((n, [, v]) => n + v, 0);
        const existing = this.processing.inbox.find(scope, digest);
        if (existing) {
            const request = JSON.parse(
                readFileSync(join(this.processing.jobDirectory(grant.owner, existing.job), "request.json"), "utf8"),
            );
            if (
                request.subject !== channel.subject ||
                request.destinationId !== channel.destinationId ||
                request.sourceId !== channel.sourceId
            )
                throw problem(
                    "This source content already belongs to a different reviewed assignment. Reconcile the previous submission.",
                    409,
                );
        }
        if (!existing && queued >= channel.maxQueued)
            throw problem("Channel queue is full; retry the same request later.", 429);
        if (this.processing.checkOwnerQuota(grant.owner) + bytes.length * 2 + 65536 > 512 * 1048576)
            throw problem("Private intake storage is full.", 413);
        const extension =
            {
                "fhir-json": "json",
                "openehr-json": "json",
                "hl7-v2": "hl7",
                "hl7-v2-xml": "xml",
                "hl7-v3": "xml",
                cda: "xml",
            }[source.format] || source.format;
        const file = digest + "." + extension;
        // All mutations below are synchronous: no admission interleaving. An unacknowledged
        // crash may leave orphan files; managed sources are never discovered by polling.
        if (!existsSync(join(source.root, file))) save(join(source.root, file), bytes);
        const job = existing
            ? { id: existing.job }
            : this.processing.createJob(grant.owner, { ...channel, file, sourceSha256: digest, sourceBytes: bytes });
        syncParents(this.processing.jobDirectory(grant.owner, job.id), this.config.dataDir);
        const id = hash(scope + "\n" + event),
            received = this.clock();
        this.db.exec("BEGIN IMMEDIATE");
        try {
            this.processing.inbox.enqueue(scope, digest, job.id, received);
            this.db
                .prepare("INSERT INTO managed_receipts VALUES(?,?,?,?,?,?,?,?,?,?,?)")
                .run(
                    id,
                    grant.owner,
                    channel.id,
                    channel.revision,
                    event,
                    digest,
                    job.id,
                    channel.subject,
                    channel.mappingSha256,
                    channel.destinationId,
                    received,
                );
            this.db.exec("COMMIT");
        } catch (e) {
            this.db.exec("ROLLBACK");
            throw e;
        }
        return { ...this.receipt(grant, id), replayed: false };
    }
    receipt(grant, id) {
        const row =
            hex.test(id || "") &&
            this.db
                .prepare("SELECT * FROM managed_receipts WHERE id=? AND owner=? AND channel=?")
                .get(id, grant.owner, grant.channel);
        if (!row) throw problem("Submission not found.", 404);
        const intake = this.processing.inbox.find(row.owner + ":" + row.channel, row.source);
        const state = this.processing.status(row.owner, row.job);
        const channel = this.processing.channels.get(row.owner + ":" + row.channel);
        const completed =
            intake?.state === "COMPLETED" &&
            state.status === "COMPLETED" &&
            !state.rejected &&
            !state.held &&
            !state.uncertain &&
            !state.deliveryFailed;
        const confirmed = completed && ["emitted", "alreadyPresent", "superseded"].some((k) => state[k] > 0);
        const status = completed
            ? confirmed
                ? "DELIVERED"
                : "COMPLETED_NO_OUTPUT"
            : intake?.state === "QUARANTINED" || state.status === "COMPLETED_WITH_FAILURES"
              ? "FAILED"
              : intake?.state === "HELD" || state.status === "WAITING_DEPENDENCIES"
                ? "HELD"
                : ["BLOCKED", "INTERRUPTED"].includes(intake?.state) || ["BLOCKED", "CANCELLED"].includes(state.status)
                  ? "REQUIRES_REVIEW"
                  : intake?.state === "RUNNING"
                    ? "PROCESSING"
                    : "ACCEPTED";
        return {
            submissionId: row.id,
            status,
            terminal: ["DELIVERED", "COMPLETED_NO_OUTPUT", "FAILED"].includes(status),
            deliveryConfirmed: confirmed,
            received: row.received,
            channelId: row.channel,
            channelRevision: row.revision,
            channelStatus: channel?.status || "UNAVAILABLE",
            jobId: row.job,
            mappingSubject: row.subject,
            mappingSha256: row.mapping,
            sourceSha256: row.source,
            destinationId: row.destination,
            counts: Object.fromEntries(
                [
                    "read",
                    "rejected",
                    "held",
                    "emitted",
                    "created",
                    "updatedResources",
                    "alreadyPresent",
                    "superseded",
                    "uncertain",
                    "deliveryFailed",
                ].map((k) => [k, Number.isSafeInteger(state[k]) && state[k] >= 0 ? state[k] : 0]),
            ),
            statusUrl: this.config.origin + "/chat/api/managed/v1/channels/" + row.channel + "/submissions/" + row.id,
            recovery:
                status === "REQUIRES_REVIEW"
                    ? "Use the protected workspace to inspect and reconcile; never resubmit with a new key to bypass a hold."
                    : null,
        };
    }
}
