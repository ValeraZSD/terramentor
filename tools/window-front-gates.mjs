// Does the app's window open maximised and in front on Windows?
//
//   node tools/window-front-gates.mjs
//   WINDOW_FRONT_LIVE=1 node tools/window-front-gates.mjs   (Windows, Edge: the real thing)
//
// The launch flag `--start-maximized` was all there was, and the window the
// updater's restart opened often came up behind the other programs, flashing in
// the taskbar: a browser a background process starts may not take the
// foreground. The packaged Windows launcher now runs one more step after the
// window starts (desktop/lib.js `windowReadyCommand`, desktop/wrappers/
// Launcher.cs `WindowFront`): wait for the new window, maximise it when that is
// the mode and the browser left it smaller, bring it in front unless the start
// was at sign-in.
//
//   1. windowReadyCommand: who gets the step, with what arguments.
//   2. launcher.js runs it after every window it starts, `raise` off at sign-in.
//   3. Launcher.cs answers the flag before it takes the single-instance mutex
//      (the running app is what asks), and its profile match takes exactly the
//      app's folder, quoted the way Chromium rewrites it, and nothing else.
//   4. Live (opt-in): Edge on a hidden desktop, asked for a 900x600 window as a
//      browser that ignored the flag would make it, then the compiled step.
//      The window must end up maximised; with mode `window` it must be left
//      alone. A hidden desktop: nothing appears on the screen of the person at
//      the machine. Whether Windows lets it in FRONT cannot be seen there (a
//      hidden desktop has no foreground); the step's own result line is printed.
import { readFileSync, mkdtempSync, writeFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { windowReadyCommand, WINDOW_READY_FLAG, DEFAULT_WINDOW_MODE, findBrowser } from '../desktop/lib.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function check(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; console.log(`  ok   ${name}`); }
    else { fail++; console.log(`  FAIL ${name}\n         got  ${g}\n         want ${w}`); }
}
function ok(name, cond, detail = '') {
    if (cond) { pass++; console.log(`  ok   ${name}`); }
    else { fail++; console.log(`  FAIL ${name}${detail ? `\n         ${detail}` : ''}`); }
}

// ---------------------------------------------------------------------------
console.log('1. who gets the window step');
const exe = { target: 'C:\\Programs\\Terramentor\\Terramentor.exe', args: ['--data-dir', 'C:\\lib'] };
const profile = 'C:\\lib\\browser-profile';
check('packaged Windows: the compiled launcher, the profile, the mode, raise',
    windowReadyCommand({ platform: 'win32', launch: exe, profileDir: profile, windowMode: 'maximized' }),
    { cmd: exe.target, args: [WINDOW_READY_FLAG, profile, 'maximized', '--raise'] });
check('a start at sign-in does not raise',
    windowReadyCommand({ platform: 'win32', launch: exe, profileDir: profile, windowMode: 'maximized', raise: false })?.args,
    [WINDOW_READY_FLAG, profile, 'maximized']);
check('mode window is passed as it is (the step then leaves the size alone)',
    windowReadyCommand({ platform: 'win32', launch: exe, profileDir: profile, windowMode: 'window' })?.args[2], 'window');
check('an unknown mode reads as the default',
    windowReadyCommand({ platform: 'win32', launch: exe, profileDir: profile, windowMode: 'huge' })?.args[2], DEFAULT_WINDOW_MODE);
check('the exe name is matched without case',
    windowReadyCommand({ platform: 'win32', launch: { target: 'C:\\P\\TERRAMENTOR.EXE' }, profileDir: profile })?.cmd, 'C:\\P\\TERRAMENTOR.EXE');
for (const [label, launch] of [
    ['a checkout (wscript shim)', { target: 'C:\\Windows\\System32\\wscript.exe', args: [] }],
    ['the .cmd fallback', { target: 'C:\\Programs\\Terramentor\\Terramentor.cmd', args: [] }],
    ['bare node', { target: 'C:\\Program Files\\nodejs\\node.exe', args: [] }],
    ['no launch command', null],
]) check(`none for ${label}`, windowReadyCommand({ platform: 'win32', launch, profileDir: profile }), null);
check('none on macOS', windowReadyCommand({ platform: 'darwin', launch: { target: '/Applications/Terramentor.app/Contents/MacOS/Terramentor' }, profileDir: '/p' }), null);
check('none on Linux', windowReadyCommand({ platform: 'linux', launch: { target: '/opt/Terramentor/Terramentor.exe' }, profileDir: '/p' }), null);
check('none without a profile', windowReadyCommand({ platform: 'win32', launch: exe, profileDir: '' }), null);

