import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import { SettingNote } from '../ui/SettingRow';

/**
 * One block of the "Fit the engine to your history" card: its name, what it
 * is, the measured facts, then the action with its precondition on the left —
 * the same foot the activity log has, so the two collapsed diagnostic groups
 * in Settings read the same way.
 *
 * The facts are neither carded nor framed: the opened row is already the
 * block, and even a hairline frame inside it read as a box in a box. They sit
 * on the block's own text edge; a hairline only parts the facts from what
 * follows them. On a narrow card the action goes under its precondition and
 * fills that line (`ActionLine`).
 *
 * `result` is the only answer a press gets, so its place is always there and
 * is a live region: a screen reader hears what lands in it. `quietResult` is
 * for a press whose answer the facts above already show.
 */
export function TuningBlock({ title, note, actions, hint, result, quietResult, children }: {
    title: React.ReactNode;
    note: React.ReactNode;
    actions: React.ReactNode;
    hint: React.ReactNode;
    result?: React.ReactNode;
    quietResult?: string;
    children: React.ReactNode;
}) {
    return (
        <section className="px-4 py-4">
            <h3 className="font-medium text-strong">{title}</h3>
            <SettingNote className="mt-1">{note}</SettingNote>
            <div className="mt-1 divide-y divide-line">
                {children}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <p className={`${ACTION_LINE_TEXT} text-sm text-muted`}>{hint}</p>
                <ActionLine>{actions}</ActionLine>
            </div>
            <div role="status" className="relative">
                {result
                    ? <div className="mt-2 text-sm text-secondary">{result}</div>
                    : quietResult && <p className="sr-only">{quietResult}</p>}
            </div>
        </section>
    );
}

/**
 * One measured fact: what it is, then what it says, then the fine print.
 *
 * A label pushed to one end of a row and its value to the other stops reading
 * as a PAIR the moment two of them sit side by side: the value ends up nearer
 * the next label than its own, and the row is four things in no stated order
 * ("630 on 495 cards   Parameters in use" — what to what?). Stacking binds the
 * two by proximity at every width, which is also the only arrangement that
 * survives the ~390px workspace panel. The qualifier goes on its own line
 * underneath rather than trailing the value behind a "·", so the headline
 * number is the thing the eye lands on.
 */
export function Fact({ label, value, sub, testId }: {
    label: React.ReactNode;
    value: React.ReactNode;
    sub?: React.ReactNode;
    testId?: string;
}) {
    return (
        <div className="min-w-0">
            <div className="text-sm text-muted">{label}</div>
            <div
                className="mt-0.5 text-base font-medium text-strong tabular-nums"
                data-testid={testId}
            >
                {value}
            </div>
            {/* A sentence gets a measure; a number does not. `max-w-prose` is a
                no-op in the narrow panel and stops the explanations running the
                full width of a 1280px card, where a line is too long to track
                back to its own start. */}
            {sub && <div className="mt-0.5 max-w-prose text-sm text-muted tabular-nums">{sub}</div>}
        </div>
    );
}

/** The strip of facts at the top of a tuning card. Columns come from the
 *  CONTAINER's width (auto-fit), never a breakpoint — this panel is as likely
 *  to be read at 390px as at 900px. */
export function FactStrip({ children }: { children: React.ReactNode }) {
    return (
        <div className="py-2.5 grid gap-x-8 gap-y-3 grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
            {children}
        </div>
    );
}
