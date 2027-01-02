// The Windows entry point: an icon in the notification area, no console window,
// and a program that can be opened, closed and quit like any other.
//
// Compiled by tools/build-desktop.mjs with the C# compiler that ships inside
// Windows PowerShell (Add-Type), so the build needs no toolchain. That compiler
// is the .NET Framework one, which speaks C# 5 — no string interpolation, no
// null-conditional `?.`, no expression-bodied members. Lambdas and `var` are
// fine. Code here that uses a newer form fails the BUILD, not a test, and the
// build script only warns about it, so the package would quietly ship without
// its launcher.
//
// Why a tray icon at all. The server is a headless Node process and the window
// is a Chromium `--app` window that belongs to the browser, so neither half can
// own a taskbar presence that survives the window being closed. Without this
// program, "keep running in the background" means an invisible process: nothing
// to click to get the window back, nothing to say the app is up, and Task
// Manager as the only way to stop it. This program is the missing owner — it
// holds the process, shows that it is there, opens a window on demand, and
// quits the whole thing on request.
//
// It is also the SINGLE INSTANCE. A second double-click signals the running
// copy to show a window and exits, so an install can never end up with two
// servers on two ports and two views of one library. The signal is keyed on the
// install's own folder, so two portable copies on one machine stay two apps.
//
// The server is a CHILD process, held by a pipe on its standard input. That
// pipe is the shutdown channel: closing it asks the server to stop cleanly
// (WAL checkpointed, database closed), and it costs no HTTP endpoint and no
// exception for the password gate — which a quit over the tailnet must not have.
// It runs in both directions: if this program dies, the pipe closes and the
// server goes with it, so a killed tray icon cannot leave an orphan holding the
// port.
//
// A course file double-clicked in Explorer arrives as `--open "<path>"` (the
// file type desktop/installer/Terramentor.iss registers), and one dropped on the
// program as a bare path. The show signal carries no data, so a second copy
// that was handed a file starts the launcher script with it instead, and the
// script hands the file to the running server (desktop/launcher.js).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    public const string APP = "Terramentor";

    [STAThread]
    static int Main(string[] args)
    {
        // Not a start of the app: desktop/launcher.js runs this just before it
        // asks the browser for a window (WindowFront below). Before the single
        // instance, because the app holding it is what asked.
        if (args.Length > 0 && args[0] == WindowFront.FLAG) return WindowFront.Run(args);

        string root = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(root, "runtime", "node.exe");
        string script = Path.Combine(root, "desktop", "launcher.js");

        // Before the single instance: the updater starts the new version's
        // tray, which must find nobody holding it.
        if (!Recovered(root)) return 0;

        if (!File.Exists(node) || !File.Exists(script))
        {
            // Nothing to start: the folder was unpacked incompletely. A message
            // box is the only UI this program has before the tray icon exists.
            MessageBox.Show(
                "This copy of " + APP + " is incomplete: runtime\\node.exe or desktop\\launcher.js is missing."
                    + Environment.NewLine + Environment.NewLine
                    + "Unpack the whole zip into one folder and try again.",
                APP, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }

        // The file to open, if any, comes out of the arguments: they are passed
        // on to every later start, and the file is opened once.
        string opening;
        string[] rest = SplitOpenRequest(args, out opening);

        // Keyed on the install folder so two portable copies are two apps. A
        // hand-rolled FNV-1a rather than string.GetHashCode(), which is only
        // stable within one runtime's lifetime and is documented not to be a
        // durable key — this name has to match across separately started
        // processes.
        string key = Fingerprint(root);
        bool first;
        Mutex single = new Mutex(true, "Local\\" + APP + ".instance." + key, out first);
        if (!first)
        {
            if (opening != null)
            {
                StartHidden(node, script, root, rest, opening);
                return 0;
            }
            // A double-click or the Start Menu started this copy, so Windows lets
            // it take the foreground; the window comes from another process, so
            // pass that on before asking for it.
            WindowFront.LetAnyoneTakeForeground();
            try
            {
                EventWaitHandle wake = EventWaitHandle.OpenExisting("Local\\" + APP + ".show." + key);
                wake.Set();
            }
            catch (Exception)
            {
                // The holder is starting up or going away. Either way this copy
                // has nothing useful left to do; the one that owns the mutex is
                // the app.
            }
            return 0;
        }

        // What the installer and its uninstaller look for (AppMutex in
        // desktop/installer/Terramentor.iss) before they replace or remove files
        // this program runs from. Not keyed on the folder: the installer cannot
        // compute the key, and any running copy holds the shared library open.
        Mutex running = new Mutex(false, "Local\\" + APP + ".running");

        Application.EnableVisualStyles();
        TrayApp app = new TrayApp(root, node, script, key, rest, opening);
        if (!app.Started)
        {
            app.Dispose();
            return 1;
        }
        Application.Run(app);
        GC.KeepAlive(single);   // the mutexes must outlive the message loop
        GC.KeepAlive(running);
        return app.ExitCode;
    }

    /**
     * An update that was cut short (power lost) is undone first, by the
     * updater's own runtime: the app's may be among the files it was moving
     * (desktop/recover.js). False when an update is at work: it opens the
     * window itself. Asked before anything says this copy is incomplete.
     */
    public static bool Recovered(string root)
    {
        string update = Path.Combine(root, ".update");
        string node = Path.Combine(update, "runner", "runtime", "node.exe");
        string script = Path.Combine(update, "runner", "desktop", "recover.js");
        // The updater's own start of the version it put in place.
        if (Environment.GetEnvironmentVariable("TERRAMENTOR_UPDATER_START") == "1") return true;
        if (!File.Exists(Path.Combine(update, "swap.json")) || !File.Exists(node) || !File.Exists(script)) return true;
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo(node, QuoteArg(script));
            psi.WorkingDirectory = Path.Combine(update, "runner");
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            using (Process p = Process.Start(psi))
            {
                p.WaitForExit();
                return p.ExitCode != 3;
            }
        }
        catch (Exception)
        {
            // What is left starts, or says what is missing.
            return true;
        }
    }

    /**
     * The arguments without the file this start was asked to open, which comes
     * back in `opening` as a full path (null when there is none). The same rule
     * as desktop/lib.js `openRequest`: `--open <path>` wins, else the first
     * argument that is neither a flag nor the value of one.
     */
    public static string[] SplitOpenRequest(string[] args, out string opening)
    {
        List<string> rest = new List<string>();
        string named = null, bare = null;
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            if (a == "--open")
            {
                if (i + 1 >= args.Length || args[i + 1].StartsWith("--", StringComparison.Ordinal)) continue;
                if (named == null && args[i + 1].Length > 0) named = args[i + 1];
                i++;
                continue;
            }
            if (a == "--data-dir" || a == "--port")
            {
                rest.Add(a);
                if (i + 1 < args.Length) rest.Add(args[i + 1]);
                i++;
                continue;
            }
            if (a.StartsWith("--", StringComparison.Ordinal) || a.Length == 0) { rest.Add(a); continue; }
            // Only a course file is the file to open; any other word is dropped
            // like a second file, and never asks for a window of its own.
            if (!a.EndsWith(".studyvault", StringComparison.OrdinalIgnoreCase)) continue;
            // A file is opened once: one more (two files dropped on the program)
            // is not passed on, or every later "Open" would offer it again.
            if (bare == null) bare = a;
        }
        string asked = named != null ? named : bare;
        opening = null;
        if (asked != null)
        {
            try { opening = Path.GetFullPath(asked); }
            catch (Exception) { /* not a path this system can name: nothing to open */ }
        }
        return rest.ToArray();
    }

    /**
     * Run the launcher script hidden and detached with these arguments (and the
     * file to open, when there is one). It finds the server on this library by
     * itself, so this program never has to learn a port, and exits as soon as
     * the window is up.
     */
    public static void StartHidden(string node, string script, string root, string[] args, string opening)
    {
        string quoted = Launcher.QuoteArg(script);
        for (int i = 0; i < args.Length; i++)
        {
            // --autostart describes how the APP started, not this request. A
            // person clicking "Open" is asking for a window whatever the
            // sign-in preference says.
            if (args[i] == "--autostart") continue;
            quoted += " " + Launcher.QuoteArg(args[i]);
        }
        if (opening != null) quoted += " --open " + Launcher.QuoteArg(opening);
        ProcessStartInfo psi = new ProcessStartInfo(node, quoted);
        psi.WorkingDirectory = root;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.WindowStyle = ProcessWindowStyle.Hidden;
        // The updater marks the start it makes (updateCore.js UPDATER_START_ENV),
        // and a tray it started inherited it: a person's Open is not that start.
        psi.EnvironmentVariables.Remove("TERRAMENTOR_UPDATER_START");
        try { Process.Start(psi); }
        catch (Exception) { /* the tray icon is still there to try again */ }
    }

    /** FNV-1a over the lower-cased path, as eight hex digits. */
    static string Fingerprint(string s)
    {
        uint h = 2166136261;
        string v = s.ToLowerInvariant();
        for (int i = 0; i < v.Length; i++)
        {
            h ^= v[i];
            h *= 16777619;
        }
        return h.ToString("X8");
    }

    /**
     * One argument of a command line, quoted so node.exe splits it back into
     * exactly this string. Windows' rule (CommandLineToArgvW, and the C
     * runtime node uses): inside quotes a backslash is an ordinary character
     * unless a run of them ends at a quote — 2n backslashes then mean n and
     * the quote is syntax, 2n+1 mean n and a literal quote. Escaping only the
     * quote left a path ending in a backslash (a library at a drive root,
     * `E:\`) to swallow its own closing quote and every argument after it.
     */
    public static string QuoteArg(string arg)
    {
        System.Text.StringBuilder sb = new System.Text.StringBuilder("\"");
        int slashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') sb.Append('\\', slashes * 2 + 1);
            else sb.Append('\\', slashes);
            sb.Append(c);
            slashes = 0;
        }
        sb.Append('\\', slashes * 2);
        sb.Append('"');
        return sb.ToString();
    }
}

