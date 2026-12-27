import { useRef, useState } from 'react';
import { AlertTriangle, CirclePause, Copy, Check, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AITaskFailure } from '../types';
import { useStore } from '../store';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { useOriginTitle } from '../hooks/useOriginTitle';
import { usePlaceIsHere } from '../hooks/usePlaceIsHere';
import { addCreditUrl, failureFix, failureIsCalm, failureReason, notDoneKey, settingsKey } from '../utils/failureCause';
import { uiLocale } from '../utils/locale';
import { scrollIntoViewWithin } from '../utils/scrollWithin';
import { originPlace, originSentence, taskTitle } from '../utils/taskPlace';
import Modal from './Modal';
import OwnLine from './ui/OwnLine';
import ScrollShade from './ui/ScrollShade';
import { Button, ButtonLink } from './ui/Button';
import { Explain } from './ui/Disclosure';

/**
 * Why a background job did not finish.
 *
 * What a person reads is three things: what did not happen ("Your course was
 * not created"), why, in one sentence (`failureReason`, the same one its row in
 * the task bar says), and the one button that helps (`failureFix`). It once
 * opened on "This generation failed", the reason twice, and a table of
 * `create_project`, `writing_topics` and 437ms.
 *
 * All of that is still here, for whoever wants it or is asked for it in a bug
 * report, under a closed "Technical details" with the button that copies it.
 * Nothing there is inferred: every line is what the server recorded, and a
 * fact it did not have is absent.
 */

const when = (iso: string | null) => {
    if (!iso) return null;
    try { return new Date(iso).toLocaleString(uiLocale()); } catch { return iso; }
};

function Row({ label, value }: { label: string; value: string | number | null | undefined }) {
    if (value === null || value === undefined || value === '') return null;
    return (
        <div className="flex gap-3 py-1.5">
            <dt className="w-28 shrink-0 text-muted">{label}</dt>
            <dd className="min-w-0 break-words text-normal">{value}</dd>
        </div>
    );
}

/** What a program wrote, as it wrote it. */
function Raw({ title, children, rawRef }: { title: string; children: string; rawRef?: React.Ref<HTMLDivElement> }) {
    return (
        <div ref={rawRef} className="mt-3">
            <h3 className="mb-1 font-medium text-normal">{title}</h3>
            <ScrollShade
                frameClassName="overflow-hidden rounded-lg bg-inset has-[>:focus-visible]:ring-2 has-[>:focus-visible]:ring-focus"
                className="max-h-48 p-3 outline-none"
                surface="from-inset"
                tabIndex={0}
                role="region"
                aria-label={title}
            >
                <pre dir="ltr" className="select-text whitespace-pre-wrap break-words text-start text-caption text-normal">{children}</pre>
            </ScrollShade>
        </div>
    );
}

