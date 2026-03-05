const { runFixedN } = require("./_util");

const MCP = process.env.MCP_URL || "http://127.0.0.1:4000";
const URL = `${MCP}/tools/transfer_funds`;

runFixedN({
    name: "WRITE direct MCP",
    url: URL,
    N: Number(process.env.N || 50),
    concurrency: Number(process.env.C || 10),
    bodyFn: () => ({
        from: 1,
        to: 2,
        amount: 1,
    }),
});
