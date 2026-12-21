// The test window for tools/live-helper-gates.mjs, section 5: a window the
// real helper can watch, placed off every screen so nothing shows on the
// display of the computer the gates run on, and never given the focus of the
// desktop. It is a console program: one line on start says where the window
// and its button are, then it takes commands on standard input and answers on
// standard output, so the gate can change the window and read back what only
// another process can see (a window's capture affinity and styles, the strip's
// buttons as a screen reader sees them, the pause key's message).
//
//   window <hwnd> <pid> ext <l> <t> <r> <b> button <l> <t> <r> <b>
//
// Commands: tick on|off, focus password|button, popup on|off, dialog on|off,
// stray on|off, close, affinity <hwnd>, exstyle <hwnd>, invoke <hwnd> <name>,
// hotkey <hwnd>, foreground, stall <ms>, notify minimise|hide.
//
// A window off every screen gets no paint from Windows (its visible part is empty), so a capture
// of it would show a blank page. This one hands Windows a picture of itself instead (a layered
// window, refreshed a few times a second), which is what the capture then sees: the button, the
// password box and the ticker, in their real colours.
//
// Built by the gate with the C# compiler that ships with Windows (C# 5).

using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

namespace Terramentor.LiveHelperTarget {

    static class Program {
        [STAThread]
        static int Main() {
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var form = new Target();
            Application.Run(form);
            return 0;
        }

        [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    }

    /** Hands a layered window a picture of itself, drawn the way WM_PRINT draws it (which needs no screen). */
    static class Layered {
        public const int WS_EX_LAYERED = 0x80000;

        public static void Push(Form f) {
            if (f.IsDisposed || !f.IsHandleCreated || f.Width < 1 || f.Height < 1) return;
            int w = f.Width, h = f.Height;
            using (var rgb = new Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
            using (var argb = new Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppArgb)) {
                f.DrawToBitmap(rgb, new Rectangle(0, 0, w, h));
                using (var g = Graphics.FromImage(argb)) g.DrawImageUnscaled(rgb, 0, 0);
                IntPtr mem = CreateCompatibleDC(IntPtr.Zero);
                IntPtr bits = argb.GetHbitmap(Color.FromArgb(0));
                IntPtr old = SelectObject(mem, bits);
                try {
                    var pos = new POINT { X = f.Left, Y = f.Top };
                    var size = new SIZE { W = w, H = h };
                    var src = new POINT();
                    var blend = new BLEND { Op = 0, Flags = 0, Alpha = 255, Format = 1 };
                    UpdateLayeredWindow(f.Handle, IntPtr.Zero, ref pos, ref size, mem, ref src, 0, ref blend, 2);
                } finally {
                    SelectObject(mem, old);
                    DeleteObject(bits);
                    DeleteDC(mem);
                }
            }
        }

        [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)] struct SIZE { public int W, H; }
        [StructLayout(LayoutKind.Sequential, Pack = 1)] struct BLEND { public byte Op, Flags, Alpha, Format; }
        [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref POINT pos, ref SIZE size, IntPtr src, ref POINT at, int key, ref BLEND blend, int flags);
        [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    }

    sealed class Target : Form {
        const int WS_EX_TOOLWINDOW = 0x80, WS_EX_NOACTIVATE = 0x8000000, GWL_EXSTYLE = -20;
        readonly Button button = new Button();
        readonly TextBox password = new TextBox();
        readonly Label ticker = new Label();
        readonly System.Windows.Forms.Timer tick = new System.Windows.Forms.Timer();
        readonly System.Windows.Forms.Timer repaint = new System.Windows.Forms.Timer();
        Popup popup;
        bool shown;
        int ticks;
        /** The window's handle, for the reader thread (set before that thread starts). */
        IntPtr me;