/**
 * The tray icon and the server process behind it.
 *
 * Everything runs on the UI thread, driven by one timer: the "show a window"
 * signal is POLLED rather than waited on in a background thread, because every
 * thing this program does in response touches either the tray icon or a
 * process handle, and a WinForms timer tick is already on the right thread.
 * The same tick notices the server exiting.
 */
class TrayApp : ApplicationContext
{
    readonly string root, node, script, key;
    readonly string[] passthrough;
    /** The file the first start shows, handed to the server's launcher only. */
    readonly string opening;
    readonly NotifyIcon tray;
    readonly EventWaitHandle showSignal;
    readonly System.Windows.Forms.Timer pulse;
    const string FATAL = "TERRAMENTOR_FATAL ";
    Process server;
    volatile bool serverSaysBackground;
    volatile string fatalMessage;
    bool announced, quitting;
    DateTime lastOpenClick;

    /** Whether a server process was SPAWNED — not whether it is still alive. One
     *  that starts and then fails has a reason to report, and reporting it is the
     *  pulse's job; treating that as "never started" would exit before the
     *  message arrived down the pipe. */
    public bool Started { get { return server != null; } }

    /** What this program ends with: 0 after a quit, or when the server ended
     *  well by itself (a start that handed itself to a running copy); the
     *  server's own code when it failed. The updater reads 0 as "handed on"
     *  and waits, so a crash must not look like one (updater.js `waitHealthy`). */
    public int ExitCode { get; private set; }

