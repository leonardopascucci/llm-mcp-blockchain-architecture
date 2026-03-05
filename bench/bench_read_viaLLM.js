const { runFixedN } = require("./_util");

const RUNNER = process.env.RUNNER_URL || "http://127.0.0.1:5000";
const URL = `${RUNNER}/chat`;

runFixedN({
    name: "READ via LLM",
    url: URL,
    N: Number(process.env.N || 100),
    concurrency: Number(process.env.C || 10),
    bodyFn: (k) => ({
        message: `Leggi il saldo dell'account ${(k % 2) + 1}.`,
    }),
});
