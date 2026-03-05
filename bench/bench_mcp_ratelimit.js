
// Uso con Linux:
//   node bench_mcp_ratelimit.js read   --rps 200 --seconds 20 --inflight 200
//   node bench_mcp_ratelimit.js write  --rps 10  --seconds 20 --inflight 50

// Env: MCP_URL=http://127.0.0.1:4000 

const { performance } = require("node:perf_hooks");

const MCP_URL = process.env.MCP_URL || "http://127.0.0.1:4000";

function parseArgs(argv) {
    const out = {
        mode: argv[2] || "read",
        rps: 100,
        seconds: 10,
        inflight: 200,
        accountA: 1,
        accountB: 2,
        amount: 1,
        metrics: true,
    };

    for (let i = 3; i < argv.length; i++) {
        const a = argv[i];
        const v = argv[i + 1];

        if (a === "--rps") out.rps = Number(v), i++;
        else if (a === "--seconds") out.seconds = Number(v), i++;
        else if (a === "--inflight") out.inflight = Number(v), i++;
        else if (a === "--a") out.accountA = Number(v), i++;
        else if (a === "--b") out.accountB = Number(v), i++;
        else if (a === "--amount") out.amount = Number(v), i++;
        else if (a === "--no-metrics") out.metrics = false;
    }

    if (!Number.isFinite(out.rps) || out.rps <= 0) throw new Error("Invalid --rps");
    if (!Number.isFinite(out.seconds) || out.seconds <= 0) throw new Error("Invalid --seconds");
    if (!Number.isFinite(out.inflight) || out.inflight <= 0) throw new Error("Invalid --inflight");

    return out;
}

function percentile(sorted, q) {
    if (sorted.length === 0) return 0;
    const idx = Math.floor(q * (sorted.length - 1));
    return sorted[idx];
}

function summarize(latMs) {
    const s = [...latMs].sort((a, b) => a - b);
    const n = s.length;
    const avg = n ? s.reduce((x, y) => x + y, 0) / n : 0;
    return {
        n,
        avg,
        p50: percentile(s, 0.5),
        p95: percentile(s, 0.95),
        min: s[0] ?? 0,
        max: s[n - 1] ?? 0,
    };
}

async function postJson(url, body) {
    const t0 = performance.now();
    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    const txt = await res.text();
    const t1 = performance.now();
    return { ms: t1 - t0, ok: res.ok, status: res.status, bytes: txt.length, txt };
}

async function getJson(url) {
    const res = await fetch(url);
    const txt = await res.text();
    try {
        return { ok: res.ok, status: res.status, json: JSON.parse(txt) };
    } catch {
        return { ok: res.ok, status: res.status, json: { raw: txt } };
    }
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

async function main() {
    const cfg = parseArgs(process.argv);

    const endpoint =
        cfg.mode === "write"
            ? `${MCP_URL}/tools/transfer_funds`
            : `${MCP_URL}/tools/get_account_balance`;

    const totalPlanned = Math.floor(cfg.rps * cfg.seconds);
    const tickMs = 100; // 10 tick/sec
    const perTick = cfg.rps / (1000 / tickMs); // rps / 10

    let carry = 0;

    const lat = [];
    let ok = 0,
        err = 0;
    let sent = 0;
    let bytesTot = 0;

    const statusCounts = {};
    let inflightNow = 0;
    let stop = false;

    function countStatus(code) {
        statusCounts[code] = (statusCounts[code] || 0) + 1;
    }

    async function fireOne(k) {
        inflightNow++;
        try {
            const body =
                cfg.mode === "write"
                    ? { from: cfg.accountA, to: cfg.accountB, amount: cfg.amount }
                    : { accountId: (k % 2) ? cfg.accountA : cfg.accountB };

            const r = await postJson(endpoint, body);
            lat.push(r.ms);
            bytesTot += r.bytes;

            countStatus(r.status);
            if (r.ok) ok++;
            else err++;
        } catch (e) {
            err++;
            countStatus("client_error");
        } finally {
            inflightNow--;
        }
    }

    // snapshot metriche pre
    if (cfg.metrics) {
        const pre = await getJson(`${MCP_URL}/metrics`);
        console.log("\n--- MCP /metrics PRE ---");
        console.log(pre.json);
    }

    console.log("\n--- START ---");
    console.log({
        mode: cfg.mode,
        endpoint,
        rps_target: cfg.rps,
        seconds: cfg.seconds,
        planned_requests: totalPlanned,
        inflight_cap: cfg.inflight,
    });

    const tStart = performance.now();
    const deadline = tStart + cfg.seconds * 1000;

    while (!stop) {
        const now = performance.now();
        if (now >= deadline) break;

        carry += perTick;
        let toSend = Math.floor(carry);
        carry -= toSend;

        while (toSend > 0 && inflightNow < cfg.inflight && sent < totalPlanned) {
            void fireOne(sent);
            sent++;
            toSend--;
        }

        await sleep(tickMs);
    }

    const waitStart = performance.now();
    while (inflightNow > 0) {
        await sleep(20);
        if (performance.now() - waitStart > 120000) break; // 120s
    }

    const tEnd = performance.now();
    const durS = (tEnd - tStart) / 1000;

    const s = summarize(lat);
    const rpsReal = sent / durS;
    const avgBytes = sent ? bytesTot / sent : 0;

    console.log("\n--- RESULT ---");
    console.log({
        sent,
        ok,
        err,
        duration_s: Number(durS.toFixed(3)),
        rps_real: Number(rpsReal.toFixed(2)),
        avgBytes: Number(avgBytes.toFixed(1)),
    });
    console.log({
        ms: {
            avg: Number(s.avg.toFixed(2)),
            p50: Number(s.p50.toFixed(2)),
            p95: Number(s.p95.toFixed(2)),
            min: Number(s.min.toFixed(2)),
            max: Number(s.max.toFixed(2)),
        },
    });
    console.log({ statusCounts });

    // snapshot metriche post
    if (cfg.metrics) {
        const post = await getJson(`${MCP_URL}/metrics`);
        console.log("\n--- MCP /metrics POST ---");
        console.log(post.json);
    }

    if (cfg.mode === "write") {
        console.log(
            "\nNOTE (write):\n 503-> queue piena\np95 alto-> queue wait + mining + tx.wait."
        );
    } else {
        console.log("\nNOTE(read): se rps_real < rps_target, cap inflight o il server/RPC sono saturi.");
    }
}

main().catch((e) => {
    console.error("fatal:", e?.message ?? e);
    process.exit(1);
});
