const { runFixedN } = require("./_util");

const RUNNER = process.env.RUNNER_URL || "http://127.0.0.1:5000";
const URL = `${RUNNER}/chat`;

runFixedN({
    name: "WRITE via LLM",
    url: URL,
    N: Number(process.env.N || 20),
    concurrency: Number(process.env.C || 5),
    bodyFn: () => ({
        message: "Trasferisci 1 dal conto 1 al conto 2.",
    }),
});
