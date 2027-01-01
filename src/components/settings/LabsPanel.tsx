import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScreenShare } from 'lucide-react';
import { api } from '../../api';
import { refusedHere } from '../../refusedSettings';
import Modal from '../Modal';
import Checkbox from '../Checkbox';
import Switch from '../ui/Switch';
import ActionLine from '../ui/ActionLine';
import { Button } from '../ui/Button';
import { SettingRow } from '../ui/SettingRow';
import { ListSection } from '../ui/List';
import PastSessions, { usePastSessions, useUsd } from '../live/PastSessions';
import { switchSaver } from '../../utils/switchSaver';
import { settingTargetId } from '../../utils/settingTarget';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { uiLocale } from '../../utils/locale';
import SpendingLimitRow, { useSpendingLimit } from './SpendingLimit';
import TalkLabs, { useTalkSwitchOffered } from './TalkLabs';
import type { SettingsSnapshot } from './settingsSnapshot';

/**
 * What an hour of live session costs on the learner's own Gemini key, in USD, and the day
 * Google's price list was read (aistudio.google.com/docs/pricing, Gemini 4 Live, paid tier per
 * 1M tokens: in 0.75 text, 3.00 audio, 1.00 image/video; out 4.50 text, 12.00 audio). Every
 * turn bills the whole context, which the session compresses between 12k and 24k tokens, so the
 * hour follows how often the teacher speaks: two measured sessions came to about 1 an hour (few
 * replies) and about 17 (five replies a minute). Re-read the page and change all three together
 * when Google changes its prices.
 */
const LIVE_HOUR_USD = { low: 1, high: 17, pricedAt: '2026-12-16' };

