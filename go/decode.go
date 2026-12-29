package main

import (
 "bytes"
 "context"
 "encoding/json"
 "errors"
 "fmt"
 "io"
 "net/http"
 "os"
 "strconv"
 "strings"
 "time"
 "net/url"
)

type decode struct {
 Status string `json:"status"`
 IsFinal bool `json:"isFinal"`
 RequestID string `json:"requestId"`
 RetryAfterSeconds int `json:"retryAfterSeconds"`
 UsageCharged *bool `json:"usageCharged"`
 Report map[string]any `json:"report"`
 Error string `json:"error"`
 Code string `json:"code"`
 Usage any `json:"usage"`
 Metadata any `json:"metadata"`
}

func request(client *http.Client, base, key, path string, payload []byte, deadline time.Time) (decode, time.Duration, error) {
 method := http.MethodGet
 if payload != nil { method = http.MethodPost }
 ctx, cancel := context.WithDeadline(context.Background(), deadline)
 defer cancel()
 req, err := http.NewRequestWithContext(ctx, method, base+path, bytes.NewReader(payload))
 if err != nil { return decode{}, 0, err }
 req.Header.Set("x-api-key", key)
 if payload != nil { req.Header.Set("content-type", "application/json") }
 resp, err := client.Do(req)
 if err != nil { return decode{}, 0, err }
 defer resp.Body.Close()
 data, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
 if err != nil { return decode{}, 0, err }
 var body decode
 parseError := json.Unmarshal(data, &body)
 if resp.StatusCode < 200 || resp.StatusCode >= 300 {
  detail := body.Error
  if detail == "" { detail = body.Code }
  if detail == "" { detail = string(data[:min(len(data), 120)]) }
  reset := resp.Header.Get("x-ratelimit-reset")
  if reset != "" { detail += "; reset: " + reset }
  return decode{}, 0, fmt.Errorf("HTTP %d: %s", resp.StatusCode, detail)
 }
 if parseError != nil { return decode{}, 0, errors.New("expected a JSON response") }
 delay := body.RetryAfterSeconds
 if header, err := strconv.Atoi(resp.Header.Get("retry-after")); err == nil && header > delay { delay = header }
 if delay < 1 { delay = 1 }
 return body, time.Duration(delay)*time.Second, nil
}

func run() error {
 key, vin := os.Getenv("VEHICODE_API_KEY"), os.Getenv("VEHICODE_VIN")
 if key == "" || vin == "" { return errors.New("set VEHICODE_API_KEY and VEHICODE_VIN") }
 base := strings.TrimRight(os.Getenv("VEHICODE_BASE_URL"), "/")
 if base == "" { base = "https://vehicode.eu" }
 payload, _ := json.Marshal(map[string]string{"vin": vin})
 client := &http.Client{Timeout: 10*time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
 body, delay, err := request(client, base, key, "/api/decode", payload, time.Now().Add(10*time.Second))
 if err != nil { return err }
 deadline := time.Now().Add(120*time.Second)
 for polls := 0; !body.IsFinal; polls++ {
  if body.Status != "enrichment_pending" || body.RequestID == "" { return errors.New("unexpected unfinished response") }
  resume := "/api/decode/"+url.PathEscape(body.RequestID)
  if polls >= 10 || !time.Now().Add(delay).Before(deadline) { return fmt.Errorf("decode did not finish in time; resume with GET %s", resume) }
  time.Sleep(delay)
  body, delay, err = request(client, base, key, resume, nil, deadline)
  if err != nil { return fmt.Errorf("%w; resume with GET %s", err, resume) }
 }
 result := map[string]any{"requestId": body.RequestID, "status": body.Status,
  "isFinal": body.IsFinal, "usageCharged": body.UsageCharged,
  "manufacturer": body.Report["manufacturer"], "model": body.Report["model"],
  "specs": body.Report["specs"], "estimatedSpecs": body.Report["estimatedSpecs"],
  "technicalSpecs": body.Report["technicalSpecs"], "possibleConfigurations": body.Report["possibleConfigurations"],
  "usage": body.Usage, "metadata": body.Metadata}
 output, _ := json.MarshalIndent(result, "", "  ")
 fmt.Println(string(output))
 return nil
}

func main() { if err := run(); err != nil { fmt.Fprintln(os.Stderr, err); os.Exit(1) } }
