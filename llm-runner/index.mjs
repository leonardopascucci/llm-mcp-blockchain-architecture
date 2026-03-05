import "dotenv/config";
import express from "express";
import OpenAI from "openai";

const app = express();
app.use(express.json({ limit: "1mb" }));

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const MODEL = process.env.MODEL || "gpt-5.2";
const MCP_BASE_URL = process.env.MCP_BASE_URL || "http://127.0.0.1:4000";
const PORT = Number(process.env.PORT || 5000);

//definizione tool (allowlist)
const tools = [
    {
        type: "function",
        name: "get_account_balance",
        description: "Legge il saldo dell'accountId dal contratto MinimalBank tramite MCP.",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "integer", minimum: 0 }
            },
            required: ["accountId"]
        }
    },
    {
        type: "function",
        name: "transfer_funds",
        description: "Trasferisce fondi tra account (from -> to) nel contratto MinimalBank tramite MCP.",
        parameters: {
            type: "object",
            properties: {
                from: { type: "integer", minimum: 0 },
                to: { type: "integer", minimum: 0 },
                amount: { type: "integer", minimum: 1 }
            },
            required: ["from", "to", "amount"]
        }
    }
];

// Chiamate verso MCP server
async function callMcpTool(name, args) {
    const endpoint =
        name === "get_account_balance"
            ? "/tools/get_account_balance"
            : name === "transfer_funds"
                ? "/tools/transfer_funds"
                : null;

    if (!endpoint) throw new Error(`Tool non consentito: ${name}`);

    const res = await fetch(`${MCP_BASE_URL}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args)
    });

    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
}

//anti-hallucination
const INSTRUCTIONS = `
Sei un assistente che può interagire con MinimalBank SOLO tramite i tool disponibili.
Regole:
1) Se per rispondere servono dati on-chain, chiama il tool appropriato.
2) Non inventare saldi o txHash: ottienili dai tool.
3) Se mancano parametri (es. from/to/amount), fai una domanda di chiarimento.
4) Non proporre accesso a RPC, chiavi, ethers o endpoint diversi dai tool.
`;

app.post("/chat", async (req, res) => {
    try {
        const { message, history } = req.body || {};

        if (typeof message !== "string" || !message.trim()) {
            return res.status(400).json({ ok: false, error: "message mancante o non valida" });
        }

        // 1) prima chiamata al modello con tools
        let response = await client.responses.create({
            model: MODEL,
            instructions: INSTRUCTIONS,
            tools,
            input: [{ role: "user", content: message }]
        });

        // 2) Tool loop: invia solo function_call_output usando previous_response_id
        const MAX_LOOPS = 8;
        let loops = 0;

        while (loops < MAX_LOOPS) {
            loops++;

            const toolCalls = (response.output || []).filter((it) => it.type === "function_call");
            if (toolCalls.length === 0) break;

            for (const call of toolCalls) {
                const name = call.name;
                const args = JSON.parse(call.arguments || "{}");

                const mcpResult = await callMcpTool(name, args);

                response = await client.responses.create({
                    model: MODEL,
                    instructions: INSTRUCTIONS,
                    tools,
                    previous_response_id: response.id,
                    input: [
                        {
                            type: "function_call_output",
                            call_id: call.call_id,
                            output: JSON.stringify(mcpResult)
                        }
                    ]
                });
            }
        }

        return res.json({
            ok: true,
            reply: response.output_text || "",
            debug: {
                loops,
                output_types: (response.output || []).map((x) => x.type)
            }
        });

    } catch (e) {
        return res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
});

app.listen(PORT, () => {
    console.log(`LLM runner up: http://127.0.0.1:${PORT}`);
});
