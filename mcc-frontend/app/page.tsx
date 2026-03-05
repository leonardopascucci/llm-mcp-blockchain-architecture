"use client";

import { useMemo, useState } from "react";

type Msg = { role: "user" | "assistant"; text: string };
type RunnerResp = { ok: boolean; reply?: string; error?: string; detail?: string; raw?: string };

export default function Home() {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([
    { role: "assistant", text: "Demo pronta. Scrivi: “saldo account 1” oppure “trasferisci 50 da 1 a 2”." },
  ]);

  const canSend = useMemo(() => input.trim().length > 0 && !busy, [input, busy]);

  async function send() {
    if (!canSend) return;

    const userText = input.trim();
    setInput("");
    setBusy(true);
    setMsgs((m) => [...m, { role: "user", text: userText }]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: userText }),
      });

      const data = (await res.json()) as RunnerResp;

      let assistantText = data.reply ?? "";
      if (!res.ok || !data.ok) {
        assistantText =
          data.reply ??
          data.error ??
          data.detail ??
          data.raw ??
          `Errore HTTP ${res.status}`;
      }

      setMsgs((m) => [...m, { role: "assistant", text: assistantText }]);
    } catch (e: any) {
      setMsgs((m) => [...m, { role: "assistant", text: `Errore di rete: ${String(e?.message ?? e)}` }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto max-w-3xl">
        <h1 className="text-2xl font-semibold">MCC Demo Chat</h1>
        <p className="mt-1 text-sm opacity-70">
          UI → LLM Runner → MCP → Blockchain
        </p>

        <div className="mt-6 rounded-xl border p-4">
          <div className="h-[55vh] overflow-auto space-y-3 pr-2">
            {msgs.map((m, i) => (
              <div
                key={i}
                className={`rounded-lg px-3 py-2 whitespace-pre-wrap text-sm ${
                  m.role === "user" ? "ml-auto w-fit max-w-[85%] border" : "mr-auto w-fit max-w-[85%] border"
                }`}
              >
                <div className="mb-1 text-xs opacity-60">{m.role}</div>
                {m.text}
              </div>
            ))}
          </div>

          <div className="mt-4 flex gap-2">
            <input
              className="flex-1 rounded-lg border px-3 py-2 text-sm"
              placeholder='Es: "mostrami saldo account 1"'
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") send();
              }}
              disabled={busy}
            />
            <button
              className="rounded-lg border px-4 py-2 text-sm disabled:opacity-50"
              onClick={send}
              disabled={!canSend}
            >
              {busy ? "..." : "Invia"}
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}

