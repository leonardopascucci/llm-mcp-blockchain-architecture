
const { performance } = require("node:perf_hooks");

function statsMs(arr) {
    const s = [...arr].sort((a, b) => a - b);
    const n = s.length;

    const p = (q) => s[Math.floor(q * (n - 1))] ?? 0;
    const avg = n ? s.reduce((x, y) => x + y, 0) / n : 0;

    return {
        n,
        avg,
        p50: p(0.50),
        p95: p(0.95),
        min: s[0] ?? 0,
        max: s[n - 1] ?? 0,
    };
}

async function one(url, body) {
    const t0 = performance.now();

    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });

    const txt = await res.text();
    const t1 = performance.now();

    return {
        ms: t1 - t0,
        ok: res.ok,
        status: res.status,
        bytes: txt.length,
        txt,
    };
}

async function runFixedN({ name, url, bodyFn, N = 200, concurrency = 20 }) {
    const tStart = performance.now();

    const lat = [];
    let ok = 0;
    let err = 0;
    let bytesTot = 0;
    const statusCounts = {};

    let i = 0;

    async function worker() {
        while (true) {
            const my = i++;
            if (my >= N) break;

            const body = bodyFn(my);
            const r = await one(url, body);

            lat.push(r.ms);
            bytesTot += r.bytes;

            statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;

            if (r.ok) ok++;
            else err++;
        }
    }

    const workers = [];
    for (let k = 0; k < concurrency; k++) {
        workers.push(worker());
    }

    await Promise.all(workers);

    const tEnd = performance.now();
    const durS = (tEnd - tStart) / 1000;

    const s = statsMs(lat);
    const rps = N / durS;
    const avgBytes = N ? bytesTot / N : 0;

    console.log(`\n=== ${name} ===`);
    console.log({ N, concurrency, duration_s: durS.toFixed(3), rps: Number(rps.toFixed(2)) });
    console.log({ ok, err, statusCounts });
    console.log({
        ms: {
            avg: s.avg.toFixed(2),
            p50: s.p50.toFixed(2),
            p95: s.p95.toFixed(2),
            min: s.min.toFixed(2),
            max: s.max.toFixed(2),
        },
    });
    console.log({ avgBytes: Number(avgBytes.toFixed(1)) });

    return { name, N, concurrency, durS, rps, ok, err, statusCounts, ms: s, avgBytes };
}

module.exports = { runFixedN };