        public Target() {
            AutoScaleMode = AutoScaleMode.None;
            StartPosition = FormStartPosition.Manual;
            Text = "Live helper target";
            Rectangle vs = SystemInformation.VirtualScreen;
            Bounds = new Rectangle(vs.Right + 400, vs.Top + 100, 640, 420);
            BackColor = Color.White;

            button.Text = "Export";
            button.Bounds = new Rectangle(24, 24, 120, 36);
            Controls.Add(button);

            password.UseSystemPasswordChar = true;
            password.Bounds = new Rectangle(24, 84, 240, 28);
            Controls.Add(password);

            ticker.Bounds = new Rectangle(24, 140, 400, 200);
            ticker.Font = new Font("Segoe UI", 40, FontStyle.Bold, GraphicsUnit.Pixel);
            ticker.TextAlign = ContentAlignment.MiddleCenter;
            ticker.BackColor = Color.FromArgb(30, 64, 175);
            ticker.ForeColor = Color.White;
            ticker.Text = "0";
            Controls.Add(ticker);

            tick.Interval = 100;
            tick.Tick += (s, e) => {
                ticks++;
                ticker.Text = ticks.ToString();
                ticker.BackColor = ticks % 2 == 0 ? Color.FromArgb(30, 64, 175) : Color.FromArgb(234, 88, 12);
                Layered.Push(this);
            };
            repaint.Interval = 250;
            repaint.Tick += (s, e) => Layered.Push(this);
        }

        // Made as a tool window so it never gets a taskbar button, shown without taking the focus, then
        // made an ordinary window so the helper lists it as Alt+Tab would.
        protected override CreateParams CreateParams {
            get {
                var cp = base.CreateParams;
                cp.ExStyle |= Layered.WS_EX_LAYERED;
                if (!shown) cp.ExStyle |= WS_EX_TOOLWINDOW;
                return cp;
            }
        }
        protected override bool ShowWithoutActivation { get { return true; } }

        protected override void OnShown(EventArgs e) {
            base.OnShown(e);
            shown = true;
            me = Handle;
            SetWindowLong(Handle, GWL_EXSTYLE, GetWindowLong(Handle, GWL_EXSTYLE) & ~WS_EX_TOOLWINDOW);
            Layered.Push(this);
            repaint.Start();
            RECT ext = Ext(Handle), b;
            GetWindowRect(button.Handle, out b);
            Say(string.Format("window {0} {1} ext {2} {3} {4} {5} button {6} {7} {8} {9}",
                Handle.ToInt64(), System.Diagnostics.Process.GetCurrentProcess().Id,
                ext.L, ext.T, ext.R, ext.B, b.L, b.T, b.R, b.B));
            var reader = new Thread(Read);
            reader.IsBackground = true;
            reader.Start();
        }

        static readonly object sayLock = new object();
        static void Say(string line) {
            lock (sayLock) { Console.Out.WriteLine(line); Console.Out.Flush(); }
        }

        void Read() {
            string line;
            while ((line = Console.In.ReadLine()) != null) {
                string[] p = line.Trim().Split(new[] { ' ' }, 3);
                if (p.Length == 0) continue;
                try { Command(p); } catch (Exception e) { Say("error " + p[0] + " " + e.GetType().Name); }
            }
            OnUi(Close);
        }

        void OnUi(Action a) {
            try { BeginInvoke(a); } catch (Exception) { }
        }