    public TrayApp(string root, string node, string script, string key, string[] passthrough, string opening)
    {
        this.root = root;
        this.node = node;
        this.script = script;
        this.key = key;
        this.passthrough = passthrough;
        this.opening = opening;

        showSignal = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\" + Launcher.APP + ".show." + key);

        ContextMenuStrip menu = new ContextMenuStrip();
        menu.Items.Add("Open " + Launcher.APP, null, delegate { OpenWindow(); });
        menu.Items.Add(new ToolStripSeparator());
        ToolStripMenuItem quit = new ToolStripMenuItem("Quit " + Launcher.APP);
        quit.Click += delegate { Quit(); };
        menu.Items.Add(quit);

        tray = new NotifyIcon();
        tray.Icon = LoadIcon();
        tray.Text = Launcher.APP;               // capped at 63 chars by the shell
        tray.ContextMenuStrip = menu;
        // A left CLICK opens the window — what every modern tray app does, and
        // what the first half of a double-click is. Both events fire for a
        // double-click (Click, then DoubleClick), so the debounced entry below
        // turns the pair into ONE window. The button MUST be read: NotifyIcon
        // raises Click for every button, so the plain `Click`/`DoubleClick`
        // events opened a window on the RIGHT button too — on top of the menu
        // that button is for, which already offers Open and Quit.
        tray.MouseClick += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) OpenWindowClick(); };
        tray.MouseDoubleClick += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) OpenWindowClick(); };
        tray.BalloonTipClicked += delegate { OpenWindowClick(); };
        tray.Visible = true;

        StartServer();

        pulse = new System.Windows.Forms.Timer();
        pulse.Interval = 400;
        pulse.Tick += OnPulse;
        pulse.Start();
    }

    Icon LoadIcon()
    {
        string ico = Path.Combine(root, Launcher.APP + ".ico");
        try
        {
            if (File.Exists(ico)) return new Icon(ico, SystemInformation.SmallIconSize);
        }
        catch (Exception)
        {
            // A corrupt or unreadable .ico must not cost the person their app.
        }
        return SystemIcons.Application;
    }

    void StartServer()
    {
        string quoted = Launcher.QuoteArg(script);
        for (int i = 0; i < passthrough.Length; i++) quoted += " " + Launcher.QuoteArg(passthrough[i]);
        if (opening != null) quoted += " --open " + Launcher.QuoteArg(opening);

        ProcessStartInfo psi = new ProcessStartInfo(node, quoted);
        psi.WorkingDirectory = root;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.WindowStyle = ProcessWindowStyle.Hidden;
        // Standard input is the shutdown channel (see the file header). Output is
        // redirected only so the server can say it started without a window —
        // the pipe must then be DRAINED, or a chatty startup fills the buffer
        // and blocks the server's first console.log forever.
        psi.RedirectStandardInput = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.EnvironmentVariables["TERRAMENTOR_TRAY"] = "1";

        try
        {
            server = new Process();
            server.StartInfo = psi;
            server.OutputDataReceived += OnServerLine;
            server.ErrorDataReceived += delegate { };
            server.Start();
            server.BeginOutputReadLine();
            server.BeginErrorReadLine();
        }
        catch (Exception e)
        {
            MessageBox.Show(
                Launcher.APP + " could not start." + Environment.NewLine + Environment.NewLine + e.Message,
                Launcher.APP, MessageBoxButtons.OK, MessageBoxIcon.Error);
            server = null;
        }
    }

    /** Runs on a pipe thread — set a flag, let the timer do the UI. */
    void OnServerLine(object sender, DataReceivedEventArgs e)
    {
        if (e.Data == null) return;
        if (e.Data.IndexOf("TERRAMENTOR_TRAY_HINT background", StringComparison.Ordinal) >= 0)
        {
            serverSaysBackground = true;
        }
        int marker = e.Data.IndexOf(FATAL, StringComparison.Ordinal);
        if (marker >= 0)
        {
            // The server is about to exit and this process has no console and
            // no window: without this the app would simply not appear, which is
            // the least useful thing a program can do. `\n` arrives escaped,
            // because a pipe is line-based.
            fatalMessage = e.Data.Substring(marker + FATAL.Length).Replace("\\n", Environment.NewLine);
        }
    }

    void OnPulse(object sender, EventArgs e)
    {
        if (quitting) return;

        // Another copy was double-clicked, or the Start Menu entry was used
        // while this one was already running.
        if (showSignal.WaitOne(0)) OpenWindow();

        // The server said it came up without opening a window (started at sign-in
        // with "stay in the background"). Say where it went, once — an app that
        // starts invisibly and says nothing is indistinguishable from one that
        // failed to start.
        if (serverSaysBackground && !announced)
        {
            announced = true;
            tray.BalloonTipTitle = Launcher.APP + " is running";
            tray.BalloonTipText = "It is in the background. Click here to open it.";
            tray.BalloonTipIcon = ToolTipIcon.None;
            try { tray.ShowBalloonTip(5000); } catch (Exception) { /* notifications off */ }
        }

        // The server is the app. When it stops — quit from inside the window,
        // a crash, a Task Manager kill — the icon must go too, or it is an icon
        // for something that is not there.
        if (server == null || server.HasExited)
        {
            // …and if it stopped because it could not start, say why before
            // going. An app that is double-clicked and simply never appears is
            // the one outcome worth any amount of code to avoid.
            string why = fatalMessage;
            if (!quitting)
            {
                int code = 1;
                try { if (server != null) code = server.ExitCode; } catch (Exception) { }
                if (why != null && code == 0) code = 1;
                ExitCode = code;
            }
            if (why != null && !quitting)
            {
                quitting = true;
                try { tray.Visible = false; } catch (Exception) { }
                MessageBox.Show(why, Launcher.APP, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            ExitNow();
        }
    }

    /**
     * The tray's pointer events, debounced. A double-click raises Click AND
     * DoubleClick (the second press-up is suppressed), and the first click of a
     * double-click delivered while the overflow flyout is still settling can
     * arrive alone — so both gestures are answered, and the window here is
     * wide enough to span the system's double-click time, keeping the pair
     * from spawning two launcher processes and two windows.
     */
    void OpenWindowClick()
    {
        DateTime now = DateTime.UtcNow;
        if ((now - lastOpenClick).TotalMilliseconds < SystemInformation.DoubleClickTime + 300) return;
        lastOpenClick = now;
        OpenWindow();
    }

    /** Show the window, through the launcher script (Launcher.StartHidden). */
    void OpenWindow()
    {
        // A tray click is input to this process, which may hand on its right to
        // the foreground; the window is opened by the browser.
        WindowFront.LetAnyoneTakeForeground();
        Launcher.StartHidden(node, script, root, passthrough, null);
    }

    /**
     * Stop the app. Closing the child's standard input is the ask; the server
     * checkpoints its WAL and exits, the next pulse sees that and ends this
     * program. The wait is bounded because a shutdown that hangs must not leave
     * a menu item that appears to do nothing — after it, the process tree goes
     * the hard way, which SQLite's write-ahead log is designed to survive.
     */
    void Quit()
    {
        if (quitting) return;
        quitting = true;
        try
        {
            if (server != null && !server.HasExited)
            {
                try { server.StandardInput.Close(); } catch (Exception) { }
                if (!server.WaitForExit(8000))
                {
                    try { server.Kill(); } catch (Exception) { }
                }
            }
        }
        catch (Exception) { }
        ExitNow();
    }

    void ExitNow()
    {
        if (pulse != null) pulse.Stop();
        // Hide before dispose: an icon whose owner has gone lingers in the
        // notification area until the pointer happens to pass over it.
        try { tray.Visible = false; } catch (Exception) { }
        ExitThread();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            if (pulse != null) pulse.Dispose();
            if (tray != null) tray.Dispose();
            if (showSignal != null) showSignal.Close();
        }
        base.Dispose(disposing);
    }
}

