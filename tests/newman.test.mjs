import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const id = "00000000-0000-4000-8000-000000000001";
const key = "synthetic-local-key";
const localNewman = resolve(root, "node_modules/newman/bin/newman.js");
const newman = existsSync(localNewman) ? process.execPath : "newman";
const prefix = existsSync(localNewman) ? [localNewman] : [];

function runNewman(path, base) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(newman, [...prefix, "run", path, "--timeout-request", "10000",
      "--timeout-script", "120000", "--timeout", "150000", "--env-var", `base_url=${base}`,
      "--env-var", `api_key=${key}`, "--env-var", "vin=QQQ00000000000000"],
      { cwd: root, env: { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot,
        HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA,
        TEMP: process.env.TEMP, TMP: process.env.TMP } });
    let output = "";
    const timer = setTimeout(() => child.kill(), 30_000);
    child.stdout.on("data", (part) => { output += part; });
    child.stderr.on("data", (part) => { output += part; });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => { clearTimeout(timer); resolveResult({ code, output }); });
  });
}

async function fixture(mode, callback) {
  const calls = [];
  let redirectCalls = 0;
  const target = createServer((request, response) => { redirectCalls++; response.end(); });
  await new Promise((done) => target.listen(0, "127.0.0.1", done));
  const server = createServer((request, response) => {
    calls.push({ method: request.method, at: Date.now(), key: request.headers["x-api-key"] });
    if (mode === "redirect") {
      response.writeHead(302, { location: `http://127.0.0.1:${target.address().port}/wrong-origin` });
      response.end(); return;
    }
    if (mode === "non-json") {
      response.writeHead(503, { "content-type": "text/plain" }); response.end("upstream unavailable"); return;
    }
    if (["auth", "rate", "payment"].includes(mode)) {
      const code = { auth: 401, rate: 429, payment: 402 }[mode];
      response.writeHead(code, { "content-type": "application/json", "x-ratelimit-reset": "2027-01-01T00:00:00Z" });
      response.end(JSON.stringify({ error: "Rejected" })); return;
    }
    response.setHeader("content-type", "application/json");
    const final = { requestId: id, status: mode === "immediate" ? "decoded" : "partial",
      isFinal: true, usageCharged: mode === "immediate",
      report: { manufacturer: "Volkswagen", specs: { fuelType: "Diesel" },
        technicalSpecs: { lengthMm: 4200 }, estimatedSpecs: { powerKw: { type: "estimated", value: 110 } },
        possibleConfigurations: [{ coverage: "partial", engineCode: "UNKNOWN" }] } };
    if (mode === "immediate") { response.end(JSON.stringify(final)); return; }
    if (mode === "slow-get" && request.method === "GET") {
      setTimeout(() => { if (!response.destroyed) response.end(JSON.stringify(final)); }, 11_000);
      return;
    }
    const gets = calls.filter((entry) => entry.method === "GET").length;
    if (request.method === "POST" || mode === "max-polls" || (mode === "multiple" && gets === 1)) {
      const delay = mode === "long-delay" ? 150 : mode === "multiple" && gets === 1 ? 2 : 1;
      response.setHeader("retry-after", String(delay));
      response.end(JSON.stringify({ requestId: id, status: "enrichment_pending", isFinal: false,
        retryAfterSeconds: mode === "multiple" && gets === 1 ? 1 : delay }));
    } else response.end(JSON.stringify(final));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const directory = mkdtempSync(join(tmpdir(), "vehicode-newman-"));
  const path = join(directory, "collection.json");
  const collection = JSON.parse(readFileSync(resolve(root, "postman/vehicode.postman_collection.json"), "utf8"));
  for (const variable of collection.variable) {
    if (variable.key === "base_url") variable.value = base;
    if (variable.key === "api_key") variable.value = key;
    if (variable.key === "vin") variable.value = "QQQ00000000000000";
  }
  writeFileSync(path, JSON.stringify(collection));
  try { await callback(path, base, calls, () => redirectCalls); }
  finally {
    unlinkSync(path); rmdirSync(directory);
    server.closeAllConnections(); target.closeAllConnections();
    await new Promise((done) => server.close(done));
    await new Promise((done) => target.close(done));
  }
}

for (const mode of ["immediate", "pending", "multiple", "auth", "rate", "payment", "non-json", "redirect", "long-delay", "max-polls", "slow-get"]) {
  test(`Newman: ${mode} uses one POST and safe polling`, async () => {
    await fixture(mode, async (path, base, calls, redirectCalls) => {
      const result = await runNewman(path, base);
      if (["immediate", "pending", "multiple"].includes(mode)) assert.equal(result.code, 0, result.output);
      else assert.notEqual(result.code, 0, result.output);
      assert.equal(calls.filter((entry) => entry.method === "POST").length, 1, result.output);
      assert.ok(calls.every((entry) => entry.key === key), result.output);
      assert.equal(redirectCalls(), 0);
      const expectedGets = { immediate: 0, pending: 1, multiple: 2, "max-polls": 10, "slow-get": 1 }[mode] ?? 0;
      assert.equal(calls.filter((entry) => entry.method === "GET").length, expectedGets, result.output);
      if (mode === "multiple") assert.ok(calls[2].at - calls[1].at >= 1950, result.output);
    });
  });
}
