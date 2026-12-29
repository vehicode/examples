import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request


KEY = os.environ.get("VEHICODE_API_KEY")
VIN = os.environ.get("VEHICODE_VIN")
BASE = os.environ.get("VEHICODE_BASE_URL", "https://vehicode.eu").rstrip("/")
if not KEY or not VIN:
    raise SystemExit("Set VEHICODE_API_KEY and VEHICODE_VIN.")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def request(path, payload=None, deadline=None):
    remaining = 10 if deadline is None else min(10, deadline - time.monotonic())
    if remaining <= 0:
        raise RuntimeError("Decode deadline reached.")
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"x-api-key": KEY}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=headers,
                                 method="POST" if data is not None else "GET")
    try:
        with OPENER.open(req, timeout=remaining) as response:
            body = json.load(response)
            header = response.headers.get("Retry-After")
            try:
                delay = max(1, float(header or 0), float(body.get("retryAfterSeconds") or 0))
            except ValueError:
                delay = max(1, float(body.get("retryAfterSeconds") or 0))
            return body, delay
    except urllib.error.HTTPError as error:
        raw = error.read(120)
        try:
            body = json.loads(raw)
            detail = body.get("error") or body.get("code") or "request failed"
        except (ValueError, AttributeError):
            detail = raw.decode("utf-8", errors="replace") or "request failed"
        reset = error.headers.get("X-RateLimit-Reset")
        raise RuntimeError(f"HTTP {error.code}: {detail}" +
                           (f"; reset: {reset}" if reset else "")) from error


result, delay = request("/api/decode", {"vin": VIN})
deadline = time.monotonic() + 120
for polls in range(10):
    if result.get("isFinal") is not False:
        break
    request_id = result.get("requestId")
    if result.get("status") != "enrichment_pending" or not request_id:
        raise RuntimeError("Unexpected unfinished response.")
    resume = "/api/decode/" + urllib.parse.quote(request_id, safe="")
    if time.monotonic() + delay >= deadline:
        raise RuntimeError(f"Decode did not finish in time. Resume with GET {resume}.")
    time.sleep(delay)
    try:
        result, delay = request(resume, deadline=deadline)
    except Exception as error:
        raise RuntimeError(f"{error} Resume with GET {resume}.") from error

if result.get("isFinal") is not True:
    request_id = result.get("requestId")
    raise RuntimeError(f"Decode did not finish in time. Resume with GET /api/decode/{request_id}.")
report = result.get("report") or {}
print(json.dumps({"requestId": result.get("requestId"), "status": result.get("status"),
                  "isFinal": result.get("isFinal"), "usageCharged": result.get("usageCharged"),
                  "manufacturer": report.get("manufacturer"), "model": report.get("model"),
                  "specs": report.get("specs"), "technicalSpecs": report.get("technicalSpecs"),
                  "estimatedSpecs": report.get("estimatedSpecs"),
                  "possibleConfigurations": report.get("possibleConfigurations"),
                  "usage": result.get("usage"), "metadata": result.get("metadata")}, indent=2))
