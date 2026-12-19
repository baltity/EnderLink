using System.Net.Sockets;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

const string Version = "0.2.0";
var configPath = Path.Combine(AppContext.BaseDirectory, "agent.json");
if (!File.Exists(configPath))
{
    var template = new { managerUrl = "https://server.enderlink.craby.site", pairingToken = "PASTE_PAIRING_TOKEN_HERE", minecraftHost = "127.0.0.1", minecraftPort = 25565 };
    await File.WriteAllTextAsync(configPath, JsonSerializer.Serialize(template, new JsonSerializerOptions { WriteIndented = true }));
    Console.WriteLine("Created agent.json. Fill in the pairing token and Minecraft address, then restart.");
    return;
}
AgentConfig? config;
try { config = JsonSerializer.Deserialize<AgentConfig>(await File.ReadAllTextAsync(configPath)); }
catch { Console.WriteLine("agent.json is invalid JSON."); return; }
if (config is null || string.IsNullOrWhiteSpace(config.ManagerUrl) || string.IsNullOrWhiteSpace(config.PairingToken) || config.PairingToken == "PASTE_PAIRING_TOKEN_HERE")
{
    Console.WriteLine("Set managerUrl and pairingToken in agent.json before starting.");
    return;
}
if (!Uri.TryCreate(config.ManagerUrl, UriKind.Absolute, out var manager) || manager.Scheme != Uri.UriSchemeHttps)
{
    Console.WriteLine("Manager URL must be a valid HTTPS URL."); return;
}
using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(12) };
http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", config.PairingToken);
Console.WriteLine($"EnderLink Agent {Version} started. Press Ctrl+C to stop.");
using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
while (!stop.IsCancellationRequested)
{
    bool reachable = await CheckTcp(config.MinecraftHost, config.MinecraftPort, stop.Token);
    try
    {
        var payload = JsonSerializer.Serialize(new { version = Version, reachable });
        using var content = new StringContent(payload, Encoding.UTF8, "application/json");
        using var response = await http.PostAsync(new Uri(manager, "/api/agent/heartbeat"), content, stop.Token);
        if (response.IsSuccessStatusCode)
            Console.WriteLine($"{DateTimeOffset.Now:u} heartbeat sent; Minecraft TCP {(reachable ? "reachable" : "unreachable")}.");
        else
            Console.WriteLine($"Manager rejected heartbeat: HTTP {(int)response.StatusCode}. Check pairing token.");
    }
    catch (OperationCanceledException) when (stop.IsCancellationRequested) { break; }
    catch (Exception ex) { Console.WriteLine($"Connection error: {ex.Message}"); }
    try { await Task.Delay(TimeSpan.FromSeconds(30), stop.Token); }
    catch (OperationCanceledException) { break; }
}

static async Task<bool> CheckTcp(string host, int port, CancellationToken token)
{
    try
    {
        using var client = new TcpClient();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(3));
        await client.ConnectAsync(host, port, timeout.Token);
        return client.Connected;
    }
    catch { return false; }
}
record AgentConfig(string ManagerUrl, string PairingToken, string MinecraftHost, int MinecraftPort);