// ---------------------------------------------------------------------------
console.log('2. the launcher arms it before every app window it starts');
const launcher = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
const openWindowSrc = launcher.slice(launcher.indexOf('function openWindow('), launcher.indexOf('function armWindowStep('));
const armAt = openWindowSrc.indexOf('armWindowStep(windowMode).then(');
ok('openWindow arms the step with its mode', armAt >= 0);
ok('…before it spawns the browser', armAt >= 0 && armAt < openWindowSrc.indexOf('spawn(cmd, args'));
ok('…and only on the browser path, not the default-browser fallback',
    armAt > openWindowSrc.indexOf('if (!browser) return openDefault(') && launcher.split('armWindowStep(').length === 3);
const arm = launcher.slice(launcher.indexOf('function armWindowStep('), launcher.indexOf('function armWindowStep(') + 1200);
ok('…raising unless the start was at sign-in', /windowReadyCommand\(\{[^}]*raise:\s*!autostart/.test(arm), arm.slice(0, 300));
ok('…detached, reading only its "armed" line, waiting at most ARM_WAIT_MS',
    /detached:\s*true/.test(arm) && /stdio:\s*\['ignore',\s*'pipe',\s*'ignore'\]/.test(arm) && /setTimeout\(go,\s*ARM_WAIT_MS\)/.test(arm) && /\.unref\(\)/.test(arm));

// ---------------------------------------------------------------------------
console.log('3. the compiled side');
const cs = readFileSync(join(repoRoot, 'desktop', 'wrappers', 'Launcher.cs'), 'utf8');
const flagInCs = /public const string FLAG = "([^"]+)"/.exec(cs)?.[1];
check('Launcher.cs and lib.js name the same flag', flagInCs, WINDOW_READY_FLAG);
const main = cs.slice(cs.indexOf('static int Main('));
ok('the flag is answered before the single-instance mutex',
    main.indexOf('WindowFront.FLAG') >= 0 && main.indexOf('WindowFront.FLAG') < main.indexOf('new Mutex('));

