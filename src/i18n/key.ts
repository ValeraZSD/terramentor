/**
 * Mark a string in a module-level table as a translation KEY without
 * translating it there. A table built once at import time cannot call `t()`
 * (the language may change later), so the table keeps the English and the
 * render site does `t(row.label)`; `k()` is what lets the extraction tools see
 * the key. Identity at runtime.
 *
 * Its own file, with no imports: `visuals/registry.ts` marks its kind labels
 * with it and the server loads that file in Node, where the i18next runtime of
 * `./index.ts` cannot load.
 */
// A key the render site draws WITH a count is marked `k(key, { count: 0 })`:
// the extractor reads the `count` beside the key and keeps its plural forms.
export const k = (key: string, _plural?: { count: number }): string => key;
