import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import Modal from '../Modal';
import Checkbox from '../Checkbox';
import { Select } from '../ui/Select';
import Switch from '../ui/Switch';
import { Button } from '../ui/Button';
import { SettingRow } from '../ui/SettingRow';
import { useUsd } from '../live/PastSessions';
import { refreshTalk, useTalk } from '../talk/talk';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { settingTargetId } from '../../utils/settingTarget';
import { switchSaver, valueSaver } from '../../utils/switchSaver';
import type { SettingsSnapshot } from './settingsSnapshot';

/** What an hour of talking costs on the learner's own Gemini key, in USD at list prices
 *  (server/live/price.js, LIVE_1_PRICE): three talks of 4 to 12 minutes with little silence came
 *  to between 2.4 and 3.2. Change both when a new measurement or price says so. */
const TALK_HOUR_USD = { low: 2, high: 4 };
/** The limits the server takes (server/settingsSchema.js, labs_talk_limit), and its default. */
const LIMITS = ['0.25', '0.5', '1', '2', '5'];
const DEFAULT_LIMIT = '1';

/**
 * Labs: talking with the tutor (src/components/talk/). Two rows of the Labs
 * list: the switch, and once it is on, what one talk may cost before it pauses.
 * Turning it on first says what is sent, to whom, what it costs and what is
 * kept, and asks the learner to confirm a paid Gemini plan, as the screen
 * teacher's switch does and for the same reason.
 */
export default function TalkLabs({ snapshot }: { snapshot: SettingsSnapshot | null }) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const usd = useUsd();
    const [on, setOn] = useState(false);
    const [limit, setLimit] = useState(DEFAULT_LIMIT);
    const [asking, setAsking] = useState(false);
    const [paid, setPaid] = useState(false);
    const [failed, setFailed] = useState<'switch' | 'limit' | null>(null);
    const saveOn = useRef(switchSaver()).current;
    const saveLimit = useRef(valueSaver<string>()).current;
    /** Writes go one after another, so the last press is what the server keeps. */
    const writes = useRef<Promise<unknown>>(Promise.resolve());
    const hintId = useId();
    const paidId = useId();

    useEffect(() => {
        if (!snapshot?.ok) return;
        setOn(snapshot.values.labs_talk === 'on');
        setLimit(LIMITS.includes(snapshot.values.labs_talk_limit) ? snapshot.values.labs_talk_limit : DEFAULT_LIMIT);
    }, [snapshot]);

    const put = (key: 'labs_talk' | 'labs_talk_limit', value: string) => () =>
        (writes.current = writes.current.catch(() => { }).then(() => api.setSetting(key, value)));
    const writeOn = async (next: boolean) => {
        setFailed(null);
        try { await saveOn(next, setOn, put('labs_talk', next ? 'on' : 'off')); }
        catch { setFailed('switch'); }
        // The talk buttons on every screen follow the switch.
        void refreshTalk();
    };
    const writeLimit = async (next: string) => {
        setFailed(null);
        try { await saveLimit(next, limit, setLimit, put('labs_talk_limit', next)); }
        catch { setFailed('limit'); }
        void refreshTalk();
    };
    const close = () => { setAsking(false); setPaid(false); };
    const notSaved = <p role="alert" className="px-gutter py-row text-help text-danger">{t("That was not saved. Try again.")}</p>;

    return (
        <>
            <SettingRow
                id={settingTargetId('labs-talk')}
                label={t("Talk with the tutor")}
                hint={<span id={hintId}>{t("Talk about a topic out loud. The tutor asks, listens and uses your files; what is said is kept as text. Start from the sound wave beside a topic's title or in the assistant.")}</span>}
                control={<Switch checked={on} disabled={!snapshot?.ok} onChange={next => { if (next) setAsking(true); else void writeOn(false); }} label={t("Talk with the tutor")} describedBy={hintId} />}
            />
            {failed === 'switch' && notSaved}
            {on && (
                <SettingRow
                    id={settingTargetId('labs-talk-limit')}
                    label={t("Spending limit for one talk")}
                    hint={t("It pauses and asks; only you can go on past it.")}
                    control={(
                        <Select fit value={limit} disabled={!snapshot?.ok} onChange={v => void writeLimit(v)} aria-label={t("Spending limit for one talk")} className="tabular-nums">
                            {LIMITS.map(v => <option key={v} value={v}>{usd(Number(v))}</option>)}
                        </Select>
                    )}
                />
            )}
            {failed === 'limit' && notSaved}

            <Modal
                isOpen={asking}
                onClose={close}
                title={t("Turn on talking with the tutor?")}
                maxWidth="max-w-lg"
                footer={(
                    <>
                        <Button variant="quiet" onClick={close}>{t("Cancel")}</Button>
                        <Button variant="primary" disabled={!paid} onClick={() => { close(); void writeOn(true); }}>{t("Turn on")}</Button>
                    </>
                )}
            >
                <div className="space-y-3 text-normal">
                    <div>
                        <h3 className="font-semibold text-strong">{t("What goes to Google")}</h3>
                        <p>{t("While a talk runs, what you say and type goes live to Google through your Gemini key. So do the topic with its lesson and your notes on it, its place in the course, your About you text and the parts of your files that fit. Google may keep them for a short time under its terms.")}</p>
                        <p className="mt-2">{t("That holds even when your other AI runs on this computer. The microphone also picks up people near you. The tutor can search this course's files, and a talk started from a conversation takes its last 20 messages along, whatever they are about.")}</p>
                    </div>
                    <div>
                        <h3 className="font-semibold text-strong">{t("Microphone")}</h3>
                        <p>{t("The microphone is on only from the moment you start a talk until you pause or end it. Terramentor keeps the text of the talk as a conversation in the assistant, never the sound.")}</p>
                    </div>
                    <div>
                        <h3 className="font-semibold text-strong">{t("What it costs")}</h3>
                        <p>{t("Google charges your Gemini key while you talk: about USD {{low}} to {{high}} an hour. A talk pauses at {{limit}}, and you can change that amount here.", { low: fmt(TALK_HOUR_USD.low), high: fmt(TALK_HOUR_USD.high), limit: usd(Number(limit)) })}</p>
                    </div>
                    <label htmlFor={paidId} className="flex items-start gap-3 rounded-lg bg-inset p-3">
                        <Checkbox id={paidId} checked={paid} onChange={setPaid} className="mt-0.5" />
                        <span>{t("My Gemini key is on a paid plan. On the free plan, Google may use all of this to improve its products.")}</span>
                    </label>
                </div>
            </Modal>
        </>
    );
}

/** Whether this server offers the switch; asked again each time the page is shown. */
export function useTalkSwitchOffered(active: boolean): boolean {
    useEffect(() => { if (active) void refreshTalk(); }, [active]);
    return useTalk(s => s.status !== null && !s.status.refused);
}
