using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

namespace GitGuiPicker
{
    internal static class Native
    {
        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("imm32.dll")]
        public static extern IntPtr ImmAssociateContext(IntPtr hwnd, IntPtr hImc);

        [DllImport("user32.dll")]
        public static extern bool EnableWindow(IntPtr hwnd, bool enable);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hwnd);

        [DllImport("user32.dll")]
        public static extern bool ReleaseCapture();

        [DllImport("gdi32.dll", CharSet = CharSet.Unicode)]
        public static extern int AddFontResourceEx(string file, uint flags, IntPtr reserved);

        [DllImport("user32.dll")]
        public static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam);

        public const int WM_NCLBUTTONDOWN = 0xA1;
        public const int HTCAPTION = 0x2;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left, Top, Right, Bottom; }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            Native.SetProcessDpiAwarenessContext(new IntPtr(-4));
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string startDir = "";
            string outPath = "";
            IntPtr owner = IntPtr.Zero;

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--dir" && i + 1 < args.Length) startDir = args[++i];
                else if (args[i] == "--out" && i + 1 < args.Length) outPath = args[++i];
                else if (args[i] == "--owner" && i + 1 < args.Length)
                {
                    long h;
                    if (long.TryParse(args[++i], out h)) owner = new IntPtr(h);
                }
                else if (args[i] == "--font" && i + 1 < args.Length)
                {
                    string fontFile = args[++i];
                    try
                    {
                        if (File.Exists(fontFile)) Native.AddFontResourceEx(fontFile, 0x10, IntPtr.Zero);
                    }
                    catch { }
                }
            }

            Application.Run(new PickerForm(startDir, outPath, owner));
        }
    }

    internal sealed class FolderItem
    {
        public string Name;
        public string FullPath;
        public override string ToString() { return Name; }
    }

    internal sealed class CrumbHit
    {
        public string Name;
        public string FullPath;
        public Rectangle Rect;
    }

    internal static class LucideIcons
    {
        private static PointF P(float ox, float oy, float u, float vx, float vy)
        {
            return new PointF(ox + vx * u, oy + vy * u);
        }

        private static Pen MakePen(Color color, float size)
        {
            Pen pen = new Pen(color, Math.Max(1f, size / 15f));
            pen.StartCap = LineCap.Round;
            pen.EndCap = LineCap.Round;
            pen.LineJoin = LineJoin.Round;
            return pen;
        }

        public static void Draw(Graphics g, string name, float x, float y, float size, Color color)
        {
            float u = size / 24f;
            using (Pen pen = MakePen(color, size))
            {
                switch (name)
                {
                    case "folder":
                        using (GraphicsPath path = FolderPath(x, y, u))
                            g.DrawPath(pen, path);
                        break;
                    case "drive":
                        using (GraphicsPath body = PickerForm.RoundPath(new RectangleF(x + 2 * u, y + 5 * u, 20 * u, 14 * u), 2.3f * u))
                            g.DrawPath(pen, body);
                        g.DrawLine(pen, P(x, y, u, 2, 11), P(x, y, u, 22, 11));
                        using (SolidBrush dot = new SolidBrush(color))
                        {
                            float r = pen.Width / 2f;
                            g.FillEllipse(dot, x + 6 * u - r, y + 15 * u - r, r * 2, r * 2);
                            g.FillEllipse(dot, x + 10 * u - r, y + 15 * u - r, r * 2, r * 2);
                        }
                        break;
                    case "arrow-up":
                        g.DrawLine(pen, P(x, y, u, 12, 19), P(x, y, u, 12, 5));
                        g.DrawLines(pen, new PointF[] {
                            P(x, y, u, 5, 12), P(x, y, u, 12, 5), P(x, y, u, 19, 12)
                        });
                        break;
                    case "chevron-right":
                        g.DrawLines(pen, new PointF[] {
                            P(x, y, u, 9, 18), P(x, y, u, 15, 12), P(x, y, u, 9, 6)
                        });
                        break;
                    case "x":
                        g.DrawLine(pen, P(x, y, u, 18, 6), P(x, y, u, 6, 18));
                        g.DrawLine(pen, P(x, y, u, 6, 6), P(x, y, u, 18, 18));
                        break;
                }
            }
        }

        private static GraphicsPath FolderPath(float x, float y, float u)
        {
            GraphicsPath path = new GraphicsPath();
            path.StartFigure();
            path.AddLine(P(x, y, u, 4, 20), P(x, y, u, 20, 20));
            path.AddBezier(P(x, y, u, 20, 20), P(x, y, u, 21.1f, 20), P(x, y, u, 22, 19.1f), P(x, y, u, 22, 18));
            path.AddLine(P(x, y, u, 22, 18), P(x, y, u, 22, 8));
            path.AddBezier(P(x, y, u, 22, 8), P(x, y, u, 22, 6.9f), P(x, y, u, 21.1f, 6), P(x, y, u, 20, 6));
            path.AddLine(P(x, y, u, 20, 6), P(x, y, u, 12.1f, 6));
            path.AddBezier(P(x, y, u, 12.1f, 6), P(x, y, u, 11.45f, 6), P(x, y, u, 10.86f, 5.65f), P(x, y, u, 10.41f, 5.1f));
            path.AddLine(P(x, y, u, 10.41f, 5.1f), P(x, y, u, 9.6f, 3.9f));
            path.AddBezier(P(x, y, u, 9.6f, 3.9f), P(x, y, u, 9.13f, 3.33f), P(x, y, u, 8.56f, 3), P(x, y, u, 7.93f, 3));
            path.AddLine(P(x, y, u, 7.93f, 3), P(x, y, u, 4, 3));
            path.AddBezier(P(x, y, u, 4, 3), P(x, y, u, 2.9f, 3), P(x, y, u, 2, 3.9f), P(x, y, u, 2, 5));
            path.AddLine(P(x, y, u, 2, 5), P(x, y, u, 2, 18));
            path.AddBezier(P(x, y, u, 2, 18), P(x, y, u, 2, 19.1f), P(x, y, u, 2.9f, 20), P(x, y, u, 4, 20));
            path.CloseFigure();
            return path;
        }
    }

    internal sealed class FlatButton : Control
    {
        public bool Primary;
        private readonly float scale;
        private bool hover;
        private bool pressed;

        public FlatButton(string text, bool primary, float scale)
        {
            Text = text;
            Primary = primary;
            this.scale = scale;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                     ControlStyles.Selectable, true);
            Cursor = Cursors.Hand;
            TabStop = true;
        }

        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; pressed = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { pressed = true; Focus(); Invalidate(); } base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            bool fire = pressed && e.Button == MouseButtons.Left;
            pressed = false; Invalidate();
            base.OnMouseUp(e);
            if (fire) OnClick(EventArgs.Empty);
        }
        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (e.KeyCode == Keys.Enter || e.KeyCode == Keys.Space) { OnClick(EventArgs.Empty); e.Handled = true; }
        }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float r = 7f * scale;
            RectangleF fillRect = new RectangleF(0, 0, Width, Height);
            if (Primary)
            {
                Color fill = pressed ? Color.FromArgb(0, 98, 204) : (hover ? Color.FromArgb(26, 132, 255) : Color.FromArgb(10, 122, 255));
                using (GraphicsPath path = PickerForm.RoundPath(fillRect, r))
                using (SolidBrush sb = new SolidBrush(fill))
                    g.FillPath(sb, path);
                if (!pressed)
                {
                    using (GraphicsPath sheen = PickerForm.RoundPath(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), r))
                    using (Pen pen = new Pen(Color.FromArgb(42, 0, 50, 120), Math.Max(1f, scale)))
                        g.DrawPath(pen, sheen);
                }
                if (Focused && ShowFocusCues)
                {
                    RectangleF fr = RectangleF.Inflate(fillRect, -2.5f * scale, -2.5f * scale);
                    using (GraphicsPath fp = PickerForm.RoundPath(fr, Math.Max(1f, r - 2f * scale)))
                    using (Pen pen = new Pen(Color.FromArgb(170, 255, 255, 255), Math.Max(1f, scale)))
                        g.DrawPath(pen, fp);
                }
                using (Font font = new Font(PickerForm.SemiboldFamily, 9.5f, FontStyle.Bold, GraphicsUnit.Point))
                    TextRenderer.DrawText(g, Text, font, ClientRectangle, Color.White,
                        TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
            }
            else
            {
                Color fill = pressed ? Color.FromArgb(232, 232, 237) : (hover ? Color.FromArgb(241, 241, 244) : Color.FromArgb(255, 255, 255));
                using (GraphicsPath path = PickerForm.RoundPath(fillRect, r))
                using (SolidBrush sb = new SolidBrush(fill))
                    g.FillPath(sb, path);
                using (GraphicsPath path = PickerForm.RoundPath(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), r))
                using (Pen pen = new Pen(hover ? Color.FromArgb(182, 182, 189) : Color.FromArgb(201, 201, 207), Math.Max(1f, scale)))
                    g.DrawPath(pen, path);
                if (Focused && ShowFocusCues)
                {
                    RectangleF fr = RectangleF.Inflate(fillRect, -2.5f * scale, -2.5f * scale);
                    using (GraphicsPath fp = PickerForm.RoundPath(fr, Math.Max(1f, r - 2f * scale)))
                    using (Pen pen = new Pen(Color.FromArgb(10, 122, 255), Math.Max(1f, scale)))
                        g.DrawPath(pen, fp);
                }
                using (Font font = new Font(PickerForm.MediumFamily, 9.5f, FontStyle.Regular, GraphicsUnit.Point))
                    TextRenderer.DrawText(g, Text, font, ClientRectangle, Color.FromArgb(29, 29, 31),
                        TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
            }
        }
    }

    internal sealed class PickerForm : Form
    {
        public static string RegularFamily = "Microsoft YaHei UI";
        public static string MediumFamily = "Microsoft YaHei UI";
        public static string SemiboldFamily = "Microsoft YaHei UI";
        public static string MonoFamily = "Consolas";

        private float scale = 1f;
        private readonly string startDir;
        private readonly string outPath;
        private readonly IntPtr owner;
        private string currentDir = "";
        private string finalDest = "";
        private string listError = "";
        private string homePath = "";

        private FlatButton chooseButton;
        private FlatButton cancelButton;
        private readonly List<FolderItem> items = new List<FolderItem>();
        private int listTopIndex;
        private int listGeneration;
        private bool listLoading;

        private readonly List<FolderItem> driveItems = new List<FolderItem>();
        private readonly List<CrumbHit> crumbHits = new List<CrumbHit>();
        private int sideScroll;
        private int sideMaxScroll;

        private Font fontTitle, fontSide, fontSideTitle, fontRow, fontCrumb, fontError;
        private int listHover = -1;
        private int sideHover = -1; // 0 主目录, 1+ 磁盘序号
        private bool hoverUp;
        private bool hoverClose;
        private int crumbHover = -1;

        private const int SideViewTop = 118;
        private const int SideViewHeight = 330;
        private const int SideRowStep = 32;
        private const int ListTop = 96;
        private const int ListRowHeight = 32;
        private const int ListVisibleRows = 10;

        public PickerForm(string startDir, string outPath, IntPtr owner)
        {
            this.startDir = startDir ?? "";
            this.outPath = outPath ?? "";
            this.owner = owner;

            Text = "选择安装位置";
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.White;
            AutoScaleMode = AutoScaleMode.None;
            KeyPreview = true;
            DoubleBuffered = true;
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);

            string fallback = ProbeFamily("Microsoft YaHei UI", "Segoe UI");
            RegularFamily = ProbeFamily("HarmonyOS Sans SC", fallback);
            SemiboldFamily = RegularFamily;
            MediumFamily = ProbeFamily("HarmonyOS Sans SC Medium", RegularFamily);
            MonoFamily = ProbeFamily("Consolas", "Courier New");

            fontTitle = new Font(SemiboldFamily, 10.5f, FontStyle.Bold, GraphicsUnit.Point);
            fontSide = new Font(RegularFamily, 9.5f, FontStyle.Regular, GraphicsUnit.Point);
            fontSideTitle = new Font(RegularFamily, 8.25f, FontStyle.Regular, GraphicsUnit.Point);
            fontRow = new Font(RegularFamily, 9.5f, FontStyle.Regular, GraphicsUnit.Point);
            fontCrumb = new Font(RegularFamily, 9f, FontStyle.Regular, GraphicsUnit.Point);
            fontError = new Font(RegularFamily, 9.5f, FontStyle.Regular, GraphicsUnit.Point);
            Font = fontRow;

            homePath = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            LoadDrives();
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ClassStyle |= 0x20000; // CS_DROPSHADOW
                return cp;
            }
        }

        private static string ProbeFamily(string name, string fallback)
        {
            try
            {
                using (FontFamily probe = new FontFamily(name)) { }
                return name;
            }
            catch { return fallback; }
        }

        private void LoadDrives()
        {
            driveItems.Clear();
            try
            {
                foreach (DriveInfo drive in DriveInfo.GetDrives())
                {
                    try
                    {
                        DriveType type = drive.DriveType;
                        if (type == DriveType.Network || type == DriveType.CDRom || type == DriveType.NoRootDirectory) continue;
                        if (!drive.IsReady) continue;
                        string root = drive.RootDirectory.FullName;
                        string name = drive.Name.TrimEnd('\\');
                        if (name.Length != 2 || name[1] != ':') continue;
                        driveItems.Add(new FolderItem { Name = name, FullPath = root });
                    }
                    catch { }
                }
            }
            catch { }
            driveItems.Sort(delegate(FolderItem a, FolderItem b)
            {
                return StringComparer.OrdinalIgnoreCase.Compare(a.Name, b.Name);
            });
            sideScroll = 0;
            sideMaxScroll = Math.Max(0, driveItems.Count * SideRowStep - SideViewHeight);
        }

        private int S(float logical) { return (int)Math.Round(logical * scale); }
        private Rectangle R(float x, float y, float w, float h) { return new Rectangle(S(x), S(y), S(w), S(h)); }

        protected override void OnLoad(EventArgs args)
        {
            base.OnLoad(args);
            scale = DeviceDpi / 96f;
            try
            {
                using (Graphics screen = Graphics.FromHwnd(IntPtr.Zero))
                    scale = screen.DpiX / 96f;
            }
            catch { }
            if (scale <= 0f) scale = 1f;

            ClientSize = new Size(S(640), S(500));
            using (GraphicsPath region = RoundPath(new RectangleF(0, 0, S(640), S(500)), S(12)))
                Region = new Region(region);

            int cancelW = MeasureButtonWidth("取消", false);
            int chooseW = MeasureButtonWidth("选择此文件夹", true);
            int btnY = S(458);
            int chooseX = S(628) - chooseW;
            int cancelX = chooseX - S(8) - cancelW;

            chooseButton = new FlatButton("选择此文件夹", true, scale);
            chooseButton.Bounds = new Rectangle(chooseX, btnY, chooseW, S(32));
            chooseButton.Click += delegate { Choose(); };
            Controls.Add(chooseButton);

            cancelButton = new FlatButton("取消", false, scale);
            cancelButton.Bounds = new Rectangle(cancelX, btnY, cancelW, S(32));
            cancelButton.Click += delegate { CancelDialog(); };
            Controls.Add(cancelButton);

            MouseWheel += delegate(object s, MouseEventArgs we) { HandleSideWheel(we.Delta); };

            InitializeDirectory();
            PositionWindow();
            if (owner != IntPtr.Zero) Native.EnableWindow(owner, false);
        }

        private int MeasureButtonWidth(string text, bool primary)
        {
            using (Font f = new Font(primary ? SemiboldFamily : MediumFamily, 9.5f, primary ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Point))
            {
                Size sz = TextRenderer.MeasureText(text, f, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding | TextFormatFlags.SingleLine);
                return S((primary ? 32 : 26)) + sz.Width;
            }
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Activate();
            Focus();
        }

        private void PositionWindow()
        {
            Native.RECT r;
            if (owner != IntPtr.Zero && Native.GetWindowRect(owner, out r))
            {
                int w = r.Right - r.Left;
                int h = r.Bottom - r.Top;
                int ow = Width;
                int oh = Height;
                int x = r.Left + (w - ow) / 2;
                int y = r.Top + (h - oh) / 2;
                Rectangle area = Screen.FromHandle(owner).WorkingArea;
                x = Math.Max(area.Left, Math.Min(x, area.Right - ow));
                y = Math.Max(area.Top, Math.Min(y, area.Bottom - oh));
                Location = new Point(x, y);
            }
            else
            {
                Rectangle area = Screen.PrimaryScreen.WorkingArea;
                Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
            }
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            if (owner != IntPtr.Zero)
            {
                Native.EnableWindow(owner, true);
                Native.SetForegroundWindow(owner);
            }
            base.OnFormClosed(e);
        }

        private void InitializeDirectory()
        {
            string dir = startDir.Trim().Trim('"');
            if (dir.Length > 0 && dir.EndsWith("\\gitGUI", StringComparison.OrdinalIgnoreCase))
            {
                string parent = Path.GetDirectoryName(dir);
                if (!string.IsNullOrEmpty(parent) && Directory.Exists(parent)) dir = parent;
            }
            string resolved = FindExistingDirectory(dir);
            if (resolved == null)
            {
                string programs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs");
                resolved = FindExistingDirectory(programs);
            }
            if (resolved == null) resolved = homePath;
            currentDir = NormalizeDir(resolved);
            PopulateList();
        }

        private static string NormalizeDir(string dir)
        {
            try
            {
                string full = Path.GetFullPath(dir);
                string trimmed = full.TrimEnd('\\');
                if (trimmed.Length == 2 && trimmed[1] == ':') return trimmed + "\\";
                if (trimmed.Length == 0) return full;
                return trimmed;
            }
            catch { return dir; }
        }

        private string FindExistingDirectory(string path)
        {
            if (string.IsNullOrEmpty(path)) return null;
            try
            {
                string p = Path.GetFullPath(path);
                while (!string.IsNullOrEmpty(p))
                {
                    if (Directory.Exists(p))
                    {
                        string trimmed = p.TrimEnd('\\');
                        if (trimmed.Length == 2 && trimmed[1] == ':') return trimmed + "\\";
                        return trimmed.Length == 0 ? p : trimmed;
                    }
                    string parent = Path.GetDirectoryName(p);
                    if (string.IsNullOrEmpty(parent)) break;
                    if (parent == p) { p = parent; break; }
                    p = parent;
                }
                string root = Path.GetPathRoot(path);
                if (!string.IsNullOrEmpty(root) && Directory.Exists(root)) return root;
            }
            catch { }
            return null;
        }

        private string ComputeFinalDest(string dir)
        {
            string trimmed = dir.TrimEnd('\\');
            if (trimmed.Length == 2 && trimmed[1] == ':') return dir.TrimEnd('\\') + "\\gitGUI";
            if (dir.EndsWith("\\gitGUI", StringComparison.OrdinalIgnoreCase)) return dir.TrimEnd('\\');
            return Path.Combine(dir, "gitGUI");
        }

        private void PopulateList()
        {
            finalDest = ComputeFinalDest(currentDir);
            listError = "";
            items.Clear();
            listTopIndex = 0;
            listHover = -1;
            listLoading = true;
            sideHover = -1;
            crumbHover = -1;
            Invalidate();
            int gen = ++listGeneration;
            string dir = currentDir;
            System.Threading.ThreadPool.QueueUserWorkItem(delegate
            {
                List<FolderItem> loaded = new List<FolderItem>();
                string error = "";
                try
                {
                    List<string> names = new List<string>();
                    string[] dirs = Directory.GetDirectories(dir);
                    foreach (string d in dirs)
                    {
                        try
                        {
                            FileAttributes attr = File.GetAttributes(d);
                            if ((attr & (FileAttributes.Hidden | FileAttributes.System)) != 0) continue;
                            string name = Path.GetFileName(d);
                            if (string.IsNullOrEmpty(name)) continue;
                            if (name[0] == '.' || name[0] == '@') continue;
                            names.Add(name);
                        }
                        catch { }
                    }
                    names.Sort(StringComparer.OrdinalIgnoreCase);
                    foreach (string name in names)
                        loaded.Add(new FolderItem { Name = name, FullPath = Path.Combine(dir, name) });
                }
                catch (Exception ex)
                {
                    error = ex.Message;
                }
                try
                {
                    if (!IsDisposed && IsHandleCreated)
                    {
                        BeginInvoke((MethodInvoker)delegate
                        {
                            if (gen != listGeneration || IsDisposed) return;
                            items.Clear();
                            items.AddRange(loaded);
                            listError = error;
                            listLoading = false;
                            listHover = -1;
                            listTopIndex = 0;
                            Invalidate();
                        });
                    }
                }
                catch { }
            });
        }

        private bool NavigateTo(string dir)
        {
            try
            {
                if (string.IsNullOrEmpty(dir)) return false;
                string full = NormalizeDir(dir);
                if (!Directory.Exists(full)) return false;
                currentDir = full;
                PopulateList();
                return true;
            }
            catch { return false; }
        }

        private bool CanGoUp()
        {
            try
            {
                string trimmed = currentDir.TrimEnd('\\');
                if (trimmed.Length <= 2 && trimmed.Length > 0 && trimmed[1] == ':') return false;
                return !string.IsNullOrEmpty(Path.GetDirectoryName(trimmed));
            }
            catch { return false; }
        }

        private void GoUp()
        {
            try
            {
                string trimmed = currentDir.TrimEnd('\\');
                string parent = Path.GetDirectoryName(trimmed);
                if (string.IsNullOrEmpty(parent)) return;
                if (parent.Length == 2 && parent[1] == ':') parent += "\\";
                if (!string.Equals(NormalizeDir(parent), currentDir, StringComparison.OrdinalIgnoreCase)) NavigateTo(parent);
            }
            catch { }
        }

        private void EnterSelected(int index)
        {
            if (index < 0 || index >= items.Count) return;
            NavigateTo(items[index].FullPath);
        }

        private void Choose()
        {
            finalDest = ComputeFinalDest(currentDir);
            if (outPath.Length > 0)
            {
                try
                {
                    File.WriteAllText(outPath, finalDest, new UnicodeEncoding(false, true));
                }
                catch { }
            }
            Close();
        }

        private void CancelDialog()
        {
            Close();
        }

        private bool HandleSideWheel(int delta)
        {
            if (sideMaxScroll <= 0) return false;
            Point cursor = PointToClient(Cursor.Position);
            if (!SidebarRect().Contains(cursor)) return false;
            int step = delta > 0 ? -SideRowStep : SideRowStep;
            sideScroll = Math.Max(0, Math.Min(sideMaxScroll, (int)Math.Round(sideScroll + step * scale)));
            invalidateSide();
            return true;
        }

        private void invalidateSide()
        {
            Rectangle r = SidebarRect();
            Invalidate(Rectangle.Inflate(r, S(2), S(2)));
        }

        private Rectangle SidebarRect() { return R(0, 48, 148, 400); }
        private Rectangle HomeRect() { return R(8, 56, 132, 30); }
        private Rectangle FooterRect() { return R(148, 448, 492, 52); }
        private Rectangle TopBarRect() { return R(148, 48, 492, 40); }
        private Rectangle ListAreaRect() { return R(148, 88, 492, 360); }
        private Rectangle UpRect() { return R(156, 56, 24, 24); }
        private Rectangle CloseRect() { return R(600, 9, 30, 30); }
        private Rectangle SideViewRect() { return R(8, SideViewTop, 132, SideViewHeight); }

        private Rectangle DriveRect(int i)
        {
            return new Rectangle(S(8), S(SideViewTop) + S(i * SideRowStep) - sideScroll, S(132), S(30));
        }

        private bool IsPathActive(string path)
        {
            try
            {
                if (string.IsNullOrEmpty(path)) return false;
                return string.Equals(NormalizeDir(currentDir), NormalizeDir(path), StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
        }

        private int SideIndexAt(Point p)
        {
            if (HomeRect().Contains(p)) return 0;
            Rectangle view = SideViewRect();
            if (!view.Contains(p)) return -1;
            for (int i = 0; i < driveItems.Count; i++)
            {
                if (DriveRect(i).Contains(p)) return 1 + i;
            }
            return -1;
        }

        private void ActivateSide(int index)
        {
            if (index == 0)
            {
                if (Directory.Exists(homePath)) NavigateTo(homePath);
            }
            else if (index > 0)
            {
                int di = index - 1;
                if (di >= 0 && di < driveItems.Count) NavigateTo(driveItems[di].FullPath);
            }
        }

        private int MaxListTop()
        {
            return Math.Max(0, items.Count - ListVisibleRows);
        }

        private void ScrollList(int deltaRows)
        {
            int max = MaxListTop();
            int next = Math.Max(0, Math.Min(max, listTopIndex + deltaRows));
            if (next != listTopIndex)
            {
                listTopIndex = next;
                UpdateListHover();
                Invalidate(ListAreaRect());
            }
        }

        private bool IsOverListArea(Point p)
        {
            return ListAreaRect().Contains(p);
        }

        private int ListIndexAt(Point p)
        {
            if (listError.Length > 0 || !IsOverListArea(p)) return -1;
            int relY = p.Y - S(ListTop);
            if (relY < 0) return -1;
            int row = relY / S(ListRowHeight);
            if (row < 0 || row >= ListVisibleRows) return -1;
            int idx = listTopIndex + row;
            return idx >= 0 && idx < items.Count ? idx : -1;
        }

        private void UpdateListHover()
        {
            Point p = PointToClient(Cursor.Position);
            int idx = ListIndexAt(p);
            if (idx != listHover) { listHover = idx; Invalidate(ListAreaRect()); }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            int hs = SideIndexAt(e.Location);
            bool hu = UpRect().Contains(e.Location) && CanGoUp();
            bool hc = CloseRect().Contains(e.Location);
            int ch = -1;
            for (int i = 0; i < crumbHits.Count; i++)
                if (crumbHits[i].Rect.Contains(e.Location)) { ch = i; break; }
            int lh = ListIndexAt(e.Location);
            bool listChanged = lh != listHover;
            if (hs != sideHover || hu != hoverUp || hc != hoverClose || ch != crumbHover || listChanged)
            {
                sideHover = hs; hoverUp = hu; hoverClose = hc; crumbHover = ch; listHover = lh;
                Cursor = (hs >= 0 || hu || hc || ch >= 0 || lh >= 0) ? Cursors.Hand : Cursors.Default;
                if (listChanged) Invalidate(ListAreaRect()); else Invalidate();
            }
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            if (sideHover != -1 || hoverUp || hoverClose || crumbHover != -1 || listHover != -1)
            {
                sideHover = -1; hoverUp = false; hoverClose = false; crumbHover = -1; listHover = -1;
                Cursor = Cursors.Default; Invalidate();
            }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left) return;
            if (CloseRect().Contains(e.Location)) { CancelDialog(); return; }
            if (e.Y < S(48) && !CloseRect().Contains(e.Location))
            {
                Native.ReleaseCapture();
                Native.SendMessage(Handle, Native.WM_NCLBUTTONDOWN, new IntPtr(Native.HTCAPTION), IntPtr.Zero);
                return;
            }
            int hs = SideIndexAt(e.Location);
            if (hs >= 0) { ActivateSide(hs); return; }
            if (UpRect().Contains(e.Location)) { if (CanGoUp()) GoUp(); return; }
            for (int i = 0; i < crumbHits.Count; i++)
            {
                if (crumbHits[i].Rect.Contains(e.Location))
                {
                    NavigateTo(crumbHits[i].FullPath);
                    return;
                }
            }
            int li = ListIndexAt(e.Location);
            if (li >= 0) EnterSelected(li);
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            if (HandleSideWheel(e.Delta)) return;
            Point cursor = PointToClient(Cursor.Position);
            if (IsOverListArea(cursor))
            {
                ScrollList(e.Delta > 0 ? -2 : 2);
                return;
            }
            base.OnMouseWheel(e);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (e.KeyCode == Keys.Escape)
            {
                e.SuppressKeyPress = true; e.Handled = true;
                CancelDialog();
            }
            else if (e.KeyCode == Keys.Enter)
            {
                if (ActiveControl == cancelButton) return;
                e.SuppressKeyPress = true; e.Handled = true;
                Choose();
            }
            else if (e.KeyCode == Keys.Back || (e.Alt && e.KeyCode == Keys.Up))
            {
                e.SuppressKeyPress = true; e.Handled = true;
                GoUp();
            }
            else if (e.KeyCode == Keys.Down)
            {
                e.SuppressKeyPress = true; e.Handled = true;
                ScrollList(1);
            }
            else if (e.KeyCode == Keys.Up)
            {
                e.SuppressKeyPress = true; e.Handled = true;
                ScrollList(-1);
            }
            else if (e.KeyCode == Keys.PageDown)
            {
                e.SuppressKeyPress = true; e.Handled = true;
                ScrollList(ListVisibleRows);
            }
            else if (e.KeyCode == Keys.PageUp)
            {
                e.SuppressKeyPress = true; e.Handled = true;
                ScrollList(-ListVisibleRows);
            }
        }

        private List<string[]> BuildCrumbParts()
        {
            List<string[]> parts = new List<string[]>();
            string p = currentDir;
            if (string.IsNullOrEmpty(p)) return parts;
            if (p.StartsWith("\\\\"))
            {
                parts.Add(new string[] { p, p });
                return parts;
            }
            if (p.Length >= 2 && char.IsLetter(p[0]) && p[1] == ':')
            {
                string driveRoot = p.Substring(0, 2) + "\\";
                parts.Add(new string[] { p.Substring(0, 2), driveRoot });
                string rest = p.Length > 2 ? p.Substring(2).TrimStart('\\', '/') : "";
                string acc = driveRoot;
                foreach (string seg in rest.Split(new char[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    acc = Path.Combine(acc, seg);
                    parts.Add(new string[] { seg, acc });
                }
            }
            else
            {
                string acc = "";
                foreach (string seg in p.Split(new char[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    acc = acc.Length == 0 ? seg : Path.Combine(acc, seg);
                    parts.Add(new string[] { seg, acc });
                }
            }
            return parts;
        }

        private void LayoutCrumbs(Graphics g, List<string[]> parts)
        {
            crumbHits.Clear();
            if (parts.Count == 0) return;
            int startX = S(184);
            int endX = S(630);
            int y = S(56);
            int h = S(24);
            int[] widths = new int[parts.Count];
            for (int i = 0; i < parts.Count; i++)
            {
                using (Font f = i == parts.Count - 1 ? new Font(SemiboldFamily, 9f, FontStyle.Bold, GraphicsUnit.Point) : fontCrumb)
                {
                    Size sz = TextRenderer.MeasureText(g, parts[i][0], f, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding | TextFormatFlags.SingleLine);
                    widths[i] = sz.Width + S(12);
                }
            }
            int start = 0;
            while (start < parts.Count - 1)
            {
                int total = 0;
                for (int i = start; i < parts.Count; i++)
                {
                    total += widths[i];
                    if (i < parts.Count - 1) total += S(13);
                }
                if (total <= endX - startX) break;
                start++;
            }
            int x = startX;
            for (int i = start; i < parts.Count; i++)
            {
                Rectangle r = new Rectangle(x, y, widths[i], h);
                crumbHits.Add(new CrumbHit { Name = parts[i][0], FullPath = parts[i][1], Rect = r });
                x += widths[i];
                if (i < parts.Count - 1)
                {
                    LucideIcons.Draw(g, "chevron-right", x + S(1), y + S(6), S(11), Color.FromArgb(140, 148, 160));
                    x += S(13);
                }
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            // 整体白底
            g.FillRectangle(Brushes.White, ClientRectangle);

            // 顶部标题栏渐变与分隔线
            Rectangle header = new Rectangle(0, 0, S(640), S(48));
            using (LinearGradientBrush hb = new LinearGradientBrush(new RectangleF(0, 0, S(640), S(48)),
                Color.FromArgb(252, 252, 254), Color.FromArgb(245, 245, 247), LinearGradientMode.Vertical))
                g.FillRectangle(hb, header);
            using (SolidBrush hl = new SolidBrush(Color.FromArgb(28, 0, 0, 0))) g.FillRectangle(hl, 0, S(47), S(640), Math.Max(1, S(1)));

            // 侧栏背景与分隔线
            Rectangle side = SidebarRect();
            using (SolidBrush sb = new SolidBrush(Color.FromArgb(245, 245, 247))) g.FillRectangle(sb, S(0), S(48), S(148), S(400));
            using (SolidBrush lb = new SolidBrush(Color.FromArgb(28, 0, 0, 0))) g.FillRectangle(lb, S(147), side.Top, Math.Max(1, S(1)), side.Height);

            // 标题与关闭按钮
            TextRenderer.DrawText(g, "选择安装位置", fontTitle, new Rectangle(S(18), 0, S(540), S(48)), Color.FromArgb(29, 29, 31),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Rectangle close = CloseRect();
            if (hoverClose)
            {
                using (GraphicsPath cp = RoundPath(new RectangleF(close.X, close.Y, close.Width, close.Height), 6f * scale))
                using (SolidBrush cb = new SolidBrush(Color.FromArgb(20, 0, 0, 0))) g.FillPath(cb, cp);
            }
            LucideIcons.Draw(g, "x", close.X + (close.Width - S(15)) / 2f, close.Y + (close.Height - S(15)) / 2f, S(15),
                hoverClose ? Color.FromArgb(29, 29, 31) : Color.FromArgb(110, 110, 115));

            // 侧栏：主目录
            Rectangle home = HomeRect();
            DrawSideRow(g, home, "folder", "主目录", IsPathActive(homePath), sideHover == 0);

            // 侧栏：磁盘标题
            TextRenderer.DrawText(g, "磁盘", fontSideTitle, new Rectangle(S(16), S(96), S(120), S(18)), Color.FromArgb(104, 112, 123),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            // 侧栏：磁盘列表
            GraphicsState saved = g.Save();
            Rectangle view = SideViewRect();
            g.SetClip(view);
            for (int i = 0; i < driveItems.Count; i++)
            {
                Rectangle dr = DriveRect(i);
                if (dr.Bottom < view.Top || dr.Top > view.Bottom) continue;
                DrawSideRow(g, dr, "drive", driveItems[i].Name, IsPathActive(driveItems[i].FullPath), sideHover == 1 + i);
            }
            g.Restore(saved);
            if (sideMaxScroll > 0)
            {
                int trackH = view.Height;
                int contentH = driveItems.Count * S(SideRowStep);
                int thumbH = Math.Max(S(22), (int)Math.Round((double)trackH * view.Height / contentH));
                int thumbY = view.Top + (int)Math.Round((double)(trackH - thumbH) * sideScroll / sideMaxScroll);
                using (GraphicsPath sp = RoundPath(new RectangleF(S(141), thumbY, S(3), thumbH), 1.5f * scale))
                using (SolidBrush sb = new SolidBrush(Color.FromArgb(198, 198, 204))) g.FillPath(sb, sp);
            }

            // 顶部导航条分隔线
            using (SolidBrush bb = new SolidBrush(Color.FromArgb(18, 0, 0, 0))) g.FillRectangle(bb, S(148), S(87), S(492), Math.Max(1, S(1)));

            // 上一级按钮
            Rectangle up = UpRect();
            bool canUp = CanGoUp();
            if (hoverUp && canUp)
            {
                using (GraphicsPath upr = RoundPath(new RectangleF(up.X, up.Y, up.Width, up.Height), 6f * scale))
                using (SolidBrush ub = new SolidBrush(Color.FromArgb(20, 0, 0, 0))) g.FillPath(ub, upr);
            }
            Color upColor = canUp ? (hoverUp ? Color.FromArgb(29, 29, 31) : Color.FromArgb(72, 72, 77)) : Color.FromArgb(120, 120, 125);
            LucideIcons.Draw(g, "arrow-up", up.X + (up.Width - S(15)) / 2f, up.Y + (up.Height - S(15)) / 2f, S(15), upColor);

            // 面包屑
            List<string[]> parts = BuildCrumbParts();
            LayoutCrumbs(g, parts);
            for (int i = 0; i < crumbHits.Count; i++)
            {
                CrumbHit hit = crumbHits[i];
                bool isLast = i == crumbHits.Count - 1;
                bool isHover = i == crumbHover;
                if (isHover)
                {
                    using (GraphicsPath cr = RoundPath(new RectangleF(hit.Rect.X, hit.Rect.Y, hit.Rect.Width, hit.Rect.Height), 5f * scale))
                    using (SolidBrush cb = new SolidBrush(Color.FromArgb(18, 0, 0, 0))) g.FillPath(cb, cr);
                }
                using (Font f = isLast ? new Font(SemiboldFamily, 9f, FontStyle.Bold, GraphicsUnit.Point) : fontCrumb)
                {
                    TextRenderer.DrawText(g, hit.Name, f, hit.Rect, isLast ? Color.FromArgb(29, 29, 31) : Color.FromArgb(110, 110, 115),
                        TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
                }
            }

            // 列表 / 错误 / 空状态
            DrawListArea(g);

            // 底栏背景与分隔线
            Rectangle footer = FooterRect();
            using (SolidBrush fb = new SolidBrush(Color.FromArgb(247, 247, 249))) g.FillRectangle(fb, S(148), footer.Top, S(492), footer.Height);
            using (SolidBrush ft = new SolidBrush(Color.FromArgb(22, 0, 0, 0))) g.FillRectangle(ft, footer.Left, footer.Top, footer.Width, Math.Max(1, S(1)));

            // 底栏当前安装路径（自动缩小字号完整显示，不省略）
            int pathRight = cancelButton.Left - S(8);
            int pathLeft = S(164);
            int pathWidth = Math.Max(S(40), pathRight - pathLeft);
            DrawFooterPath(g, new Rectangle(pathLeft, footer.Top, pathWidth, footer.Height));

            // 外边框
            using (GraphicsPath border = RoundPath(new RectangleF(0.5f, 0.5f, ClientSize.Width - 1f, ClientSize.Height - 1f), 12f * scale))
            using (Pen pen = new Pen(Color.FromArgb(32, 0, 0, 0), Math.Max(1f, scale)))
                g.DrawPath(pen, border);
        }

        private void DrawListArea(Graphics g)
        {
            Rectangle listArea = ListAreaRect();
            if (listLoading)
            {
                TextRenderer.DrawText(g, "正在读取...", fontError, listArea, Color.FromArgb(110, 110, 115),
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                return;
            }
            if (listError.Length > 0)
            {
                Rectangle er = new Rectangle(S(172), S(108), S(444), S(320));
                TextRenderer.DrawText(g, "无法读取此文件夹", fontError, er, Color.FromArgb(178, 85, 77),
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);
                return;
            }
            if (items.Count == 0)
            {
                TextRenderer.DrawText(g, "没有子文件夹", fontError, listArea, Color.FromArgb(110, 110, 115),
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                return;
            }

            bool hasScroll = items.Count > ListVisibleRows;
            int contentW = hasScroll ? 472 : 480;
            Rectangle clip = R(154, ListTop, 480, ListRowHeight * ListVisibleRows);
            GraphicsState saved = g.Save();
            g.SetClip(clip);
            for (int row = 0; row < ListVisibleRows; row++)
            {
                int idx = listTopIndex + row;
                if (idx >= items.Count) break;
                Rectangle b = new Rectangle(S(154), S(ListTop + row * ListRowHeight), S(contentW), S(ListRowHeight - 2));
                if (idx == listHover)
                {
                    using (GraphicsPath hr = RoundPath(new RectangleF(b.X, b.Y, b.Width, b.Height), 6f * scale))
                    using (SolidBrush br = new SolidBrush(Color.FromArgb(18, 0, 0, 0))) g.FillPath(br, hr);
                }
                int iconSize = S(16);
                int iconX = b.X + S(8);
                int iconY = b.Y + (b.Height - iconSize) / 2;
                LucideIcons.Draw(g, "folder", iconX, iconY, iconSize, Color.FromArgb(10, 122, 255));
                int tx = iconX + iconSize + S(8);
                Rectangle tr = new Rectangle(tx, b.Y, b.Right - tx - S(8), b.Height);
                TextRenderer.DrawText(g, items[idx].Name, fontRow, tr, Color.FromArgb(29, 29, 31),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis |
                    TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding);
            }
            g.Restore(saved);

            if (hasScroll)
            {
                int trackTop = S(ListTop);
                int trackH = S(ListRowHeight * ListVisibleRows);
                int maxTop = MaxListTop();
                int thumbH = Math.Max(S(32), (int)Math.Round((double)trackH * ListVisibleRows / items.Count));
                int thumbY = trackTop + (maxTop > 0 ? (int)Math.Round((double)(trackH - thumbH) * listTopIndex / maxTop) : 0);
                using (GraphicsPath sp = RoundPath(new RectangleF(S(630), thumbY, S(4), thumbH), 2f * scale))
                using (SolidBrush sb = new SolidBrush(Color.FromArgb(41, 0, 0, 0))) g.FillPath(sb, sp);
            }
        }

        private void DrawSideRow(Graphics g, Rectangle row, string icon, string label, bool active, bool hovered)
        {
            Rectangle r = new Rectangle(row.X, row.Y, row.Width, row.Height - S(2));
            if (active)
            {
                using (GraphicsPath bp = RoundPath(new RectangleF(r.X, r.Y, r.Width, r.Height), 6f * scale))
                using (SolidBrush br = new SolidBrush(Color.FromArgb(31, 10, 122, 255))) g.FillPath(br, bp);
            }
            else if (hovered)
            {
                using (GraphicsPath hp = RoundPath(new RectangleF(r.X, r.Y, r.Width, r.Height), 6f * scale))
                using (SolidBrush br = new SolidBrush(Color.FromArgb(15, 0, 0, 0))) g.FillPath(br, hp);
            }
            Color fg = active ? Color.FromArgb(10, 122, 255) : Color.FromArgb(29, 29, 31);
            Color iconColor = active ? Color.FromArgb(10, 122, 255) : Color.FromArgb(110, 110, 115);
            LucideIcons.Draw(g, icon, row.X + S(8), row.Y + (row.Height - S(15)) / 2f, S(15), iconColor);
            Rectangle lr = new Rectangle(row.X + S(30), row.Y, row.Width - S(30), row.Height);
            TextRenderer.DrawText(g, label, fontSide, lr, fg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
        }

        private void DrawFooterPath(Graphics g, Rectangle rect)
        {
            float[] sizes = { 8.25f, 8f, 7.5f, 7f, 6.5f, 6f, 5.5f, 5f, 4.5f, 4f };
            float chosen = sizes[sizes.Length - 1];
            int avail = rect.Width;
            bool fits = false;
            foreach (float size in sizes)
            {
                using (Font probe = new Font(MonoFamily, size, FontStyle.Regular, GraphicsUnit.Point))
                {
                    Size sz = TextRenderer.MeasureText(g, finalDest, probe, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding | TextFormatFlags.SingleLine);
                    if (sz.Width <= avail) { chosen = size; fits = true; break; }
                }
            }
            using (Font f = new Font(MonoFamily, chosen, FontStyle.Regular, GraphicsUnit.Point))
            {
                if (fits)
                {
                    TextRenderer.DrawText(g, finalDest, f, rect, Color.FromArgb(110, 110, 115),
                        TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
                    return;
                }
                Size full = TextRenderer.MeasureText(g, finalDest, f, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding | TextFormatFlags.SingleLine);
                float fitScale = full.Width > 0 ? (float)avail / full.Width : 1f;
                float y = (rect.Height - full.Height) / 2f;
                GraphicsState pathState = g.Save();
                g.TranslateTransform(rect.X, rect.Y);
                g.ScaleTransform(fitScale, 1f);
                using (SolidBrush tb = new SolidBrush(Color.FromArgb(110, 110, 115)))
                    g.DrawString(finalDest, f, tb, 0f, y, StringFormat.GenericTypographic);
                g.Restore(pathState);
            }
        }

        public static GraphicsPath RoundPath(RectangleF r, float radius)
        {
            GraphicsPath p = new GraphicsPath();
            float d = Math.Min(radius * 2f, Math.Min(r.Width, r.Height));
            if (d <= 0.5f) { p.AddRectangle(r); return p; }
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }
    }
}