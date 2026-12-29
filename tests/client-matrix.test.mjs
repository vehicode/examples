import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const id = "00000000-0000-4000-8000-000000000001";
const key = "synthetic-local-key";
const language = process.env.VEHICODE_TEST_LANGUAGE;
const clients = {
  javascript: [process.execPath, ["javascript/decode.mjs"]],
  typescript: [process.execPath, ["--experimental-strip-types", "typescript/decode.ts"]],
  python: [process.platform === "win32" ? "python" : "python3", ["python/decode.py"]],
  php: ["php", ["php/decode.php"]],
  csharp: ["dotnet", ["csharp/bin/Release/net8.0/VehiCodeExample.dll"]],
  java: ["java", ["-cp", "java/target/classes:java/target/dependency/*", "eu.vehicode.examples.Decode"]],
  go: ["./go/decode", []],
  bash: ["bash", ["curl/decode.sh"]]
};
if (!clients[language]) throw new Error("Set VEHICODE_TEST_LANGUAGE to one supported client; missing runtimes must fail.");

const finalBody = (partial = false) => ({
  requestId: id, status: partial ? "partial" : "decoded", isFinal: true,
  usageCharged: !partial,
  report: { manufacturer: "Volkswagen", model: "Synthetic",
    specs: { fuelType: "Diesel" }, technicalSpecs: { lengthMm: 4200 },
    estimatedSpecs: { powerKw: { type: "estimated", confidence: "medium", value: 110 } },
    possibleConfigurations: [{ type: "possible", coverage: "partial", engineCode: "UNKNOWN" }] },
  usage: { limit: 5, remaining: 4, resetAt: "2027-01-01T00:00:00Z" },
  metadata: { plan: "business" }
});

function run(base) {
  const [command, args] = clients[language];
  const env = Object.fromEntries([
    "PATH", "Path", "SystemRoot", "HOME", "USERPROFILE", "APPDATA", "TEMP", "TMP",
    "JAVA_HOME", "DOTNET_ROOT", "NUGET_PACKAGES", "GOMODCACHE"
  ].filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
  return new Promise((resolveResult, reject) => {
    const child = spawn(command, args, { cwd: root, env: {
      ...env, VEHICODE_API_KEY: key, VEHICODE_VIN: "QQQ00000000000000",
      VEHICODE_BASE_URL: base
    } });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => child.kill(), 30_000);
    child.stdout.on("data", (part) => { stdout += part; });
    child.stderr.on("data", (part) => { stderr += part; });
    child.on("error", (error) => { clearTimeout(timeout); reject(error); });
    child.on("close", (code) => { clearTimeout(timeout); resolveResult({ code, stdout, stderr }); });
  });
}

