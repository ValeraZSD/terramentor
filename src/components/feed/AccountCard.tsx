import { useEffect, useRef, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useStore } from '../../store';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useSyncState } from '../../hooks/useSyncState';
import { isAIUsable } from '../../utils/aiStatus';
import { hostOf, OUR_HOST } from '../../utils/syncHost';
import LineCard from './LineCard';

const DISMISS_KEY = 'account_offer_dismissed';
const LATE_MS = 3000;         // a card later than this would push down a lesson being read

/**
 * An account, named once on Today for a learner who began without one: the
 * welcome offers it only to people who have one already.
 *
 * Shown where a first lesson has been read, About you is not waiting for an
 * answer (one line at a time), and this computer could sign in and has not.
 * "Not now" puts it away for good; Settings → Account & sync keeps the switch.
 * Read once, as Today opens, like AboutYouCard.
 */
export default function AccountCard() {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const addToast = useStore(s => s.addToast);
    const sync = useSyncState();
    const [show, setShow] = useState(false);
    const [opened] = useState(() => performance.now());
    // Whether this computer can sign in was known in time too: the two answers come apart.
    const [inTime, setInTime] = useState(false);
    const known = !!sync;
    useEffect(() => { if (known && performance.now() - opened < LATE_MS) setInTime(true); }, [known, opened]);

    useEffect(() => {
        let live = true;
        api.getSettings().then(async s => {
            if (!s.first_lesson_read_at || s[DISMISS_KEY] === 'true') return;
            // About you asks only where a model answers, so only there does this wait for it.
            const asksAboutYou = s.about_you_ask === 'true' && !String(s.user_profile ?? '').trim() && isAIUsable(await api.getAIStatus());
            if (live && !asksAboutYou && performance.now() - opened < LATE_MS) setShow(true);
        }).catch(() => { /* looked at again next visit */ });
        return () => { live = false; };
    }, [opened]);

    // The button pressed is gone with the toast or the card: focus goes to the card it brought back.
    const card = useRef<HTMLElement>(null);
    const focusOnReturn = useRef(false);
    useEffect(() => {
        if (!show || !focusOnReturn.current) return;
        focusOnReturn.current = false;
        card.current?.focus({ preventScroll: true });
    }, [show]);

    const canSignIn = !!sync?.available && sync.onComputer && sync.mayPress && !sync.isMaster && !sync.connection && (sync.phase ?? 'off') === 'off'
        // What is said of the account is true of ours, not of a server someone else runs.
        && hostOf(sync.defaultMaster ?? '') === OUR_HOST;
    if (!show || !inTime || !canSignIn) return null;

    const put = async (dismissed: boolean) => {
        focusOnReturn.current = !dismissed;
        setShow(!dismissed);
        try { await api.setSetting(DISMISS_KEY, String(dismissed)); } catch {
            focusOnReturn.current = dismissed;
            setShow(dismissed);
            addToast('error', t("Could not save"));
            return;
        }
        if (dismissed) addToast('info', t("It stays in Settings → Account & sync."), undefined, { label: t("Undo"), run: () => put(false) });
    };

    return (
        <LineCard ref={card} icon={<Smartphone className="w-4 h-4" />} title={t("Study on your phone too")} action={t("Set up")}
            onAction={() => navigate('/settings#sync')} onDismiss={() => void put(true)}>
            {t("With a free account your courses are also online: on your phone, in any browser and on your other computers.")}
        </LineCard>
    );
}
