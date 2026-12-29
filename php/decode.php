<?php
declare(strict_types=1);

$key = getenv('VEHICODE_API_KEY');
$vin = getenv('VEHICODE_VIN');
$base = rtrim(getenv('VEHICODE_BASE_URL') ?: 'https://vehicode.eu', '/');
if (!$key || !$vin) { throw new RuntimeException('Set VEHICODE_API_KEY and VEHICODE_VIN.'); }

function requestDecode(string $base, string $key, string $path, ?array $payload = null, ?float $deadline = null): array {
    $remaining = $deadline === null ? 10 : min(10, $deadline - microtime(true));
    if ($remaining <= 0) { throw new RuntimeException('Decode deadline reached.'); }
    $handle = curl_init($base . $path);
    $headers = ['x-api-key: ' . $key];
    if ($payload !== null) {
        $headers[] = 'content-type: application/json';
        curl_setopt($handle, CURLOPT_POST, true);
        curl_setopt($handle, CURLOPT_POSTFIELDS, json_encode($payload, JSON_THROW_ON_ERROR));
    }
    curl_setopt_array($handle, [CURLOPT_HTTPHEADER => $headers, CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT_MS => (int)($remaining * 1000), CURLOPT_HEADER => true,
        CURLOPT_FOLLOWLOCATION => false]);
    $raw = curl_exec($handle);
    if ($raw === false) { throw new RuntimeException(curl_error($handle)); }
    $headerSize = curl_getinfo($handle, CURLINFO_HEADER_SIZE);
    $status = curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
    $headerBlock = substr($raw, 0, $headerSize);
    $rawBody = substr($raw, $headerSize);
    try { $body = json_decode($rawBody, true, 512, JSON_THROW_ON_ERROR); }
    catch (JsonException $error) { $body = null; }
    curl_close($handle);
    if ($status < 200 || $status >= 300) {
        preg_match('/^x-ratelimit-reset:\s*([^\r\n]+)/im', $headerBlock, $reset);
        $detail = $body['error'] ?? $body['code'] ?? substr($rawBody, 0, 120);
        throw new RuntimeException('HTTP ' . $status . ': ' . ($detail ?: 'request failed') .
            (isset($reset[1]) ? '; reset: ' . trim($reset[1]) : ''));
    }
    if (!is_array($body)) { throw new RuntimeException('Expected a JSON response.'); }
    preg_match('/^retry-after:\s*(\d+)/im', $headerBlock, $match);
    return [$body, max(1, (int)($match[1] ?? 0), (int)($body['retryAfterSeconds'] ?? 0))];
}

[$result, $delay] = requestDecode($base, $key, '/api/decode', ['vin' => $vin]);
$deadline = microtime(true) + 120;
for ($polls = 0; ($result['isFinal'] ?? null) === false; $polls++) {
    if (($result['status'] ?? '') !== 'enrichment_pending' || empty($result['requestId'])) {
        throw new RuntimeException('Unexpected unfinished response.');
    }
    $resume = '/api/decode/' . rawurlencode($result['requestId']);
    if ($polls >= 10 || microtime(true) + $delay >= $deadline) {
        throw new RuntimeException('Decode did not finish in time. Resume with GET ' . $resume . '.');
    }
    sleep($delay);
    try { [$result, $delay] = requestDecode($base, $key, $resume, null, $deadline); }
    catch (Throwable $error) { throw new RuntimeException($error->getMessage() . ' Resume with GET ' . $resume . '.', 0, $error); }
}
if (($result['isFinal'] ?? null) !== true) { throw new RuntimeException('Missing final-state confirmation.'); }
$report = $result['report'] ?? [];
echo json_encode(['requestId' => $result['requestId'] ?? null, 'status' => $result['status'],
    'isFinal' => $result['isFinal'], 'usageCharged' => $result['usageCharged'] ?? null,
    'manufacturer' => $report['manufacturer'] ?? null, 'model' => $report['model'] ?? null,
    'specs' => $report['specs'] ?? null, 'technicalSpecs' => $report['technicalSpecs'] ?? null,
    'estimatedSpecs' => $report['estimatedSpecs'] ?? null,
    'possibleConfigurations' => $report['possibleConfigurations'] ?? null,
    'usage' => $result['usage'] ?? null, 'metadata' => $result['metadata'] ?? null],
    JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), PHP_EOL;
