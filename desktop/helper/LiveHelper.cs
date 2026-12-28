// The screen teacher's helper on Windows: it watches the one window the
// learner picked, draws the teacher's marks on that window itself, and puts a
// strip of controls beside it (status, the teacher's words, Pause, Mute, End).
//
// Who may talk to it: only the Terramentor server that started it. It opens no
// port and listens on nothing; the server writes lines of JSON to its standard
// input and reads its answers from its standard output
// (server/live/helperProtocol.js lists the eight kinds it takes; any other
// line is refused and logged without its content). It exits when its input
// closes, so it never outlives the server.
//
// What it reads of the screen: pictures of the watched window and of that
// program's own pop-ups (menus, dialogs) through Windows.Graphics.Capture,
// which draws the yellow capture border round the window; the position, kind
// and name of a control under a mark, through UI Automation, only for that
// program's process (never the text in a field, and never in another
// program); and whether the control with the focus is a password field, so it
// sends no picture while one is in use (and for 1.5 s after). Its own two
// windows (the marks and the strip) are left out of every capture with
// SetWindowDisplayAffinity, never take the focus, and clicks go through the
// marks. Its log (standard error, which the server copies to its log) names
// kinds, counts and reasons, never a window title or the words on a window.
//
// Built with the C# compiler that ships with Windows (C# 5, .NET Framework 4):
// server/live/helperBuild.js and tools/build-desktop.mjs say how. Windows 10
// version 2004 (build 19041) or later.

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;

namespace Terramentor.LiveHelper {

    static class Program {
        [STAThread]
        static int Main(string[] args) {
            Native.MakeDpiAware();
            string snaps = null;
            for (int i = 0; i + 1 < args.Length; i++) if (args[i] == "--test-snapshots") snaps = args[i + 1];
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            new Helper(snaps).Run();
            return 0;
        }
    }

    // ------------------------------------------------------------------------
    // The pipe to the server.

    sealed class Wire {
        static readonly string[] Takes = { "windows", "watch", "unwatch", "state", "mark", "clear", "caption", "quit" };
        const int MaxIn = 64 * 1024;
        readonly object writeLock = new object();
        readonly Stream output = Console.OpenStandardOutput();
        readonly JavaScriptSerializer json = new JavaScriptSerializer();

        public Wire() { json.MaxJsonLength = int.MaxValue; json.RecursionLimit = 16; }

        /** Reads lines on a thread of its own; `onClosed` when the server closes the pipe. */
        public void Listen(Action<Dictionary<string, object>> onMessage, Action onClosed) {
            var t = new Thread(() => {
                var input = Console.OpenStandardInput();
                var buf = new byte[8192];
                var line = new MemoryStream();
                bool skipping = false;
                try {
                    while (true) {
                        int n = input.Read(buf, 0, buf.Length);
                        if (n <= 0) break;
                        for (int i = 0; i < n; i++) {
                            byte b = buf[i];
                            if (b == (byte)'\n') {
                                if (skipping) Log("refused a line: longer than 64 KB");
                                else Take(line.ToArray(), onMessage);
                                skipping = false;
                                line.SetLength(0);
                            } else if (!skipping) {
                                if (line.Length >= MaxIn) { skipping = true; line.SetLength(0); } else line.WriteByte(b);
                            }
                        }
                    }
                } catch (Exception) { }
                onClosed();
            });
            t.IsBackground = true;
            t.Name = "wire";
            t.Start();
        }

        void Take(byte[] bytes, Action<Dictionary<string, object>> onMessage) {
            if (bytes.Length == 0) return;
            Dictionary<string, object> msg = null;
            try { msg = json.DeserializeObject(Encoding.UTF8.GetString(bytes)) as Dictionary<string, object>; } catch (Exception) { }
            if (msg == null) { Log("refused a line: not a JSON object"); return; }
            string t = J.Str(msg, "t");
            if (t == null || Array.IndexOf(Takes, t) < 0) { Log("refused a line: a kind the helper does not take"); return; }
            onMessage(msg);
        }

        public void Send(Dictionary<string, object> msg) {
            byte[] bytes;
            try { bytes = Encoding.UTF8.GetBytes(json.Serialize(msg) + "\n"); } catch (Exception) { return; }
            lock (writeLock) {
                try { output.Write(bytes, 0, bytes.Length); output.Flush(); } catch (Exception) { }
            }
        }

        public static void Log(string s) {
            try { Console.Error.WriteLine(s); Console.Error.Flush(); } catch (Exception) { }
        }
    }

    static class J {
        public static Dictionary<string, object> Obj(params object[] kv) {
            var d = new Dictionary<string, object>();
            for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
            return d;
        }
        public static string Str(Dictionary<string, object> d, string k) {
            object v;
            return d != null && d.TryGetValue(k, out v) ? v as string : null;
        }
        public static double Num(Dictionary<string, object> d, string k, double def) {
            object v;
            if (d == null || !d.TryGetValue(k, out v) || v == null) return def;
            if (v is int) return (int)v;
            if (v is long) return (long)v;
            if (v is decimal) return (double)(decimal)v;
            if (v is double) return (double)v;
            return def;
        }
        public static bool Bool(Dictionary<string, object> d, string k) {
            object v;
            return d != null && d.TryGetValue(k, out v) && v is bool && (bool)v;
        }
        public static Dictionary<string, object> Sub(Dictionary<string, object> d, string k) {
            object v;
            return d != null && d.TryGetValue(k, out v) ? v as Dictionary<string, object> : null;
        }
        public static object Get(Dictionary<string, object> d, string k) {
            object v;
            return d != null && d.TryGetValue(k, out v) ? v : null;
        }
        /** Lines of points, each written x, y, x, y...: at most 40 lines of 80 points, one of fewer than two points left out. */
        public static List<PointF[]> Lines(Dictionary<string, object> d, string k, Func<double, double, PointF> place) {
            var lines = new List<PointF[]>();
            var all = Get(d, k) as System.Collections.IEnumerable;
            if (all == null || all is string) return lines;
            foreach (var one in all) {
                var flat = one as System.Collections.IEnumerable;
                if (flat == null || one is string) continue;
                var points = new List<PointF>();
                double? x = null;
                foreach (var v in flat) {
                    if (!(v is int || v is long || v is decimal || v is double)) { points.Clear(); break; }
                    double n = Convert.ToDouble(v);
                    if (x == null) { x = n; continue; }
                    points.Add(place(Math.Max(0, Math.Min(1000, x.Value)), Math.Max(0, Math.Min(1000, n))));
                    x = null;
                    if (points.Count == 80) break;
                }
                if (points.Count > 1) lines.Add(points.ToArray());
                if (lines.Count == 40) break;
            }
            return lines;
        }
        public static string Cap(string s, int max) {
            if (s == null) return "";
            s = s.Trim();
            return s.Length > max ? s.Substring(0, max) : s;
        }
    }

    // ------------------------------------------------------------------------
    // The helper: every message from the server is handled here, on the UI thread.

    sealed class Helper {
        readonly Wire wire = new Wire();
        readonly Control ui = new MessageOnly();
        readonly string snaps;
        readonly uint ownPid = (uint)Process.GetCurrentProcess().Id;
        Watch watch;
        public const string KeyName = "Ctrl+Alt+Shift+P";

        public Helper(string snaps) {
            this.snaps = snaps;
            ui.CreateControl();
            IntPtr made = ui.Handle;
        }

        public void Run() {
            wire.Listen(m => Post(() => Handle(m)), () => Post(Quit));
            wire.Send(J.Obj("t", "ready", "v", 1, "key", KeyName));
            Application.Run();
        }

        public void Post(Action a) {
            try { ui.BeginInvoke(a); } catch (Exception) { }
        }

        void Quit() {
            StopWatch();
            Application.ExitThread();
        }

        void StopWatch() {
            if (watch != null) { watch.Stop(); watch = null; }
        }

        void Handle(Dictionary<string, object> m) {
            string t = J.Str(m, "t");
            object q = J.Get(m, "q");
            try {
                switch (t) {
                    case "windows":
                        wire.Send(J.Obj("t", "windows", "re", q, "list", Candidates.List(ownPid)));
                        break;
                    case "watch":
                        StartWatch(m, q);
                        break;
                    case "unwatch":
                        StopWatch();
                        break;
                    case "state":
                        if (watch != null) watch.SetState(J.Str(m, "state"), (int)J.Num(m, "epoch", 0), J.Bool(m, "link"), J.Bool(m, "muted"), J.Bool(m, "limit"));
                        break;
                    case "mark":
                        if (watch == null) wire.Send(J.Obj("t", "marked", "re", q, "id", J.Str(J.Sub(m, "mark"), "id") ?? "", "shown", false, "why", "no window is watched"));
                        else watch.Mark(J.Sub(m, "mark"), (int)J.Num(m, "n", 0), q);
                        break;
                    case "clear":
                        if (watch != null) watch.Clear(J.Str(m, "id"));
                        break;
                    case "caption":
                        if (watch != null) watch.Caption(J.Str(m, "text"));
                        break;
                    case "quit":
                        Quit();
                        break;
                }
            } catch (Exception e) {
                Wire.Log(t + " failed: " + e.GetType().Name);
                wire.Send(J.Obj("t", "error", "re", q, "why", t + " failed"));
            }
        }

        void StartWatch(Dictionary<string, object> m, object q) {
            IntPtr hwnd = IntPtr.Zero;
            long id;
            if (long.TryParse(J.Str(m, "id") ?? "", out id)) hwnd = new IntPtr(id);
            // Only a window that could be listed now: a top-level window of another program the learner can see.
            if (hwnd == IntPtr.Zero || !Candidates.IsCandidate(hwnd, ownPid)) {
                wire.Send(J.Obj("t", "watching", "re", q, "ok", false, "why", "not listed"));
                return;
            }
            StopWatch();
            var w = new Watch(this, wire, hwnd, J.Sub(m, "labels"), J.Sub(m, "look"), (int)J.Num(m, "epoch", 0), snaps);
            if (!w.Start()) {
                w.Stop();
                wire.Send(J.Obj("t", "watching", "re", q, "ok", false, "why", "capture"));
                return;
            }
            watch = w;
            w.Gone = () => { if (watch == w) { watch = null; w.Stop(); wire.Send(J.Obj("t", "target", "state", "gone")); } };
            Wire.Log("watching: one window");
            wire.Send(J.Obj("t", "watching", "re", q, "ok", true, "app", w.App, "title", w.Title, "key", w.KeyHeld ? KeyName : null));
        }
    }

    /** What carries work onto the UI thread: a window that only takes messages, never shown, activated or listed. */
    sealed class MessageOnly : Control {
        protected override CreateParams CreateParams {
            get {
                var cp = base.CreateParams;
                cp.Style = 0;
                cp.ExStyle = 0;
                cp.Parent = new IntPtr(-3);
                return cp;
            }
        }
    }

    // ------------------------------------------------------------------------
    // The windows the learner could pick, as Alt+Tab lists them.

    static class Candidates {
        static readonly Dictionary<string, string> iconCache = new Dictionary<string, string>();

        public static bool IsCandidate(IntPtr h, uint ownPid) {
            if (!Native.IsWindow(h) || Native.GetAncestor(h, 2) != h) return false;
            if (!Native.IsWindowVisible(h) || Native.Cloaked(h)) return false;
            int ex = Native.GetWindowLong(h, Native.GWL_EXSTYLE);
            bool appWindow = (ex & Native.WS_EX_APPWINDOW) != 0;
            if (!appWindow && ((ex & Native.WS_EX_TOOLWINDOW) != 0 || Native.GetWindow(h, Native.GW_OWNER) != IntPtr.Zero)) return false;
            if ((ex & Native.WS_EX_NOACTIVATE) != 0) return false;
            if (Native.Title(h).Trim().Length == 0) return false;
            uint pid;
            Native.GetWindowThreadProcessId(h, out pid);
            if (pid == ownPid || pid == 0) return false;
            return !Native.IsShell(Native.ClassOf(h));
        }

        public static List<object> List(uint ownPid) {
            var list = new List<object>();
            Native.EnumWindows((h, l) => {
                if (!IsCandidate(h, ownPid)) return true;
                uint pid;
                Native.GetWindowThreadProcessId(h, out pid);
                string path = Native.ProcessPath(Native.ContentPid(h, pid));
                list.Add(J.Obj("id", h.ToInt64().ToString(), "title", J.Cap(Native.Title(h), 300), "app", J.Cap(AppName(path), 120), "icon", IconOf(path)));
                return list.Count < 200;
            }, IntPtr.Zero);
            return list;
        }

        public static string AppName(string path) {
            if (string.IsNullOrEmpty(path)) return "";
            try {
                string d = FileVersionInfo.GetVersionInfo(path).FileDescription;
                if (!string.IsNullOrEmpty(d) && d.Trim().Length > 0) return d.Trim();
            } catch (Exception) { }
            return Path.GetFileNameWithoutExtension(path);
        }

