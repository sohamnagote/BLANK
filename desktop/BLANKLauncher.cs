using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace BLANK.Desktop
{
    internal static class NativeMethods
    {
        public static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern int SetCurrentProcessExplicitAppUserModelID(string appID);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);
    }

    internal sealed class RotatingLogger
    {
        private readonly string _path;
        private readonly long _maxBytes;
        private readonly int _backups;
        private readonly object _lock = new object();

        public RotatingLogger(string path, long maxBytes = 5 * 1024 * 1024, int backups = 3)
        {
            _path = path;
            _maxBytes = maxBytes;
            _backups = backups;
            Directory.CreateDirectory(Path.GetDirectoryName(_path) ?? ".");
        }

        public void WriteLine(string line)
        {
            lock (_lock)
            {
                try
                {
                    RotateIfNeeded();
                    File.AppendAllText(_path, string.Format("[{0:O}] {1}{2}", DateTime.Now, line, Environment.NewLine), Encoding.UTF8);
                }
                catch { }
            }
        }

        private void RotateIfNeeded()
        {
            if (!File.Exists(_path)) return;
            var info = new FileInfo(_path);
            if (info.Length < _maxBytes) return;

            for (int i = _backups; i >= 1; i--)
            {
                string src = i == 1 ? _path : _path + "." + (i - 1);
                string dst = _path + "." + i;
                if (File.Exists(dst)) File.Delete(dst);
                if (File.Exists(src)) File.Move(src, dst);
            }
        }
    }

    internal sealed class BlankMainForm : Form
    {
        private readonly string _appDir;
        private readonly string _dataDir;
        private readonly string _logsDir;
        private readonly string _downloadsDir;
        private readonly string _controlToken;
        private readonly RotatingLogger _launcherLog;
        private readonly RotatingLogger _backendLog;
        private readonly RotatingLogger _backendErrLog;
        private readonly Stopwatch _startupWatch;

        private readonly Panel _splashPanel;
        private readonly Label _statusLabel;
        private readonly WebView2 _webView;
        private readonly NotifyIcon _trayIcon;
        private readonly ToolStripMenuItem _statusMenuItem;
        private readonly ToolStripMenuItem _startupMenuItem;
        private readonly System.Windows.Forms.Timer _healthTimer;

        private Process _backendProc;
        private int _port;
        private string _appOrigin = "";
        private bool _isQuitting = false;
        private bool _backendReady = false;
        private readonly Queue<DateTime> _crashTimes = new Queue<DateTime>();
        private CancellationTokenSource _pipeCts = new CancellationTokenSource();

        private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunValueName = "BLANK";

        public BlankMainForm(Stopwatch sw)
        {
            _startupWatch = sw;
            _appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            _dataDir = Path.Combine(localApp, "BLANK", "data");
            _logsDir = Path.Combine(localApp, "BLANK", "logs");
            _downloadsDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");

            Directory.CreateDirectory(_dataDir);
            Directory.CreateDirectory(_logsDir);
            Directory.CreateDirectory(Path.Combine(localApp, "BLANK", "backups"));

            _launcherLog = new RotatingLogger(Path.Combine(_logsDir, "launcher.log"));
            _backendLog = new RotatingLogger(Path.Combine(_logsDir, "backend.log"));
            _backendErrLog = new RotatingLogger(Path.Combine(_logsDir, "backend_error.log"));
            _controlToken = GenerateControlToken();

            Text = "BLANK";
            Width = 1120;
            Height = 780;
            MinimumSize = new Size(720, 560);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(8, 8, 10);

            string icoPath = Path.Combine(_appDir, "assets", "blank.ico");
            if (!File.Exists(icoPath)) icoPath = Path.Combine(_appDir, "application", "public", "blank.ico");
            if (File.Exists(icoPath))
            {
                Icon = new Icon(icoPath);
            }

            // Splash panel (immediate native UI)
            _splashPanel = new Panel
            {
                Dock = DockStyle.Fill,
                BackColor = Color.FromArgb(8, 8, 10)
            };

            var brandLabel = new Label
            {
                Text = "BLANK",
                ForeColor = Color.FromArgb(244, 243, 239),
                Font = new Font("Segoe UI", 22f, FontStyle.Bold),
                AutoSize = true
            };
            _statusLabel = new Label
            {
                Text = "Starting BLANK",
                ForeColor = Color.FromArgb(224, 145, 50),
                Font = new Font("Segoe UI", 10f, FontStyle.Regular),
                AutoSize = true
            };

            _splashPanel.Controls.Add(brandLabel);
            _splashPanel.Controls.Add(_statusLabel);
            _splashPanel.Resize += (s, e) =>
            {
                brandLabel.Location = new Point((_splashPanel.Width - brandLabel.Width) / 2, (_splashPanel.Height / 2) - 36);
                _statusLabel.Location = new Point((_splashPanel.Width - _statusLabel.Width) / 2, (_splashPanel.Height / 2) + 12);
            };

            _webView = new WebView2
            {
                Dock = DockStyle.Fill,
                Visible = false,
                DefaultBackgroundColor = Color.FromArgb(8, 8, 10)
            };

            Controls.Add(_webView);
            Controls.Add(_splashPanel);

            // System Tray
            _statusMenuItem = new ToolStripMenuItem("Backend: Starting") { Enabled = false };
            _startupMenuItem = new ToolStripMenuItem("Start with Windows")
            {
                Checked = IsStartupEnabled(),
                CheckOnClick = false
            };
            _startupMenuItem.Click += (s, e) => ToggleStartup();

            var menu = new ContextMenuStrip();
            menu.Items.Add("Open BLANK", null, (s, e) => RestoreAndFocus());
            menu.Items.Add(_statusMenuItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Show Logs", null, (s, e) => OpenFolder(_logsDir));
            menu.Items.Add("Open Downloads Folder", null, (s, e) => OpenFolder(_downloadsDir));
            menu.Items.Add(_startupMenuItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Quit BLANK", null, (s, e) => QuitApplication());

            _trayIcon = new NotifyIcon
            {
                Text = "BLANK",
                Icon = Icon ?? SystemIcons.Application,
                ContextMenuStrip = menu,
                Visible = true
            };
            _trayIcon.DoubleClick += (s, e) => RestoreAndFocus();

            _healthTimer = new System.Windows.Forms.Timer { Interval = 5000 };
            _healthTimer.Tick += async (s, e) => await CheckBackendHealthAsync();

            FormClosing += OnFormClosing;
            Shown += async (s, e) =>
            {
                _launcherLog.WriteLine(string.Format("MILESTONE splash_visible={0}ms", _startupWatch.ElapsedMilliseconds));
                StartNamedPipeServer();
                await InitializeApplicationAsync();
            };
        }

        private static string GenerateControlToken()
        {
            byte[] bytes = new byte[32];
            using (var rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(bytes);
            }
            var sb = new StringBuilder(64);
            foreach (byte b in bytes) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }

        private void SetSplashStatus(string text)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action(() => SetSplashStatus(text)));
                return;
            }
            _statusLabel.Text = text;
            _statusLabel.Location = new Point((_splashPanel.Width - _statusLabel.Width) / 2, (_splashPanel.Height / 2) + 12);
        }

        private async Task InitializeApplicationAsync()
        {
            try
            {
                SetSplashStatus("Starting local engine");
                _port = FindAvailablePort(3737);
                _appOrigin = "http://127.0.0.1:" + _port;

                // Start WebView2 initialization in parallel with backend startup
                string wvData = Path.Combine(_dataDir, "webview2");
                Directory.CreateDirectory(wvData);
                Task webViewTask = InitWebView2Async(wvData);

                StartBackendProcess();
                _launcherLog.WriteLine(string.Format("MILESTONE backend_created={0}ms port={1}", _startupWatch.ElapsedMilliseconds, _port));

                SetSplashStatus("Checking processing tools");
                bool healthy = await WaitForHealthAsync(_port, 90000);
                if (!healthy)
                {
                    _statusMenuItem.Text = "Backend: Error";
                    SetSplashStatus("Local engine failed to start. Check logs.");
                    return;
                }

                _backendReady = true;
                _statusMenuItem.Text = "Backend: Running";
                _launcherLog.WriteLine(string.Format("MILESTONE health_ready={0}ms", _startupWatch.ElapsedMilliseconds));

                SetSplashStatus("Opening BLANK");
                await webViewTask;
                ConfigureWebView2Security();

                _launcherLog.WriteLine(string.Format("MILESTONE navigation_started={0}ms", _startupWatch.ElapsedMilliseconds));
                int navRetries = 0;
                _webView.CoreWebView2.NavigationCompleted += async (s, args) =>
                {
                    if (args.IsSuccess)
                    {
                        if (!_webView.Visible)
                        {
                            _webView.Visible = true;
                            _splashPanel.Visible = false;
                            _launcherLog.WriteLine(string.Format("MILESTONE app_ready={0}ms", _startupWatch.ElapsedMilliseconds));
                        }
                    }
                    else
                    {
                        _launcherLog.WriteLine("Navigation failed: " + args.WebErrorStatus);
                        if (navRetries < 2)
                        {
                            navRetries++;
                            await Task.Delay(300);
                            _webView.CoreWebView2.Navigate(_appOrigin);
                        }
                        else
                        {
                            SetSplashStatus("Failed to load BLANK (" + args.WebErrorStatus + ")");
                        }
                    }
                };
                _webView.CoreWebView2.Navigate(_appOrigin);
                _healthTimer.Start();
            }
            catch (Exception ex)
            {
                _launcherLog.WriteLine("Init error: " + ex);
                _statusMenuItem.Text = "Backend: Error";
                SetSplashStatus("Startup error: " + ex.Message);
            }
        }

        private async Task InitWebView2Async(string wvData)
        {
            var env = await CoreWebView2Environment.CreateAsync(null, wvData);
            await _webView.EnsureCoreWebView2Async(env);
        }

        private void ConfigureWebView2Security()
        {
            var core = _webView.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;

            core.NavigationStarting += (s, e) =>
            {
                if (!e.Uri.StartsWith(_appOrigin, StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                    OpenExternalUrl(e.Uri);
                }
            };

            core.NewWindowRequested += (s, e) =>
            {
                e.Handled = true;
                if (e.Uri.StartsWith(_appOrigin, StringComparison.OrdinalIgnoreCase))
                {
                    core.Navigate(e.Uri);
                }
                else
                {
                    OpenExternalUrl(e.Uri);
                }
            };

            core.DownloadStarting += (s, e) =>
            {
                string fileName = Path.GetFileName(e.ResultFilePath);
                if (string.IsNullOrWhiteSpace(fileName)) fileName = "blank_output";
                string ext = Path.GetExtension(fileName);
                string stem = string.IsNullOrEmpty(ext) ? fileName : fileName.Substring(0, fileName.Length - ext.Length);

                string candidate = Path.Combine(_downloadsDir, fileName);
                int idx = 1;
                while (File.Exists(candidate))
                {
                    candidate = Path.Combine(_downloadsDir, string.Format("{0} ({1}){2}", stem, idx, ext));
                    idx++;
                }
                e.ResultFilePath = candidate;
            };
        }

        private static void OpenExternalUrl(string url)
        {
            Uri uri;
            if (Uri.TryCreate(url, UriKind.Absolute, out uri) &&
                (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
            {
                try
                {
                    Process.Start(new ProcessStartInfo { FileName = uri.AbsoluteUri, UseShellExecute = true });
                }
                catch { }
            }
        }

        private void StartBackendProcess()
        {
            string nodeExe = Path.Combine(_appDir, "runtime", "node", "node.exe");
            string serverJs = Path.Combine(_appDir, "application", "server.js");

            if (!File.Exists(nodeExe)) throw new FileNotFoundException("Bundled node.exe not found", nodeExe);
            if (!File.Exists(serverJs)) throw new FileNotFoundException("Production server.js not found", serverJs);

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "\"" + serverJs + "\"",
                WorkingDirectory = Path.Combine(_appDir, "application"),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };

            var runtimePaths = new List<string>
            {
                Path.Combine(_appDir, "runtime", "node"),
                Path.Combine(_appDir, "runtime", "ffmpeg"),
                Path.Combine(_appDir, "runtime", "exiftool"),
                Path.Combine(_appDir, "runtime", "c2patool"),
                Path.Combine(_appDir, "runtime", "yt-dlp"),
                Path.Combine(_appDir, "runtime", "deno")
            };
            string existingPath = Environment.GetEnvironmentVariable("PATH") ?? "";
            psi.EnvironmentVariables["PATH"] = string.Join(";", runtimePaths) + ";" + existingPath;
            psi.EnvironmentVariables["HOSTNAME"] = "127.0.0.1";
            psi.EnvironmentVariables["PORT"] = _port.ToString();
            psi.EnvironmentVariables["NODE_ENV"] = "production";
            psi.EnvironmentVariables["NEXT_TELEMETRY_DISABLED"] = "1";
            psi.EnvironmentVariables["BLANK_CONTROL_TOKEN"] = _controlToken;

            _backendProc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            _backendProc.OutputDataReceived += (s, e) => { if (e.Data != null) _backendLog.WriteLine(e.Data); };
            _backendProc.ErrorDataReceived += (s, e) => { if (e.Data != null) _backendErrLog.WriteLine(e.Data); };
            _backendProc.Start();
            _backendProc.BeginOutputReadLine();
            _backendProc.BeginErrorReadLine();
        }

        private static int FindAvailablePort(int preferred)
        {
            try
            {
                var l = new TcpListener(IPAddress.Loopback, preferred);
                l.Start();
                l.Stop();
                return preferred;
            }
            catch
            {
                var l = new TcpListener(IPAddress.Loopback, 0);
                l.Start();
                int p = ((IPEndPoint)l.LocalEndpoint).Port;
                l.Stop();
                return p;
            }
        }

        private async Task<bool> WaitForHealthAsync(int port, int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            string url = "http://127.0.0.1:" + port + "/healthz";
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (_backendProc != null && _backendProc.HasExited) return false;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(url);
                    req.Timeout = 1000;
                    using (var resp = (HttpWebResponse)await req.GetResponseAsync())
                    {
                        if (resp.StatusCode == HttpStatusCode.OK) return true;
                    }
                }
                catch { }
                await Task.Delay(50);
            }
            return false;
        }

        private async Task CheckBackendHealthAsync()
        {
            if (_isQuitting) return;
            if (_backendProc != null && !_backendProc.HasExited) return;

            _backendReady = false;
            _statusMenuItem.Text = "Backend: Recovering";
            _launcherLog.WriteLine("Backend exited unexpectedly. Attempting bounded recovery.");

            DateTime cutoff = DateTime.UtcNow.AddMinutes(-5);
            while (_crashTimes.Count > 0 && _crashTimes.Peek() < cutoff) _crashTimes.Dequeue();

            if (_crashTimes.Count >= 3)
            {
                _healthTimer.Stop();
                _statusMenuItem.Text = "Backend: Error";
                _launcherLog.WriteLine("Recovery limit reached (3 crashes in 5 min). Stopping recovery.");
                return;
            }

            _crashTimes.Enqueue(DateTime.UtcNow);
            try
            {
                StartBackendProcess();
                bool ok = await WaitForHealthAsync(_port, 15000);
                _backendReady = ok;
                _statusMenuItem.Text = ok ? "Backend: Running" : "Backend: Error";
            }
            catch (Exception ex)
            {
                _launcherLog.WriteLine("Recovery failed: " + ex.Message);
                _statusMenuItem.Text = "Backend: Error";
            }
        }

        private void StartNamedPipeServer()
        {
            string pipeName = "BLANK_FOCUS_" + Environment.UserName;
            Task.Run(async () =>
            {
                while (!_pipeCts.IsCancellationRequested)
                {
                    bool pipeFailed = false;
                    try
                    {
                        using (var server = new NamedPipeServerStream(pipeName, PipeDirection.In, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous))
                        {
                            await server.WaitForConnectionAsync(_pipeCts.Token);
                            using (var reader = new StreamReader(server, Encoding.UTF8))
                            {
                                string cmd = await reader.ReadLineAsync();
                                if (cmd == "FOCUS")
                                {
                                    BeginInvoke(new Action(() => RestoreAndFocus()));
                                }
                            }
                        }
                    }
                    catch (OperationCanceledException) { break; }
                    catch { pipeFailed = true; }
                    if (pipeFailed) await Task.Delay(250);
                }
            });
        }

        public void RestoreAndFocus()
        {
            var warmSw = Stopwatch.StartNew();
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            NativeMethods.SetForegroundWindow(Handle);
            if (_backendReady)
            {
                _launcherLog.WriteLine(string.Format("MILESTONE warm_restore={0}ms", warmSw.ElapsedMilliseconds));
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (!_isQuitting && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
            }
        }

        private void QuitApplication()
        {
            _isQuitting = true;
            _healthTimer.Stop();
            _pipeCts.Cancel();

            try
            {
                var req = (HttpWebRequest)WebRequest.Create(_appOrigin + "/api/shutdown");
                req.Method = "POST";
                req.Timeout = 1500;
                req.Headers["X-Blank-Control-Token"] = _controlToken;
                using (req.GetResponse()) { }
            }
            catch { }

            if (_backendProc != null && !_backendProc.HasExited)
            {
                if (!_backendProc.WaitForExit(2000))
                {
                    try
                    {
                        Process.Start(new ProcessStartInfo("taskkill", string.Format("/PID {0} /T /F", _backendProc.Id))
                        {
                            UseShellExecute = false,
                            CreateNoWindow = true
                        });
                    }
                    catch { }
                }
            }

            _trayIcon.Visible = false;
            _trayIcon.Dispose();
            _webView.Dispose();
            Application.Exit();
        }

        private static void OpenFolder(string folder)
        {
            try
            {
                Directory.CreateDirectory(folder);
                Process.Start(new ProcessStartInfo("explorer.exe", "\"" + folder + "\"") { UseShellExecute = true });
            }
            catch { }
        }

        private static bool IsStartupEnabled()
        {
            using (var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, false))
            {
                return key != null && key.GetValue(RunValueName) != null;
            }
        }

        private void ToggleStartup()
        {
            using (var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true) ?? Registry.CurrentUser.CreateSubKey(RunKeyPath))
            {
                if (IsStartupEnabled())
                {
                    key.DeleteValue(RunValueName, false);
                    _startupMenuItem.Checked = false;
                }
                else
                {
                    key.SetValue(RunValueName, "\"" + Application.ExecutablePath + "\"");
                    _startupMenuItem.Checked = true;
                }
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            var sw = Stopwatch.StartNew();
            try { NativeMethods.SetProcessDpiAwarenessContext(NativeMethods.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); }
            catch { try { NativeMethods.SetProcessDPIAware(); } catch { } }

            NativeMethods.SetCurrentProcessExplicitAppUserModelID("BLANK.Desktop");

            bool createdNew;
            using (var mutex = new Mutex(true, @"Local\BLANK_SingleInstance", out createdNew))
            {
                bool acquired = createdNew;
                if (!createdNew)
                {
                    try { acquired = mutex.WaitOne(0, false); }
                    catch (AbandonedMutexException) { acquired = true; }
                }

                if (!acquired)
                {
                    try
                    {
                        using (var client = new NamedPipeClientStream(".", "BLANK_FOCUS_" + Environment.UserName, PipeDirection.Out))
                        {
                            client.Connect(1500);
                            using (var writer = new StreamWriter(client, Encoding.UTF8) { AutoFlush = true })
                            {
                                writer.WriteLine("FOCUS");
                            }
                        }
                    }
                    catch { }
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new BlankMainForm(sw));
            }
        }
    }
}
