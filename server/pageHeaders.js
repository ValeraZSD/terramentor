// The headers every answer of the server carries (server/app.js sets them first).
//
// A list and not only a middleware: a copy of the built client served without
// this server (the phone app) sends the same ones, read from here by its build.
// No imports, so that build can load it alone. tools/script-src-gates.mjs
// compares a running server's answers with it.

// Most of the policy stays REPORT-ONLY: enforcing it blind would break the
// styles KaTeX and Mermaid inject.
export const CSP_REPORT_ONLY = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "media-src 'self' blob:",
    "frame-src 'self'",
    "frame-ancestors 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
].join('; ');
// The ENFORCED part: directives no feature relies on. Each shuts a door that injected markup would
// otherwise have (an <object>, a <base href>, a <form action>).
//
// `frame-src`: a model-written sketch could navigate its own frame to another host carrying data,
// and no policy of the frame governs that. The parent's frame-src does, so frames go only to this
// app (widget-csp-gates.mjs and security-gates.mjs pin it). No `blob:`: a frame sent to a blob it
// made would run without the frame's first script.
//
// `connect-src` and `worker-src`: the client talks only to this server (other hosts go through
// netSafety.js), and its workers, the atlas GIF encoder and the study engine, are built files.
//
// `script-src 'self'`: script that got in as markup does not run, and strings are not turned into
// code. index.html has no inline script, and formulas and chart data are read by interpreters,
// never compiled (math-codegen is aliased to src/components/visuals/mathCodegen.cjs). The frames
// run inline script under their own policy: they load /sandbox.html (server/sandboxFrame.js)
// instead of being srcdoc documents, which would inherit this one. tools/script-src-gates.mjs pins
// the parts.
export const CSP_ENFORCED = [
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "frame-src 'self'",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "script-src 'self'",
].join('; ');

/**
 * What the page itself is sent, name to value. The two frame documents replace
 * the policy with their own and send no report-only one
 * (server/sandboxFrame.js, server/runnerFrame.js).
 */
export const PAGE_HEADERS = Object.freeze({
    'X-Content-Type-Options': 'nosniff',
    // Saved links open external sites, and a local origin must not be
    // announced to them.
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': CSP_ENFORCED,
    'Content-Security-Policy-Report-Only': CSP_REPORT_ONLY,
});

/** What a built file is sent, caching aside: the same as the page. */
export const FILE_HEADERS = PAGE_HEADERS;

// The worker that opens a downloaded course (src/offline/engine) runs SQLite as WebAssembly, which
// `script-src 'self'` refuses. It is a file of its own, so it gets a policy of its own and the page's
// stays as it is: this one may compile WebAssembly, no string as code, and may load and ask nothing.
/** Its name, as the build gives it (tools/vite-plugin-engine.mjs). */
export const STUDY_ENGINE_FILE = /^\/assets\/study-engine-[\w-]+\.js$/;
export const STUDY_ENGINE_HEADERS = Object.freeze({
    'X-Content-Type-Options': PAGE_HEADERS['X-Content-Type-Options'],
    'Referrer-Policy': PAGE_HEADERS['Referrer-Policy'],
    'Content-Security-Policy': "default-src 'none'; script-src 'wasm-unsafe-eval'",
});