        static string IconOf(string path) {
            if (string.IsNullOrEmpty(path)) return null;
            string cached;
            if (iconCache.TryGetValue(path, out cached)) return cached;
            string b64 = null;
            try {
                using (var icon = Icon.ExtractAssociatedIcon(path))
                using (var bmp = new Bitmap(32, 32, PixelFormat.Format32bppArgb)) {
                    using (var g = Graphics.FromImage(bmp)) {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        using (var ib = icon.ToBitmap()) g.DrawImage(ib, 0, 0, 32, 32);
                    }
                    using (var ms = new MemoryStream()) {
                        bmp.Save(ms, ImageFormat.Png);
                        if (ms.Length <= 12 * 1024) b64 = Convert.ToBase64String(ms.ToArray());
                    }
                }
            } catch (Exception) { }
            iconCache[path] = b64;
            return b64;
        }
    }

    // ------------------------------------------------------------------------
    // One watched window: its pictures, its marks, its strip and its pause key.

    sealed class Mark {
        public string Id, Kind, Text;
        // Positions in physical pixels from the window's top left (its drawn frame).
        public double X0, Y0, X1, Y1;
        // A sketch's lines, each at least two points, in the same pixels.
        public List<PointF[]> Strokes;
        // How long it shows, from when it is drawn (a lookup may take most of a short mark's time).
        public double Seconds;
        public DateTime Until;
        public AutomationElement Element;
    }

    sealed class Watch {
        readonly Helper helper;
        readonly Wire wire;
        public readonly IntPtr Target;
        readonly uint pid;
        readonly uint tid;
        readonly string snaps;
        readonly Capturer cap;
        readonly MarkLayer layer = new MarkLayer();
        readonly Strip strip;
        readonly List<Mark> marks = new List<Mark>();
        readonly System.Windows.Forms.Timer beat = new System.Windows.Forms.Timer();
        Native.WinEventProc proc;
        readonly List<IntPtr> hooks = new List<IntPtr>();
        public string App, Title;
        public bool KeyHeld;
        public Action Gone;
        string state = "connecting";
        int epoch;
        bool link, muted;
        bool localPause;
        int pauseEpoch = -1;
        bool minimised;
        bool stopped;
        /** Counts the clears of every mark, so a mark still being looked up during one is not drawn after it. */
        int clearGen;
        /** Counts the pauses and the times the window was minimised or hidden, so a mark still being looked up
         *  during one is not drawn after it, even once live or shown again. */
        int pauseGen;
        bool marksDirty = true;
        bool refreshing;
        DateTime nextRefresh = DateTime.MinValue;
        List<Native.RECT> popupRects = new List<Native.RECT>();
        DateTime nextPopups = DateTime.MinValue;
        Native.RECT lastExt;
        Native.RECT layerRect;
        float layerScale;
        bool layerShown, stripShown;
        Bitmap layerBitmap;

        public Watch(Helper helper, Wire wire, IntPtr target, Dictionary<string, object> labels, Dictionary<string, object> look, int epoch, string snaps) {
            this.helper = helper;
            this.wire = wire;
            Target = target;
            this.epoch = epoch;
            this.snaps = snaps;
            tid = Native.GetWindowThreadProcessId(target, out pid);
            App = J.Cap(Candidates.AppName(Native.ProcessPath(Native.ContentPid(target, pid))), 120);
            Title = J.Cap(Native.Title(target), 300);
            strip = new Strip(Labels(labels), look, App);
            strip.Pressed = OnPress;
            strip.Hotkey = OnHotkey;
            cap = new Capturer(target, pid, tid, wire);
            cap.Epoch = epoch;
            cap.Held = (on) => helper.Post(() => { strip.SetHeld(on); Snap(); });
        }

        static Dictionary<string, string> Labels(Dictionary<string, object> from) {
            var d = new Dictionary<string, string>();
            if (from != null) foreach (var kv in from) { var s = kv.Value as string; if (s != null) d[kv.Key] = J.Cap(s, 80); }
            return d;
        }

        public bool Start() {
            if (!cap.Start()) return false;
            cap.GoneAt = () => helper.Post(() => { if (Gone != null) Gone(); });
            layer.CreateControl();
            IntPtr lh = layer.Handle;
            strip.CreateControl();
            IntPtr sh = strip.Handle;
            KeyHeld = Native.RegisterHotKey(sh, 1, Native.MOD_CONTROL | Native.MOD_ALT | Native.MOD_SHIFT | Native.MOD_NOREPEAT, 0x50);
            if (!KeyHeld) Wire.Log("the pause key is held by another program");
            strip.KeyName = KeyHeld ? Helper.KeyName : null;
            proc = OnWinEvent;
            uint flags = Native.WINEVENT_OUTOFCONTEXT | Native.WINEVENT_SKIPOWNPROCESS;
            hooks.Add(Native.SetWinEventHook(0x8001, 0x800B, IntPtr.Zero, proc, pid, 0, flags));
            hooks.Add(Native.SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, proc, 0, 0, flags));
            hooks.Add(Native.SetWinEventHook(0x0016, 0x0017, IntPtr.Zero, proc, pid, 0, flags));
            // A Store app's focus and pop-ups come from its own process, not the frame Windows draws round it.
            uint content = Native.ContentPid(Target, pid);
            if (content != pid) hooks.Add(Native.SetWinEventHook(0x8001, 0x800B, IntPtr.Zero, proc, content, 0, flags));
            beat.Interval = 200;
            beat.Tick += (s, e) => Beat();
            beat.Start();
            Place(true);
            Uia.Warm(Target);
            return true;
        }

        public void Stop() {
            if (stopped) return;
            stopped = true;
            beat.Stop();
            foreach (var h in hooks) if (h != IntPtr.Zero) Native.UnhookWinEvent(h);
            hooks.Clear();
            try { if (strip.IsHandleCreated) Native.UnregisterHotKey(strip.Handle, 1); } catch (Exception) { }
            cap.Stop();
            try { layer.Close(); layer.Dispose(); } catch (Exception) { }
            try { strip.Close(); strip.Dispose(); } catch (Exception) { }
            if (layerBitmap != null) { layerBitmap.Dispose(); layerBitmap = null; }
        }

        bool Live { get { return state == "live" && !localPause; } }

        public void SetState(string s, int e, bool link, bool muted, bool limit) {
            bool wasLive = Live;
            if (localPause && (s != "live" || e != pauseEpoch)) localPause = false;
            state = s ?? "connecting";
            this.link = link;
            this.muted = muted;
            bool changed = e != epoch;
            epoch = e;
            if (wasLive && !Live) pauseGen++;
            cap.Epoch = e;
            cap.Sending = Live;
            // Back to live, or live in a new epoch: the window goes whole on the next beat, changed or not.
            if (Live && (changed || !wasLive)) cap.RequestWhole();
            strip.AtLimit = limit;
            strip.SetState(state, link, muted, localPause);
            marksDirty = true;
            Place(false);
            Snap();
        }

        public void Caption(string text) {
            strip.SetCaption(J.Cap(text, 400));
            Snap();
        }

        void OnPress(string what) {
            if (stopped) return;
            if (what == "pause") PauseHere("strip");
            else if (what == "mute" || what == "unmute") { muted = what == "mute"; strip.SetState(state, link, muted, localPause); wire.Send(J.Obj("t", "press", "what", what, "via", "strip")); }
            // The End button's word is "end"; the server is asked to stop the session.
            else wire.Send(J.Obj("t", "press", "what", what == "end" ? "stop" : what, "via", "strip"));
            Snap();
        }

        void OnHotkey() {
            if (stopped || !Live) return;
            PauseHere("key");
            Snap();
        }

        /** Pictures stop here, at once; the server is told and answers with the paused state. */
        void PauseHere(string via) {
            if (!Live) return;
            localPause = true;
            pauseGen++;
            pauseEpoch = epoch;
            cap.Sending = false;
            strip.SetState(state, link, muted, true);
            marksDirty = true;
            Place(false);
            wire.Send(J.Obj("t", "press", "what", "pause", "via", via));
        }

        public void Clear(string id) {
            // A clear of every mark also refuses the ones still being looked up: none appears after it.
            if (id == null) { marks.Clear(); clearGen++; }
            else marks.RemoveAll(m => m.Id == id);
            marksDirty = true;
            Place(false);
            Snap();
        }

        // -- marks --------------------------------------------------------------

        public void Mark(Dictionary<string, object> m, int n, object q) {
            string id = J.Str(m, "id") ?? "";
            string kind = J.Str(m, "kind") ?? "";
            if (!Native.IsWindow(Target)) { Reply(q, id, false, "the window was closed", null, null); return; }
            if (Native.IsIconic(Target)) { Reply(q, id, false, "the window is minimised", null, null); return; }
            bool forgotten;
            FrameGeo geo = cap.GeoFor(n, out forgotten);
            if (forgotten) { Reply(q, id, false, "the window changed too much since", null, null); return; }
            Native.RECT ext = Native.Ext(Target);
            if (geo == null) geo = new FrameGeo { N = 0, OffX = 0, OffY = 0, W = ext.W, H = ext.H };
            Func<Dictionary<string, object>, PointF> at = (p) => new PointF(
                (float)(geo.OffX + J.Num(p, "x", 0) / 1000.0 * geo.W),
                (float)(geo.OffY + J.Num(p, "y", 0) / 1000.0 * geo.H));
            var mark = new Mark { Id = id, Kind = kind, Text = J.Str(m, "text") };
            mark.Seconds = Math.Max(1, Math.Min(300, J.Num(m, "seconds", 20)));
            var box = J.Sub(m, "box");
            if (kind == "ring" && box != null) {
                mark.X0 = geo.OffX + J.Num(box, "left", 0) / 1000.0 * geo.W;
                mark.Y0 = geo.OffY + J.Num(box, "top", 0) / 1000.0 * geo.H;
                mark.X1 = geo.OffX + J.Num(box, "right", 0) / 1000.0 * geo.W;
                mark.Y1 = geo.OffY + J.Num(box, "bottom", 0) / 1000.0 * geo.H;
            } else if (kind == "arrow" && J.Sub(m, "from") != null && J.Sub(m, "to") != null) {
                PointF a = at(J.Sub(m, "from")), b = at(J.Sub(m, "to"));
                mark.X0 = a.X; mark.Y0 = a.Y; mark.X1 = b.X; mark.Y1 = b.Y;
            } else if ((kind == "point" || kind == "label") && J.Sub(m, "at") != null) {
                PointF a = at(J.Sub(m, "at"));
                mark.X0 = mark.X1 = a.X; mark.Y0 = mark.Y1 = a.Y;
            } else if (kind == "sketch" && J.Get(m, "strokes") != null) {
                mark.Strokes = J.Lines(m, "strokes", (x, y) => new PointF((float)(geo.OffX + x / 1000.0 * geo.W), (float)(geo.OffY + y / 1000.0 * geo.H)));
                if (mark.Strokes.Count == 0) { Reply(q, id, false, "the sketch has no lines", null, null); return; }
            } else { Reply(q, id, false, "a mark the helper cannot draw", null, null); return; }
            var named = J.Sub(m, "element");
            string wantName = J.Str(named, "name");
            if (kind != "ring" && kind != "point") { Add(mark, q, null, ext, geo); return; }
            // The control under the mark, found off the UI thread within 1.5 s, which leaves the reply time
            // inside the server's 2 s wait: a program that does not answer UI Automation gets the mark where it was put.
            var snapAt = new Uia.Ask {
                Pid = pid, ContentPid = Native.ContentPid(Target, pid), Target = Target, Popups = Native.PopupsOf(Target, pid, tid, ext),
                Ring = kind == "ring",
                Left = ext.L + mark.X0, Top = ext.T + mark.Y0, Right = ext.L + mark.X1, Bottom = ext.T + mark.Y1,
                Name = wantName, Exact = J.Bool(m, "exact"), WindowArea = (double)ext.W * ext.H,
            };
            int gen = clearGen, paused = pauseGen;
            ThreadPool.QueueUserWorkItem(_ => {
                Uia.Found found = Uia.FindWithin(snapAt, 1500);
                helper.Post(() => {
                    if (stopped) { Reply(q, id, false, "the window is no longer watched", null, null); return; }
                    // (A reason is at most 40 characters: the server drops a longer answer.)
                    if (gen != clearGen) { Reply(q, id, false, "cleared before it was drawn", null, null); return; }
                    if (paused != pauseGen) { Reply(q, id, false, "paused or hidden before it was drawn", null, null); return; }
                    Native.RECT now = Native.Ext(Target);
                    if (found != null) {
                        mark.Element = found.Element;
                        var r = found.Rect;
                        if (kind == "ring") { mark.X0 = r.Left - now.L; mark.Y0 = r.Top - now.T; mark.X1 = r.Right - now.L; mark.Y1 = r.Bottom - now.T; } else { mark.X0 = mark.X1 = (r.Left + r.Right) / 2 - now.L; mark.Y0 = mark.Y1 = (r.Top + r.Bottom) / 2 - now.T; }
                    }
                    Add(mark, q, found, now, geo);
                });
            });
        }

