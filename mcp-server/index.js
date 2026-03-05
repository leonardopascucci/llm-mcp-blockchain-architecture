require("dotenv").config();

const express = require("express");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { ethers } = require("ethers");

const app = express();
app.use(express.json({ limit: "1mb" }));

const PORT = Number(process.env.PORT || 4000);
const RPC_URL = process.env.RPC_URL || "http://127.0.0.1:8545";

const LIMITS = {
    MAX_AMOUNT: Number(process.env.MAX_AMOUNT || 1000),
    MAX_ACCOUNT_ID: Number(process.env.MAX_ACCOUNT_ID || 1_000_000),
};

//lunghezza massima coda
const MAX_WRITE_QUEUE = Number(process.env.MAX_WRITE_QUEUE || 500);

//audit flush tuning
const AUDIT_FLUSH_MS = Number(process.env.AUDIT_FLUSH_MS || 100);
const AUDIT_MAX_BUFFER_LINES = Number(process.env.AUDIT_MAX_BUFFER_LINES || 500);

const LOG_DIR = path.join(__dirname, "logs");
const AUDIT_PATH = path.join(LOG_DIR, "audit.jsonl");
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

function nowIso() {
    return new Date().toISOString();
}

//audit buffer non bloccante 
let auditBuffer = [];
let auditFlushing = false;

//registra un evento in auditBuffer, quando auditBuffer è pieno scrive su fs 
function audit(event) {
    const line = JSON.stringify({ ts: nowIso(), ...event }) + "\n";
    auditBuffer.push(line);

    if (auditBuffer.length >= AUDIT_MAX_BUFFER_LINES) {
        void flushAudit();
    }
}

//scrive buffer al file system
async function flushAudit() {
    if (auditFlushing) return;

    if (auditBuffer.length === 0) return;

    auditFlushing = true;
    try {
        const chunk = auditBuffer.join("");
        auditBuffer = [];
        await fsp.appendFile(AUDIT_PATH, chunk, "utf8");
    }
    catch (e) {
        console.error("audit_flush_error:", e?.message ?? e);

    } finally {
        auditFlushing = false;
    }
}

setInterval(() => {
    void flushAudit();
}, AUDIT_FLUSH_MS).unref();

//helper in caso di terminazione improvvisa
async function gracefulShutdown(signal) {
    try {
        await flushAudit();
    } finally {
        process.exit(0);
    }
}
process.on("SIGINT", gracefulShutdown);
process.on("SIGTERM", gracefulShutdown);

// -------------------- Helpers --------------------
function isIntLike(x) {
    if (typeof x === "number") return Number.isInteger(x);
    if (typeof x === "string" && x.trim() !== "") return /^-?\d+$/.test(x.trim());
    return false;
}

function toInt(x) {
    return typeof x === "number" ? x : parseInt(x.trim(), 10);
}

function bad(res, code, message, details) {
    return res.status(code).json({ ok: false, error: message, details });
}

function cryptoRandomId() {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return crypto.randomBytes(16).toString("hex");
}

const deploymentPath = path.join(__dirname, "..", "deployment.json");

let deploymentCache = null;
let deploymentCacheErr = null;

function loadDeploymentFromDisk() {

    if (!fs.existsSync(deploymentPath)) {
        throw new Error(`deployment.json not found at ${deploymentPath}`);
    }
    const raw = fs.readFileSync(deploymentPath, "utf-8");
    const obj = JSON.parse(raw);

    if (!obj.address || !ethers.isAddress(obj.address)) {
        throw new Error("Invalid or missing contract address in deployment.json");
    }
    return obj;
}

function getDeploymentCached() {
    if (deploymentCacheErr) throw deploymentCacheErr;
    if (!deploymentCache) {
        deploymentCache = loadDeploymentFromDisk();
    }
    return deploymentCache;
}

//reload automatico quando cambia deployment.json
fs.watchFile(
    deploymentPath,
    { interval: 1000 },
    () => {
        try {
            deploymentCache = loadDeploymentFromDisk();
            deploymentCacheErr = null;
            audit({ tool: "deployment_reload", outcome: "ok", address: deploymentCache.address });
            console.log("[deployment] reloaded:", deploymentCache.address);
        } catch (e) {
            deploymentCacheErr = e;
            audit({ tool: "deployment_reload", outcome: "error", error: String(e?.message ?? e) });
            console.error("[deployment] reload error:", e?.message ?? e);
        }
    }
);

const provider = new ethers.JsonRpcProvider(RPC_URL);

if (!process.env.PRIVATE_KEY) {
    console.error("Missing PRIVATE_KEY in env");
    process.exit(1);
}

const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);

const managedSigner = new ethers.NonceManager(wallet);

const ABI = [
    "function get_account_balance(uint256 accountId) view returns (uint256)",
    "function transfer_funds(uint256 from, uint256 to, uint256 amount)",
];

