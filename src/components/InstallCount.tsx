import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { chooseCount, toldOfCount, useCountAsk, useInstallCount } from '../hooks/useInstallCount';
import { languageLabel } from '../i18n';
import { useStore } from '../store';
import Modal from './Modal';
import { Button } from './ui/Button';
import { Explain } from './ui/Disclosure';
import { Strip } from './update/UpdateNotice';

/** The policy is written in English and Dutch. */
const privacyUrl = (language: string) =>
    `https://learn.terramentor.com/site/privacy?${language === 'nl' ? 'lang=nl#installaties-tellen' : 'lang=en#counting-installs'}`;

function PrivacyLink() {
    const { t, i18n } = useTranslation();
    return <a href={privacyUrl(i18n.language)} target="_blank" rel="noopener noreferrer" className="text-accent-fg hover:underline">{t("Privacy policy")}</a>;
}

/**
 * In the welcome, under the card of a step short enough to leave it in sight.
 * Somebody is told once the line was on the screen; who never saw it (a small
 * window, "Set up later") gets `CountNotice` in the app.
 */
export function WelcomeCountLine() {
    const { t } = useTranslation();
    const due = useCountAsk() === 'notice';
    const [shown, setShown] = useState(due);
    if (due && !shown) setShown(true);
    const line = useRef<HTMLParagraphElement>(null);
    useEffect(() => {
        if (!shown) return;
        const sight = new IntersectionObserver(all => { if (all.some(at => at.isIntersecting)) toldOfCount('done'); }, { threshold: .9 });
        sight.observe(line.current!);
        return () => sight.disconnect();
    }, [shown]);
    if (!shown) return null;
    return <p ref={line} className="mt-4 px-5 sm:px-8 text-sm text-muted">
        {t("Terramentor counts how many installations are in use, since when and on which systems.")}{' '}
        {t("It sends no name, no ID and nothing from your courses.")}{' '}
        {t("You can turn this off in Settings → Library & about.")} <PrivacyLink />
    </p>;
}

/** Everything the message holds (docs/SECURITY.md, "Counting installs"), with this installation's own values. */
export function CountedFields({ link }: { link?: boolean }) {
    const { t, i18n } = useTranslation();
    const status = useInstallCount();
    if (!status?.counts) return null;
    const { version, system, chip } = status.details;
    return (
        <Explain summary={t("What is sent")}>
            <ul className="list-disc space-y-1.5 ps-4">
                <li>{t("On a day you open the app: that it was opened, and whether that is the first time, or the first time this week or this month.")}</li>
                <li>{t("Once a month: its version, your system, the processor type and the app's language. Here: {{details}}.", { details: [version, system, chip, languageLabel(i18n.language, i18n.language)].join(', ') })}</li>
                <li>{t("In which month it was first counted, or that it was in use before counting began. This goes with the first message, and when it is still in use after 1, 7, 30, 90 and 365 days.")}</li>
            </ul>
            <p className="mt-2">
                {t("The app itself remembers when it was counted, so it needs no ID. Our own server in Germany adds the message to its totals, does not keep it, and never writes your IP address down.")}{' '}
                {link && <PrivacyLink />}
            </p>
        </Explain>
    );
}

/**
 * The question, where the law wants a yes before anything is counted. The two
 * answers look the same, and closing it is a no: it is asked once.
 */
export function CountQuestion() {
    const { t } = useTranslation();
    const ask = useCountAsk();
    return (
        <Modal
            isOpen={ask === 'question'}
            onClose={() => void chooseCount(false)}
            closeButton={false}
            title={t("May we count this installation?")}
            maxWidth="max-w-md"
            footer={<>
                <Button className="flex-1" onClick={() => void chooseCount(false)}>{t("Don't count")}</Button>
                <Button className="flex-1" onClick={() => void chooseCount(true)}>{t("Count it")}</Button>
            </>}
        >
            <div className="space-y-3 text-secondary">
                <p>
                    {t("Downloads do not tell us how many people use Terramentor. If you say yes, the app tells us on the days you open it that it is in use, since when and on which system.")}{' '}
                    {t("It sends no name, no ID and nothing from your courses.")}
                </p>
                <p>{t("If you say no, nothing is sent, and the app works just the same. You can change your answer in Settings → Library & about.")} <PrivacyLink /></p>
                <CountedFields />
            </div>
        </Modal>
    );
}

/**
 * In the strip under the header, for an app that was in use before counting
 * began: it counts a day after the line first came, or at OK, unless it is
 * turned off. Shown until answered; a failed update, in the same strip, goes first.
 */
export function CountNotice() {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const shown = useCountAsk() === 'notice';
    const waits = useStore(s => s.updateStatus?.install?.result?.ok === false);
    useEffect(() => { if (shown && !waits) toldOfCount('shown'); }, [shown, waits]);
    if (!shown || waits) return null;
    return (
        <Strip>
            <Info className="w-5 h-5 text-accent-fg shrink-0 self-start sm:self-center" aria-hidden="true" />
            <p className="min-w-0 flex-1 basis-64">
                {t("Terramentor now counts how many installations are in use, since when and on which systems.")}{' '}
                {t("It sends no name, no ID and nothing from your courses.")}{' '}
                <button type="button" onClick={() => navigate('/settings#library/install-count')} className="text-accent-fg hover:underline">{t("What is sent")}</button>
            </p>
            <div className="flex gap-2 shrink-0 ms-auto">
                <Button size="sm" onClick={() => void chooseCount(false)}>{t("Don't count")}</Button>
                <Button size="sm" onClick={() => toldOfCount('done')}>{t("OK")}</Button>
            </div>
        </Strip>
    );
}
