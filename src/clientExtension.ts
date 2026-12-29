// Optional client modules, for a deployment that needs them: every file in
// src/extensions/ (none ship with the app), merged in name order. Vite reads
// the folder when it builds, so a module is part of the build that holds it and
// nothing at run time can name one. The server's side is server/extension.js.
//
// A module's default export is an object; every member is optional:
//
//   SecurityPanel   Settings → Devices & security, in place of the password
//                   panel. `fallback` is that panel, to show where it applies.
//   DevicesPanel    the same screen's other-devices panel, the same way.
//   AiPanel         Settings → AI & Models, a panel of its own above the
//                   model's settings (none is there without it).
//   ModelPermission the question before the model is first used, where the
//                   server's `modelPermission` hook waits for the learner's yes
//                   (src/modelPermission.ts). It asks, saves the answer itself,
//                   then calls `onAnswer`: a yes sends the request again.
//   reportTo        whoever runs this deployment gets a copy of each report.
//                   `Notice` tells the learner where a report is made, before it is
//                   sent, and shows all of what goes. `send` sends it before
//                   the report is filed: true when the copy was taken, false
//                   when none was and the report is filed without one; a throw
//                   files nothing (ui/ReportItem.tsx `useReportCopy`).
//   onSignedOut     a request came back signed out (a 401 with `authRequired`),
//                   or the auth status says so: the server's body. Returns true
//                   when it took over (sent the page elsewhere); the lock
//                   screen is shown otherwise. Never asked in the phone app,
//                   whose own start screen takes it. A module that makes its
//                   own requests hands a signed-out answer to `takeSignedOut`
//                   (src/phoneSession.ts), and signs out by `signOutOfApp`.
//
// Texts a module's screens use, or texts it replaces, go beside it as
// src/extensions/texts/<language>.json (src/i18n/index.ts). The fields a
// server's sign-in hook adds to the auth status are in the store as
// `authExtra` (`useStore(s => s.authExtra)`).
import type { ComponentType, ReactNode } from 'react';
import type { SentReport } from './utils/itemReports';

export interface ClientExtension {
    SecurityPanel?: ComponentType<{ fallback: ReactNode }>;
    DevicesPanel?: ComponentType<{ fallback: ReactNode }>;
    AiPanel?: ComponentType;
    ModelPermission?: ComponentType<{ onAnswer: (allowed: boolean) => void }>;
    reportTo?: {
        Notice: ComponentType<{ report: SentReport }>;
        send: (report: SentReport) => Promise<boolean>;
    };
    onSignedOut?: (body: Record<string, unknown>) => boolean;
}

/** `import.meta.glob` is Vite's: called, never inspected (src/i18n/index.ts
 *  discoverLoaders says why). Under the esbuild harnesses it throws: no modules. */
function discover(): Record<string, { default?: ClientExtension }> {
    try {
        return import.meta.glob<{ default?: ClientExtension }>('./extensions/*.{ts,tsx}', { eager: true });
    } catch {
        return {};
    }
}

const found = discover();

export const clientExtension: Readonly<ClientExtension> = Object.freeze(
    Object.assign({}, ...Object.keys(found).sort().map((name) => found[name].default ?? {})),
);