/**
 * The app's new window, maximised when that is the setting and brought in
 * front of the person. Run as `Terramentor.exe --window-ready <profile> <mode>
 * [--raise]` by desktop/launcher.js just before it asks the browser for the
 * window; it writes "armed" to its output once it has noted the windows
 * already open, and the browser is started after that.
 *
 * Both halves are things the launch flag alone did not get done. A window
 * asked for with `--start-maximized` has been seen opening small at the top
 * left of a new install's screen, and the window that "Restart to update"
 * opens often came up BEHIND the other programs: the old window was closed,
 * Windows gave the foreground to whatever was under it, and the new window
 * belongs to a browser that a background process (the updater) started, which
 * Windows does not let take the foreground. It flashed in the taskbar instead.
 *
 * The window is found by its browser's command line, which names the app's
 * own profile folder (as Quit in launcher.js does), and only a window that
 * appears after this starts is touched: one already open is the person's.
 */
static class WindowFront
{
    public const string FLAG = "--window-ready";
    // A window found later than RAISE_MS is still maximised but left where it
    // is: by then the person may have gone on to type in something else.
    // EXIT_MS ends the process whatever it is waiting on, so a step never
    // keeps Terramentor.exe open while an update replaces it.
    const long WAIT_MS = 30000, RAISE_MS = 15000;
    const int POLL_MS = 200, SETTLE_MS = 400, EXIT_MS = 45000;
    const int GWL_STYLE = -16;
    const uint GW_OWNER = 4;
    const int WS_CAPTION = 0x00C00000, WS_MAXIMIZEBOX = 0x00010000;
    const int SW_MAXIMIZE = 3, SW_RESTORE = 9;
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const int ProcessCommandLineInformation = 60;

    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder name, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(uint pid);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, IntPtr info, int length, out int returned);

    /** Hand this process's right to the foreground to whichever process asks
     *  next (ASFW_ANY). Does nothing when this process has no such right. */
    public static void LetAnyoneTakeForeground()
    {
        try { AllowSetForegroundWindow(0xFFFFFFFF); } catch (Exception) { /* an older Windows: the window still opens */ }
    }

    /**
     * Exit 0 when the window was found (and its result is the one line on
     * standard error, read by the gates and by hand), 1 when none came, 2 on
     * a bad call. Nothing is shown either way.
     */
    public static int Run(string[] args)
    {
        if (args.Length < 3) return 2;
        string profile = args[1];
        string mode = args[2];
        bool raise = Array.IndexOf(args, "--raise") >= 0;
        Thread deadline = new Thread(delegate() { Thread.Sleep(EXIT_MS); Environment.Exit(1); });
        deadline.IsBackground = true;
        deadline.Start();
        try
        {
            Dictionary<uint, bool> ours = new Dictionary<uint, bool>();
            // (A Dictionary, not a HashSet: that one is in System.Core, which the
            // build does not reference.)
            Dictionary<IntPtr, bool> before = new Dictionary<IntPtr, bool>();
            foreach (IntPtr w in AppWindows(profile, ours)) before[w] = true;
            // launcher.js starts the browser on this word (or after waiting
            // for it): from here a new window is told apart from the old ones.
            try { Console.Out.WriteLine("armed"); Console.Out.Flush(); } catch (Exception) { /* no one is reading */ }
            Stopwatch clock = Stopwatch.StartNew();
            IntPtr found = IntPtr.Zero;
            while (found == IntPtr.Zero && clock.ElapsedMilliseconds < WAIT_MS)
            {
                Thread.Sleep(POLL_MS);
                foreach (IntPtr w in AppWindows(profile, ours))
                {
                    // The app's window is titled by its pages ("Today · Terramentor",
                    // the launch page "Terramentor"). A tab the browser opens in
                    // the same profile on its own (an extension's welcome page)
                    // is a window with the browser's name at the end, and it is
                    // not the one to maximise.
                    if (!before.ContainsKey(w) && TitleOf(w).EndsWith(Launcher.APP, StringComparison.Ordinal)) { found = w; break; }
                }
            }
            if (found == IntPtr.Zero)
            {
                List<string> titles = new List<string>();
                foreach (IntPtr w in AppWindows(profile, ours)) titles.Add((before.ContainsKey(w) ? "old " : "new ") + "\"" + TitleOf(w) + "\"");
                Console.Error.WriteLine("window-ready: no new window after " + clock.ElapsedMilliseconds + " ms; this profile's windows: "
                    + (titles.Count == 0 ? "none" : string.Join(", ", titles.ToArray())));
                return 1;
            }
            long seen = clock.ElapsedMilliseconds;
            // The browser shows the window and then sets its state; acting in
            // between would be undone.
            Thread.Sleep(SETTLE_MS);
            if (!IsWindow(found)) return 1;
            bool maximised = false;
            if (mode == "maximized" && !IsZoomed(found)) { ShowWindow(found, SW_MAXIMIZE); maximised = true; }
            else if (IsIconic(found)) ShowWindow(found, SW_RESTORE);
            string front = "not asked";
            if (raise) front = seen <= RAISE_MS ? BringForward(found) : "too late to take the keyboard";
            Console.Error.WriteLine("window-ready: found after " + seen + " ms; "
                + (maximised ? "maximised it" : "state left as it opened") + "; front: " + front);
            return 0;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("window-ready: " + e.Message);
            return 1;
        }
    }

    static string TitleOf(IntPtr w)
    {
        System.Text.StringBuilder title = new System.Text.StringBuilder(512);
        GetWindowText(w, title, title.Capacity);
        return title.ToString();
    }

    /**
     * SetForegroundWindow first. When Windows refuses it (this process was
     * started in the background), join the input of the thread that holds the
     * foreground for the moment of the call: Windows then treats the request
     * as coming from that thread, and lets go of the join straight after.
     * Last, a mouse move of zero (below).
     */
    static string BringForward(IntPtr w)
    {
        if (GetForegroundWindow() == w) return "already";
        SetForegroundWindow(w);
        if (GetForegroundWindow() == w) return "set";
        uint pid;
        IntPtr holder = GetForegroundWindow();
        uint theirs = holder == IntPtr.Zero ? 0 : GetWindowThreadProcessId(holder, out pid);
        uint mine = GetCurrentThreadId();
        bool joined = theirs != 0 && theirs != mine && AttachThreadInput(mine, theirs, true);
        try
        {
            BringWindowToTop(w);
            SetForegroundWindow(w);
        }
        finally
        {
            if (joined) AttachThreadInput(mine, theirs, false);
        }
        if (GetForegroundWindow() == w) return "set through the foreground thread";
        // Still refused when the foreground is locked (the program in front
        // was just used, or called LockSetForegroundWindow). Windows lets the
        // process that sent the last input change the foreground, so send a
        // mouse move of zero: the pointer stays where it is and no program
        // sees a click or a key. Measured with the foreground locked: both
        // steps above refused 2 of 2, this one brought the window forward
        // 2 of 2. No key is sent: an Alt tap would open the menu bar of the
        // program that had the foreground.
        mouse_event(MOUSEEVENTF_MOVE, 0, 0, 0, UIntPtr.Zero);
        SetForegroundWindow(w);
        return GetForegroundWindow() == w ? "set after a zero mouse move" : "refused by Windows";
    }

    const uint MOUSEEVENTF_MOVE = 0x0001;
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);

    /** Visible top-level browser windows with a title bar and a maximise box
     *  (not the browser's own popups, which have an owner) whose process holds
     *  this profile. `ours` remembers each process's answer. */
    static List<IntPtr> AppWindows(string profile, Dictionary<uint, bool> ours)
    {
        List<IntPtr> found = new List<IntPtr>();
        EnumWindows(delegate(IntPtr w, IntPtr l)
        {
            if (!IsWindowVisible(w) || GetWindow(w, GW_OWNER) != IntPtr.Zero) return true;
            int style = GetWindowLong(w, GWL_STYLE);
            if ((style & WS_CAPTION) != WS_CAPTION || (style & WS_MAXIMIZEBOX) == 0) return true;
            System.Text.StringBuilder cls = new System.Text.StringBuilder(64);
            GetClassName(w, cls, cls.Capacity);
            if (!cls.ToString().StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal)) return true;
            uint pid;
            GetWindowThreadProcessId(w, out pid);
            bool holds;
            if (!ours.TryGetValue(pid, out holds))
            {
                holds = NamesProfile(CommandLineOf(pid), profile);
                ours[pid] = holds;
            }
            if (holds) found.Add(w);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    /** Whether a command line carries `--user-data-dir=<profile>` for exactly
     *  this folder: one named `...\browser-profile2` is another app's. The
     *  value may be quoted alone (`--user-data-dir="C:\a b\p"`), which is how
     *  Chromium writes it when it starts itself again. */
    public static bool NamesProfile(string line, string profile)
    {
        if (line == null || string.IsNullOrEmpty(profile)) return false;
        const string FLAG = "--user-data-dir=";
        int at = 0;
        while ((at = line.IndexOf(profile, at, StringComparison.OrdinalIgnoreCase)) >= 0)
        {
            int end = at + profile.Length;
            string head = line.Substring(0, at);
            bool flagged = head.EndsWith(FLAG, StringComparison.OrdinalIgnoreCase)
                || head.EndsWith(FLAG + "\"", StringComparison.OrdinalIgnoreCase);
            if (flagged && (end == line.Length || line[end] == '"' || line[end] == ' ')) return true;
            at = end;
        }
        return false;
    }

    /** Another process's command line (Windows 8.1 and later), or null. */
    static string CommandLineOf(uint pid)
    {
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (process == IntPtr.Zero) return null;
        IntPtr buffer = IntPtr.Zero;
        try
        {
            int size;
            NtQueryInformationProcess(process, ProcessCommandLineInformation, IntPtr.Zero, 0, out size);
            if (size <= 0 || size > 1 << 20) return null;
            buffer = Marshal.AllocHGlobal(size);
            if (NtQueryInformationProcess(process, ProcessCommandLineInformation, buffer, size, out size) != 0) return null;
            // A UNICODE_STRING: its length in bytes, then (aligned) a pointer
            // to the text, which sits in the same buffer.
            int bytes = Marshal.ReadInt16(buffer) & 0xFFFF;
            IntPtr text = Marshal.ReadIntPtr(buffer, IntPtr.Size);
            return text == IntPtr.Zero ? null : Marshal.PtrToStringUni(text, bytes / 2);
        }
        catch (Exception)
        {
            return null;
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            CloseHandle(process);
        }
    }
}
