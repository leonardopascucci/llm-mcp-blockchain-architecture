import { NextResponse } from "next/server";

export async function POST(req: Request) {
    const runnerUrl = process.env.NEXT_PUBLIC_RUNNER_URL;
    if (!runnerUrl) {
        return NextResponse.json(
            { ok: false, error: "Missing NEXT_PUBLIC_RUNNER_URL" },
            { status: 500 }
        );
    }

    try {
        const body = await req.json();

        const r = await fetch(`${runnerUrl}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });

        const raw = await r.text();

        let data: any;
        try {
            data = JSON.parse(raw);
        } catch {
            data = { ok: false, error: "Non-JSON response from runner", raw };
        }

        return NextResponse.json(data, { status: r.status });
    } catch (e: any) {
        return NextResponse.json(
            { ok: false, error: "Proxy error", detail: String(e?.message ?? e) },
            { status: 500 }
        );
    }
}
