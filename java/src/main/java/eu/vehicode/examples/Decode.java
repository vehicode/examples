package eu.vehicode.examples;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

public final class Decode {
  private static final ObjectMapper JSON = new ObjectMapper();
  private static final HttpClient CLIENT = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10))
      .followRedirects(HttpClient.Redirect.NEVER).build();
  private static final String KEY = System.getenv("VEHICODE_API_KEY");
  private static final String BASE = System.getenv("VEHICODE_BASE_URL") == null
      ? "https://vehicode.eu" : System.getenv("VEHICODE_BASE_URL").replaceAll("/$", "");

  private record Result(JsonNode body, int delay) {}

  private static Result request(String path, String payload, Instant deadline) throws Exception {
    var remaining = Duration.between(Instant.now(), deadline);
    if (remaining.isNegative() || remaining.isZero()) throw new IllegalStateException("Decode deadline reached.");
    var builder = HttpRequest.newBuilder(URI.create(BASE + path))
        .timeout(remaining.compareTo(Duration.ofSeconds(10)) < 0 ? remaining : Duration.ofSeconds(10))
        .header("x-api-key", KEY);
    if (payload == null) builder.GET();
    else builder.header("content-type", "application/json").POST(HttpRequest.BodyPublishers.ofString(payload));
    var response = CLIENT.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    JsonNode body = null;
    try { body = JSON.readTree(response.body()); } catch (Exception ignored) { /* HTTP errors may not be JSON. */ }
    if (response.statusCode() < 200 || response.statusCode() >= 300) {
      var detail = body == null ? response.body().substring(0, Math.min(120, response.body().length()))
          : body.path("error").asText(body.path("code").asText("request failed"));
      var reset = response.headers().firstValue("x-ratelimit-reset").map(value -> "; reset: " + value).orElse("");
      throw new IllegalStateException("HTTP " + response.statusCode() + ": " + detail + reset);
    }
    if (body == null || !body.isObject()) throw new IllegalStateException("Expected a JSON response.");
    int delay = body.path("retryAfterSeconds").asInt(2);
    try { delay = Math.max(delay, Integer.parseInt(response.headers().firstValue("retry-after").orElse(""))); }
    catch (NumberFormatException ignored) { /* response hint is optional */ }
    return new Result(body, Math.max(1, delay));
  }

  public static void main(String[] args) throws Exception {
    var vin = System.getenv("VEHICODE_VIN");
    if (KEY == null || KEY.isBlank() || vin == null || vin.isBlank())
      throw new IllegalArgumentException("Set VEHICODE_API_KEY and VEHICODE_VIN.");
    var result = request("/api/decode", JSON.writeValueAsString(Map.of("vin", vin)), Instant.now().plusSeconds(10));
    var deadline = Instant.now().plusSeconds(120);
    for (int polls = 0; !result.body().path("isFinal").asBoolean(); polls++) {
      var body = result.body();
      if (!"enrichment_pending".equals(body.path("status").asText()) || body.path("requestId").isMissingNode())
        throw new IllegalStateException("Unexpected unfinished response.");
      var resume = "/api/decode/" + java.net.URLEncoder.encode(body.path("requestId").asText(), java.nio.charset.StandardCharsets.UTF_8);
      if (polls >= 10 || !Instant.now().plusSeconds(result.delay()).isBefore(deadline))
        throw new IllegalStateException("Decode did not finish in time; resume with GET " + resume);
      Thread.sleep(result.delay() * 1000L);
      try { result = request(resume, null, deadline); }
      catch (Exception error) { throw new IllegalStateException(error.getMessage() + "; resume with GET " + resume, error); }
    }
    var body = result.body();
    var report = body.path("report");
    var output = new LinkedHashMap<String, JsonNode>();
    output.put("requestId", body.path("requestId")); output.put("status", body.path("status"));
    output.put("isFinal", body.path("isFinal")); output.put("usageCharged", body.path("usageCharged"));
    for (var field : new String[]{"manufacturer", "model", "specs", "technicalSpecs", "estimatedSpecs", "possibleConfigurations"})
      output.put(field, report.path(field));
    output.put("usage", body.path("usage")); output.put("metadata", body.path("metadata"));
    System.out.println(JSON.writerWithDefaultPrettyPrinter().writeValueAsString(output));
  }
}