        void Add(Mark mark, object q, Uia.Found found, Native.RECT ext, FrameGeo geo) {
            // Answered as shown only when it shows: a lookup that ended after a pause, or with the window
            // minimised, draws nothing the learner sees.
            if (!Live) { Reply(q, mark.Id, false, "the session is paused", null, null); return; }
            if (Native.IsIconic(Target) || !Native.IsWindowVisible(Target)) { Reply(q, mark.Id, false, "the window is minimised", null, null); return; }
            marks.RemoveAll(x => x.Id == mark.Id);
            mark.Until = DateTime.UtcNow.AddSeconds(mark.Seconds);
            marks.Add(mark);
            marksDirty = true;
            Place(false);
            Dictionary<string, object> element = null, box = null;
            if (found != null) {
                element = J.Obj("role", found.Role, "name", J.Cap(found.Name, 120));
                Func<double, double, double, int> k = (v, o, size) => (int)Math.Max(0, Math.Min(1000, Math.Round((v - o) * 1000.0 / Math.Max(1, size))));
                double ox = ext.L + geo.OffX, oy = ext.T + geo.OffY;
                box = J.Obj("left", k(found.Rect.Left, ox, geo.W), "top", k(found.Rect.Top, oy, geo.H), "right", k(found.Rect.Right, ox, geo.W), "bottom", k(found.Rect.Bottom, oy, geo.H));
            }
            Reply(q, mark.Id, true, null, element, box);
            Snap();
        }

        void Reply(object q, string id, bool shown, string why, Dictionary<string, object> element, Dictionary<string, object> box) {
            var r = J.Obj("t", "marked", "re", q, "id", J.Cap(id, 20), "shown", shown);
            if (why != null) r["why"] = why;
            if (element != null) r["element"] = element;
            if (box != null) r["box"] = box;
            wire.Send(r);
        }

        // -- placement --------------------------------------------------------

        void OnWinEvent(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
            if (stopped) return;
            if (ev == 0x8001) { if (hwnd == Target && idObject == 0) { if (Gone != null) Gone(); } return; }
            if (ev == 0x8005) { cap.FocusMoved(hwnd); return; }
            if (ev == 0x800B && idObject != 0) return;
            // The window minimised or hidden: a mark still being looked up is not drawn after it. Windows
            // tells these hooks in their own time, maybe once the window is back, so the word counts, not
            // what Place finds.
            if ((ev == 0x0016 || ev == 0x8003) && hwnd == Target && idObject == 0) pauseGen++;
            if (ev == 0x8002 || ev == 0x8003) nextPopups = DateTime.MinValue;
            Place(false);
        }

        void Beat() {
            if (stopped) return;
            if (!Native.IsWindow(Target)) { if (Gone != null) Gone(); return; }
            int before = marks.Count;
            marks.RemoveAll(m => m.Until <= DateTime.UtcNow);
            bool expired = marks.Count != before;
            if (expired) marksDirty = true;
            Place(false);
            // (What the tests read is written again once a mark has run its time.)
            if (expired) Snap();
            RefreshAnchors();
        }

        /** Marks on a control follow it: its place is read again twice a second. */
        void RefreshAnchors() {
            if (refreshing || DateTime.UtcNow < nextRefresh) return;
            var anchored = marks.FindAll(m => m.Element != null);
            if (anchored.Count == 0 || minimised) return;
            refreshing = true;
            nextRefresh = DateTime.UtcNow.AddMilliseconds(500);
            ThreadPool.QueueUserWorkItem(_ => {
                var rects = new Dictionary<Mark, System.Windows.Rect>();
                foreach (var m in anchored) {
                    try { var r = m.Element.Current.BoundingRectangle; if (!r.IsEmpty && r.Width > 0) rects[m] = r; } catch (Exception) { }
                }
                helper.Post(() => {
                    refreshing = false;
                    if (stopped) return;
                    Native.RECT ext = Native.Ext(Target);
                    foreach (var kv in rects) {
                        var m = kv.Key; var r = kv.Value;
                        double x0, y0, x1, y1;
                        if (m.Kind == "ring") { x0 = r.Left - ext.L; y0 = r.Top - ext.T; x1 = r.Right - ext.L; y1 = r.Bottom - ext.T; } else { x0 = x1 = (r.Left + r.Right) / 2 - ext.L; y0 = y1 = (r.Top + r.Bottom) / 2 - ext.T; }
                        if (Math.Abs(x0 - m.X0) + Math.Abs(y0 - m.Y0) + Math.Abs(x1 - m.X1) + Math.Abs(y1 - m.Y1) > 1) { m.X0 = x0; m.Y0 = y0; m.X1 = x1; m.Y1 = y1; marksDirty = true; }
                    }
                    if (marksDirty) { Place(false); Snap(); }
                });
            });
        }

        void Place(bool first) {
            if (stopped) return;
            if (!Native.IsWindow(Target)) return;
            bool hidden = Native.IsIconic(Target) || !Native.IsWindowVisible(Target);
            if (hidden) {
                if (layerShown) { layer.Hide(); layerShown = false; }
                if (stripShown) { strip.Hide(); stripShown = false; }
                if (!minimised) { minimised = true; pauseGen++; wire.Send(J.Obj("t", "target", "state", "minimised")); }
                return;
            }
            if (minimised) { minimised = false; marksDirty = true; wire.Send(J.Obj("t", "target", "state", "shown")); }
            Native.RECT ext = Native.Ext(Target);
            if (DateTime.UtcNow >= nextPopups) {
                popupRects = Native.PopupRects(Native.PopupsOf(Target, pid, tid, ext));
                nextPopups = DateTime.UtcNow.AddMilliseconds(400);
            }
            float scale = Native.ScaleOf(Target);
            bool moved = !ext.Same(lastExt);
            lastExt = ext;

            // The strip: below the window if it fits on its screen, else above, else inside at the top.
            strip.Rescale(scale);
            Rectangle sr = StripPlace(ext, scale);
            if (strip.Bounds != sr) strip.Bounds = sr;
            if (!stripShown) { strip.Show(); stripShown = true; }

            // The marks: over the window and its pop-ups, only while live and with a mark to show.
            bool wantLayer = Live && marks.Count > 0;
            if (wantLayer) {
                Native.RECT area = ext;
                foreach (var p in popupRects) area = Native.RECT.Union(area, p);
                int margin = (int)Math.Ceiling(40 * scale);
                area = new Native.RECT { L = area.L - margin, T = area.T - margin, R = area.R + margin, B = area.B + margin };
                if (marksDirty || !area.Same(layerRect) || scale != layerScale) {
                    bool sizeOnly = !marksDirty && scale == layerScale && area.W == layerRect.W && area.H == layerRect.H;
                    if (sizeOnly && moved) layer.MoveTo(area.L, area.T);
                    else Draw(area, ext, scale);
                    layerRect = area;
                    layerScale = scale;
                    marksDirty = false;
                }
                if (!layerShown) { layer.Show(); layerShown = true; }
            } else if (layerShown) { layer.Hide(); layerShown = false; marksDirty = true; }
            ZOrder();
            if (first || moved) Snap();
        }

        Rectangle StripPlace(Native.RECT ext, float scale) {
            int gap = (int)Math.Round(8 * scale);
            int w = strip.Width, h = strip.Height;
            IntPtr mon = Native.MonitorFromWindow(Target, 0);
            int x = ext.L + (ext.W - w) / 2, y;
            if (mon == IntPtr.Zero) {
                // A window off every screen keeps its strip beside it, off every screen too.
                y = ext.B + gap;
            } else {
                Native.RECT work = Native.WorkArea(mon);
                // Each screen's own width: a strip narrowed on a small screen widens again on a larger one
                // (FitWidth lays out again only when the width changes).
                strip.FitWidth(work.W - 2 * gap);
                w = strip.Width; h = strip.Height; x = ext.L + (ext.W - w) / 2;
                if (ext.B + gap + h <= work.B) y = ext.B + gap;
                else if (ext.T - gap - h >= work.T) y = ext.T - gap - h;
                else y = Math.Max(ext.T, work.T) + gap;
                x = Math.Max(work.L + gap, Math.Min(work.R - gap - w, x));
            }
            return new Rectangle(x, y, w, h);
        }

        /** Both windows sit just above the program's highest window: anything that covers it covers them. */
        void ZOrder() {
            IntPtr top = Target;
            var popups = new HashSet<IntPtr>(Native.PopupsOf(Target, pid, tid, lastExt));
            int steps = 0;
            for (IntPtr h = Native.GetWindow(Target, Native.GW_HWNDPREV); h != IntPtr.Zero && steps < 400; h = Native.GetWindow(h, Native.GW_HWNDPREV), steps++) {
                if (popups.Contains(h)) top = h;
            }
            bool topmost = (Native.GetWindowLong(top, Native.GWL_EXSTYLE) & Native.WS_EX_TOPMOST) != 0;
            IntPtr above = Native.GetWindow(top, Native.GW_HWNDPREV);
            IntPtr lh = layer.Handle, sh = strip.Handle;
            while (above == lh || above == sh) above = Native.GetWindow(above, Native.GW_HWNDPREV);
            // Already in place: the first window below ours that is not ours is the program's.
            IntPtr below = Native.GetWindow(lh, Native.GW_HWNDNEXT);
            while (below == sh) below = Native.GetWindow(below, Native.GW_HWNDNEXT);
            bool ourTopmost = (Native.GetWindowLong(lh, Native.GWL_EXSTYLE) & Native.WS_EX_TOPMOST) != 0;
            if (below == top && ourTopmost == topmost) return;
            uint f = Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE | Native.SWP_NOOWNERZORDER;
            IntPtr after;
            if (topmost) after = new IntPtr(-1);
            else {
                if (ourTopmost) { Native.SetWindowPos(lh, new IntPtr(-2), 0, 0, 0, 0, f); Native.SetWindowPos(sh, new IntPtr(-2), 0, 0, 0, 0, f); }
                after = above == IntPtr.Zero ? IntPtr.Zero : above;
            }
            Native.SetWindowPos(sh, after, 0, 0, 0, 0, f);
            Native.SetWindowPos(lh, after, 0, 0, 0, 0, f);
        }

        void Draw(Native.RECT area, Native.RECT ext, float scale) {
            if (layerBitmap != null) layerBitmap.Dispose();
            layerBitmap = new Bitmap(Math.Max(1, area.W), Math.Max(1, area.H), PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(layerBitmap)) {
                g.Clear(Color.Transparent);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                float ox = ext.L - area.L, oy = ext.T - area.T;
                foreach (var m in marks) Ink.Draw(g, m, ox, oy, scale, area.W, area.H);
            }
            layer.PaintWith(layerBitmap, area.L, area.T);
        }

        // -- snapshots for the gates (tools/live-helper-gates.mjs), never in use --

        public void Snap() {
            if (snaps == null || stopped) return;
            try {
                if (layerBitmap != null) Save(layerBitmap, "overlay.png");
                using (var b = strip.Render()) Save(b, "strip.png");
                var ext = Native.Ext(Target);
                Rectangle sb = strip.Bounds;
                var list = new List<object>();
                foreach (var m in marks) list.Add(J.Obj("id", m.Id, "kind", m.Kind, "anchored", m.Element != null));
                var geo = J.Obj(
                    "target", J.Obj("x", ext.L, "y", ext.T, "w", ext.W, "h", ext.H),
                    "overlay", J.Obj("x", layerRect.L, "y", layerRect.T, "w", layerRect.W, "h", layerRect.H, "shown", layerShown),
                    "strip", J.Obj("x", sb.X, "y", sb.Y, "w", sb.Width, "h", sb.Height, "shown", stripShown),
                    "onScreen", Native.MonitorFromRect(new Native.RECT { L = sb.Left, T = sb.Top, R = sb.Right, B = sb.Bottom }, 0) != IntPtr.Zero,
                    "overlayHwnd", layer.Handle.ToInt64().ToString(), "stripHwnd", strip.Handle.ToInt64().ToString(), "keyHwnd", strip.Handle.ToInt64().ToString(),
                    "scale", Native.ScaleOf(Target), "state", state, "marks", list);
                string tmp = Path.Combine(snaps, "geometry.json.tmp"), dst = Path.Combine(snaps, "geometry.json");
                File.WriteAllText(tmp, new JavaScriptSerializer().Serialize(geo));
                if (File.Exists(dst)) File.Delete(dst);
                File.Move(tmp, dst);
            } catch (Exception e) { Wire.Log("snapshot failed: " + e.GetType().Name); }
        }

