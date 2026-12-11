using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace BLANK.Setup
{
    internal sealed class SetupForm : Form
    {
        private readonly Label _status;
        private readonly Button _actionBtn;
        private readonly Button _launchBtn;
        private readonly string _sourceDir;
        private readonly string _installDir;

        public SetupForm()
        {
            _sourceDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            _installDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                "BLANK"
            );

            Text = "BLANK Setup";
            Width = 460;
            Height = 250;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(8, 8, 10);
            ForeColor = Color.FromArgb(244, 243, 239);

            string ico = Path.Combine(_sourceDir, "assets", "blank.ico");
            if (File.Exists(ico)) Icon = new Icon(ico);

            var title = new Label
            {
                Text = "BLANK",
                Font = new Font("Segoe UI", 18f, FontStyle.Bold),
                ForeColor = Color.FromArgb(244, 243, 239),
                Location = new Point(28, 24),
                AutoSize = true
            };

            var sub = new Label
            {
                Text = "Install or repair BLANK in " + _installDir,
                Font = new Font("Segoe UI", 9.5f),
                ForeColor = Color.FromArgb(166, 163, 156),
                Location = new Point(28, 64),
                Size = new Size(400, 36)
            };

            _status = new Label
            {
                Text = "Ready to install.",
                Font = new Font("Segoe UI", 9.5f),
                ForeColor = Color.FromArgb(224, 145, 50),
                Location = new Point(28, 108),
                Size = new Size(400, 24)
            };

            _actionBtn = new Button
            {
                Text = "Install BLANK",
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(224, 145, 50),
                ForeColor = Color.FromArgb(13, 11, 8),
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                Location = new Point(28, 154),
                Size = new Size(132, 36)
            };
            _actionBtn.FlatAppearance.BorderSize = 0;
            _actionBtn.Click += async (s, e) => await RunInstallAsync();

            _launchBtn = new Button
            {
                Text = "Open BLANK",
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(32, 32, 36),
                ForeColor = Color.FromArgb(244, 243, 239),
                Font = new Font("Segoe UI", 9.5f),
                Location = new Point(172, 154),
                Size = new Size(124, 36),
                Visible = false
            };
            _launchBtn.Click += (s, e) =>
            {
                string exe = Path.Combine(_installDir, "BLANK.exe");
                if (File.Exists(exe)) Process.Start(exe);
                Close();
            };

            Controls.Add(title);
            Controls.Add(sub);
            Controls.Add(_status);
            Controls.Add(_actionBtn);
            Controls.Add(_launchBtn);
        }

        private async Task RunInstallAsync()
        {
            _actionBtn.Enabled = false;
            _status.Text = "Installing BLANK and verifying WebView2 Runtime...";
            string script = Path.Combine(_sourceDir, "Install-BLANK.ps1");

            int code = await Task.Run(() =>
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments = string.Format("-NoProfile -ExecutionPolicy Bypass -File \"{0}\"", script),
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (var p = Process.Start(psi))
                {
                    p.WaitForExit();
                    return p.ExitCode;
                }
            });

            if (code == 0)
            {
                _status.Text = "Installation complete. Shortcuts created on Desktop & Start Menu.";
                _launchBtn.Visible = true;
                _actionBtn.Text = "Done";
                _actionBtn.Enabled = true;
                _actionBtn.Click -= null;
                _actionBtn.Click += (s, e) => Close();
            }
            else
            {
                _status.Text = "Installation failed (exit code " + code + ").";
                _actionBtn.Enabled = true;
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }
    }
}
