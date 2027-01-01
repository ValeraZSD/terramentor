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
    `https://learn.terramentor.com/site/privacy?${language === 'nl' ? 'lang=nl#anonieme-statistieken' : 'lang=en#anonymous-statistics'}`;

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
        {t("Terramentor shares anonymous statistics, such as whether it is in use and on which system, to help us improve it.")}{' '}
        {t("You can turn this off in Settings → Library & about.")} <PrivacyLink />
    </p>;
}

/** Everything the message holds (docs/SECURITY.md, "Anonymous statistics"), with this installation's own values. */
export function CountedFields({ link }: { link?: boolean }) {
    const { t, i18n } = useTranslation();
    const status = useInstallCount();
    if (!status?.counts) return null;
    const { version, system, chip } = status.details;
    return (
        <Explain summary={t("What is shared")}>
            <ul className="list-disc space-y-1.5 ps-4">
                <li>{t("At most once a day: that the app is in use, and whether it is the first time ever, this week or this month.")}</li>
                <li>{t("Once a month: version, system, processor type and language. Here: {{details}}.", { details: [version, system, chip, languageLabel(i18n.language, i18n.language)].join(', ') })}</li>
                <li>{t("The month sharing started, or that the app was in use before that, and whether it is still in use after 1, 7, 30, 90 and 365 days.")}</li>
            </ul>
            <p className="mt-2">
                {t("There is no name or ID in it, and nothing from your courses. Our own server in Germany adds it up and keeps only the totals.")}{' '}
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
            title={t("Share anonymous statistics?")}
            maxWidth="max-w-md"
            footer={<>
                <Button className="flex-1" onClick={() => void chooseCount(false)}>{t("No thanks")}</Button>
                <Button className="flex-1" onClick={() => void chooseCount(true)}>{t("Share")}</Button>
            </>}
        >
            <div className="space-y-3 text-secondary">
                <p>{t("This shows us how many installations are in use, and which versions and systems to support. Nothing from your courses is included.")}</p>
                <p>{t("Terramentor works the same either way, and you can change this in Settings → Library & about.")} <PrivacyLink /></p>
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
                {t("Terramentor shares anonymous statistics, such as whether it is in use and on which system, to help us improve it.")}{' '}
                <button type="button" onClick={() => navigate('/settings#library/install-count')} className="text-accent-fg hover:underline">{t("What is shared")}</button>
            </p>
            <div className="flex gap-2 shrink-0 ms-auto">
                <Button size="sm" onClick={() => void chooseCount(false)}>{t("Turn off")}</Button>
                <Button size="sm" onClick={() => toldOfCount('done')}>{t("OK")}</Button>
            </div>
        </Strip>
    );
}