const MATCHES = [
    // [command line, profile, want]
    ['"msedge.exe" --app=x --user-data-dir=C:\\lib\\browser-profile --no-first-run', 'C:\\lib\\browser-profile', true],
    ['"msedge.exe" "--user-data-dir=C:\\my lib\\browser-profile" --no-first-run', 'C:\\my lib\\browser-profile', true],
    ['"msedge.exe" --user-data-dir="C:\\my lib\\browser-profile" --flag-switches-begin', 'C:\\my lib\\browser-profile', true],
    ['"msedge.exe" --user-data-dir=c:\\LIB\\Browser-Profile', 'C:\\lib\\browser-profile', true],
    ['"msedge.exe" --user-data-dir=C:\\lib\\browser-profile2', 'C:\\lib\\browser-profile', false],
    ['"msedge.exe" --user-data-dir=C:\\lib\\browser-profile\\Default', 'C:\\lib\\browser-profile', false],
    ['"msedge.exe" --user-data-dir=D:\\C:\\lib\\browser-profile', 'C:\\lib\\browser-profile', false],
    ['"msedge.exe" --app=file:///C:/lib/browser-profile/launch/x.html', 'C:\\lib\\browser-profile', false],
    ['"msedge.exe" --type=renderer C:\\lib\\browser-profile', 'C:\\lib\\browser-profile', false],
    ['', 'C:\\lib\\browser-profile', false],
];
let compiledDll = null;
if (process.platform === 'win32') {
    const scratch = mkdtempSync(join(tmpdir(), 'window-front-gates-'));
    const input = join(scratch, 'in.json');
    const output = join(scratch, 'out.json');
    compiledDll = join(scratch, 'Terramentor.exe');
    writeFileSync(input, JSON.stringify(MATCHES.map(([line, p]) => [line, p])), 'utf8');
    const ps = join(scratch, 'match.ps1');
    // Compiled the way tools/build-desktop.mjs compiles it: the .NET Framework
    // compiler behind Add-Type, C# 5, so a newer form fails here and not at
    // release time. Written to a real exe so the live part can run it.
    writeFileSync(ps, [
        '$ErrorActionPreference = "Stop"',
        'Add-Type -AssemblyName System.Web.Extensions',
        `$src = [IO.File]::ReadAllText('${join(repoRoot, 'desktop', 'wrappers', 'Launcher.cs').replace(/'/g, "''")}', [Text.Encoding]::UTF8)`,
        '$cp = New-Object System.CodeDom.Compiler.CompilerParameters',
        '$cp.GenerateExecutable = $true',
        `$cp.OutputAssembly = '${compiledDll.replace(/'/g, "''")}'`,
        '$cp.CompilerOptions = "/target:winexe"',
        '$cp.ReferencedAssemblies.Add("System.dll") | Out-Null',
        '$cp.ReferencedAssemblies.Add("System.Windows.Forms.dll") | Out-Null',
        '$cp.ReferencedAssemblies.Add("System.Drawing.dll") | Out-Null',
        'Add-Type -TypeDefinition $src -CompilerParameters $cp',
        `$asm = [Reflection.Assembly]::LoadFrom('${compiledDll.replace(/'/g, "''")}')`,
        '$m = $asm.GetType("WindowFront").GetMethod("NamesProfile")',
        '$ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer',
        `$cases = $ser.DeserializeObject([IO.File]::ReadAllText('${input.replace(/'/g, "''")}', [Text.Encoding]::UTF8))`,
        '$out = New-Object System.Collections.Generic.List[object]',
        'foreach ($c in $cases) { $out.Add($m.Invoke($null, [object[]]@([string]$c[0], [string]$c[1]))) }',
        `[IO.File]::WriteAllText('${output.replace(/'/g, "''")}', $ser.Serialize($out), (New-Object Text.UTF8Encoding $false))`,
    ].join('\r\n'), 'utf8');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
    let got = null;
    try { got = JSON.parse(readFileSync(output, 'utf8')); } catch { /* reported below */ }
    ok('Launcher.cs compiles (C# 5) and its NamesProfile runs', Array.isArray(got) && got.length === MATCHES.length, (r.stderr || r.stdout || '').trim().slice(0, 400));
    if (Array.isArray(got)) MATCHES.forEach(([line, p, want], i) => check(`${want ? 'takes' : 'refuses'} ${line.slice(13) || '(empty)'}`, got[i], want));
    if (process.env.WINDOW_FRONT_LIVE === '1') live(scratch);
    else console.log('4. live: skipped (WINDOW_FRONT_LIVE=1 runs Edge on a hidden desktop)');
    process.on('exit', () => { try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a browser still closing */ } });
} else {
    console.log('  (skipped: Launcher.cs is compiled and run on Windows only)');
}