let contractRead = null;
let contractWrite = null;

function refreshContracts() {
    const dep = getDeploymentCached();

    //read: provider (nessuna firma)
    contractRead = new ethers.Contract(dep.address, ABI, provider);

    //write: signer (firma)
    contractWrite = new ethers.Contract(dep.address, ABI, managedSigner);

    return dep;
}

//inizializzo 
refreshContracts();

//aggiorno contract quando cambia deployment
fs.watchFile(deploymentPath, { interval: 1000 }, () => {
    try {
        refreshContracts();
    } catch (_) {
    }
}
);

// -------------------- Metrics --------------------
const metrics = {
    startTs: Date.now(),

    readsOk: 0,
    readsErr: 0,

    writesOk: 0,
    writesErr: 0,
    writesDenied: 0,

    writeQueueDepth: 0,
    writeInflight: 0,

    // queue wait time stats (sliding window semplice)
    queueWaitMs: [],
    queueWaitWindow: Number(process.env.QUEUE_WAIT_WINDOW || 200),
};

function recordQueueWait(ms) {
    metrics.queueWaitMs.push(ms);
    if (metrics.queueWaitMs.length > metrics.queueWaitWindow) {
        metrics.queueWaitMs.shift();
    }
}

function queueWaitSummary() {
    const arr = metrics.queueWaitMs;
    if (arr.length === 0) return { n: 0, avg: 0, p95: 0 };
    const s = [...arr].sort((a, b) => a - b);
    const avg = s.reduce((x, y) => x + y, 0) / s.length;
    const p95 = s[Math.floor(0.95 * (s.length - 1))];
    return { n: s.length, avg, p95 };
}

// -------------------- Write Queue (serializzazione transfer_funds) --------------------
const writeQueue = [];
let writeBusy = false;

function updateQueueDepth() {
    metrics.writeQueueDepth = writeQueue.length;
}

function enqueueWrite(job) {
    // job: { reqId, enqueueTs, run: async () => result }
    return new Promise((resolve, reject) => {
        writeQueue.push({ ...job, resolve, reject });
        updateQueueDepth();
        void pumpWriteQueue();
    });
}

async function pumpWriteQueue() {
    if (writeBusy) return;
    const item = writeQueue.shift();
    updateQueueDepth();
    if (!item) return;

    writeBusy = true;
    metrics.writeInflight = 1;

    const dequeueTs = Date.now();
    recordQueueWait(dequeueTs - item.enqueueTs);

    try {
        const result = await item.run({ dequeueTs });
        item.resolve(result);
    } catch (e) {
        item.reject(e);
    } finally {
        writeBusy = false;
        metrics.writeInflight = 0;
        // continua finché c’è roba
        void pumpWriteQueue();
    }
}

//  Tool 1: get_account_balance 
app.post("/tools/get_account_balance", async (req, res) => {
    const reqId = cryptoRandomId();
    const { accountId } = req.body ?? {};

    audit({ reqId, tool: "get_account_balance", input: { accountId } });

    try {
        if (!isIntLike(accountId)) {
            audit({ reqId, outcome: "deny", reason: "accountId_not_int" });
            metrics.readsErr++;
            return bad(res, 400, "Invalid accountId", { expected: "integer" });
        }

        const id = toInt(accountId);
        if (id < 0 || id > LIMITS.MAX_ACCOUNT_ID) {
            audit({ reqId, outcome: "deny", reason: "accountId_out_of_range" });
            metrics.readsErr++;
            return bad(res, 400, "accountId out of range", {
                min: 0,
                max: LIMITS.MAX_ACCOUNT_ID,
            });
        }

        const dep = getDeploymentCached();
        // se deployment è cambiato e contract non aggiornato per qualche motivo, refresh:
        if (!contractRead || contractRead.target?.toLowerCase?.() !== dep.address.toLowerCase()) {
            refreshContracts();
        }

        const bal = await contractRead.get_account_balance(id);

        audit({
            reqId,
            outcome: "ok",
            network: dep.network,
            address: dep.address,
            result: { balance: bal.toString() },
        });

        metrics.readsOk++;
        return res.json({ ok: true, balance: bal.toString() });
    } catch (e) {
        audit({ reqId, outcome: "error", error: String(e?.message ?? e) });
        metrics.readsErr++;
        return bad(res, 500, "Internal error", { message: String(e?.message ?? e) });
    }
});