/** "December 2026", in the interface language, from a `YYYY-MM-DD` day. */
function monthOf(day: string): string {
    const [y, m, d] = day.split('-').map(Number);
    return new Intl.DateTimeFormat(uiLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * Labs: features that work and are still being shaped. The screen teacher
 * (src/components/live/TeacherView.tsx) and talking with the tutor (TalkLabs).
 * Turning the screen teacher on first
 * says, in plain words, what it sends and to whom and what an hour costs on
 * the learner's key (LIVE_HOUR_USD, kept by hand), and asks the learner to
 * confirm the Gemini key is on a paid plan: Google offers no way to check, and
 * on the free tier what it sees may be used to improve Google's products.
 */
export default function LabsPanel({ active, snapshot }: { active: boolean; snapshot: SettingsSnapshot | null }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const fmt = useNumberFormat();
    const [on, setOn] = useState(false);
    const [asking, setAsking] = useState(false);
    const [paid, setPaid] = useState(false);
    const [failed, setFailed] = useState(false);
    const save = useRef(switchSaver()).current;
    /** Writes go one after another, so the last press is what the server keeps; a failed one does not block the next. */
    const writes = useRef<Promise<unknown>>(Promise.resolve());
    /** Counts the presses: only the newest write's answer says whether the panel shows "not saved". */
    const pressed = useRef(0);
    const hintId = useId();
    const paidId = useId();
    const past = usePastSessions(active);
    const [recordOn, setRecordOn] = useState(false);
    const [recordFailed, setRecordFailed] = useState(false);
    /** What the server holds for the record switch: the switch shows a press at once, the consent text only what was written. */
    const [recordStored, setRecordStored] = useState(false);
    const saveRecord = useRef(switchSaver()).current;
    const recordWrites = useRef<Promise<unknown>>(Promise.resolve());
    const recordPressed = useRef(0);
    const recordHintId = useId();

    // The settings are read once when Settings opens, and the switch takes no press before that
    // read succeeds: a late read cannot move it after a press, and after a failed read it is not
    // offered as a confirmed off.
    useEffect(() => {
        if (snapshot?.ok) {
            setOn(snapshot.values.labs_screen_teacher === 'on');
            setRecordOn(snapshot.values.labs_screen_teacher_record === 'on');
            setRecordStored(snapshot.values.labs_screen_teacher_record === 'on');
        }
    }, [snapshot]);

    // The record switch saves like the screen-teacher one: one write at a time, and only the newest press reports.
    const writeRecord = async (next: boolean) => {
        const mine = ++recordPressed.current;
        setRecordFailed(false);
        const put = () => (recordWrites.current = recordWrites.current.catch(() => { }).then(() => api.setSetting('labs_screen_teacher_record', next ? 'on' : 'off')).then(() => setRecordStored(next)));
        // The writes run one after another, so the last one that took is what the server holds.
        try { await saveRecord(next, setRecordOn, put); }
        catch { if (recordPressed.current === mine) setRecordFailed(true); }
    };

    const write = async (next: boolean) => {
        const mine = ++pressed.current;
        setFailed(false);
        const put = () => (writes.current = writes.current.catch(() => { }).then(() => api.setSetting('labs_screen_teacher', next ? 'on' : 'off')));
        // An earlier press that fails after a later one was made does not report the later one as unsaved.
        try { await save(next, setOn, put); }
        catch { if (pressed.current === mine) setFailed(true); }
    };

    const confirm = async () => {
        setAsking(false);
        setPaid(false);
        await write(true);
    };

    const limit = useSpendingLimit('labs_screen_teacher_limit', snapshot);
    const usd = useUsd();
    const talkOffered = useTalkSwitchOffered(active);

    // A switch the server refuses is not offered. A teacher already on can still be used, so its
    // record switch stays while the server takes it; sessions from before stay to open or delete.
    const recordShown = on && !past.recordRefused;
    if (past.switchRefused && !recordShown && !past.sessions.length && !talkOffered) return null;

    return (
        <section className={active ? '' : 'hidden'}>
            <ListSection heading={t("Labs")}>
                {!past.switchRefused && (<>
                <SettingRow
                    id={settingTargetId('labs-screen-teacher')}
                    label={t("Screen teacher")}
                    hint={<span id={hintId}>{t("Share one window and a teacher on Gemini Live talks you through it, marking the copy of the window shown in Terramentor.")}</span>}
                    control={<Switch checked={on} disabled={!snapshot?.ok} onChange={(next) => { if (next) setAsking(true); else void write(false); }} label={t("Screen teacher")} describedBy={hintId} />}
                    more={on || failed ? (
                        <div className="space-y-3">
                            {failed && <p role="alert" className="text-help text-danger">{t("That was not saved. Try again.")}</p>}
                            {on && (
                                <ActionLine>
                                    <Button size="sm" variant="neutral" icon={<ScreenShare className="w-4 h-4" aria-hidden="true" />} onClick={() => navigate('/teacher')}>{t("Open the screen teacher")}</Button>
                                </ActionLine>
                            )}
                        </div>
                    ) : null}
                />
                </>)}
                {on && !refusedHere('labs_screen_teacher_limit') && <SpendingLimitRow id={settingTargetId('labs-screen-teacher-limit')} label={t("Spending limit for one session")} limit={limit} />}
                {recordShown && (
                    <SettingRow
                        id={settingTargetId('labs-screen-teacher-record')}
                        label={t("Keep a record of each session")}
                        hint={<span id={recordHintId}>{t("Keeps what was said, the marks, and the window as the teacher saw it at each reply, on this computer only. Open or delete each record under Past sessions.")}</span>}
                        control={<Switch checked={recordOn} disabled={!snapshot?.ok} onChange={(next) => void writeRecord(next)} label={t("Keep a record of each session")} describedBy={recordHintId} />}
                        more={recordFailed ? <p role="alert" className="text-help text-danger">{t("That was not saved. Try again.")}</p> : null}
                    />
                )}
                {talkOffered && <TalkLabs snapshot={snapshot} />}
                {past.sessions.length > 0 && (
                    <div className="px-gutter py-row">
                        <PastSessions sessions={past.sessions} onRecordGone={past.recordGone} />
                    </div>
                )}
            </ListSection>

            <Modal
                isOpen={asking}
                onClose={() => { setAsking(false); setPaid(false); }}
                title={t("Turn on the screen teacher?")}
                maxWidth="max-w-lg"
                footer={(
                    <>
                        <Button variant="quiet" onClick={() => { setAsking(false); setPaid(false); }}>{t("Cancel")}</Button>
                        <Button variant="primary" disabled={!paid} onClick={() => void confirm()}>{t("Turn on")}</Button>
                    </>
                )}
            >
                <div className="space-y-3 text-normal">
                    <p>{recordStored
                        ? t("While the teacher is on, it sees the one window or browser tab you share and hears your microphone. Both go live to Google through your Gemini key, and Google may keep them for a short time under its terms. Terramentor keeps a record of the session on this computer; turn that off in Settings, under Labs.")
                        : t("While the teacher is on, it sees the one window or browser tab you share and hears your microphone. Both go live to Google through your Gemini key, and Google may keep them for a short time under its terms. Terramentor stores none of it.")}</p>
                    <p>{t("It does not know which fields are private: keep passwords and private things out of that window while it watches. Pause, End or the browser's Stop sharing stops it at once.")}</p>
                    <p>{t("Google charges your Gemini key while the teacher is live: about USD {{low}} to {{high}} an hour at Google's prices ({{month}}).", { low: fmt(LIVE_HOUR_USD.low), high: fmt(LIVE_HOUR_USD.high), month: monthOf(LIVE_HOUR_USD.pricedAt) })}</p>
                    <p>{t("The more it speaks and draws, the more it costs. A session pauses at {{limit}}, and you can change that amount in Settings, under Labs.", { limit: usd(Number(limit.limit)) })}</p>
                    <label htmlFor={paidId} className="flex items-start gap-3 rounded-lg bg-inset p-3">
                        <Checkbox id={paidId} checked={paid} onChange={setPaid} className="mt-0.5" />
                        <span>{t("My Gemini key is on a paid plan. On the free plan, Google may use what it sees and hears to improve its products.")}</span>
                    </label>
                </div>
            </Modal>
        </section>
    );
}
