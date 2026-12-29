using System.Net.Http.Json;
using System.Text.Json;

var key = Environment.GetEnvironmentVariable("VEHICODE_API_KEY");
var vin = Environment.GetEnvironmentVariable("VEHICODE_VIN");
if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(vin))
    throw new Exception("Set VEHICODE_API_KEY and VEHICODE_VIN.");
var baseUrl = (Environment.GetEnvironmentVariable("VEHICODE_BASE_URL") ?? "https://vehicode.eu").TrimEnd('/');
using var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
    { Timeout = TimeSpan.FromSeconds(10) };
client.DefaultRequestHeaders.Add("x-api-key", key);

static async Task<(JsonElement Body, int Delay)> Read(HttpResponseMessage response)
{
    using (response)
    {
        var raw = await response.Content.ReadAsStringAsync();
        JsonElement body;
        try { body = JsonSerializer.Deserialize<JsonElement>(raw); }
        catch (JsonException) { body = default; }
        if (!response.IsSuccessStatusCode)
        {
            var message = body.ValueKind == JsonValueKind.Object && body.TryGetProperty("error", out var error)
                ? error.ToString() : raw[..Math.Min(120, raw.Length)];
            var reset = response.Headers.TryGetValues("X-RateLimit-Reset", out var resets)
                ? $"; reset: {resets.FirstOrDefault()}" : "";
            throw new Exception($"HTTP {(int)response.StatusCode}: {message}{reset}");
        }
        if (body.ValueKind != JsonValueKind.Object) throw new Exception("Expected a JSON response.");
        var delay = body.TryGetProperty("retryAfterSeconds", out var retry) && retry.TryGetInt32(out var seconds) ? seconds : 2;
        if (response.Headers.TryGetValues("Retry-After", out var values) && int.TryParse(values.FirstOrDefault(), out var headerSeconds))
            delay = Math.Max(delay, headerSeconds);
        return (body, Math.Max(delay, 1));
    }
}

var state = await Read(await client.PostAsJsonAsync($"{baseUrl}/api/decode", new { vin }));
var deadline = DateTimeOffset.UtcNow.AddMinutes(2);
for (var polls = 0; state.Body.GetProperty("isFinal").GetBoolean() == false; polls++)
{
    if (state.Body.GetProperty("status").GetString() != "enrichment_pending" ||
        !state.Body.TryGetProperty("requestId", out var requestId))
        throw new Exception("Unexpected unfinished response.");
    var resume = $"/api/decode/{Uri.EscapeDataString(requestId.GetString()!)}";
    if (polls >= 10 || DateTimeOffset.UtcNow.AddSeconds(state.Delay) >= deadline)
        throw new Exception($"Decode did not finish in time. Resume with GET {resume}.");
    await Task.Delay(TimeSpan.FromSeconds(state.Delay));
    using var timeout = new CancellationTokenSource(TimeSpan.FromMilliseconds(
        Math.Max(1, (deadline - DateTimeOffset.UtcNow).TotalMilliseconds)));
    try { state = await Read(await client.GetAsync($"{baseUrl}{resume}", timeout.Token)); }
    catch (Exception error) { throw new Exception($"{error.Message} Resume with GET {resume}.", error); }
}
var result = state.Body;
var report = result.TryGetProperty("report", out var value) ? value : default;
static object? Field(JsonElement element, string name) =>
    element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var value) ? value : null;
Console.WriteLine(JsonSerializer.Serialize(new {
    requestId = Field(result, "requestId"), status = Field(result, "status"),
    isFinal = Field(result, "isFinal"), usageCharged = Field(result, "usageCharged"),
    manufacturer = Field(report, "manufacturer"), model = Field(report, "model"),
    specs = Field(report, "specs"), technicalSpecs = Field(report, "technicalSpecs"),
    estimatedSpecs = Field(report, "estimatedSpecs"),
    possibleConfigurations = Field(report, "possibleConfigurations"),
    usage = Field(result, "usage"), metadata = Field(result, "metadata")
}, new JsonSerializerOptions { WriteIndented = true }));
