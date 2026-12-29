import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const id = "00000000-0000-4000-8000-000000000001";

test("OpenAPI snapshot documents both decode routes and separates estimates", () => {
  const spec = JSON.parse(readFileSync(resolve(root, "openapi.json"), "utf8"));
  assert.ok(spec.paths["/api/decode"].post);
  assert.ok(spec.paths["/api/decode/{requestId}"].get);
  assert.match(JSON.stringify(spec), /estimatedSpecs/);
});

test("Postman collection has blank key and bounded polling", () => {
  const collection = JSON.parse(readFileSync(resolve(root, "postman/vehicode.postman_collection.json"), "utf8"));
  assert.equal(collection.variable.find((entry) => entry.key === "api_key").value, "");
  assert.match(JSON.stringify(collection), /count < 10/);
});

async function run(command, args, baseUrl) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(command, args, { cwd: root, env: {
      ...process.env, VEHICODE_API_KEY: "synthetic-test-key",
      VEHICODE_VIN: "QQQ00000000000000", VEHICODE_BASE_URL: baseUrl
    } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (part) => { stdout += part; });
    child.stderr.on("data", (part) => { stderr += part; });
    child.on("error", reject);
    child.on("close", (code) => resolveResult({ code, stdout, stderr }));
  });
}

async function withServer(responseMode, callback) {
  const counts = { post: 0, get: 0 };
  const server = createServer((request, response) => {
    assert.equal(request.headers["x-api-key"], "synthetic-test-key");
    response.setHeader("content-type", "application/json");
    if (request.method === "POST" && request.url === "/api/decode") {
      counts.post++;
      if (responseMode === "rate-limit") {
        response.statusCode = 429;
        response.end(JSON.stringify({ error: "Monthly subscriber decode limit reached." }));
      } else {
        response.setHeader("retry-after", "1");
        response.end(JSON.stringify({ status: "enrichment_pending", isFinal: false,
          requestId: id, retryAfterSeconds: 1 }));
      }
    } else if (request.method === "GET" && request.url === `/api/decode/${id}`) {
      counts.get++;
      response.end(JSON.stringify({ status: "partial", isFinal: true, requestId: id,
        usageCharged: false, report: { manufacturer: "Volkswagen",
          specs: { fuelType: "Diesel" },
          estimatedSpecs: { powerKw: { type: "estimated", confidence: "medium", value: 110 } } } }));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: "Not found" }));
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    return await callback(`http://127.0.0.1:${server.address().port}`, counts);
  } finally {
    await new Promise((done) => server.close(done));
  }
}

for (const [label, command, args] of [
  ["JavaScript", process.execPath, ["javascript/decode.mjs"]],
  ["TypeScript", process.execPath, ["--experimental-strip-types", "typescript/decode.ts"]],
  ["Python", process.platform === "win32" ? "python" : "python3", ["python/decode.py"]]
]) {
  test(`${label} polls the same request and keeps estimates separate`, async () => {
    await withServer("pending", async (baseUrl, counts) => {
      const result = await run(command, args, baseUrl);
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(counts, { post: 1, get: 1 });
      const body = JSON.parse(result.stdout);
      assert.equal(body.status, "partial");
      assert.equal(body.usageCharged, false);
      assert.equal(body.specs.fuelType, "Diesel");
      assert.equal(body.estimatedSpecs.powerKw.type, "estimated");
    });
  });
  test(`${label} stops on 429 without retrying POST`, async () => {
    await withServer("rate-limit", async (baseUrl, counts) => {
      const result = await run(command, args, baseUrl);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /HTTP 429/);
      assert.deepEqual(counts, { post: 1, get: 0 });
    });
  });
}