async function fixture(mode, callback) {
  const calls = [];
  let redirectCalls = 0;
  const redirect = createServer((request, response) => {
    redirectCalls++;
    response.end("redirect target must never receive the API key");
  });
  await new Promise((done) => redirect.listen(0, "127.0.0.1", done));
  const server = createServer((request, response) => {
    calls.push({ method: request.method, path: request.url, at: Date.now(), key: request.headers["x-api-key"] });
    if (request.headers["x-api-key"] !== key) { response.writeHead(401); response.end(); return; }
    if (request.method === "POST" && request.url === "/api/decode") {
      if (mode === "redirect") {
        response.writeHead(302, { location: `http://127.0.0.1:${redirect.address().port}/wrong-origin` });
        response.end(); return;
      }
      if (mode === "non-json") {
        response.writeHead(503, { "content-type": "text/plain" }); response.end("upstream unavailable"); return;
      }
      if (["auth", "rate", "payment"].includes(mode)) {
        const status = { auth: 401, rate: 429, payment: 402 }[mode];
        response.writeHead(status, { "content-type": "application/json", "x-ratelimit-reset": "2027-01-01T00:00:00Z" });
        response.end(JSON.stringify({ error: mode === "payment" ? "Payment past due" : "Request rejected",
          code: mode === "payment" ? "subscription_payment_past_due" : mode })); return;
      }
      response.setHeader("content-type", "application/json");
      if (mode === "immediate") { response.end(JSON.stringify(finalBody())); return; }
      const delay = mode === "long-delay" ? 150 : 1;
      response.setHeader("retry-after", String(delay));
      response.end(JSON.stringify({ requestId: id, status: "enrichment_pending", isFinal: false,
        retryAfterSeconds: delay }));
      return;
    }
    if (request.method === "GET" && request.url === `/api/decode/${id}`) {
      if (mode === "slow-get") {
        setTimeout(() => { if (!response.destroyed) response.end(JSON.stringify(finalBody())); }, 11_000);
        return;
      }
      response.setHeader("content-type", "application/json");
      const count = calls.filter((entry) => entry.method === "GET").length;
      if (mode === "max-polls" || (mode === "multiple" && count === 1)) {
        response.setHeader("retry-after", mode === "multiple" ? "2" : "1");
        response.end(JSON.stringify({ requestId: id, status: "enrichment_pending", isFinal: false,
          retryAfterSeconds: 1 }));
      } else response.end(JSON.stringify(finalBody(mode !== "multiple")));
      return;
    }
    response.writeHead(404); response.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try { await callback(`http://127.0.0.1:${server.address().port}`, calls, () => redirectCalls); }
  finally {
    server.closeAllConnections(); redirect.closeAllConnections();
    await new Promise((done) => server.close(done));
    await new Promise((done) => redirect.close(done));
  }
}

test(`${language}: immediate final never polls`, async () => {
  await fixture("immediate", async (base, calls) => {
    const result = await run(base);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(calls.map((call) => call.method), ["POST"]);
    const output = JSON.parse(result.stdout);
    assert.equal(output.requestId, id);
    assert.equal(output.isFinal, true);
    assert.equal(output.usageCharged, true);
    assert.equal(output.technicalSpecs.lengthMm, 4200);
    assert.equal(output.specs.fuelType, "Diesel");
    assert.equal(output.estimatedSpecs.powerKw.type, "estimated");
    assert.equal(output.possibleConfigurations[0].coverage, "partial");
    assert.equal(output.usage.remaining, 4);
    assert.equal(output.metadata.plan, "business");
  });
});

test(`${language}: pending then final partial respects minimum delay`, async () => {
  await fixture("pending", async (base, calls) => {
    const result = await run(base);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(calls.map((call) => call.method), ["POST", "GET"]);
    assert.ok(calls[1].at - calls[0].at >= 950);
    const output = JSON.parse(result.stdout);
    assert.equal(output.status, "partial");
    assert.equal(output.usageCharged, false);
  });
});

test(`${language}: multiple pending responses honor the longer HTTP delay`, async () => {
  await fixture("multiple", async (base, calls) => {
    const result = await run(base);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(calls.map((call) => call.method), ["POST", "GET", "GET"]);
    assert.ok(calls[1].at - calls[0].at >= 950);
    assert.ok(calls[2].at - calls[1].at >= 1950);
  });
});

for (const [mode, code] of [["auth", 401], ["rate", 429], ["payment", 402], ["non-json", 503]]) {
  test(`${language}: ${mode} stops after one POST`, async () => {
    await fixture(mode, async (base, calls) => {
      const result = await run(base);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, new RegExp(`HTTP ${code}`));
      if (mode === "rate") assert.match(result.stderr, /reset.*2027-01-01/);
      assert.deepEqual(calls.map((call) => call.method), ["POST"]);
    });
  });
}

test(`${language}: redirect never forwards the key`, async () => {
  await fixture("redirect", async (base, calls, redirectCalls) => {
    const result = await run(base);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /HTTP 302/);
    assert.equal(redirectCalls(), 0);
    assert.deepEqual(calls.map((call) => call.method), ["POST"]);
  });
});

test(`${language}: deadline prevents polling before a long server minimum`, async () => {
  await fixture("long-delay", async (base, calls) => {
    const result = await run(base);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /[Rr]esume with GET/);
    assert.deepEqual(calls.map((call) => call.method), ["POST"]);
  });
});

test(`${language}: ten unfinished polls stop without a second POST`, async () => {
  await fixture("max-polls", async (base, calls) => {
    const result = await run(base);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /[Rr]esume with GET/);
    assert.equal(calls.filter((call) => call.method === "POST").length, 1);
    assert.equal(calls.filter((call) => call.method === "GET").length, 10);
  });
});

test(`${language}: an unresponsive GET times out without repeating POST`, async () => {
  await fixture("slow-get", async (base, calls) => {
    const result = await run(base);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /[Rr]esume with GET/);
    assert.deepEqual(calls.map((call) => call.method), ["POST", "GET"]);
  });
});
