// Put the app's stylesheet AFTER the start screen in the built `index.html`.
//
// `index.html` draws the start screen itself, with its own few style rules, so
// that it can be on view while the app downloads. Vite writes the stylesheet
// link last in <head>, and a stylesheet there holds back every paint, the
// drawing's and the page colour's included. Below the drawing it holds back
// only what comes after it; the app's module still waits for it.
//
// A stylesheet loaded later (the maths one) is added to <head>, so in the built
// app it now comes BEFORE this one: between two equal rules the app's wins.
//
// `order: 'post'` runs once Vite has written its tags. List this plugin before
// the build id's (`vite-plugin-build-id.mjs`), whose stamp covers the page.

const STYLESHEET = /[ \t]*<link\b[^>]*\brel="stylesheet"[^>]*>\r?\n?/g;

export function startScreenPlugin() {
    return {
        name: 'terramentor-start-screen',
        apply: 'build',
        transformIndexHtml: {
            order: 'post',
            handler(html) {
                const links = html.match(STYLESHEET) ?? [];
                const rest = html.replace(STYLESHEET, '');
                const start = rest.indexOf('<div id="start"');
                const end = start < 0 ? -1 : rest.indexOf('</div>', start);
                if (end < 0) throw new Error('index.html has no start screen to put the stylesheet after');
                const after = end + '</div>'.length;
                return `${rest.slice(0, after)}\n${links.map((l) => `    ${l.trim()}`).join('\n')}${rest.slice(after)}`;
            },
        },
    };
}