        void Command(string[] p) {
            string arg = p.Length > 1 ? p[1] : "";
            switch (p[0]) {
                case "tick":
                    OnUi(() => { if (arg == "on") tick.Start(); else tick.Stop(); });
                    break;
                case "focus":
                    OnUi(() => FocusWithin(arg == "password" ? password : (Control)button));
                    break;
                case "popup":
                    OnUi(() => ShowPopup(arg == "on"));
                    break;
                case "dialog":
                    OnUi(() => ShowDialog(arg == "on"));
                    break;
                case "stray":
                    OnUi(() => ShowStrays(arg == "on"));
                    break;
                case "close":
                    OnUi(Close);
                    break;
                case "affinity": {
                        IntPtr h = new IntPtr(long.Parse(arg));
                        uint a;
                        Say("affinity " + arg + " " + (GetWindowDisplayAffinity(h, out a) ? a.ToString() : "failed"));
                        break;
                    }
                case "exstyle": {
                        IntPtr h = new IntPtr(long.Parse(arg));
                        Say("exstyle " + arg + " " + ((uint)GetWindowLong(h, GWL_EXSTYLE)).ToString());
                        break;
                    }
                case "invoke":
                    Say("invoke " + PressOnStrip(new IntPtr(long.Parse(arg)), p.Length > 2 ? p[2] : ""));
                    break;
                case "foreground": {
                        IntPtr fg = GetForegroundWindow();
                        uint pid;
                        GetWindowThreadProcessId(fg, out pid);
                        var cls = new System.Text.StringBuilder(256);
                        GetClassName(fg, cls, cls.Capacity);
                        Say("foreground " + fg.ToInt64() + " " + pid + " " + cls + " root " + GetAncestor(fg, 2).ToInt64());
                        break;
                    }
                case "stall": {
                        // The window's thread stops answering for a while: what asks it (UI Automation) waits.
                        int ms = int.Parse(arg);
                        OnUi(() => { Say("stalled"); Thread.Sleep(ms); Say("unstalled"); });
                        break;
                    }
                case "notify": {
                        // What Windows tells watchers as the window is minimised (or hidden), told while it is
                        // not: as a watcher hears it when the window was back before its turn came.
                        uint ev = arg == "hide" ? 0x8003u : 0x0016u;
                        NotifyWinEvent(ev, me, 0, 0);
                        Say("notified " + arg);
                        break;
                    }
                case "hotkey": {
                        IntPtr h = new IntPtr(long.Parse(arg));
                        // WM_HOTKEY, id 1, Ctrl+Alt+Shift (7) with P (0x50): what Windows posts when the key is pressed.
                        PostMessage(h, 0x312, new IntPtr(1), new IntPtr((0x50 << 16) | 7));
                        Say("hotkey sent");
                        break;
                    }
            }
        }

        // The window's own focus moves to the control, and the desktop's focus stays where it is: the
        // window is made one that is never activated for the moment of the move (WinForms' Focus()
        // would activate it, and an idle desktop lets even a window off every screen come to the front).
        void FocusWithin(Control c) {
            int ex = GetWindowLong(Handle, GWL_EXSTYLE);
            SetWindowLong(Handle, GWL_EXSTYLE, ex | WS_EX_NOACTIVATE);
            SetFocus(c.Handle);
            SetWindowLong(Handle, GWL_EXSTYLE, ex);
        }

        void ShowPopup(bool on) {
            if (!on) {
                if (popup != null) { popup.Close(); popup.Dispose(); popup = null; }
                return;
            }
            if (popup != null) return;
            RECT ext = Ext(Handle);
            popup = new Popup();
            popup.Bounds = new Rectangle(ext.R - 40, ext.T + 100, 220, 160);
            popup.Show(this);
        }

        // A dialog of the program that names no owner (a message box given no window), under the
        // window: Alt+Tab would list it, and it is still this program's own, so it is pictured.
        IntPtr dialog;
        void ShowDialog(bool on) {
            if (!on) {
                if (dialog != IntPtr.Zero) { RawWindow.DestroyWindow(dialog); dialog = IntPtr.Zero; }
                return;
            }
            if (dialog != IntPtr.Zero) return;
            RECT ext = Ext(Handle);
            dialog = RawWindow.Dialog("Save changes?", ext.L + 40, ext.B + 20, 240, 140);
            Say("dialog " + dialog.ToInt64());
        }

