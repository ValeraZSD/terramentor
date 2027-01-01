import { useState, useRef, useEffect, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../../utils/settingTarget';
import { valueSaver } from '../../utils/switchSaver';
import { useSaveOnLeaving } from '../../hooks/useSaveOnLeaving';
import { useStore } from '../../store';
import { api } from '../../api';
import { Lock } from 'lucide-react';
import { Field, TextInput } from '../ui/Field';
import { SettingGroup, SettingRow } from '../ui/SettingRow';
import Switch from '../ui/Switch';
import { Explain } from '../ui/Disclosure';
import { ChoiceRows, ListSection, NOTE_TEXT } from '../ui/List';
import { DaysOffSettings } from '../breaks/DaysOffSection';
import { MainPage, SubPage, SubPageRow, useSubPage } from './SubPage';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import FeedSettingsPanel from './FeedSettingsPanel';
import SrsTuningPanel from './SrsTuningPanel';
import MasteryTuningPanel from './MasteryTuningPanel';
import type { SettingsSnapshot } from './settingsSnapshot';
import { noteAboutYou, useAboutYou } from '../../utils/aboutYou';

// About You: hard character cap (mirrored server-side when injecting into AI
// context) and the fill level at which the counter becomes visible.
const PROFILE_MAX = 3000;
const PROFILE_WARN_AT = 2500;

/** Settings → Learning: proving a topic, the feed, the engine's fit, and the
 *  learner profile. */
export default function LearningSettings({ active, snapshot }: { active: boolean; snapshot: SettingsSnapshot | null }) {
    const { t: tr } = useTranslation();
    const num = useNumberFormat();
    const sub = useSubPage();
    const addToast = useStore(s => s.addToast);
    const codeRunner = useStore(s => s.codeRunner);
    const setCodeRunner = useStore(s => s.setCodeRunner);
    const forgiveSpelling = useStore(s => s.forgiveSpelling);
    const setForgiveSpelling = useStore(s => s.setForgiveSpelling);

    // Mastery & gating
    const [gateMode, setGateMode] = useState<'off' | 'advisory' | 'enforced'>('enforced');
    const [masteryThreshold, setMasteryThreshold] = useState('85');
    const [checkPass, setCheckPass] = useState('80');
    const [checkSize, setCheckSize] = useState('10');
    const [decayDays, setDecayDays] = useState('14');

    // About You (learner profile). Injected into the AI context of every project
    // (server/ai.js buildNodeContext). Blurred while unfocused so it can't be
    // shoulder-surfed; autosaved on blur.
    const [userProfile, setUserProfile] = useState('');
    const [profileFocused, setProfileFocused] = useState(false);
    const savedProfileRef = useRef('');
    // May the assistant offer a line for it (server/rememberOffers.js)? The
    // server sends what holds before the learner has chosen.
    const [offersLines, setOffersLines] = useState(true);

    const profileFocusedRef = useRef(false);
    profileFocusedRef.current = profileFocused;
    const profileRef = useRef('');
    profileRef.current = userProfile;

    // The number being typed, and what its field held when the typing began. The
    // settings are read again whenever the assistant changes one, and what that
    // brings must not land on top of it.
    const typing = useRef<{ field: string; from: string } | null>(null);
    const typed = useRef<Record<string, () => void>>({});
    const field = (name: string, value: string, set: (v: string) => void, save: () => void) => {
        typed.current[name] = save;
        return {
            value,
            onFocus: () => { typing.current = { field: name, from: value }; enteredWith.current = value; },
            onChange: (e: ChangeEvent<HTMLInputElement>) => set(e.target.value),
            onBlur: () => { typing.current = null; save(); },
        };
    };

    // This tab's half of the one settings read (see settingsSnapshot.ts).
    useEffect(() => {
        if (!snapshot?.ok) return;
        const settings = snapshot.values;
        const mode = settings.mastery_gate_mode;
        setGateMode(['off', 'advisory', 'enforced'].includes(mode) ? mode as 'off' | 'advisory' | 'enforced' : 'enforced');
        const at = typing.current;
        const arrive = (name: string, next: string) => (shown: string) =>
            ((at?.field === name && shown !== at.from) || unsaved.current.has(name) ? shown : next);
        setMasteryThreshold(arrive('mastery_threshold', String(Math.round(parseFloat(settings.mastery_threshold || '0.85') * 100))));
        setCheckPass(arrive('mastery_check_pass', String(Math.round(parseFloat(settings.mastery_check_pass || '0.8') * 100))));
        setCheckSize(arrive('mastery_check_size', String(parseInt(settings.mastery_check_size || '10', 10))));
        setDecayDays(arrive('decay_days', String(parseInt(settings.decay_days || '14', 10))));
        // Never over words being typed, or typed and not saved yet.
        if (settings.user_profile !== undefined && !profileFocusedRef.current && profileRef.current === savedProfileRef.current) {
            setUserProfile(settings.user_profile);
            savedProfileRef.current = settings.user_profile;
        }
        if (settings.remember_offers !== undefined) setOffersLines(settings.remember_offers === 'true');
    }, [snapshot]);

    // About You: autosave on blur (only when actually changed)

    const handleProfileBlur = async () => {
        setProfileFocused(false);
        if (userProfile === savedProfileRef.current) return;
        try {
            await api.setSetting('user_profile', userProfile);
            savedProfileRef.current = userProfile;
            noteAboutYou(userProfile);
        } catch (e: any) {
            addToast('error', tr("That wasn't saved"), e?.message);
        }
    };

    useSaveOnLeaving(() => {
        void handleProfileBlur();
        if (typing.current) typed.current[typing.current.field]?.();
    });

    const saveOffersLines = async (on: boolean) => {
        setOffersLines(on);
        try {
            await api.setSetting('remember_offers', String(on));
            useAboutYou.setState({ offers: on });
        } catch (e: any) {
            setOffersLines(!on);
            addToast('error', tr("That wasn't saved"), e.message);
        }
    };

    const gateSaver = useRef(valueSaver<'off' | 'advisory' | 'enforced'>()).current;
    const saveGateMode = async (mode: 'off' | 'advisory' | 'enforced') => {
        try {
            await gateSaver(mode, gateMode, setGateMode, () => api.setSetting('mastery_gate_mode', mode));
        } catch (e: any) {
            addToast('error', tr("That wasn't saved"), e.message);
        }
    };

    // What each number was when its field was entered: a field left as it was
    // writes nothing, or the number on this screen would go back over one
    // changed on another computer since the screen opened.
    const enteredWith = useRef<string | null>(null);
    // Numbers whose last write has not come back, or came back refused, by that write.
    const unsaved = useRef(new Map<string, object>());

    const saveGateNumber = async (key: 'mastery_threshold' | 'mastery_check_pass' | 'mastery_check_size' | 'decay_days', raw: string) => {
        if (raw === enteredWith.current && !unsaved.current.has(key)) return;
        // The clamped number goes back into the field once it is saved: the
        // sentence above it and the stored value must say what the field says,
        // and a save that failed must not leave a number on screen that was never
        // stored. An empty or unreadable field takes the default the server would
        // use. The two pass percentages start at 1: the server reads a stored 0 as
        // "unset" and runs the default (settingsStore.js), so a 0 here would say
        // "proven at 0%" while the gate ran at 85%.
        const whole = (lo: number, hi: number, fallback: number) => {
            const typed = parseInt(raw, 10);
            return Math.max(lo, Math.min(hi, Number.isFinite(typed) ? typed : fallback));
        };
        let value: string;
        let show: string;
        let setField: (v: string) => void;
        if (key === 'decay_days') {
            const n = whole(1, 365, 14);
            value = show = String(n);
            setField = setDecayDays;
        } else if (key === 'mastery_check_size') {
            const n = whole(4, 30, 10);
            value = show = String(n);
            setField = setCheckSize;
        } else {
            const pct = whole(1, 100, key === 'mastery_threshold' ? 85 : 80);
            value = String(pct / 100);
            show = String(pct);
            setField = key === 'mastery_threshold' ? setMasteryThreshold : setCheckPass;
        }
        const write = {};
        unsaved.current.set(key, write);
        try {
            await api.setSetting(key, value);
            // A later number is on its way, or was refused: the field is its.
            if (unsaved.current.get(key) !== write) return;
            unsaved.current.delete(key);
            setField(show);
        } catch (e: any) {
            addToast('error', tr("That wasn't saved"), e.message);
        }
    };

    return (
        <>
            <MainPage active={active}>
            {/* PROVING A TOPIC (the mastery gate). What it decides is ONE thing,
                whether finishing a topic is checked, so that is the question
                asked, in the learner's words. The numbers behind it close under
                a sentence that says what they currently mean: the defaults are
                right for almost everyone, and the sentence is what makes
                changing one of them safe. */}
                <ListSection id={settingTargetId('proving')} heading={tr("Proving a topic")}>
                    <ChoiceRows
                        label={tr("Proving a topic")}
                        name="gate_mode"
                        value={gateMode}
                        onChange={(mode) => void saveGateMode(mode)}
                        options={[
                            { value: 'off', label: tr("Just track"), hint: tr("Mark topics done. Nothing is checked.") },
                            { value: 'advisory', label: tr("Ask me"), hint: tr("Offers the mastery check. You can always mark a topic done anyway.") },
                            { value: 'enforced', label: tr("Require proof"), hint: tr("A topic counts as done only once you pass the mastery check."), tag: tr("Recommended") },
                        ]}
                    />
                    {gateMode !== 'off' && (
                        <div className="px-gutter py-row">
                            <p className={NOTE_TEXT}>
                                {tr("A topic counts as proven at {{threshold}}% estimated mastery, or {{pass}}% on one mastery check. A proven topic starts fading after {{days}} days.", { count: Number(decayDays || 14),
                                    threshold: masteryThreshold || '85', pass: checkPass || '80', days: decayDays || '14',
                                })}
                            </p>
                            <Explain id={settingTargetId('mastery-numbers')} className="mt-1" summary={tr("Fine-tune these numbers")}>
                            {/* Two by two while the box has room, one per line
                                when not; measured on the box (`auto-fit`, at
                                most two since a column takes 45%). Three
                                across from a WINDOW width put the fourth
                                field alone under the other three. `min(100%, …)`:
                                at a large text size 14rem is wider than a
                                phone's box, and a track wider than its grid
                                scrolls sideways. */}
                            <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,max(14rem,45%)),1fr))]">
                                {/* FIELDS FROM THE VOCABULARY, not
                                    hand-sized inputs. These were `px-3 py-2 border
                                    border-slate-300 rounded-lg text-sm` written out
                                    at each call site: a fourth control height on a
                                    page that has exactly three, and the only fields
                                    in Settings that did not come from `ui/Field`. */}
                                <Field label={tr("Mastery estimate to pass (%)")} hint={tr("The app keeps a running estimate of how well you know each topic from every answer you give. Reaching this proves the topic without a mastery check.")}>
                                    {(id) => <TextInput id={id}
                                        type="number" min={1} max={100}
                                        {...field('mastery_threshold', masteryThreshold, setMasteryThreshold, () => saveGateNumber('mastery_threshold', masteryThreshold))}
                                    />}
                                </Field>
                                <Field label={tr("Mastery check score to pass (%)")} hint={tr("One mastery check at this score proves the topic on the spot, whatever the estimate says.")}>
                                    {(id) => <TextInput id={id}
                                        type="number" min={1} max={100}
                                        {...field('mastery_check_pass', checkPass, setCheckPass, () => saveGateNumber('mastery_check_pass', checkPass))}
                                    />}
                                </Field>
                                <Field label={tr("Questions in a mastery check")} hint={tr("Drawn from the topic's question bank, the ones you have not been asked first. A topic with a bigger bank is asked the rest next time.")}>
                                    {(id) => <TextInput id={id}
                                        type="number" min={4} max={30}
                                        {...field('mastery_check_size', checkSize, setCheckSize, () => saveGateNumber('mastery_check_size', checkSize))}
                                    />}
                                </Field>
                                <Field label={tr("Days before a proven topic fades")} hint={tr("After this long without practice, the estimate starts dropping and the feed brings the topic back as a quick recall question.")}>
                                    {(id) => <TextInput id={id}
                                        type="number" min={1} max={365}
                                        {...field('decay_days', decayDays, setDecayDays, () => saveGateNumber('decay_days', decayDays))}
                                    />}
                                </Field>
                            </div>
                        </Explain>
                        </div>
                    )}
                </ListSection>
                <ListSection>
                    <SubPageRow to="feed" hint={tr("Topics at once, reviews a day, lesson length")} />
                    <SubPageRow to="tuning" hint={tr("Optional: the defaults already work.")} />
                </ListSection>
                <ListSection id={settingTargetId('days-off')} heading={tr("Days off")} intro={tr("For all your courses. Nothing is planned, and reviews wait.")}>
                <DaysOffSettings active={active} />
                </ListSection>
                <ListSection
                    id={settingTargetId('learner-profile')}
                    heading={tr("Learner profile")}
                    intro={tr("Your background and experience, so the tutor pitches lessons at your level. Stored on this computer and sent to the AI provider you connect. If you turn on sync, the sync server gets a copy too.")}
                >
                <div className="p-gutter">
                    <div className="relative rounded-lg border border-control bg-field focus-within:ring-2 focus-within:ring-accent/60 focus-within:border-accent transition overflow-hidden">
                        <textarea
                            value={userProfile}
                            maxLength={PROFILE_MAX}
                            rows={5}
                            onChange={(e) => setUserProfile(e.target.value.slice(0, PROFILE_MAX))}
                            onFocus={() => setProfileFocused(true)}
                            onBlur={handleProfileBlur}
                            placeholder={tr("e.g. Nurse, left school 20 years ago. Good at biology, rusty at maths and new to formulas. I like short explanations with everyday examples.")}
                            aria-label={tr("Learner profile — background shared with the AI tutor")}
                            className={`block w-full min-h-32 max-h-96 px-3 py-2 bg-transparent text-sm text-strong placeholder:text-faint resize-y outline-none transition duration-200 ${!profileFocused && userProfile ? 'blur-[5px] select-none' : ''}`}
                        />
                        {/* Privacy veil: purely visual (blur + hint pill); clicks pass
                    through to the textarea, which unblurs on focus. */}
                        {!profileFocused && userProfile && (
                            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                                <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface/85 text-xs font-medium text-secondary shadow-sm">
                                    <Lock className="w-3 h-3" /> {tr("Private — press to view or edit")}
                                </span>
                            </div>
                        )}
                    </div>
                    <div className="flex items-center justify-between gap-3 mt-1.5">
                        <p className="text-sm text-muted">{tr("Saved when you leave the box.")}</p>
                        {userProfile.length >= PROFILE_WARN_AT && (
                            <span className={`text-xs font-medium tabular-nums shrink-0 ${userProfile.length >= PROFILE_MAX ? 'text-danger' : 'text-warning'}`}>
                                {num(userProfile.length)}/{num(PROFILE_MAX)}
                            </span>
                        )}
                    </div>
                </div>
                <SettingRow
                    id={settingTargetId('remember-offers')}
                    label={tr("Let the assistant suggest additions")}
                    htmlFor="remember-offers-switch"
                    hint={tr("When you tell the assistant something about yourself, it can offer to add that sentence here. Nothing is added until you press Add.")}
                    control={<Switch id="remember-offers-switch" label={tr("Let the assistant suggest additions")} checked={offersLines} disabled={!snapshot?.ok} onChange={(on) => void saveOffersLines(on)} />}
                />
                </ListSection>
                {/* How an answer you give is marked. Spelling is off by default:
                    in a language course it is often the skill
                    (server/answerFormats.js, spellingSlipOf). Code runs on this
                    device (src/runner/) unless switched off. */}
                <SettingGroup title={tr("Your answers")}>
                    <SettingRow
                        id={settingTargetId('spelling')}
                        label={tr("Forgive spelling slips")}
                        htmlFor="setting-forgive-spelling"
                        hint={tr("One small slip in a longer word counts as right, and the right spelling is shown. A wrong letter in place of another still counts as wrong. Leave this off when spelling is what you are learning.")}
                        control={<Switch id="setting-forgive-spelling" label={tr("Forgive spelling slips")} checked={forgiveSpelling} onChange={(on) => void setForgiveSpelling(on)} />}
                    />
                    <SettingRow
                        id={settingTargetId('run-code')}
                        label={tr("Run code answers")}
                        htmlFor="setting-code-runner"
                        hint={tr("Python and JavaScript answers run on this device, checked against the question's tests. When an answer cannot be checked that way, or this is off, the AI judges it instead.")}
                        control={<Switch id="setting-code-runner" label={tr("Run code answers")} checked={codeRunner} onChange={(on) => void setCodeRunner(on)} />}
                    />
                </SettingGroup>
            </MainPage>

            {/* The home stream's dials (FeedSettingsPanel.tsx). */}
            <SubPage id="feed" active={active}>
                <FeedSettingsPanel active={active && sub === 'feed'} />
            </SubPage>

            {/* Both panels are measured engines for someone tuning them, with
                fitted defaults a new learner should not touch. */}
            <SubPage id="tuning" active={active}>
                <ListSection
                    id={settingTargetId('fit-engine')}
                    intro={tr("Tunes review timing and topic progress to you. Optional: the defaults already work.")}
                >
                    <SrsTuningPanel active={active && sub === 'tuning'} />
                    <MasteryTuningPanel active={active && sub === 'tuning'} />
                </ListSection>
            </SubPage>
        </>
    );
}