// ---------------------------------------------------------------------------
function live(scratch) {
    console.log('4. live: Edge on a hidden desktop');
    const browser = findBrowser();
    if (!browser || !existsSync(compiledDll)) { ok('a Chromium browser and the compiled step are here', false, `browser ${browser}`); return; }
    const page = join(scratch, 'page.html');
    writeFileSync(page, '<!doctype html><title>Terramentor</title><p>window step check</p>', 'utf8');
    const host = join(scratch, 'DesktopHost.cs');
    // Starts a command on a new, never-shown desktop, waits, and prints each
    // visible unowned browser window there: its title, maximised or not, rect.
    writeFileSync(host, String.raw`
using System; using System.Text; using System.Threading; using System.Runtime.InteropServices;
public static class DesktopHost {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct SI { public int cb; public string r; public string desk; public string title; public int x, y, xs, ys, xc, yc, fill, flags; public short sw, r2; public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr hp, ht; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr CreateDesktop(string n, IntPtr a, IntPtr b, int f, uint acc, IntPtr sa);
  [DllImport("user32")] static extern bool EnumDesktopWindows(IntPtr d, EnumProc p, IntPtr l);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32")] static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inh, int flags, IntPtr env, string cwd, ref SI si, out PI pi);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  public static string Run(string desk, string commandLine, int waitMs) {
    IntPtr d = CreateDesktop(desk, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000u, IntPtr.Zero);
    if (d == IntPtr.Zero) return "ERROR no desktop";
    SI si = new SI(); si.cb = Marshal.SizeOf(typeof(SI)); si.desk = desk; PI pi;
    if (!CreateProcess(null, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref si, out pi)) return "ERROR start " + Marshal.GetLastWin32Error();
    WaitForSingleObject(pi.hp, (uint)waitMs);
    Thread.Sleep(1500);
    StringBuilder all = new StringBuilder();
    EnumDesktopWindows(d, delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      StringBuilder c = new StringBuilder(64); GetClassName(h, c, 64);
      if (!c.ToString().StartsWith("Chrome_WidgetWin_")) return true;
      StringBuilder t = new StringBuilder(256); GetWindowText(h, t, 256); RECT r; GetWindowRect(h, out r);
      all.AppendLine("WINDOW|" + t + "|" + IsZoomed(h) + "|" + (r.r - r.l) + "x" + (r.b - r.t));
      return true; }, IntPtr.Zero);
    return all.ToString();
  }
}`, 'utf8');
    const node = process.execPath;
    const driver = join(scratch, 'driver.mjs');
    // The browser and the step, both started from one process on the hidden
    // desktop (a child inherits its parent's desktop); exits when the step does.
    // No --raise: nothing is in front on a desktop no one sees, and the last
    // way the step brings a window forward is a mouse move of zero, which
    // Windows delivers to the screen in use. The order is launcher.js's: the
    // step first, the browser once the step says "armed".
    writeFileSync(driver, `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const [browser, url, profile, mode, step, report] = process.argv.slice(2);
const env = { ...process.env }; delete env.__COMPAT_LAYER;
const s = spawn(step, ['${WINDOW_READY_FLAG}', profile, mode], { stdio: ['ignore', 'pipe', 'pipe'] });
let said = '', out = '', started = false;
s.stderr.on('data', (d) => { said += d; });
s.stdout.on('data', (d) => {
    out += d;
    if (started || !out.includes('armed')) return;
    started = true;
    spawn(browser, ['--app=' + url, '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--edge-skip-compat-layer-relaunch', '--window-size=900,600'], { detached: true, stdio: 'ignore', env }).unref();
});
s.on('exit', (code) => { writeFileSync(report, 'exit ' + code + (started ? '' : ' (never armed)') + ': ' + said.trim()); });
`, 'utf8');
    const pageUrl = `file:///${realpathSync.native(page).replace(/\\/g, '/')}`;
    for (const [mode, wantZoomed] of [['maximized', true], ['window', false]]) {
        const prof = join(scratch, `profile-${mode}`);
        const result = join(scratch, `live-${mode}.txt`);
        const q = (s) => `"${s}"`;
        const cmdLine = [node, driver, browser, pageUrl, prof, mode, compiledDll, `${result}.step`].map(q).join(' ');
        const ps = join(scratch, `live-${mode}.ps1`);
        writeFileSync(ps, [
            '$ErrorActionPreference = "Stop"',
            `$src = [IO.File]::ReadAllText('${host.replace(/'/g, "''")}', [Text.Encoding]::UTF8)`,
            'Add-Type -TypeDefinition $src',
            `$out = [DesktopHost]::Run('tm-window-front-${process.pid}-${mode}', '${cmdLine.replace(/'/g, "''")}', 40000)`,
            `[IO.File]::WriteAllText('${result.replace(/'/g, "''")}', $out, (New-Object Text.UTF8Encoding $false))`,
        ].join('\r\n'), 'utf8');
        spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps], { encoding: 'utf8', windowsHide: true, timeout: 90_000 });
        // The host waited for the driver, and the driver for the step.
        const said = existsSync(result) ? readFileSync(result, 'utf8') : '';
        console.log(`       step said: ${existsSync(`${result}.step`) ? readFileSync(`${result}.step`, 'utf8') : '(nothing)'}`);
        const app = said.split(/\r?\n/).filter((l) => l.startsWith('WINDOW|') && l.split('|')[1].endsWith('Terramentor'));
        ok(`mode ${mode}: the app window is there`, app.length === 1, said.trim());
        if (app.length === 1) check(`mode ${mode}: maximised ${wantZoomed ? 'by the step' : 'left alone'}`, app[0].split('|')[2], wantZoomed ? 'True' : 'False');
        // Close this profile's browser.
        writeFileSync(join(scratch, 'close.ps1'), 'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:TM_PROFILE) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; exit 0', 'utf8');
        spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(scratch, 'close.ps1')], { windowsHide: true, timeout: 30_000, env: { ...process.env, TM_PROFILE: prof } });
    }
}

console.log(`\nwindow-front-gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