        // Windows of this program beside the window that are not its pop-ups, each left out of the
        // picture by one rule of the helper's: one in the class of the shell's taskbar (File Explorer's
        // windows share the taskbar's process), an unowned pop-up another thread made, and another
        // window the learner could pick. All unowned pop-ups by style, layered with no picture (so
        // drawn nowhere) and never activated. Each says when it shows, so a check that they stay out
        // of the picture cannot pass on windows that never appeared.
        IntPtr shellStray;
        Stray pickable, elsewhere, ownedPickable;
        Popup ownedDialog;
        void ShowStrays(bool on) {
            if (!on) {
                if (shellStray != IntPtr.Zero) { RawWindow.DestroyWindow(shellStray); shellStray = IntPtr.Zero; }
                if (ownedDialog != null) { ownedDialog.Close(); ownedDialog.Dispose(); ownedDialog = null; }
                if (ownedPickable != null) { ownedPickable.Close(); ownedPickable.Dispose(); ownedPickable = null; }
                if (pickable != null) { pickable.Close(); pickable.Dispose(); pickable = null; }
                var other = elsewhere;
                elsewhere = null;
                if (other != null) { try { other.BeginInvoke(new Action(other.Close)); } catch (Exception) { } }
                return;
            }
            if (pickable != null) return;
            RECT ext = Ext(Handle);
            shellStray = RawWindow.Make("Shell_TrayWnd", ext.R + 20, ext.T + 20, 220, 120);
            pickable = new Stray("Another window", true, new Rectangle(ext.L - 260, ext.T + 20, 220, 160));
            pickable.Show();
            Say("stray shell " + (RawWindow.IsWindowVisible(shellStray) ? 1 : 0) + " pickable " + (pickable.Visible ? 1 : 0));
            // A window of its own this one owns (on the taskbar, so the learner could pick it), with a
            // pop-up of that window's beside this one: both that window's, not this one's.
            ownedPickable = new Stray("Another document", true, new Rectangle(ext.L - 260, ext.T + 200, 220, 160), true);
            ownedPickable.Show(this);
            ownedDialog = new Popup();
            ownedDialog.Bounds = new Rectangle(ext.R + 20, ext.T + 380, 220, 120);
            ownedDialog.Show(ownedPickable);
            Say("stray owned " + (ownedPickable.Visible ? 1 : 0) + " its dialog " + (ownedDialog.Visible ? 1 : 0));
            var at = new Rectangle(ext.R + 20, ext.T + 200, 220, 160);
            var thread = new Thread(() => {
                var f = new Stray("", false, at);
                f.Shown += (s, e) => Say("stray thread shown");
                elsewhere = f;
                Application.Run(f);
            });
            thread.IsBackground = true;
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
        }

        // A screen reader's press on the strip. UI Automation (Narrator) must find the button by its name
        // as a button it can invoke; the press itself goes the MSAA way (NVDA, JAWS), because UI
        // Automation's Invoke brings the pressed window to the front as a click would, and on a desktop
        // nobody is using that takes the keyboard from whatever had it.
        static string PressOnStrip(IntPtr strip, string name) {
            IntPtr hwnd;
            try {
                var el = AutomationElement.FromHandle(strip).FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.NameProperty, name));
                object pattern;
                if (el == null || el.Current.ControlType != ControlType.Button || !el.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return "not-a-button";
                hwnd = new IntPtr(el.Current.NativeWindowHandle);
            } catch (Exception) { return "no-automation"; }
            Guid iid = new Guid("618736e0-3c3d-11cf-810c-00aa00389b71");
            object o;
            if (hwnd == IntPtr.Zero || AccessibleObjectFromWindow(hwnd, -4, ref iid, out o) != 0) return "no-msaa";
            var acc = o as Accessibility.IAccessible;
            if (acc == null || (string)acc.get_accName(0) != name) return "no-msaa";
            acc.accDoDefaultAction(0);
            return "ok";
        }

        static RECT Ext(IntPtr h) {
            RECT r;
            if (DwmGetWindowAttribute(h, 9, out r, 16) == 0 && r.R > r.L) return r;
            GetWindowRect(h, out r);
            return r;
        }

