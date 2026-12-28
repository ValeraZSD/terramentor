/**
 * The document every sketch and widget frame starts as.
 *
 * A frame built from `srcdoc` or a blob inherits the page's policy (`script-src
 * 'self'`), and a policy the frame declares can only narrow it, so it could not
 * run inline script. A frame loaded from an address gets the policy of ITS OWN
 * response. So frames load this shell, served with the policy below, and the page
 * posts the real document in (src/components/visuals/sandboxFrame.ts). The shell
 * writes it over itself; the document keeps the shell's policy and adds its own
 * `<meta>` policy (renderP5.ts, renderWidget.ts).
 *
 * The policy is the widest the renderers ask for: inline script and style,
 * modules and workers the document makes itself (`blob:`, which is no address
 * and lets nothing in that inline script does not already have), pictures and
 * sound from `data:`/`blob:` only, no address of any kind, no
 * `<base>`, no form, framed only by this app, and a sandbox of its own.
 *
 * No imports: the client reads the path from this file too.
 */

export const SANDBOX_FRAME_PATH = '/sandbox.html';

export const SANDBOX_FRAME_CSP = [
    "default-src 'none'",
    "script-src 'unsafe-inline' blob:",
    'worker-src blob:',
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'media-src data: blob:',
    'font-src data:',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
    'sandbox allow-scripts',
].join('; ');

// Takes ONE document, from its parent only, then stops listening: the page
// re-posts when the frame reloads. `document.open()` keeps this window and
// erases its listeners; the written document then runs as if loaded.
//
// It writes only once LOADED: opening a document still being parsed aborts that
// load, so the written document gets no load event and a sketch (p5 starts on
// load) never starts.
export const SANDBOX_FRAME_HTML = `<!doctype html><html><head><meta charset="utf-8"><title></title></head><body><script>
(function () {
    if (window.parent === window) return;
    function take(e) {
        if (document.readyState !== 'complete') return;
        if (e.source !== window.parent || !e.data || typeof e.data.__sandboxDoc !== 'string') return;
        window.removeEventListener('message', take);
        var doc = e.data.__sandboxDoc;
        document.open();
        document.write(doc);
        document.close();
    }
    window.addEventListener('message', take);
    window.addEventListener('load', function () {
        window.parent.postMessage({ __sandboxReady: 1 }, '*');
    });
})();
</script></body></html>`;

/**
 * Express handler: the shell, under its own policy instead of the page's.
 * @param {unknown} req
 * @param {{ setHeader(name: string, value: string): unknown, removeHeader(name: string): unknown,
 *     type(type: string): { send(body: string): unknown } }} res
 */
export function sendSandboxFrame(req, res) {
    res.setHeader('Content-Security-Policy', SANDBOX_FRAME_CSP);
    res.removeHeader('Content-Security-Policy-Report-Only');
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(SANDBOX_FRAME_HTML);
}
