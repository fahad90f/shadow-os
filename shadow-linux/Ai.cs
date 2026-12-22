using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace Shadow.Linux;

/// <summary>
/// Talks to NVIDIA's OpenAI-format chat API (https://integrate.api.nvidia.com/v1)
/// with the owner's own NVIDIA key from build.nvidia.com. The model is the owner's
/// choice from NVIDIA's catalogue; Shadow only speaks the format, so another
/// OpenAI-format service can be set in the config if ever needed.
/// </summary>
public sealed class Ai
{
    const string System = "You are Shadow, a calm, concise personal desktop assistant on Linux. "
        + "Answer first, then the reason. Keep it short and plain. You can speak English, Hindi and Hinglish.";

    readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(120) };
    readonly List<(string Role, string Content)> _history = [];
    readonly string _baseUrl, _apiKey, _model;

    public Ai()
    {
        var cfg = LoadConfig();
        _baseUrl = (Environment.GetEnvironmentVariable("SHADOW_BASE_URL") ?? cfg.baseUrl ?? "https://integrate.api.nvidia.com/v1").TrimEnd('/');
        _apiKey = Environment.GetEnvironmentVariable("SHADOW_API_KEY") ?? cfg.apiKey ?? "";
        _model = Environment.GetEnvironmentVariable("SHADOW_MODEL") ?? cfg.model ?? "nvidia/nemotron-3.5-lightning-30b-a3b";
    }

    // Ready when there is a key, or the service is a local one that needs none.
    public bool Ready => !string.IsNullOrWhiteSpace(_apiKey)
        || _baseUrl.Contains("localhost", StringComparison.OrdinalIgnoreCase)
        || _baseUrl.Contains("127.0.0.1");

    public string SetupHint =>
        $"Get a free NVIDIA key at build.nvidia.com, put it in {ConfigPath} as \"apiKey\" "
        + "(or set the SHADOW_API_KEY environment variable), then reopen Shadow.";

    public async Task<string> Ask(string prompt)
    {
        _history.Add(("user", prompt));

        var messages = new List<object> { new { role = "system", content = System } };
        // Keep the last 20 turns for context.
        foreach (var (role, content) in _history.TakeLast(20))
            messages.Add(new { role, content });

        var body = JsonSerializer.Serialize(new { model = _model, messages, temperature = 0.4 });
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{_baseUrl}/chat/completions")
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };
        if (!string.IsNullOrWhiteSpace(_apiKey))
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _apiKey);

        using var res = await _http.SendAsync(req);
        var text = await res.Content.ReadAsStringAsync();
        if (!res.IsSuccessStatusCode)
            throw new InvalidOperationException($"The AI service said {(int)res.StatusCode}: {Short(text)}");

        using var doc = JsonDocument.Parse(text);
        var reply = doc.RootElement.GetProperty("choices")[0].GetProperty("message").GetProperty("content").GetString() ?? "";
        reply = reply.Trim();
        _history.Add(("assistant", reply));
        return reply.Length > 0 ? reply : "(no answer)";
    }

    static string Short(string s) => s.Length <= 300 ? s : s[..300] + "…";

    // ---- config ----------------------------------------------------------

    sealed record Config(string? baseUrl, string? apiKey, string? model);

    static string ConfigPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "shadow", "config.json");

    static Config LoadConfig()
    {
        var path = ConfigPath;
        try
        {
            if (File.Exists(path))
                return JsonSerializer.Deserialize<Config>(File.ReadAllText(path)) ?? new(null, null, null);

            // First run: drop a sample the owner can fill in.
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path,
                "{\n  \"baseUrl\": \"https://integrate.api.nvidia.com/v1\",\n  \"apiKey\": \"\",\n  \"model\": \"nvidia/nemotron-3.5-lightning-30b-a3b\"\n}\n");
        }
        catch { /* a missing or unreadable config just means "not set up yet" */ }
        return new(null, null, null);
    }
}