        void Save(Bitmap b, string name) {
            string tmp = Path.Combine(snaps, name + ".tmp"), dst = Path.Combine(snaps, name);
            b.Save(tmp, ImageFormat.Png);
            if (File.Exists(dst)) File.Delete(dst);
            File.Move(tmp, dst);
        }
    }

    // ------------------------------------------------------------------------
    // The marks, drawn as the page draws them (src/components/live/MarksLayer.tsx).

    static class Ink {
        static readonly Color InkColor = Color.FromArgb(255, 0xff, 0x2d, 0x8a);
        static readonly Color Rim = Color.FromArgb(179, 15, 23, 42);
        static readonly Color LabelColor = Color.FromArgb(255, 0xd1, 0x14, 0x5f);

        public static void Draw(Graphics g, Mark m, float ox, float oy, float s, int w, int h) {
            if (m.Kind == "ring") {
                float pad = 6 * s;
                var r = new RectangleF((float)Math.Min(m.X0, m.X1) + ox - pad, (float)Math.Min(m.Y0, m.Y1) + oy - pad,
                    (float)Math.Abs(m.X1 - m.X0) + 2 * pad, (float)Math.Abs(m.Y1 - m.Y0) + 2 * pad);
                using (var path = Rounded(r, 10 * s)) {
                    using (var p = new Pen(Rim, 5 * s)) g.DrawPath(p, path);
                    using (var p = new Pen(InkColor, 4 * s)) g.DrawPath(p, path);
                }
            } else if (m.Kind == "point") {
                Circle(g, (float)m.X0 + ox, (float)m.Y0 + oy, s);
            } else if (m.Kind == "arrow") {
                float ax = (float)m.X0 + ox, ay = (float)m.Y0 + oy, bx = (float)m.X1 + ox, by = (float)m.Y1 + oy;
                double len = Math.Sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
                if (len < 2 * s) { Circle(g, bx, by, s); return; }
                double ang = Math.Atan2(by - ay, bx - ax);
                float head = (float)Math.Min(16 * s, len);
                var p1 = new PointF(bx, by);
                var p2 = new PointF((float)(bx - head * Math.Cos(ang - 0.45)), (float)(by - head * Math.Sin(ang - 0.45)));
                var p3 = new PointF((float)(bx - head * Math.Cos(ang + 0.45)), (float)(by - head * Math.Sin(ang + 0.45)));
                var end = new PointF((float)(bx - head * 0.8 * Math.Cos(ang)), (float)(by - head * 0.8 * Math.Sin(ang)));
                using (var p = new Pen(Rim, 8 * s)) { p.StartCap = p.EndCap = LineCap.Round; g.DrawLine(p, ax, ay, end.X, end.Y); }
                using (var p = new Pen(Rim, 4 * s)) { p.LineJoin = LineJoin.Round; g.DrawPolygon(p, new[] { p1, p2, p3 }); }
                using (var b = new SolidBrush(Rim)) g.FillPolygon(b, new[] { p1, p2, p3 });
                using (var p = new Pen(InkColor, 4 * s)) { p.StartCap = p.EndCap = LineCap.Round; g.DrawLine(p, ax, ay, end.X, end.Y); }
                using (var b = new SolidBrush(InkColor)) g.FillPolygon(b, new[] { p1, p2, p3 });
            } else if (m.Kind == "sketch" && m.Strokes != null) {
                // Every rim first, so no line's rim lies over another line's ink.
                Lines(g, m.Strokes, ox, oy, Rim, 5 * s);
                Lines(g, m.Strokes, ox, oy, InkColor, 2.5f * s);
            } else if (m.Kind == "label" && !string.IsNullOrEmpty(m.Text)) {
                float x = (float)m.X0 + ox, y = (float)m.Y0 + oy;
                using (var f = new Font(FontFor(m.Text), 14 * s, FontStyle.Regular, GraphicsUnit.Pixel))
                using (var sf = new StringFormat()) {
                    if (RightToLeft(m.Text)) sf.FormatFlags |= StringFormatFlags.DirectionRightToLeft;
                    float max = 18 * 16 * s;
                    SizeF size = g.MeasureString(m.Text, f, (int)max, sf);
                    float padX = 10 * s, padY = 4 * s;
                    float bw = size.Width + 2 * padX, bh = size.Height + 2 * padY;
                    // Moved left by no more than it lacks on the right, so it stays at its own thing.
                    float lx = Math.Max(2 * s, Math.Min(x, w - bw - 2 * s));
                    var r = new RectangleF(lx, y - bh / 2, bw, bh);
                    using (var path = Rounded(r, 8 * s)) {
                        using (var b = new SolidBrush(LabelColor)) g.FillPath(b, path);
                        using (var p = new Pen(Rim, 2 * s)) g.DrawPath(p, path);
                    }
                    using (var b = new SolidBrush(Color.White)) g.DrawString(m.Text, f, b, new RectangleF(r.X + padX, r.Y + padY, size.Width + 1, size.Height + 1), sf);
                }
            }
        }

        /** All the lines in one stroke of the pen: where two cross, a see-through colour is not laid twice. */
        static void Lines(Graphics g, List<PointF[]> strokes, float ox, float oy, Color color, float width) {
            using (var path = new GraphicsPath())
            using (var p = new Pen(color, width)) {
                p.StartCap = p.EndCap = LineCap.Round;
                p.LineJoin = LineJoin.Round;
                foreach (var one in strokes) {
                    path.StartFigure();
                    path.AddLines(Array.ConvertAll(one, q => new PointF(q.X + ox, q.Y + oy)));
                }
                g.DrawPath(p, path);
            }
        }

        static void Circle(Graphics g, float x, float y, float s) {
            float r = 15 * s, outer = 22 * s;
            using (var p = new Pen(Color.FromArgb(140, InkColor), 3 * s)) g.DrawEllipse(p, x - outer, y - outer, 2 * outer, 2 * outer);
            using (var p = new Pen(Rim, 5 * s)) g.DrawEllipse(p, x - r, y - r, 2 * r, 2 * r);
            using (var p = new Pen(InkColor, 4 * s)) g.DrawEllipse(p, x - r, y - r, 2 * r, 2 * r);
        }

        public static GraphicsPath Rounded(RectangleF r, float radius) {
            var path = new GraphicsPath();
            float d = Math.Min(2 * radius, Math.Min(r.Width, r.Height));
            if (d <= 0) { path.AddRectangle(r); return path; }
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        /** GDI+ does not fall back to another font for a script Segoe UI lacks; these are Windows' own UI fonts. */
        public static string FontFor(string text) {
            foreach (char c in text) {
                if (c >= 0x3040 && c <= 0x30ff) return "Yu Gothic UI";
                if (c >= 0xac00 && c <= 0xd7af) return "Malgun Gothic";
                if (c >= 0x4e00 && c <= 0x9fff) return "Microsoft YaHei UI";
                if (c >= 0x0e00 && c <= 0x0e7f) return "Leelawadee UI";
                if (c >= 0x0900 && c <= 0x097f) return "Nirmala UI";
            }
            return "Segoe UI";
        }

        /** Written right to left when its first letter is Hebrew or Arabic script, as a browser's dir=auto reads it. */
        public static bool RightToLeft(string text) {
            foreach (char c in text) {
                if ((c >= 0x0590 && c <= 0x08ff) || (c >= 0xfb1d && c <= 0xfdff) || (c >= 0xfe70 && c <= 0xfeff)) return true;
                if (char.IsLetter(c)) return false;
            }
            return false;
        }
    }

    /** The marks' window: as big as the watched window and its pop-ups, see-through, clicks go through it. */
    sealed class MarkLayer : Form {
        public MarkLayer() {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            Text = "";
        }
        bool layered;
        protected override CreateParams CreateParams {
            get {
                var cp = base.CreateParams;
                cp.Style = unchecked((int)0x80000000);
                cp.ExStyle |= Native.WS_EX_TRANSPARENT | Native.WS_EX_NOACTIVATE | Native.WS_EX_TOOLWINDOW;
                if (layered) cp.ExStyle |= Native.WS_EX_LAYERED;
                return cp;
            }
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        // Left out of every capture, then made layered: Windows refuses the first for a window that is
        // already layered and drawn with UpdateLayeredWindow (error 8), and keeps it across the second.
        protected override void OnHandleCreated(EventArgs e) {
            base.OnHandleCreated(e);
            if (!Native.SetWindowDisplayAffinity(Handle, Native.WDA_EXCLUDEFROMCAPTURE)) Wire.Log("marks: not left out of capture (" + Marshal.GetLastWin32Error() + ")");
            layered = true;
            Native.SetWindowLong(Handle, Native.GWL_EXSTYLE, Native.GetWindowLong(Handle, Native.GWL_EXSTYLE) | Native.WS_EX_LAYERED);
        }
        protected override void OnPaintBackground(PaintEventArgs e) { }
        protected override void WndProc(ref Message m) {
            if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; }
            if (m.Msg == 0x84) { m.Result = new IntPtr(-1); return; }
            base.WndProc(ref m);
        }
        public void MoveTo(int x, int y) {
            Native.SetWindowPos(Handle, IntPtr.Zero, x, y, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
        }
        public void PaintWith(Bitmap bmp, int x, int y) {
            IntPtr hbmp = bmp.GetHbitmap(Color.FromArgb(0));
            IntPtr mem = Native.CreateCompatibleDC(IntPtr.Zero);
            IntPtr old = Native.SelectObject(mem, hbmp);
            var pt = new Native.POINT { X = x, Y = y };
            var size = new Native.SIZE { W = bmp.Width, H = bmp.Height };
            var src = new Native.POINT();
            var blend = new Native.BLENDFUNCTION { Op = 0, Flags = 0, Alpha = 255, Format = 1 };
            Native.UpdateLayeredWindow(Handle, IntPtr.Zero, ref pt, ref size, mem, ref src, 0, ref blend, 2);
            Native.SelectObject(mem, old);
            Native.DeleteObject(hbmp);
            Native.DeleteDC(mem);
        }
    }

    // ------------------------------------------------------------------------
    // The strip beside the window: what is happening, the teacher's words, and Pause, Mute, End in the
    // order the page has them.

    sealed class Strip : Form {
        readonly Dictionary<string, string> labels;
        readonly string app;
        readonly bool rtl, dark;
        readonly Color accent, accentText;
        readonly StripButton pause, mute, end;
        public Action<string> Pressed;
        public Action Hotkey;
        public string KeyName;
        string state = "connecting", caption = "";
        bool link, muted, paused, held;
        float scale = 1;
        int fitWidth = int.MaxValue;
        Font statusFont, lineFont, buttonFont;

        public Strip(Dictionary<string, string> labels, Dictionary<string, object> look, string app) {
            this.labels = labels;
            this.app = app;
            dark = J.Str(look, "theme") == "dark";
            rtl = J.Str(look, "dir") == "rtl";
            accent = ParseColor(J.Str(look, "accent"), Color.FromArgb(3, 105, 161));
            accentText = Contrast(Color.White, accent) >= 4.5 ? Color.White : Color.FromArgb(15, 23, 42);
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            Text = L("name");
            AccessibleName = L("name");
            BackColor = Bg;
            DoubleBuffered = true;
            pause = Add("pause");
            mute = Add("mute");
            end = Add("end");
            Rescale(1);
        }

        StripButton Add(string kind) {
            var b = new StripButton(this, kind);
            b.Pressed = () => { if (Pressed != null) Pressed(b.Action); };
            Controls.Add(b);
            return b;
        }

        protected override CreateParams CreateParams {
            get {
                var cp = base.CreateParams;
                cp.Style = unchecked((int)0x80000000);
                cp.ExStyle |= Native.WS_EX_NOACTIVATE | Native.WS_EX_TOOLWINDOW;
                cp.ClassStyle |= 0x20000;
                return cp;
            }
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override void OnHandleCreated(EventArgs e) {
            base.OnHandleCreated(e);
            if (!Native.SetWindowDisplayAffinity(Handle, Native.WDA_EXCLUDEFROMCAPTURE)) Wire.Log("strip: not left out of capture (" + Marshal.GetLastWin32Error() + ")");
            int round = 2;
            Native.DwmSetWindowAttribute(Handle, 33, ref round, 4);
        }
        protected override void WndProc(ref Message m) {
            if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; }
            if (m.Msg == 0x312 && m.WParam.ToInt32() == 1) { if (Hotkey != null) Hotkey(); return; }
            base.WndProc(ref m);
        }

        public string L(string key) {
            string s;
            if (labels.TryGetValue(key, out s) && !string.IsNullOrEmpty(s)) return s;
            return key;
        }

        // Colours: the app's slate greys, light or dark as the page is.
        public Color Bg { get { return dark ? Color.FromArgb(30, 41, 59) : Color.White; } }
        public Color Border { get { return dark ? Color.FromArgb(71, 85, 105) : Color.FromArgb(203, 213, 225); } }
        public Color Ink { get { return dark ? Color.FromArgb(241, 245, 249) : Color.FromArgb(15, 23, 42); } }
        public Color Muted { get { return dark ? Color.FromArgb(203, 213, 225) : Color.FromArgb(71, 85, 105); } }
        public Color ButtonInk { get { return dark ? Color.FromArgb(226, 232, 240) : Color.FromArgb(51, 65, 85); } }
        public Color Hover { get { return dark ? Color.FromArgb(51, 65, 85) : Color.FromArgb(241, 245, 249); } }
        public Color Accent { get { return accent; } }
        public Color AccentText { get { return accentText; } }
        public Font ButtonFont { get { return buttonFont; } }
        public float ScaleNow { get { return scale; } }
        public bool Rtl { get { return rtl; } }

        /** Paused because the session came to its spending limit: Resume then allows more, so the strip says it. */
        public bool AtLimit;

        public void SetState(string s, bool link, bool muted, bool pausedHere) {
            state = s;
            this.link = link;
            this.muted = muted;
            paused = pausedHere || s == "paused";
            Relayout();
        }
        public void SetHeld(bool on) { held = on; Invalidate(); }
        public void SetCaption(string text) { caption = text ?? ""; Invalidate(); }
        public void FitWidth(int w) { if (w != fitWidth) { fitWidth = w; Relayout(); } }

        public void Rescale(float s) {
            if (s == scale && statusFont != null) return;
            scale = s;
            if (statusFont != null) { statusFont.Dispose(); lineFont.Dispose(); buttonFont.Dispose(); }
            statusFont = new Font("Segoe UI Semibold", 13 * s, FontStyle.Regular, GraphicsUnit.Pixel);
            lineFont = new Font("Segoe UI", 12 * s, FontStyle.Regular, GraphicsUnit.Pixel);
            buttonFont = new Font("Segoe UI Semibold", 12 * s, FontStyle.Regular, GraphicsUnit.Pixel);
            Relayout();
        }

        int P(float v) { return (int)Math.Round(v * scale); }

        void Relayout() {
            mute.Set(muted ? "unmute" : "mute", false);
            pause.Set(paused ? "resume" : "pause", paused);
            end.Set("end", false);
            var buttons = new[] { pause, mute, end };
            // Each button as wide as the longer of its two words, and the strip as wide as its longest
            // status: nothing on it moves or resizes when a state changes.
            var words = new[] { new[] { "pause", "resume" }, new[] { "mute", "unmute" }, new[] { "end" } };
            int h = P(52), bh = P(32), gap = P(8), edge = P(10);
            int total = 0;
            for (int i = 0; i < buttons.Length; i++) {
                int bw = P(64);
                foreach (var k in words[i]) bw = Math.Max(bw, TextRenderer.MeasureText(L(k), buttonFont, Size.Empty, TextFormatFlags.NoPadding).Width + P(28));
                buttons[i].Size = new Size(bw, bh);
                total += bw;
            }
            total += gap * (buttons.Length - 1);
            int textNeed = 0;
            foreach (var s in new[] { L("connecting"), L("live").Replace("{app}", app), L("reconnecting"), L("held"), L("paused"), L("limit") })
                textNeed = Math.Max(textNeed, TextRenderer.MeasureText(s, statusFont, Size.Empty, TextFormatFlags.NoPadding).Width);
            textNeed += P(32) + P(12);
            int w = Math.Min(fitWidth, Math.Max(P(560), Math.Min(P(760), total + edge + textNeed)));
            Size = new Size(w, h);
            int x = w - edge - total;
            foreach (var b in buttons) {
                int bx = rtl ? w - x - b.Width : x;
                b.Location = new Point(bx, (h - bh) / 2);
                x += b.Width + gap;
            }
            Invalidate(true);
        }

        string Status() {
            if (held && state == "live" && !paused) return L("held");
            if (paused) return L(AtLimit ? "limit" : "paused");
            if (state == "live" && !link) return L("reconnecting");
            if (state == "live") return L("live").Replace("{app}", app);
            return L("connecting");
        }

        string Line() {
            if (paused || state != "live") return "";
            if (held) return "";
            // Muted, the window is still shared: the status says so, and the line under it says the microphone is off.
            if (muted) return L("muted");
            if (caption.Length > 0) return caption;
            if (KeyName != null) return L("keyHint").Replace("{key}", KeyName);
            return "";
        }

        Color Dot() {
            if (paused || held) return Color.FromArgb(245, 158, 11);
            if (state == "live" && link) return Color.FromArgb(16, 185, 129);
            return Color.FromArgb(148, 163, 184);
        }

        protected override void OnPaint(PaintEventArgs e) { PaintStrip(e.Graphics, false); }

        /** The strip as it shows, buttons included, for the gates' pictures. Each button paints into a
         *  picture of its own size, as it does on the screen, and that is laid on the strip: a button
         *  clears its whole surface first, and its text ignores a moved origin. */
        public Bitmap Render() {
            var b = new Bitmap(Math.Max(1, Width), Math.Max(1, Height), PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(b)) {
                PaintStrip(g, true);
                foreach (Control c in Controls) {
                    var sb = c as StripButton;
                    if (sb == null || sb.Width < 1 || sb.Height < 1) continue;
                    using (var one = new Bitmap(sb.Width, sb.Height, PixelFormat.Format24bppRgb)) {
                        using (var bg = Graphics.FromImage(one)) sb.PaintOn(bg);
                        g.DrawImageUnscaled(one, sb.Left, sb.Top);
                    }
                }
            }
            return b;
        }

        void PaintStrip(Graphics g, bool whole) {
            g.Clear(Bg);
            using (var p = new Pen(Border, Math.Max(1, P(1)))) g.DrawRectangle(p, 0, 0, Width - 1, Height - 1);
            int dot = P(8), x0 = P(16), textX = P(32);
            int buttonsEdge = rtl ? (mute.Right > 0 ? Math.Max(mute.Right, Math.Max(pause.Right, end.Right)) : 0) : Math.Min(mute.Left, Math.Min(pause.Left, end.Left));
            int textW = rtl ? (Width - textX) - buttonsEdge - P(12) : buttonsEdge - P(12) - textX;
            string status = Status(), line = Line();
            int statusH = TextRenderer.MeasureText(g, "Ag", statusFont, Size.Empty, TextFormatFlags.NoPadding).Height;
            int lineH = TextRenderer.MeasureText(g, "Ag", lineFont, Size.Empty, TextFormatFlags.NoPadding).Height;
            int top = line.Length > 0 ? (Height - statusH - lineH - P(2)) / 2 : (Height - statusH) / 2;
            int dotY = top + (statusH - dot) / 2;
            int dotX = rtl ? Width - x0 - dot : x0;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (var b = new SolidBrush(Dot())) g.FillEllipse(b, dotX, dotY, dot, dot);
            g.SmoothingMode = SmoothingMode.None;
            var flags = TextFormatFlags.NoPadding | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix;
            if (rtl) flags |= TextFormatFlags.Right | TextFormatFlags.RightToLeft;
            int tx = rtl ? buttonsEdge + P(12) : textX;
            if (textW < P(40)) return;
            TextRenderer.DrawText(g, status, statusFont, new Rectangle(tx, top, textW, statusH + P(2)), Ink, Bg, flags | TextFormatFlags.EndEllipsis);
            if (line.Length > 0) {
                // The teacher's words read in their own direction (an English sentence in an Arabic strip
                // keeps its full stop at its end), aligned with the strip.
                var lineFlags = TextFormatFlags.NoPadding | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix;
                if (rtl) lineFlags |= TextFormatFlags.Right;
                bool words = caption.Length > 0 && line == caption;
                if (words ? global::Terramentor.LiveHelper.Ink.RightToLeft(line) : rtl) lineFlags |= TextFormatFlags.RightToLeft;
                string fit = FitTail(g, line, lineFont, textW);
                TextRenderer.DrawText(g, fit, lineFont, new Rectangle(tx, top + statusH + P(2), textW, lineH + P(2)), Muted, Bg, lineFlags);
            }
        }

        /** The end of the teacher's words that fits, with an ellipsis where it was cut: the newest words show.
         *  The cut moves on to the next whole word; a language written without spaces is cut where it fits. */
        static string FitTail(Graphics g, string text, Font f, int width) {
            text = text.Replace('\n', ' ').Replace('\r', ' ');
            var flags = TextFormatFlags.NoPadding | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix;
            if (TextRenderer.MeasureText(g, text, f, Size.Empty, flags).Width <= width) return text;
            int lo = 0, hi = text.Length;
            while (lo < hi) {
                int mid = (lo + hi) / 2;
                string t = "…" + text.Substring(mid).TrimStart();
                if (TextRenderer.MeasureText(g, t, f, Size.Empty, flags).Width <= width) hi = mid; else lo = mid + 1;
            }
            int cut = Math.Min(lo, text.Length);
            if (cut > 0 && cut < text.Length && text[cut - 1] != ' ') {
                int space = text.IndexOf(' ', cut);
                if (space >= 0 && space - cut <= 24 && space + 1 < text.Length) cut = space + 1;
            }
            return "…" + text.Substring(cut).TrimStart();
        }

        static Color ParseColor(string hex, Color fallback) {
            if (hex == null || hex.Length != 7 || hex[0] != '#') return fallback;
            try { return Color.FromArgb(Convert.ToInt32(hex.Substring(1, 2), 16), Convert.ToInt32(hex.Substring(3, 2), 16), Convert.ToInt32(hex.Substring(5, 2), 16)); } catch (Exception) { return fallback; }
        }
        static double Luminance(Color c) {
            Func<double, double> ch = v => { v /= 255.0; return v <= 0.03928 ? v / 12.92 : Math.Pow((v + 0.055) / 1.055, 2.4); };
            return 0.2126 * ch(c.R) + 0.7152 * ch(c.G) + 0.0722 * ch(c.B);
        }
        static double Contrast(Color a, Color b) {
            double la = Luminance(a), lb = Luminance(b);
            return (Math.Max(la, lb) + 0.05) / (Math.Min(la, lb) + 0.05);
        }
    }

    /** A button on the strip: drawn by the strip, never takes the focus, and a screen reader can press it. */
    sealed class StripButton : Control {
        readonly Strip strip;
        public string Action;
        public Action Pressed;
        bool primary, hover, down;

        public StripButton(Strip strip, string action) {
            this.strip = strip;
            Action = action;
            SetStyle(ControlStyles.Selectable, false);
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
            TabStop = false;
            Set(action, false);
        }

        public void Set(string action, bool primary) {
            Action = action;
            this.primary = primary;
            Text = strip.L(action);
            AccessibleName = Text;
            AccessibleRole = AccessibleRole.PushButton;
            Invalidate();
        }

        public void Press() { if (Pressed != null) Pressed(); }

        protected override AccessibleObject CreateAccessibilityInstance() { return new Accessible(this); }

        sealed class Accessible : ControlAccessibleObject {
            readonly StripButton button;
            public Accessible(StripButton b) : base(b) { button = b; }
            public override AccessibleRole Role { get { return AccessibleRole.PushButton; } }
            public override string Name { get { return button.Text; } set { } }
            public override string DefaultAction { get { return "Press"; } }
            public override void DoDefaultAction() { button.Press(); }
        }

        protected override void WndProc(ref Message m) {
            if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; }
            base.WndProc(ref m);
        }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; down = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { down = true; Invalidate(); } base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) {
            bool was = down;
            down = false;
            Invalidate();
            base.OnMouseUp(e);
            if (was && e.Button == MouseButtons.Left && ClientRectangle.Contains(e.Location)) Press();
        }
        protected override void OnPaint(PaintEventArgs e) { PaintOn(e.Graphics); }

        public void PaintOn(Graphics g) {
            g.Clear(strip.Bg);
            float s = strip.ScaleNow;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
            using (var path = Ink.Rounded(r, 6 * s)) {
                if (primary) {
                    Color fill = down ? ControlPaint.Dark(strip.Accent, 0.05f) : strip.Accent;
                    using (var b = new SolidBrush(fill)) g.FillPath(b, path);
                } else {
                    if (hover || down) using (var b = new SolidBrush(strip.Hover)) g.FillPath(b, path);
                    using (var p = new Pen(strip.Border, Math.Max(1, (float)Math.Round(s)))) g.DrawPath(p, path);
                }
            }
            g.SmoothingMode = SmoothingMode.None;
            Color ink = primary ? strip.AccentText : strip.ButtonInk;
            Color back = primary ? strip.Accent : (hover || down ? strip.Hover : strip.Bg);
            var flags = TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;
            if (strip.Rtl) flags |= TextFormatFlags.RightToLeft;
            TextRenderer.DrawText(g, Text, strip.ButtonFont, new Rectangle(0, 0, Width, Height), ink, back, flags);
        }
    }

    // ------------------------------------------------------------------------
    // Pictures of the window and its pop-ups, twice a second, only what changed.

    sealed class FrameGeo {
        // Where the picture's top left is, from the window's drawn frame, and its size: physical pixels.
        public int N, OffX, OffY, W, H;
    }

    sealed class Capturer {
        const int BeatMs = 500, MaxEdge = 1600, ThumbW = 128, ThumbH = 72, Noise = 10, ReturnBeats = 3, HoldAfterMs = 1500;
        readonly IntPtr target;
        readonly uint pid, tid;
        readonly Wire wire;
        volatile bool sending;
        /** Whether pictures may go. Set under the lock a picture is sent under: once set off, no picture
         *  follows on the wire, so a pause told to the server after it is never overtaken by one. */
        public bool Sending { get { return sending; } set { lock (sendGate) sending = value; } }
        public volatile int Epoch;
        public Action<bool> Held;
        public Action GoneAt;
        volatile bool whole = true, stop;
        volatile IntPtr focusEvent;
        readonly AutoResetEvent wake = new AutoResetEvent(false);
        readonly object sendGate = new object();
        readonly object geoLock = new object();
        readonly List<FrameGeo> geos = new List<FrameGeo>();
        Thread thread;
        bool held;
        /** The last look at the focus could not tell whether it is in a password field. */
        bool unsure;
        /** UI Automation's last answer, with the program in front: its focus is on a password field. */
        bool uiaPassword;
        DateTime releaseAt = DateTime.MaxValue;
        int n;
        byte[] lastThumb, beforeThumb;
        int back;
        Bitmap lastMain;
        /** The window's frame when `lastMain` was taken: a picture of another size is never pasted into it. */
        Native.RECT lastMainExt;
        /** The pixels' size of the last frame taken, and the window frame's size it was taken at. */
        int pairPxW, pairPxH, pairExtW, pairExtH;
        /** Until when a frame that does not fit the window's size now is taken for one captured before a
         *  resize; past it, the two sizes are paired again (a new DPI moves the border, and a window whose
         *  capture never follows its frame still sends). */
        DateTime staleUntil = DateTime.MaxValue;
        /** The window was minimised or hidden at the last look: shown again, it is sent whole. */
        bool wasHidden;
        IDirect3DDevice device;
        GraphicsCaptureItem item;
        Direct3D11CaptureFramePool pool;
        GraphicsCaptureSession session;
        Windows.Graphics.SizeInt32 poolSize;
        Windows.Storage.Streams.Buffer pixels;
        byte[] px;
        static readonly ImageCodecInfo JpegCodec = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.FormatID == ImageFormat.Jpeg.Guid);

        public Capturer(IntPtr target, uint pid, uint tid, Wire wire) {
            this.target = target; this.pid = pid; this.tid = tid; this.wire = wire;
        }

        public bool Start() {
            bool ok = false;
            var started = new ManualResetEvent(false);
            thread = new Thread(() => {
                try {
                    if (!GraphicsCaptureSession.IsSupported()) throw new NotSupportedException();
                    device = D3D.MakeDevice();
                    item = D3D.ItemFor(target);
                    var ext = Native.Ext(target);
                    poolSize = new Windows.Graphics.SizeInt32 { Width = Math.Max(1, ext.W), Height = Math.Max(1, ext.H) };
                    pool = Direct3D11CaptureFramePool.CreateFreeThreaded(device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, poolSize);
                    session = pool.CreateCaptureSession(item);
                    session.StartCapture();
                    ok = true;
                } catch (Exception e) { Wire.Log("capture could not start: " + e.GetType().Name); }
                started.Set();
                if (ok) Loop();
                Dispose();
            });
            thread.IsBackground = true;
            thread.Name = "capture";
            thread.SetApartmentState(ApartmentState.MTA);
            thread.Start();
            started.WaitOne(5000);
            return ok;
        }

        /** Once this returns, the capture writes nothing more: a picture or hold it was about to send stays here. */
        public void Stop() { lock (sendGate) stop = true; wake.Set(); }
        public void RequestWhole() { whole = true; wake.Set(); }

        /** What the capture tells the server, only while it runs (Stop takes the same lock). */
        bool Tell(Dictionary<string, object> msg) {
            lock (sendGate) {
                if (stop) return false;
                wire.Send(msg);
                return true;
            }
        }
        public void FocusMoved(IntPtr to) { focusEvent = to; wake.Set(); }

        bool Hidden() { return Native.IsIconic(target) || !Native.IsWindowVisible(target); }

        /** Where picture `num` lay, or the newest one. `forgotten`: it is so old that a place on it can no longer be told. */
        public FrameGeo GeoFor(int num, out bool forgotten) {
            // Both answers under one lock: the capture thread may drop the oldest between two.
            lock (geoLock) {
                forgotten = num > 0 && geos.Count > 0 && num < geos[0].N;
                for (int i = geos.Count - 1; i >= 0; i--) if (geos[i].N == num) return geos[i];
                return geos.Count > 0 ? geos[geos.Count - 1] : null;
            }
        }

        void Loop() {
            DateTime next = DateTime.UtcNow;
            while (!stop) {
                int ms = (int)Math.Max(0, Math.Min(BeatMs, (next - DateTime.UtcNow).TotalMilliseconds));
                wake.WaitOne(ms);
                if (stop) break;
                if (!Native.IsWindow(target)) { if (GoneAt != null) GoneAt(); break; }
                try { CheckHold(); } catch (Exception) { }
                // Hidden (not only minimised): the learner sees nothing of it, so neither does the teacher.
                // Shown again, it goes whole, even if nothing in it changed.
                bool hidden = Hidden();
                if (hidden) wasHidden = true;
                else if (wasHidden) { wasHidden = false; whole = true; }
                bool due = DateTime.UtcNow >= next;
                if (!due && !(whole && Sending)) continue;
                if (due) next = DateTime.UtcNow.AddMilliseconds(BeatMs);
                if (!Sending || held || unsure || hidden) continue;
                try { Beat(); } catch (Exception e) { Wire.Log("a picture failed: " + e.GetType().Name); }
            }
        }

        /** A password field with the focus holds the pictures, until 1.5 s after the focus is seen to have
         *  left it. A look that cannot tell (UI Automation gave no answer) is not a no: pictures wait for the
         *  next look that can, and a hold is not let go on it. */
        void CheckHold() {
            bool? pw = PasswordFocused();
            bool wasUnsure = unsure;
            unsure = pw == null;
            if (unsure && !wasUnsure) Wire.Log("the focus could not be read: pictures wait until it can");
            if (pw == true) {
                releaseAt = DateTime.MaxValue;
                if (!held) { held = true; Tell(J.Obj("t", "held", "on", true)); if (Held != null) Held(true); Wire.Log("held: a password field has the focus"); }
            } else if (pw == null) {
                if (held) releaseAt = DateTime.MaxValue;
            } else if (held) {
                if (releaseAt == DateTime.MaxValue) releaseAt = DateTime.UtcNow.AddMilliseconds(HoldAfterMs);
                else if (DateTime.UtcNow >= releaseAt) {
                    held = false;
                    releaseAt = DateTime.MaxValue;
                    whole = true;
                    Tell(J.Obj("t", "held", "on", false));
                    if (Held != null) Held(false);
                }
            }
        }

        // The control with the program's focus: Windows names it while the program is in front; behind
        // another window it names none, so the control the program last moved its focus to stands in
        // (a password field typed into a moment ago stays held until the focus leaves it). A field only
        // UI Automation knows as one (no native password style) cannot be asked about from behind: a
        // hold it set stays until the program is in front again and says its focus has left it.
        bool? PasswordFocused() {
            var info = new Native.GUITHREADINFO();
            info.cbSize = Marshal.SizeOf(typeof(Native.GUITHREADINFO));
            IntPtr focus = Native.GetGUIThreadInfo(tid, ref info) ? info.hwndFocus : IntPtr.Zero;
            if (focus == IntPtr.Zero) { IntPtr last = focusEvent; if (last != IntPtr.Zero && Native.IsWindow(last)) focus = last; }
            if (focus != IntPtr.Zero) {
                int style = Native.GetWindowLong(focus, Native.GWL_STYLE);
                if (Native.ClassOf(focus).IndexOf("edit", StringComparison.OrdinalIgnoreCase) >= 0 && (style & 0x20) != 0) return true;
            }
            // A Store app's frame is ApplicationFrameHost's; its password fields are the app's own process.
            uint content = Native.ContentPid(target, pid);
            uint fgPid;
            IntPtr fg = Native.GetForegroundWindow();
            Native.GetWindowThreadProcessId(fg, out fgPid);
            if (fgPid != pid && fgPid != content) return held && uiaPassword;
            try {
                var el = AutomationElement.FocusedElement;
                if (el == null) return null;
                int by = el.Current.ProcessId;
                // The focus already moved on to another program: that says nothing of whether this one
                // left its password field, so a hold it set stays.
                if (by != (int)pid && by != (int)content) return held && uiaPassword;
                uiaPassword = el.Current.IsPassword;
                return uiaPassword;
            } catch (Exception) { return null; }
        }

        void Beat() {
            int epoch = Epoch;
            var ext = Native.Ext(target);
            var fresh = Grab();
            if (fresh != null) {
                // A capture's pixels differ from the window's frame by a fixed border (at one DPI). A frame
                // that does not show the border of the last one taken is of another size than the window
                // has now: queued before a resize, however many came since. Not taken; one at the size
                // the window has now comes next.
                bool fits = pairExtW == 0 || (fresh.Width - ext.W == pairPxW - pairExtW && fresh.Height - ext.H == pairPxH - pairExtH);
                if (!fits) {
                    if (staleUntil == DateTime.MaxValue) staleUntil = DateTime.UtcNow.AddMilliseconds(2000);
                    if (DateTime.UtcNow < staleUntil) { fresh.Dispose(); fresh = null; }
                }
            }
            if (fresh != null) {
                if (lastMain != null) lastMain.Dispose();
                lastMain = fresh;
                lastMainExt = ext;
                pairPxW = fresh.Width; pairPxH = fresh.Height; pairExtW = ext.W; pairExtH = ext.H;
                staleUntil = DateTime.MaxValue;
            }
            if (lastMain == null) return;
            // Resized since the last picture and no new one yet: the old pixels would go out at the new
            // size, padded with black, and marks placed by it. The next capture comes at the new size.
            if (lastMainExt.W != ext.W || lastMainExt.H != ext.H) return;
            var popups = Native.PopupsOf(target, pid, tid, ext);
            var rects = Native.PopupRects(popups);
            Native.RECT union = ext;
            foreach (var r in rects) union = Native.RECT.Union(union, r);
            if (union.W > 4096 || union.H > 4096) { union = ext; popups.Clear(); rects.Clear(); }
            using (var canvas = new Bitmap(Math.Max(1, union.W), Math.Max(1, union.H), PixelFormat.Format24bppRgb)) {
                using (var g = Graphics.FromImage(canvas)) {
                    g.Clear(Color.Black);
                    g.DrawImageUnscaled(lastMain, ext.L - union.L, ext.T - union.T);
                    // Listed from the top of the Z-order down: the lowest is drawn first, so the topmost is on top.
                    for (int i = popups.Count - 1; i >= 0; i--) {
                        using (var pb = Native.PrintWin(popups[i], rects[i])) if (pb != null) g.DrawImageUnscaled(pb, rects[i].L - union.L, rects[i].T - union.T);
                    }
                }
                byte[] thumb = Thumb(canvas);
                bool force = whole;
                if (!force && !ToSend(thumb)) return;
                int w, h;
                byte[] jpeg = Jpeg(canvas, out w, out h);
                int num = ++n;
                lock (geoLock) {
                    geos.Add(new FrameGeo { N = num, OffX = union.L - ext.L, OffY = union.T - ext.T, W = union.W, H = union.H });
                    // (A sketch may take 30 seconds.)
                    if (geos.Count > 64) geos.RemoveAt(0);
                }
                Sent(thumb);
                whole = false;
                // A password field may have taken the focus while it was made: looked at again first.
                try { CheckHold(); } catch (Exception) { }
                // Paused, held, unsure of the focus or moved to a new epoch while it was made: never sent.
                // Checked under the lock a pause takes, so a pause cannot slip in between check and send.
                var msg = J.Obj("t", "frame", "epoch", epoch, "n", num, "w", w, "h", h, "jpeg", Convert.ToBase64String(jpeg));
                lock (sendGate) {
                    if (stop || !sending || held || unsure || epoch != Epoch || Hidden()) { whole = true; return; }
                    wire.Send(msg);
                }
            }
        }

        /** The newest picture the capture made since the last beat, or null if the window did not change. */
        Bitmap Grab() {
            Direct3D11CaptureFrame newest = null;
            while (true) {
                var f = pool.TryGetNextFrame();
                if (f == null) break;
                if (newest != null) newest.Dispose();
                newest = f;
            }
            if (newest == null) return null;
            using (newest) {
                var content = newest.ContentSize;
                // A frame of another size than the pool's was captured across a resize: the pool is made
                // again at the new size, and this frame, still of the old pixels, is not used. The next one is.
                if (content.Width != poolSize.Width || content.Height != poolSize.Height) {
                    poolSize = content;
                    pool.Recreate(device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, content);
                    return null;
                }
                var op = SoftwareBitmap.CreateCopyFromSurfaceAsync(newest.Surface);
                var done = new ManualResetEvent(false);
                op.Completed = (o, s) => done.Set();
                // A copy still running after 3 s is left to finish on its own and never read: it holds its own
                // reference to the surface, the frame goes back to the pool, and its event (kept, not
                // disposed) is set when it ends. A running operation cannot be closed.
                if (!done.WaitOne(3000)) return null;
                done.Dispose();
                try {
                    using (var sb = op.GetResults()) {
                        int sw = sb.PixelWidth, sh = sb.PixelHeight;
                        int w = Math.Min(sw, content.Width), h = Math.Min(sh, content.Height);
                        if (w <= 0 || h <= 0) return null;
                        // The pixels' buffers are kept while the window keeps its size: a 4K window is 33 MB a beat.
                        uint need = (uint)(sw * sh * 4);
                        if (pixels == null || pixels.Capacity != need) pixels = new Windows.Storage.Streams.Buffer(need);
                        sb.CopyToBuffer(pixels);
                        if (px == null || px.Length != pixels.Length) px = new byte[pixels.Length];
                        using (var reader = Windows.Storage.Streams.DataReader.FromBuffer(pixels)) reader.ReadBytes(px);
                        var bmp = new Bitmap(w, h, PixelFormat.Format32bppRgb);
                        var bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppRgb);
                        for (int y = 0; y < h; y++) Marshal.Copy(px, y * sw * 4, bd.Scan0 + y * bd.Stride, w * 4);
                        bmp.UnlockBits(bd);
                        return bmp;
                    }
                } finally { op.Close(); }
            }
        }

        static byte[] Thumb(Bitmap canvas) {
            using (var t = new Bitmap(ThumbW, ThumbH, PixelFormat.Format24bppRgb)) {
                using (var g = Graphics.FromImage(t)) {
                    g.InterpolationMode = InterpolationMode.Bilinear;
                    g.DrawImage(canvas, 0, 0, ThumbW, ThumbH);
                }
                var bd = t.LockBits(new Rectangle(0, 0, ThumbW, ThumbH), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                var out_ = new byte[ThumbW * ThumbH * 3];
                for (int y = 0; y < ThumbH; y++) Marshal.Copy(bd.Scan0 + y * bd.Stride, out_, y * ThumbW * 3, ThumbW * 3);
                t.UnlockBits(bd);
                return out_;
            }
        }

        static bool Changed(byte[] a, byte[] b) {
            if (a == null || a.Length != b.Length) return true;
            for (int i = 0; i < b.Length; i++) if (Math.Abs(a[i] - b[i]) > Noise) return true;
            return false;
        }

        // As the page decides (src/utils/liveCapture.ts pictureToSend): the same as the last picture
        // sent, no; the same as the one before it (a blinking cursor), only once it has held for three
        // beats; anything else, yes.
        bool ToSend(byte[] thumb) {
            if (lastThumb != null && !Changed(lastThumb, thumb)) { back = 0; return false; }
            if (beforeThumb != null && !Changed(beforeThumb, thumb)) return ++back >= ReturnBeats;
            back = 0;
            return true;
        }
        void Sent(byte[] thumb) { beforeThumb = lastThumb; lastThumb = thumb; back = 0; }

        static byte[] Jpeg(Bitmap canvas, out int w, out int h) {
            double s = Math.Min(1.0, (double)MaxEdge / Math.Max(canvas.Width, canvas.Height));
            w = Math.Max(1, (int)Math.Round(canvas.Width * s));
            h = Math.Max(1, (int)Math.Round(canvas.Height * s));
            var p = new EncoderParameters(1);
            p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 80L);
            using (var ms = new MemoryStream()) {
                if (s < 1.0) {
                    using (var small = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
                        using (var g = Graphics.FromImage(small)) {
                            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                            g.DrawImage(canvas, 0, 0, w, h);
                        }
                        small.Save(ms, JpegCodec, p);
                    }
                } else canvas.Save(ms, JpegCodec, p);
                return ms.ToArray();
            }
        }

        void Dispose() {
            try { if (session != null) session.Dispose(); } catch (Exception) { }
            try { if (pool != null) pool.Dispose(); } catch (Exception) { }
            try { if (device != null) device.Dispose(); } catch (Exception) { }
            if (lastMain != null) { lastMain.Dispose(); lastMain = null; }
            pixels = null; px = null;
        }
    }

    static class D3D {
        [ComImport, Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IGraphicsCaptureItemInterop {
            IntPtr CreateForWindow([In] IntPtr window, [In] ref Guid iid);
            IntPtr CreateForMonitor([In] IntPtr monitor, [In] ref Guid iid);
        }
        [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr software, uint flags, IntPtr levels, uint n, uint sdk, out IntPtr device, out int level, out IntPtr ctx);
        [DllImport("d3d11.dll")] static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgi, out IntPtr inspectable);

        public static IDirect3DDevice MakeDevice() {
            IntPtr dev, ctx;
            int lvl;
            int hr = D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out dev, out lvl, out ctx);
            if (hr < 0) hr = D3D11CreateDevice(IntPtr.Zero, 5, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out dev, out lvl, out ctx);
            if (hr < 0) throw new InvalidOperationException("no Direct3D device");
            Guid iidDxgi = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
            IntPtr dxgi;
            Marshal.QueryInterface(dev, ref iidDxgi, out dxgi);
            IntPtr insp;
            hr = CreateDirect3D11DeviceFromDXGIDevice(dxgi, out insp);
            if (hr < 0) throw new InvalidOperationException("no Direct3D device for capture");
            var d = (IDirect3DDevice)Marshal.GetObjectForIUnknown(insp);
            Marshal.Release(insp); Marshal.Release(dxgi); Marshal.Release(ctx); Marshal.Release(dev);
            return d;
        }

        public static GraphicsCaptureItem ItemFor(IntPtr hwnd) {
            var interop = (IGraphicsCaptureItemInterop)WindowsRuntimeMarshal.GetActivationFactory(typeof(GraphicsCaptureItem));
            Guid iid = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
            IntPtr p = interop.CreateForWindow(hwnd, ref iid);
            var item = (GraphicsCaptureItem)Marshal.GetObjectForIUnknown(p);
            Marshal.Release(p);
            return item;
        }
    }

    // ------------------------------------------------------------------------
    // The control under a mark, through UI Automation, only in the watched program.

    static class Uia {
        public sealed class Ask {
            public uint Pid, ContentPid;
            public IntPtr Target;
            public List<IntPtr> Popups;
            public bool Ring;
            // The mark's place was found in the picture, not guessed: only a control that fits it takes it over.
            public bool Exact;
            public double Left, Top, Right, Bottom, WindowArea;
            public string Name;
        }
        public sealed class Found {
            public AutomationElement Element;
            public System.Windows.Rect Rect;
            public string Role, Name;
        }

        static readonly string[] Controls = { "button", "menuitem", "hyperlink", "checkbox", "radiobutton", "tabitem", "listitem", "treeitem", "edit", "combobox", "splitbutton", "slider", "spinner", "dataitem", "headeritem", "menubar", "toolbar", "text", "image" };

        // UI Automation's first call in a process loads its libraries, which can take seconds on a slow
        // computer, and its first call into a program connects to that program. Both are made when a window
        // is watched: the desktop once, and the watched window's own element (its kind, nothing inside it).
        // A lookup shares one time budget with waiting for the first of these, and always keeps LookupMinMs
        // of its own: the server waits two seconds (MARK_WAIT_MS) for a mark's answer.
        static readonly ManualResetEvent ready = new ManualResetEvent(false);
        static int warming;
        const int LookupMinMs = 600;

        public static void Warm(IntPtr target) {
            bool first = Interlocked.Exchange(ref warming, 1) == 0;
            ThreadPool.QueueUserWorkItem(_ => {
                var took = Stopwatch.StartNew();
                try { if (first) GC.KeepAlive(AutomationElement.RootElement.Current.ProcessId); } catch (Exception) { }
                try { GC.KeepAlive(AutomationElement.FromHandle(target).Current.ControlType); } catch (Exception) { }
                if (first) ready.Set();
                if (took.ElapsedMilliseconds > 900) Wire.Log("ui automation took " + took.ElapsedMilliseconds + " ms to ready the window");
            });
        }

        /** The control a mark asks for, or null when none is found within budgetMs (start-up wait included). */
        public static Found FindWithin(Ask a, int budgetMs) {
            var took = Stopwatch.StartNew();
            if (Interlocked.CompareExchange(ref warming, 0, 0) == 0) Warm(a.Target);
            ready.WaitOne(Math.Max(0, budgetMs - LookupMinMs));
            int left = Math.Max(LookupMinMs, budgetMs - (int)took.ElapsedMilliseconds);
            Found found = null;
            var done = new ManualResetEvent(false);
            ThreadPool.QueueUserWorkItem(_ => {
                try { found = Find(a); } catch (Exception) { }
                done.Set();
            });
            if (done.WaitOne(left)) return found;
            Wire.Log("ui automation gave no answer within " + took.ElapsedMilliseconds + " ms: the mark stays where it was put");
            return null;
        }

        static string RoleOf(AutomationElement e) {
            string n = e.Current.ControlType.ProgrammaticName ?? "";
            int dot = n.LastIndexOf('.');
            return (dot >= 0 ? n.Substring(dot + 1) : n).ToLowerInvariant();
        }

        static double Overlap(System.Windows.Rect a, System.Windows.Rect b) {
            var i = System.Windows.Rect.Intersect(a, b);
            if (i.IsEmpty) return 0;
            double inter = i.Width * i.Height, uni = a.Width * a.Height + b.Width * b.Height - inter;
            return uni <= 0 ? 0 : inter / uni;
        }

        static bool SameName(string a, string b) {
            return !string.IsNullOrEmpty(a) && !string.IsNullOrEmpty(b) && string.Equals(a.Trim(), b.Trim(), StringComparison.OrdinalIgnoreCase);
        }

        static Found Make(AutomationElement e, System.Windows.Rect r) {
            return new Found { Element = e, Rect = r, Role = RoleOf(e), Name = e.Current.Name ?? "" };
        }

        /** An element of the watched program, not the whole window, with a place on screen. */
        static bool Usable(AutomationElement e, Ask a, out System.Windows.Rect r) {
            r = System.Windows.Rect.Empty;
            if (e == null) return false;
            int by = e.Current.ProcessId;
            if (by != (int)a.Pid && by != (int)a.ContentPid) return false;
            r = e.Current.BoundingRectangle;
            if (r.IsEmpty || r.Width < 2 || r.Height < 2) return false;
            return r.Width * r.Height < 0.5 * a.WindowArea;
        }

        static readonly uint OwnPid = (uint)Process.GetCurrentProcess().Id;

        /** Whether the watched window, one of its pop-ups, or a mark of ours lying over them is what
         *  shows at this point of the screen. */
        static bool ShowsAt(Ask a, System.Windows.Point p) {
            IntPtr under = Native.WindowFromPoint(new Native.POINT { X = (int)Math.Round(p.X), Y = (int)Math.Round(p.Y) });
            if (under == IntPtr.Zero) return false;
            IntPtr root = Native.GetAncestor(under, 2); // GA_ROOT
            if (root == a.Target || a.Popups.Contains(root)) return true;
            uint by;
            Native.GetWindowThreadProcessId(root, out by);
            return by == OwnPid;
        }

        /** Whether an element found at a point is the watched window's or one of its pop-ups': by the
         *  window it is in, its own or, for one drawn without one (most of a modern program's controls),
         *  that of its nearest ancestor with one. None found: not taken. */
        static bool InWatched(AutomationElement e, Ask a) {
            var walker = TreeWalker.RawViewWalker;
            for (int up = 0; e != null && up < 64; up++) {
                int own;
                try { own = e.Current.NativeWindowHandle; } catch (Exception) { return false; }
                if (own != 0) {
                    IntPtr root = Native.GetAncestor(new IntPtr(own), 2); // GA_ROOT
                    return root == a.Target || a.Popups.Contains(root);
                }
                try { e = walker.GetParent(e); } catch (Exception) { return false; }
            }
            return false;
        }

        /** How much a control and a ring's box must share for the ring to take the control's place. */
        static double Fits(Ask a) { return a.Exact ? 0.6 : 0.25; }

        static Found Find(Ask a) {
            var want = new System.Windows.Rect(new System.Windows.Point(Math.Min(a.Left, a.Right), Math.Min(a.Top, a.Bottom)), new System.Windows.Point(Math.Max(a.Left, a.Right), Math.Max(a.Top, a.Bottom)));
            var centre = new System.Windows.Point((a.Left + a.Right) / 2, (a.Top + a.Bottom) / 2);
            // 1. What is under the mark's centre, or the control it is part of: only when the window or one
            // of its pop-ups shows there, since another window of the same program on top would answer instead.
            AutomationElement at = null;
            if (ShowsAt(a, centre)) try { at = AutomationElement.FromPoint(centre); } catch (Exception) { }
            // Checked again once found: another window of the program may have come in front between the two.
            if (at != null && !InWatched(at, a)) at = null;
            var walker = TreeWalker.ControlViewWalker;
            for (int up = 0; at != null && up < 4; up++) {
                System.Windows.Rect r;
                if (Usable(at, a, out r)) {
                    bool named = SameName(at.Current.Name, a.Name);
                    bool control = Array.IndexOf(Controls, RoleOf(at)) >= 0 && !string.IsNullOrEmpty(at.Current.Name);
                    if (a.Ring ? (named || Overlap(r, want) >= Fits(a)) : (named || (control && !a.Exact && r.Contains(centre)))) return Make(at, r);
                }
                try { at = walker.GetParent(at); } catch (Exception) { at = null; }
                // A provider's logical parent may sit under another window of the program: not this one's.
                if (at != null && !InWatched(at, a)) at = null;
            }
            // 2. The control by the name the teacher gave, nearest the mark, in the window or its pop-ups.
            var roots = new List<IntPtr> { a.Target };
            roots.AddRange(a.Popups);
            if (!string.IsNullOrEmpty(a.Name)) {
                Found best = null;
                double bestD = double.MaxValue;
                foreach (var h in roots) {
                    AutomationElementCollection all;
                    try { all = AutomationElement.FromHandle(h).FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.NameProperty, a.Name.Trim(), PropertyConditionFlags.IgnoreCase)); } catch (Exception) { continue; }
                    foreach (AutomationElement e in all) {
                        System.Windows.Rect r;
                        if (!Usable(e, a, out r)) continue;
                        // One of that name elsewhere in the window is not the one the picture shows here.
                        if (a.Exact && !r.Contains(centre) && !r.IntersectsWith(want)) continue;
                        double dx = (r.Left + r.Right) / 2 - centre.X, dy = (r.Top + r.Bottom) / 2 - centre.Y, d = dx * dx + dy * dy;
                        if (d < bestD) { bestD = d; best = Make(e, r); }
                    }
                }
                if (best != null) return best;
            }
            // 3. For a ring: the control that best matches the box, among the first few hundred.
            if (!a.Ring) return null;
            Found match = null;
            double bestO = Fits(a);
            var cache = new CacheRequest();
            cache.Add(AutomationElement.BoundingRectangleProperty);
            cache.Add(AutomationElement.ProcessIdProperty);
            cache.TreeScope = TreeScope.Element;
            foreach (var h in roots) {
                AutomationElementCollection all;
                try {
                    using (cache.Activate()) all = AutomationElement.FromHandle(h).FindAll(TreeScope.Descendants, Condition.TrueCondition);
                } catch (Exception) { continue; }
                int seen = 0;
                foreach (AutomationElement e in all) {
                    if (++seen > 600) break;
                    System.Windows.Rect r;
                    try { r = (System.Windows.Rect)e.GetCachedPropertyValue(AutomationElement.BoundingRectangleProperty); } catch (Exception) { continue; }
                    if (r.IsEmpty || r.Width * r.Height >= 0.5 * a.WindowArea) continue;
                    // A control another program shows inside this window (an embedded viewer) is not this one's.
                    int by;
                    try { by = (int)e.GetCachedPropertyValue(AutomationElement.ProcessIdProperty); } catch (Exception) { continue; }
                    if (by != (int)a.Pid && by != (int)a.ContentPid) continue;
                    double o = Overlap(r, want);
                    if (o <= bestO) continue;
                    // Scored only once it could be read: one that vanished does not shut out a lesser match.
                    Found made;
                    try { made = Make(e, r); } catch (Exception) { continue; }
                    if (made == null) continue;
                    match = made;
                    bestO = o;
                }
            }
            return match;
        }
    }

    // ------------------------------------------------------------------------

    static class Native {
        public const int GWL_STYLE = -16, GWL_EXSTYLE = -20;
        public const int WS_EX_TOPMOST = 0x8, WS_EX_TRANSPARENT = 0x20, WS_EX_TOOLWINDOW = 0x80, WS_EX_APPWINDOW = 0x40000, WS_EX_LAYERED = 0x80000, WS_EX_NOACTIVATE = 0x8000000;
        public const uint GW_HWNDNEXT = 2, GW_HWNDPREV = 3, GW_OWNER = 4;
        public const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_NOOWNERZORDER = 0x200;
        public const uint WDA_EXCLUDEFROMCAPTURE = 0x11;
        public const uint MOD_ALT = 1, MOD_CONTROL = 2, MOD_SHIFT = 4, MOD_NOREPEAT = 0x4000;
        public const uint WINEVENT_OUTOFCONTEXT = 0, WINEVENT_SKIPOWNPROCESS = 2;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT {
            public int L, T, R, B;
            public int W { get { return R - L; } }
            public int H { get { return B - T; } }
            public bool Same(RECT o) { return L == o.L && T == o.T && R == o.R && B == o.B; }
            public static RECT Union(RECT a, RECT b) { return new RECT { L = Math.Min(a.L, b.L), T = Math.Min(a.T, b.T), R = Math.Max(a.R, b.R), B = Math.Max(a.B, b.B) }; }
            public bool Intersects(RECT o) { return L < o.R && o.L < R && T < o.B && o.T < B; }
        }
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int W, H; }
        [StructLayout(LayoutKind.Sequential, Pack = 1)] public struct BLENDFUNCTION { public byte Op, Flags, Alpha, Format; }
        [StructLayout(LayoutKind.Sequential)]
        public struct GUITHREADINFO {
            public int cbSize, flags;
            public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret;
            public RECT rcCaret;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public int dwFlags; }

        public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
        public delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);

        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc f, IntPtr l);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLengthW(IntPtr h);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string cls, string title);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowLong(IntPtr h, int i);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] public static extern int SetWindowLong(IntPtr h, int i, int v);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowDisplayAffinity(IntPtr h, uint a);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] public static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref POINT pt, ref SIZE size, IntPtr src, ref POINT srcPt, int key, ref BLENDFUNCTION blend, int flags);
        [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
        [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
        [DllImport("user32.dll")] public static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc f, uint pid, uint tid, uint flags);
        [DllImport("user32.dll")] public static extern bool UnhookWinEvent(IntPtr h);
        [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO info);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr MonitorFromRect(ref RECT r, uint flags);
        public static IntPtr MonitorFromRect(RECT r, uint flags) { return MonitorFromRect(ref r, flags); }
        [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO info);
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
        [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
        [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT pt);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
        [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int v, int size);
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr h, int flags, StringBuilder s, ref int size);

        public static void MakeDpiAware() {
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
        }

        public static string Title(IntPtr h) {
            int n = GetWindowTextLengthW(h);
            if (n <= 0) return "";
            var s = new StringBuilder(Math.Min(n, 1024) + 1);
            GetWindowTextW(h, s, s.Capacity);
            return s.ToString();
        }

        public static string ClassOf(IntPtr h) {
            var s = new StringBuilder(256);
            GetClassNameW(h, s, s.Capacity);
            return s.ToString();
        }

        public static bool Cloaked(IntPtr h) {
            int v;
            return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0;
        }

        /** The window as it is drawn (its visible frame, without the invisible resize border). */
        public static RECT Ext(IntPtr h) {
            RECT r;
            if (DwmGetWindowAttribute(h, 9, out r, 16) == 0 && r.W > 0) return r;
            GetWindowRect(h, out r);
            return r;
        }

        public static string ProcessPath(uint pid) {
            IntPtr p = OpenProcess(0x1000, false, pid);
            if (p == IntPtr.Zero) return null;
            try {
                var s = new StringBuilder(1024);
                int size = s.Capacity;
                return QueryFullProcessImageNameW(p, 0, s, ref size) ? s.ToString() : null;
            } finally { CloseHandle(p); }
        }

        public static float ScaleOf(IntPtr h) {
            uint dpi = 0;
            try { dpi = GetDpiForWindow(h); } catch (Exception) { }
            return dpi > 0 ? dpi / 96f : 1f;
        }

        public static RECT WorkArea(IntPtr mon) {
            var info = new MONITORINFO();
            info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            GetMonitorInfo(mon, ref info);
            return info.rcWork;
        }

        /** The shell's own windows: the desktop and the taskbars. */
        public static bool IsShell(string cls) {
            return cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd";
        }

        /** The process that draws the window's content: a Store app's frame belongs to ApplicationFrameHost,
         *  its content and controls to the app's own process (while it shows; else the frame's). */
        public static uint ContentPid(IntPtr h, uint pid) {
            uint tid;
            return ContentPid(h, pid, out tid);
        }

        /** `tid`: the thread of a Store app's content, 0 for any other window. */
        public static uint ContentPid(IntPtr h, uint pid, out uint tid) {
            tid = 0;
            if (ClassOf(h) != "ApplicationFrameWindow") return pid;
            IntPtr core = FindWindowExW(h, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null);
            uint p = 0;
            if (core != IntPtr.Zero) tid = GetWindowThreadProcessId(core, out p);
            if (p == 0) tid = 0;
            return p != 0 ? p : pid;
        }

        /** The program's own pop-ups over or beside its window: menus, drop-downs, dialogs. A window it owns,
         *  an unowned pop-up made by the window's own thread (a menu, a drop-down), or a dialog of that
         *  thread that names no owner (a message box given no window), which is pictured although the
         *  learner could also pick it on its own; never the desktop or the taskbar (File Explorer's windows
         *  share their process), nor any other window of the program the learner could have picked instead.
         *  For a Store app, its own process and thread count as the window's. */
        public static List<IntPtr> PopupsOf(IntPtr target, uint pid, uint tid, RECT ext) {
            var list = new List<IntPtr>();
            var near = new RECT { L = ext.L - 600, T = ext.T - 600, R = ext.R + 600, B = ext.B + 600 };
            uint ctid;
            uint cpid = ContentPid(target, pid, out ctid);
            EnumWindows((h, l) => {
                if (h == target || !IsWindowVisible(h) || Cloaked(h)) return true;
                uint p;
                uint t = GetWindowThreadProcessId(h, out p);
                if (p != pid && p != cpid) return true;
                string cls = ClassOf(h);
                if (cls == "SysShadow" || cls == "IME" || cls.StartsWith("MSCTFIME") || IsShell(cls)) return true;
                RECT r = Ext(h);
                if (r.W <= 1 || r.H <= 1) return true;
                bool owned = false, ownedElsewhere = false;
                for (IntPtr o = GetWindow(h, GW_OWNER); o != IntPtr.Zero; o = GetWindow(o, GW_OWNER)) {
                    if (o == target) { owned = true; break; }
                    // Owned by another window of the program the learner could have picked (another document's
                    // dialog): that window's, not this one's, also when this one owns that window in turn. An
                    // owner nobody sees (a program's hidden main window) says nothing either way.
                    if (Candidates.IsCandidate(o, 0)) ownedElsewhere = true;
                }
                if (ownedElsewhere) return true;
                // A window of its own on the taskbar (an owned one with WS_EX_APPWINDOW) is one the learner
                // could have picked instead: never pictured with this one, whoever owns it.
                if (owned && Candidates.IsCandidate(h, 0)) return true;
                bool popup = (GetWindowLong(h, GWL_STYLE) & unchecked((int)0x80000000)) != 0;
                bool ownThread = t == tid || (ctid != 0 && t == ctid);
                bool dialog = cls == "#32770";
                if (!owned && (!popup || !ownThread || (!dialog && Candidates.IsCandidate(h, 0)))) return true;
                if (r.Intersects(near)) list.Add(h);
                return list.Count < 8;
            }, IntPtr.Zero);
            return list;
        }

        public static List<RECT> PopupRects(List<IntPtr> popups) {
            var rects = new List<RECT>();
            foreach (var h in popups) rects.Add(Ext(h));
            return rects;
        }

        /** How long a pop-up may take to show it answers before it is left out of a picture. */
        const uint PopupAnswerMs = 250;

        /** A pop-up's picture, or null when it has none to give: a program not answering (its picture
         *  would hold up the window's own for as long as it hangs), or a picture Windows did not make,
         *  which would cover the window with an empty box. */
        public static Bitmap PrintWin(IntPtr h, RECT r) {
            if (r.W <= 0 || r.H <= 0 || r.W > 4096 || r.H > 4096) return null;
            IntPtr answer;
            // WM_NULL, given up at once on a program Windows already counts as hung (SMTO_ABORTIFHUNG | SMTO_BLOCK).
            if (SendMessageTimeoutW(h, 0, IntPtr.Zero, IntPtr.Zero, 0x0003, PopupAnswerMs, out answer) == IntPtr.Zero) return null;
            RECT wr;
            GetWindowRect(h, out wr);
            var full = new Bitmap(Math.Max(1, wr.W), Math.Max(1, wr.H), PixelFormat.Format32bppRgb);
            bool made;
            using (var g = Graphics.FromImage(full)) {
                IntPtr dc = g.GetHdc();
                try { made = PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); }
            }
            if (!made) { full.Dispose(); return null; }
            if (wr.Same(r)) return full;
            // Cut to the drawn frame, as the window's picture is.
            var cut = new Bitmap(r.W, r.H, PixelFormat.Format32bppRgb);
            using (var g = Graphics.FromImage(cut)) g.DrawImageUnscaled(full, wr.L - r.L, wr.T - r.T);
            full.Dispose();
            return cut;
        }
    }
}
