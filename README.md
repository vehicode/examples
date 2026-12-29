# VehiCode API examples

[![API examples (localhost)](https://github.com/vehicode/examples/actions/workflows/integration.yml/badge.svg)](https://github.com/vehicode/examples/actions/workflows/integration.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[Website](https://vehicode.eu) · [API documentation](https://vehicode.eu/api-docs) · [Get an API key](https://vehicode.eu/account)

VehiCode provides VIN decoding and available vehicle data through an HTTP API.
These official examples demonstrate server-side integrations with the public
`POST /api/decode` and `GET /api/decode/{requestId}` contract. It contains no
decoder implementation, customer fixtures, or production credentials.

## Quickstart

1. [Create a VehiCode account](https://vehicode.eu/account) and generate a key
   in the subscriber portal. Keep the key on your server, never in browser code
   or a public repository.
2. Set `VEHICODE_API_KEY` and `VEHICODE_VIN` in your process environment. The
   latter must be a VIN you are authorized to submit. Optionally set
   `VEHICODE_BASE_URL` (default: `https://vehicode.eu`). `.env.example` lists
   these names but the examples do not auto-load a file.
3. Clone `https://github.com/vehicode/examples.git` and run one of the examples below from the repository root. A decode POST can consume
   quota; the included automated tests use a synthetic localhost server only.

| Example | Prerequisite | Run |
| --- | --- | --- |
| cURL | Bash, cURL, `jq` | `bash curl/decode.sh` |
| Python | Python 3.12 | `python3 python/decode.py` |
| JavaScript | Node.js 22 | `node javascript/decode.mjs` |
| TypeScript | Node.js 22 with type stripping | `node --experimental-strip-types typescript/decode.ts` |
| PHP | PHP 8.3 with cURL extension | `php php/decode.php` |
| C# | .NET 8 SDK | `dotnet run --project csharp` |
| Java | Java 17 and Maven | `mvn -q -f java/pom.xml compile exec:java` |
| Go | Go 1.23 | `go run go/decode.go` |

The versions above are the CI targets. See the [API documentation](https://vehicode.eu/api-docs),
[API reference](https://vehicode.eu/api-docs/reference), and
[support](https://vehicode.eu/contact) for the deployed service.

## Decode lifecycle

Send the key in `x-api-key` and submit exactly one POST with `{ "vin": "..." }`.
An immediate final response has `isFinal: true`. An asynchronous response has
`status: "enrichment_pending"`, `isFinal: false`, and a `requestId`. Poll
`GET /api/decode/{requestId}` with the same key until `isFinal: true`.

The examples honor the longer of `Retry-After` and `retryAfterSeconds`, allow
at most ten GET polls and a two-minute polling window, and time out individual
HTTP requests. They never automatically repeat the potentially billable POST.
If polling stops, **retain `requestId` and resume with GET**; do not submit the
VIN again merely because a client timed out. The Postman collection stores the
ID in `request_id`. Redirects are not followed with an API key.

`status: "partial"` can be a valid final result. Check `isFinal` for completion
and `usageCharged` for the recorded charge; neither HTTP 200 nor `status`
alone proves a charge. An absent manufacturer means VIN parsing only.

Published `report.specs` and `report.technicalSpecs` are separate from
`report.estimatedSpecs`, whose values are labelled estimates. Some confirmed
technical data may apply to a model or variant rather than an exact factory
build. `possibleConfigurations` are supported alternatives, not an exhaustive
or exact configuration. Never promote an estimate or alternative into an
exact VIN fact.

## Errors and limits

- `401`: invalid or inactive API key. Check server-side configuration.
- `402`: subscription payment issue where returned by the endpoint.
- `429`: quota or rate limit. Inspect `X-RateLimit-Reset` and response details;
  do not immediately retry the POST.
- Other HTTP errors, including non-JSON responses, stop the example. For a
  failed GET, resume using the known request ID. For an uncertain POST result,
  do not blindly repeat it because the server may have accepted the request.

The [OpenAPI snapshot](openapi.json) mirrors the current repository schema,
except complete VIN examples have been replaced with `YOUR_AUTHORIZED_VIN`.
That marker is not an executable VIN. Check the
[live OpenAPI document](https://vehicode.eu/openapi.json) for the deployed
contract. The Postman collection disables redirects and implements bounded
polling in Collection Runner/Newman; `setNextRequest` does not apply when a
single request is sent manually.

## Local verification

`node --test tests/mock-flow.test.mjs` checks the documented contract. Set
`VEHICODE_TEST_LANGUAGE` to a client name (`javascript`, `typescript`,
`python`, `php`, `csharp`, `java`, `go`, or `bash`) and run
`node --test tests/client-matrix.test.mjs`. Run
`node --test tests/newman.test.mjs` with Newman installed. All fixtures bind
to `127.0.0.1`, use an intentionally invalid synthetic VIN beginning `QQQ`,
and override the production base URL. Missing runtimes fail the matrix rather
than silently passing. The GitHub Actions workflow runs the complete matrix.

## License

The examples and accompanying documentation are available under the
[MIT License](LICENSE), including for commercial integrations. The license does
not grant access to the VehiCode API, its underlying datasets or decoder
implementation. API access remains subject to the applicable service terms.

## About VehiCode

Learn more at [vehicode.eu](https://vehicode.eu). For integration questions,
use the [contact page](https://vehicode.eu/contact).