//Tool 2: transfer_funds 
app.post("/tools/transfer_funds", async (req, res) => {
    const reqId = cryptoRandomId();
    const { from, to, amount } = req.body ?? {};

    audit({ reqId, tool: "transfer_funds", input: { from, to, amount } });

    try {
        // validation
        for (const [k, v] of Object.entries({ from, to, amount })) {
            if (!isIntLike(v)) {
                audit({ reqId, outcome: "deny", reason: `${k}_not_int` });
                metrics.writesDenied++;
                return bad(res, 400, `Invalid ${k}`, { expected: "integer" });
            }
        }

        const f = toInt(from);
        const t = toInt(to);
        const a = toInt(amount);

        if (f < 0 || f > LIMITS.MAX_ACCOUNT_ID || t < 0 || t > LIMITS.MAX_ACCOUNT_ID) {
            audit({ reqId, outcome: "deny", reason: "account_out_of_range" });
            metrics.writesDenied++;
            return bad(res, 400, "from/to out of range", { max: LIMITS.MAX_ACCOUNT_ID });
        }

        if (a <= 0) {
            audit({ reqId, outcome: "deny", reason: "amount_non_positive" });
            metrics.writesDenied++;
            return bad(res, 400, "amount must be > 0");
        }

        if (a > LIMITS.MAX_AMOUNT) {
            audit({ reqId, outcome: "deny", reason: "amount_exceeds_limit" });
            metrics.writesDenied++;
            return bad(res, 403, "amount exceeds policy limit", { maxAmount: LIMITS.MAX_AMOUNT });
        }

        //se la coda è troppo lunga rifiuto 
        if (writeQueue.length >= MAX_WRITE_QUEUE) {
            audit({ reqId, outcome: "deny", reason: "write_queue_full", queueDepth: writeQueue.length });
            metrics.writesDenied++;
            return bad(res, 503, "Server busy (write queue full)", {
                queueDepth: writeQueue.length,
                maxQueue: MAX_WRITE_QUEUE,
                retryAfterMs: 200,
            });
        }

        // enqueue job (serializzato)
        const enqueueTs = Date.now();

        const result = await enqueueWrite({
            reqId,
            enqueueTs,
            run: async ({ dequeueTs }) => {
                const dep = getDeploymentCached();
                if (!contractWrite || contractWrite.target?.toLowerCase?.() !== dep.address.toLowerCase()) {
                    refreshContracts();
                }

                audit({
                    reqId,
                    phase: "dequeue",
                    queueDepthAfterDequeue: writeQueue.length,
                    queueWaitMs: dequeueTs - enqueueTs,
                });

                const sentTs = Date.now();
                const tx = await contractWrite.transfer_funds(f, t, a);

                audit({
                    reqId,
                    phase: "sent",
                    txHash: tx.hash,
                    sendLatencyMs: Date.now() - sentTs,
                });

                // wait mined 
                const minedTs = Date.now();
                const receipt = await tx.wait();

                const dep2 = getDeploymentCached();

                audit({
                    reqId,
                    outcome: "ok",
                    network: dep2.network,
                    address: dep2.address,
                    result: { txHash: receipt.hash, blockNumber: receipt.blockNumber },
                    minedLatencyMs: Date.now() - minedTs,
                });

                return { txHash: receipt.hash, blockNumber: receipt.blockNumber };
            },
        });

        metrics.writesOk++;
        return res.json({ ok: true, ...result });
    } catch (e) {
        audit({ reqId, outcome: "error", error: String(e?.message ?? e) });
        metrics.writesErr++;
        return bad(res, 500, "Internal error", { message: String(e?.message ?? e) });
    }
});

//  Health / Metrics 
app.get("/health", (req, res) => {
    res.json({
        ok: true,
        rpc: RPC_URL,
        contract: (() => {
            try {
                const dep = getDeploymentCached();
                return { address: dep.address, network: dep.network };
            } catch (e) {
                return { error: String(e?.message ?? e) };
            }
        })(),
        writeQueueDepth: writeQueue.length,
    });
});

app.get("/metrics", (req, res) => {
    const upMs = Date.now() - metrics.startTs;
    res.json({
        ok: true,
        upMs,
        rpc: RPC_URL,
        limits: LIMITS,
        queue: {
            maxWriteQueue: MAX_WRITE_QUEUE,
            depth: writeQueue.length,
            inflight: metrics.writeInflight,
            queueWaitMs: queueWaitSummary(),
        },
        counters: {
            readsOk: metrics.readsOk,
            readsErr: metrics.readsErr,
            writesOk: metrics.writesOk,
            writesErr: metrics.writesErr,
            writesDenied: metrics.writesDenied,
        },
        audit: {
            bufferLines: auditBuffer.length,
            flushMs: AUDIT_FLUSH_MS,
            maxBufferLines: AUDIT_MAX_BUFFER_LINES,
        },
    });
});

app.listen(PORT, () => {
    console.log(`mcp-server listening on http://localhost:${PORT}`);
    console.log(`health: http://localhost:${PORT}/health`);
    console.log(`metrics: http://localhost:${PORT}/metrics`);
});
