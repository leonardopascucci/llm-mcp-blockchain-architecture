const { runFixedN } = require("./_util");

const MCP = process.env.MCP_URL || "http://127.0.0.1:4000";
const URL = `${MCP}/tools/get_account_balance`;

runFixedN({
    name: "READ direct MCP",
    url: URL,
    N: Number(process.env.N || 500),
    concurrency: Number(process.env.C || 50),
    bodyFn: (k) => ({
        accountId: (k % 2) + 1,
    }),
});