export default function TaskFailureModal({ failure, onClose, onOpenOrigin, onRetry }: {
    failure: AITaskFailure;
    onClose: () => void;
    /** Go back to where the failed task was started, when the record says. */
    onOpenOrigin?: () => void;
    /** Start the same job again, for one that can be (a course creation). */
    onRetry?: () => void;
}) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    // The store's, not the router's: the task bar is also mounted where no router is.
    const navigate = useStore(s => s._navigate);
    // The number follows the interface language, the unit comes from the locale.
    const ran = (n: number | null) => (n == null ? null
        : n < 1000 ? t("{{ms}}ms", { ms: fmt(n) })
            : t("{{n}} s", { n: fmt(n / 1000, { decimals: 1 }) }));
    const [copied, setCopied] = useState(false);
    const record = useRef<HTMLDivElement>(null);
    const originTitle = useOriginTitle(failure.origin);
    const origin = originSentence(failure.origin, originTitle);
    const back = originPlace(failure.origin);
    const here = usePlaceIsHere()(back);
    const calm = failureIsCalm(failure);

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(JSON.stringify(failure, null, 2));
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            // `navigator.clipboard` is undefined over plain http, which is how
            // this app is reached from a phone: the record is selected instead,
            // ready for the system's own Copy.
            const words = record.current?.querySelector('pre');
            if (record.current && words) {
                scrollIntoViewWithin(record.current, { boundary: record.current.closest<HTMLElement>('[role="dialog"]') });
                window.getSelection()?.selectAllChildren(words);
            }
        }
    };

    // One way on, the one that helps. With none (AI is paused, and time is the
    // cure) there is only Close.
    const fix = failureFix(failure);
    const creditUrl = fix === 'credit' ? addCreditUrl(failure) : null;
    const next = creditUrl ? (
        <ButtonLink variant="primary" href={creditUrl} target="_blank" rel="noopener noreferrer" trailing={<ExternalLink className="h-4 w-4" aria-hidden="true" />}>
            {t("Add credits")}
        </ButtonLink>
    ) : fix === 'settings' ? (
        <Button variant="primary" onClick={() => { onClose(); navigate?.('/settings#ai'); }}>{t(settingsKey(failure))}</Button>
    ) : fix === 'again' && onRetry ? (
        <Button variant="primary" onClick={onRetry}>{t("Try again")}</Button>
    ) : fix === 'again' && back && onOpenOrigin && !here ? (
        <Button variant="primary" onClick={onOpenOrigin}>{t(back.openKey)}</Button>
    ) : null;

    const produced = failure.produced;
    return (
        <Modal
            isOpen
            onClose={onClose}
            layer="z-[60]"
            maxWidth="max-w-lg"
            title={t(notDoneKey(failure))}
            note={<OwnLine>{taskTitle(failure, t)}</OwnLine>}
            icon={calm
                ? <CirclePause className="h-6 w-6 text-secondary" />
                : <AlertTriangle className="h-6 w-6 text-warning" />}
            footer={<>
                {/* Paid, or put right in Settings, the reader tries again from here; its cross closes it. */}
                {(creditUrl || fix === 'settings') && onRetry
                    ? <Button variant="neutral" onClick={onRetry}>{t("Try again")}</Button>
                    : <Button variant={next ? 'quiet' : 'neutral'} onClick={onClose}>{t("Close")}</Button>}
                {next}
            </>}
        >
            <p data-failure-reason className="text-body text-normal">{failureReason(failure, t)}</p>

            <Explain className="mt-4" summary={t("Technical details")}>
                {origin && <p data-task-origin>{t(origin.key, origin.params)}</p>}
                <dl className="mt-1 divide-y divide-hairline">
                    <Row label={t("When")} value={when(failure.at)} />
                    <Row label={t("Message")} value={failure.message} />
                    <Row label={t("Task")} value={failure.kind} />
                    <Row label={t("Step")} value={failure.phase || failure.lastMessage} />
                    <Row label={t("Model")} value={failure.model} />
                    <Row label={t("Provider")} value={failure.provider} />
                    <Row label={t("Endpoint")} value={failure.endpoint} />
                    <Row label={t("HTTP status")} value={failure.httpStatus} />
                    <Row label={t("Attempts")} value={failure.attempts} />
                    <Row label={t("Error code")} value={failure.code} />
                    <Row label={t("Ran for")} value={ran(failure.elapsedMs)} />
                    {/* How far it got: the difference between "the model never
                        answered" and "it answered for 40 seconds then broke". */}
                    <Row
                        label={t("Produced")}
                        value={produced?.contentChars || produced?.thinkingChars
                            ? t("{{content}} answer chars, {{thinking}} reasoning chars", { content: fmt(produced.contentChars), thinking: fmt(produced.thinkingChars) })
                            : t("nothing — it failed before the model replied")}
                    />
                    <Row label={t("Underlying causes")} value={failure.causes?.join(' · ')} />
                </dl>
                {(failure.responseBody || failure.rawResponse) && (
                    <Raw title={t("What the endpoint actually returned")}>{(failure.responseBody || failure.rawResponse)!}</Raw>
                )}
                <Raw title={t("Full record")} rawRef={record}>{JSON.stringify(failure, null, 2)}</Raw>
                <Button
                    size="sm"
                    className="mt-3"
                    onClick={copy}
                    icon={copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
                >
                    {copied ? t("Copied") : t("Copy for a bug report")}
                </Button>
            </Explain>
        </Modal>
    );
}
