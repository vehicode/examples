#!/usr/bin/env bash
set -euo pipefail
: "${VEHICODE_API_KEY:?Set VEHICODE_API_KEY}"
: "${VEHICODE_VIN:?Set VEHICODE_VIN}"
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }
base="${VEHICODE_BASE_URL:-https://vehicode.eu}"
base="${base%/}"
body_file="$(mktemp)"
headers_file="$(mktemp)"
trap 'rm -f "$body_file" "$headers_file"' EXIT

request() {
  local method="$1" path="$2" payload="${3:-}" status failure=0
  local timeout=10
  if [[ -n "${deadline:-}" ]]; then
    timeout=$((deadline - SECONDS))
    (( timeout > 0 )) || { echo "Decode deadline reached; resume with GET $path" >&2; exit 1; }
    if (( timeout > 10 )); then timeout=10; fi
  fi
  if [[ "$method" == POST ]]; then
    status="$(curl --silent --show-error --max-time "$timeout" -D "$headers_file" -o "$body_file" \
      -w '%{http_code}' -X POST -H "x-api-key: $VEHICODE_API_KEY" \
      -H 'content-type: application/json' --data "$payload" "$base$path")" || failure=1
  else
    status="$(curl --silent --show-error --max-time "$timeout" -D "$headers_file" -o "$body_file" \
      -w '%{http_code}' -H "x-api-key: $VEHICODE_API_KEY" "$base$path")" || failure=1
  fi
  if (( failure != 0 )); then
    echo "Request failed before an HTTP response." >&2
    if [[ "$method" == GET ]]; then echo "Resume with GET $path; do not repeat POST." >&2; fi
    exit 1
  fi
  if [[ "$status" != 200 ]]; then
    detail="$(jq -r '.error // .code // "request failed"' "$body_file" 2>/dev/null || head -c 120 "$body_file")"
    reset="$(sed -n 's/^[Xx]-[Rr]ate[Ll]imit-[Rr]eset: *//p' "$headers_file" | tr -d '\r' | tail -n 1)"
    echo "HTTP $status: $detail${reset:+; reset: $reset}" >&2
    if [[ "$method" == GET ]]; then echo "Resume with GET $path; do not repeat POST." >&2; fi
    exit 1
  fi
}

request POST /api/decode "$(jq -nc --arg vin "$VEHICODE_VIN" '{vin:$vin}')"
deadline=$((SECONDS + 120))
for ((poll=0; poll<10; poll++)); do
  [[ "$(jq -r '.isFinal' "$body_file")" == true ]] && break
  [[ "$(jq -r '.status' "$body_file")" == enrichment_pending ]] || { echo 'Unexpected unfinished response' >&2; exit 1; }
  id="$(jq -r '.requestId // empty' "$body_file")"
  [[ "$id" =~ ^[a-zA-Z0-9-]+$ ]] || { echo 'Missing or invalid requestId' >&2; exit 1; }
  (( SECONDS < deadline )) || break
  delay="$(jq -r '.retryAfterSeconds // 2' "$body_file")"
  while IFS=: read -r name value; do
    if [[ "${name,,}" == retry-after ]]; then
      value="${value//[[:space:]]/}"
      if [[ "$value" =~ ^[0-9]+$ ]] && (( value > delay )); then delay="$value"; fi
    fi
  done < "$headers_file"
  [[ "$delay" =~ ^[0-9]+$ ]] || delay=2
  if (( delay < 1 )); then delay=1; fi
  (( SECONDS + delay < deadline )) || { echo "Decode did not finish in time; resume with GET /api/decode/$id" >&2; exit 1; }
  sleep "$delay"
  request GET "/api/decode/$id"
done
[[ "$(jq -r '.isFinal' "$body_file")" == true ]] || { echo "Decode did not finish; resume with GET /api/decode/$id" >&2; exit 1; }
jq '{requestId,status,isFinal,usageCharged,manufacturer:.report.manufacturer,model:.report.model,specs:.report.specs,technicalSpecs:.report.technicalSpecs,estimatedSpecs:.report.estimatedSpecs,possibleConfigurations:.report.possibleConfigurations,usage,metadata}' "$body_file"
