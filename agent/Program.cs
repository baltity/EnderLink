using System.Net.Sockets;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

const string Version = "0.3.0";
var configPath = Path.Combine(AppContext.BaseDirectory, "agent.json");
AgentConfig? config = null;
if (File.Exists(configPath))
{
    try { config = JsonSerializer.Deserialize<AgentConfig>(await File.ReadAllTextAsync(configPath)); }
    catch { Console.WriteLine("agent.json is invalid JSON. Delete it and restart setup."); return; }
}
if (config is null || string.IsNullOrWhiteSpace(config.PairingToken) || config.PairingToken == "PASTE_PAIRING_TOKEN_HERE")
{
    Console.Clear();
    Console.WriteLine("╔══════════════════════════════════════╗");
    Console.WriteLine("║          E N D E R L I N K           ║");
    Console.WriteLine("║             SERVER AGENT             ║");
    Console.WriteLine("╚══════════════════════════════════════╝\n");
    Console.WriteLine("Let's connect this computer to your EnderLink panel.\n");
    Console.Write("Panel URL [https://panel.craby.site]: ");
    var managerUrl = ReadOrDefault("https://panel.craby.site");
    Console.Write("Pairing token: ");
    var token = Console.ReadLine()?.Trim() ?? "";
    Console.Write("Minecraft server host [127.0.0.1]: ");
    var host = ReadOrDefault("127.0.0.1");
    Console.Write("Minecraft Java port [25565]: ");
    var portText = ReadOrDefault("25565");
    if (!int.TryParse(portText, out var port) || port is < 1 or > 65535)
    {
        Console.WriteLine("Invalid port. Restart setup and enter a port from 1 to 65535.");
        return;
    }
    Console.WriteLine("\nHow should EnderLink use this computer?\n");
    Console.WriteLine("  [1] Yes, this is my main computer");
    Console.WriteLine("      Lightweight mode: fewer status checks and less background activity.\n");
    Console.WriteLine("  [2] I don't really care about resource usage");
    Console.WriteLine("      Frequent checks: updates server status more often.\n");
    Console.Write("Choose 1 or 2 [1]: ");
    var choice = Console.ReadLine()?.Trim();
    var mode = choice == "2" ? "performance" : "lightweight";
    config = new AgentConfig(managerUrl, token, host, port, mode);
    await File.WriteAllTextAsync(configPath, JsonSerializer.Serialize(config, new JsonSerializerOptions { WriteIndented = true }));
    Console.WriteLine($"\nSetup saved. Mode: {mode}.");
    Console.WriteLine("Keep agent.json private; it contains your pairing token.\n");
}
if (config is null || string.IsNullOrWhiteSpace(config.ManagerUrl) || string.IsNullOrWhiteSpace(config.PairingToken))
{
    Console.WriteLine("Configuration is incomplete. Delete agent.json to run setup again.");
    return;
}
if (!Uri.TryCreate(config.ManagerUrl, UriKind.Absolute, out var manager) || manager.Scheme != Uri.UriSchemeHttps)
{
    Console.WriteLine("Manager URL must be a valid HTTPS URL."); return;
}
if (string.IsNullOrWhiteSpace(config.MinecraftHost) || config.MinecraftPort is < 1 or > 65535)
{
    Console.WriteLine("Minecraft host or port is invalid. Update agent.json."); return;
}
var interval = config.ResourceMode == "performance" ? TimeSpan.FromSeconds(10) : TimeSpan.FromSeconds(60);
var timeoutSeconds = config.ResourceMode == "performance" ? 3 : 2;
using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(12) };
http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", config.PairingToken);
Console.WriteLine($"EnderLink Agent {Version} is running.");
Console.WriteLine($"Mode: {config.ResourceMode ?? "lightweight"} | Status check interval: {interval.TotalSeconds:0}s");
Console.WriteLine("Press Ctrl+C to stop.");
using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
while (!stop.IsCancellationRequested)
{
    bool reachable = await CheckTcp(config.MinecraftHost, config.MinecraftPort, timeoutSeconds, stop.Token);
    try
    {
        var payload = JsonSerializer.Serialize(new { version = Version, reachable });
        using var content = new StringContent(payload, Encoding.UTF8, "application/json");
        using var response = await http.PostAsync(new Uri(manager, "/api/agent/heartbeat"), content, stop.Token);
        if (response.IsSuccessStatusCode)
            Console.WriteLine($"{DateTimeOffset.Now:u} status sent; Minecraft TCP {(reachable ? "reachable" : "unreachable")}.");
        else
            Console.WriteLine($"Manager rejected status: HTTP {(int)response.StatusCode}. Check the pairing token.");
    }
    catch (OperationCanceledException) when (stop.IsCancellationRequested) { break; }
    catch (Exception ex) { Console.WriteLine($"Connection error: {ex.Message}"); }
    try { await Task.Delay(interval, stop.Token); }
    catch (OperationCanceledException) { break; }
}
Console.WriteLine("EnderLink Agent stopped.");

static string ReadOrDefault(string fallback)
{
    var value = Console.ReadLine()?.Trim();
    return string.IsNullOrEmpty(value) ? fallback : value;
}
static async Task<bool> CheckTcp(string host, int port, int timeoutSeconds, CancellationToken token)
{
    try
    {
        using var client = new TcpClient();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(timeoutSeconds));
        await client.ConnectAsync(host, port, timeout.Token);
        return client.Connected;
    }
    catch (OperationCanceledException) when (token.IsCancellationRequested) { throw; }
    catch { return false; }
}
record AgentConfig(string ManagerUrl, string PairingToken, string MinecraftHost, int MinecraftPort, string? ResourceMode = "lightweight");