        [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int i);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] static extern int SetWindowLong(IntPtr h, int i, int v);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] static extern void NotifyWinEvent(uint ev, IntPtr h, int obj, int child);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
        [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr h, int id, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    }

    /** A window of the program that is not a pop-up of the watched one. `pickable`: one Alt+Tab would list
     *  (made a tool window until shown, so it never gets a taskbar button); otherwise a tool window. */
    sealed class Stray : Form {
        readonly bool pickable, appWindow;
        bool shown;
        /** `appWindow`: WS_EX_APPWINDOW, so one with an owner is still on the taskbar. */
        public Stray(string title, bool pickable, Rectangle at, bool appWindow = false) {
            AutoScaleMode = AutoScaleMode.None;
            StartPosition = FormStartPosition.Manual;
            FormBorderStyle = FormBorderStyle.None;
            Text = title;
            Bounds = at;
            this.pickable = pickable;
            this.appWindow = appWindow;
        }
        protected override CreateParams CreateParams {
            get {
                var cp = base.CreateParams;
                cp.Style = unchecked((int)0x80000000);
                cp.ExStyle |= Layered.WS_EX_LAYERED;
                if (appWindow) cp.ExStyle |= 0x40000;
                if (!shown) cp.ExStyle |= 0x80;
                return cp;
            }
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override void OnShown(EventArgs e) {
            base.OnShown(e);
            shown = true;
            if (pickable) SetWindowLong(Handle, -20, GetWindowLong(Handle, -20) & ~0x80);
        }
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int i);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] static extern int SetWindowLong(IntPtr h, int i, int v);
    }

    /** A plain window of a class named here, as the shell's taskbar is made (WinForms only makes classes of its own). */
    static class RawWindow {
        delegate IntPtr WndProc(IntPtr h, uint m, IntPtr w, IntPtr l);
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct WNDCLASSEX {
            public int cbSize;
            public uint style;
            public WndProc lpfnWndProc;
            public int cbClsExtra, cbWndExtra;
            public IntPtr hInstance, hIcon, hCursor, hbrBackground;
            public string lpszMenuName, lpszClassName;
            public IntPtr hIconSm;
        }
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassExW(ref WNDCLASSEX c);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowExW(int ex, string cls, string title, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
        [DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr h, uint m, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] public static extern bool DestroyWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandleW(IntPtr name);
        // Kept for as long as the program runs: Windows calls it for every window of the class.
        static readonly WndProc Proc = DefWindowProcW;
        static readonly System.Collections.Generic.HashSet<string> Made = new System.Collections.Generic.HashSet<string>();

        /** WS_POPUP | WS_VISIBLE; a layered tool window that is never activated, with no picture, so drawn nowhere. */
        public static IntPtr Make(string cls, int x, int y, int w, int h) {
            IntPtr inst = GetModuleHandleW(IntPtr.Zero);
            if (Made.Add(cls)) {
                var c = new WNDCLASSEX { cbSize = Marshal.SizeOf(typeof(WNDCLASSEX)), lpfnWndProc = Proc, hInstance = inst, lpszClassName = cls };
                RegisterClassExW(ref c);
            }
            return CreateWindowExW(0x80 | 0x8000000 | Layered.WS_EX_LAYERED, cls, "", unchecked((int)0x90000000), x, y, w, h, IntPtr.Zero, IntPtr.Zero, inst, IntPtr.Zero);
        }

        /** A standard dialog (#32770) with a title and no owner, WS_POPUP | WS_CAPTION: a window Alt+Tab
         *  lists. Layered with no picture, so drawn nowhere, and shown without activation. */
        public static IntPtr Dialog(string title, int x, int y, int w, int h) {
            IntPtr d = CreateWindowExW(Layered.WS_EX_LAYERED, "#32770", title, unchecked((int)0x80C00000), x, y, w, h, IntPtr.Zero, IntPtr.Zero, GetModuleHandleW(IntPtr.Zero), IntPtr.Zero);
            if (d != IntPtr.Zero) ShowWindow(d, 4); // SW_SHOWNOACTIVATE
            return d;
        }
    }

    /** A pop-up of the window (a menu or a dialog), beside it: owned, never activated, never moved onto a screen. */
    sealed class Popup : Form {
        public Popup() {
            AutoScaleMode = AutoScaleMode.None;
            StartPosition = FormStartPosition.Manual;
            FormBorderStyle = FormBorderStyle.None;
            BackColor = Color.FromArgb(22, 163, 74);
            var l = new Label { Text = "Menu", Dock = DockStyle.Fill, ForeColor = Color.White, TextAlign = ContentAlignment.MiddleCenter };
            Controls.Add(l);
        }
        protected override CreateParams CreateParams {
            get {
                var cp = base.CreateParams;
                cp.Style = unchecked((int)0x80000000) | 0x00800000;
                cp.ExStyle |= 0x80 | Layered.WS_EX_LAYERED;
                return cp;
            }
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override void OnShown(EventArgs e) {
            base.OnShown(e);
            Layered.Push(this);
        }
    }
}
