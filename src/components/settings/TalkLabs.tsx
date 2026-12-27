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
    /** The running talk keeps the limit it began with. */
    const running = useTalk(s => s.phase !== 'idle' || !!s.status?.running);
    const [on, setOn] = useState(false);
    const [limit, setLimit] = useState(DEFAULT_LIMIT);
    const [asking, setAsking] = useState(false);
    const [paid, setPaid] = useState(false);
    const [failed, setFailed] = useState<'switch' | 'limit' | null>(null);
    const saveOn = useRef(switchSaver()).current;
    const saveLimit = useRef(valueSaver<string>()).current;
    /** Writes go one after another, so the last press is what the server keeps. */
    const writes = useRef<Promise<unknown>>(Promise.resolve());
    /** An earlier press that fails after a later one was made does not report the later one as unsaved. */
    const pressed = useRef({ switch: 0, limit: 0 });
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
        const mine = ++pressed.current.switch;
        setFailed(null);
        try { await saveOn(next, setOn, put('labs_talk', next ? 'on' : 'off')); }
        catch { if (pressed.current.switch === mine) setFailed('switch'); }
        // The talk buttons on every screen follow the switch.
        void refreshTalk();
    };
    const writeLimit = async (next: string) => {
        const mine = ++pressed.current.limit;
        setFailed(null);
        try { await saveLimit(next, limit, setLimit, put('labs_talk_limit', next)); }
        catch { if (pressed.current.limit === mine) setFailed('limit'); }
        void refreshTalk();
    };
    const close = () => { setAsking(false); setPaid(false); };
    const notSaved = <p role="alert" className="text-help text-danger">{t("That was not saved. Try again.")}</p>;

    return (
        <>
            <SettingRow
                id={settingTargetId('labs-talk')}
                label={t("Talk with the tutor")}
                hint={<span id={hintId}><span className="block">{t("Talk about a topic out loud. The tutor asks, listens and uses your files; what is said is kept as text. Start from the sound wave beside a topic's title or in the assistant.")}</span><span className="block">{t("It runs on Google Gemini with your own paid key.")}</span></span>}
                control={<Switch checked={on} disabled={!snapshot?.ok} onChange={next => { if (next) setAsking(true); else void writeOn(false); }} label={t("Talk with the tutor")} describedBy={hintId} />}
                more={failed === 'switch' ? notSaved : null}
            />
            {on && (
                <SettingRow
                    id={settingTargetId('labs-talk-limit')}
                    label={t("Spending limit for one talk")}
                    hint={<><span className="block">{t("It pauses and asks; only you can go on past it.")}</span><span className="block">{t("The last answer can go a little over it.")}</span>{running && <span className="block">{t("A new limit counts from the next talk.")}</span>}</>}
                    control={(
                        <Select fit value={limit} disabled={!snapshot?.ok} onChange={v => void writeLimit(v)} aria-label={t("Spending limit for one talk")} className="tabular-nums">
                            {LIMITS.map(v => <option key={v} value={v}>{usd(Number(v))}</option>)}
                        </Select>
                    )}
                    more={failed === 'limit' ? notSaved : null}
                />
            )}

            <Modal
                isOpen={asking}
                onClose={close}
                title={t("Turn on talking with the tutor?")}
                maxWidth="max-w-lg"
                footer={(
                    <>
                        {/* Beside the button it unlocks, not under a text a phone has to scroll. */}
                        <label htmlFor={paidId} className="flex basis-full items-start gap-3 pb-1 text-normal">
                            <Checkbox id={paidId} checked={paid} onChange={setPaid} className="mt-0.5" />
                            <span>{t("My Gemini key is on a paid plan. On the free plan, Google may use all of this to improve its products.")}</span>
                        </label>
                        <Button variant="quiet" onClick={close}>{t("Cancel")}</Button>
                        <Button variant="primary" disabled={!paid} onClick={() => { close(); void writeOn(true); }}>{t("Turn on")}</Button>
                    </>
                )}
            >
                <div className="space-y-3 text-normal">
                    {/* First: a phone shows only the top of this text above the button. */}
                    <div>
                        <h3 className="font-semibold text-strong">{t("What it costs")}</h3>
                        <p>{t("Google charges your Gemini key until you pause or end the talk, also while nobody speaks: about USD {{low}} to {{high}} an hour. A talk pauses at {{limit}}, and you can change that amount here.", { low: fmt(TALK_HOUR_USD.low), high: fmt(TALK_HOUR_USD.high), limit: usd(Number(limit)) })}</p>
                        <p>{t("The last answer can go a little over it.")}</p>
                    </div>
                    <div>
                        <h3 className="font-semibold text-strong">{t("What goes to Google")}</h3>
                        <p>{t("While a talk runs, this goes live to Google through your Gemini key, even when your other AI runs on this computer:")}</p>
                        <ul className="my-1 list-disc space-y-0.5 ps-5">
                            <li>{t("What you say and type, and what people near you say")}</li>
                            <li>{t("The page you have open, and what the tutor looks up while you talk: in your courses, documents, old chats, past answers and settings, or on the web, if you allow that in Settings")}</li>
                            <li>{t("The topic with its lesson, your private notes on it, its place in the course and the course's goal")}</li>
                            <li>{t("The parts of this course's files that fit, and your About you text")}</li>
                            <li>{t("The last 20 messages, when you start from a conversation")}</li>
                        </ul>
                        <p>{t("Google may keep it for a short time under its terms.")}</p>
                    </div>
                    <div>
                        <h3 className="font-semibold text-strong">{t("What it can change")}</h3>
                        <p>{t("The tutor can prepare changes to your cards, topics, courses, plan and settings. Each waits on the screen, and nothing changes until you confirm it there.")}</p>
                    </div>
                    <div>
                        <h3 className="font-semibold text-strong">{t("Microphone")}</h3>
                        <p>{t("The microphone is on only from the moment you start a talk until you pause or end it. Terramentor keeps the text of the talk as a conversation in the assistant, never the sound.")}</p>
                        <p>{t("A talk goes on while the assistant is closed. It pauses after 3 minutes without speech.")}</p>
                    </div>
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
