export {};

type Decode = {
  status: string; isFinal: boolean; requestId?: string;
  retryAfterSeconds?: number; usageCharged?: boolean;
  report?: Record<string, unknown>; usage?: unknown; metadata?: unknown;
  error?: string; code?: string;
};

const key = process.env.VEHICODE_API_KEY;
const vin = process.env.VEHICODE_VIN;
const base = (process.env.VEHICODE_BASE_URL || "https://vehicode.eu").replace(/\/$/, "");
if (!key || !vin) throw new Error("Set VEHICODE_API_KEY and VEHICODE_VIN.");

async function request(path: string, method = "GET", payload?: object,
  deadline = Date.now() + 10_000): Promise<{body: Decode; delay: number}> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Decode deadline reached.");
  const response = await fetch(`${base}${path}`, {
    method, redirect: "manual",
    headers: { "x-api-key": key!, ...(payload ? { "content-type": "application/json" } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(Math.min(10_000, remaining))
  });
  const raw = await response.text();
  let body: Decode | undefined;
  try { body = JSON.parse(raw) as Decode; } catch { /* Non-JSON errors are possible. */ }
  if (!response.ok) {
    const reset = response.headers.get("x-ratelimit-reset");
    throw new Error(`HTTP ${response.status}: ${body?.error || body?.code || raw.slice(0, 120) || "request failed"}` +
      (reset ? `; reset: ${reset}` : ""));
  }
  if (!body) throw new Error("Expected a JSON response.");
  const header = Number(response.headers.get("retry-after"));
  return { body, delay: Math.max(Number.isFinite(header) ? header : 0,
    Number(body.retryAfterSeconds) || 0, 1) };
}

let state = await request("/api/decode", "POST", { vin });
const deadline = Date.now() + 120_000;
for (let polls = 0; state.body.isFinal === false; polls++) {
  const id = state.body.requestId;
  if (state.body.status !== "enrichment_pending" || !id) throw new Error("Unexpected unfinished response.");
  const resume = `Resume with GET /api/decode/${encodeURIComponent(id)}.`;
  if (polls >= 10 || Date.now() + state.delay * 1000 >= deadline)
    throw new Error(`Decode did not finish within the polling limit. ${resume}`);
  await new Promise(resolve => setTimeout(resolve, state.delay * 1000));
  try { state = await request(`/api/decode/${encodeURIComponent(id)}`, "GET", undefined, deadline); }
  catch (error) { throw new Error(`${(error as Error).message} ${resume}`); }
}
if (state.body.isFinal !== true) throw new Error("Missing final-state confirmation.");
const report = state.body.report || {};
console.log(JSON.stringify({ requestId: state.body.requestId, status: state.body.status,
  isFinal: state.body.isFinal, usageCharged: state.body.usageCharged,
  manufacturer: report.manufacturer, model: report.model, specs: report.specs,
  technicalSpecs: report.technicalSpecs, estimatedSpecs: report.estimatedSpecs,
  possibleConfigurations: report.possibleConfigurations,
  usage: state.body.usage, metadata: state.body.metadata }, null, 2));
