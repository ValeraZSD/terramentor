import { useState, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../../utils/settingTarget';
import { useStore } from '../../store';
import { api } from '../../api';
import { Globe, SlidersHorizontal, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { Field, PasswordInput, TextInput } from '../ui/Field';
import Switch from '../ui/Switch';
import { Explain, ExpandableSection } from '../ui/Disclosure';
import { SectionHeader, Panel, StatusDot } from './SettingsParts';
import type { SettingsSnapshot } from './settingsSnapshot';
import { serverText } from '../../utils/serverText';

// The hosted search backends. Their keys are write-only — Settings types a
// replacement and never reads the stored value back.
type SearchProvider = 'tavily' | 'brave' | 'jina';
const SEARCH_PROVIDERS: { id: SearchProvider; label: string }[] = [
    { id: 'tavily', label: 'Tavily' },
    { id: 'brave', label: 'Brave' },
    { id: 'jina', label: 'Jina' },
];

// The last SearXNG address write, settled either way. Each write waits for the
// one before it, so an older address never lands after a newer one. Held here,
// not in the component: Settings opened again is a new instance, and a write
// still waiting from the last one must stay ahead of what is typed now.
let searxngWrites: Promise<unknown> = Promise.resolve();
let searxngOut = 0;
let searxngLast = 0;
let searxngSavedCount = 0;
// What the server holds, as far as the writes that settled say. Shared for the
// same reason as the queue, so a Settings opened while writes are out never
// trusts what it read then over a write that settled since.
let searxngSaved = '';
// What the server will hold once the writes still out are saved: leaving the
// field on this address sends nothing, and a refused address puts this back
// (the saved one, or a newer address still on its way).
let searxngAhead = '';
// A settings read that came back while a write was out, and how many writes
// had been saved then. A refusal proves only that its own write did not land,
// not that no other window saved since: with no write saved after the read,
// the read is what the server holds.
let searxngRead: { address: string; savedCount: number } | null = null;
// Every open Settings, told when an address is refused: one opened while that
// write was out shows the address too, though it did not send it.
const searxngRefused = new Set<(sent: string) => void>();
function writeSearxng(value: string) {
    const address = value.trim();
    const n = ++searxngLast;
    searxngOut++;
    searxngAhead = address;
    const write = searxngWrites.then(() => api.setSetting('searxng_url', value)).then(
        (result) => { searxngSaved = address; searxngSavedCount++; return result; },
        (error) => {
            if (searxngRead?.savedCount === searxngSavedCount) searxngSaved = searxngRead.address;
            if (n === searxngLast) searxngAhead = searxngSaved;
            for (const putBack of searxngRefused) putBack(address);
            throw error;
        },
    ).finally(() => { searxngOut--; });
    searxngWrites = write.catch(() => { });
    return write;
}

/** Settings → Web & research → Answering with the web: the switch, and behind
 *  "Advanced search" SearXNG and the hosted search keys. */
export default function WebAnswersSection({ active, snapshot }: { active: boolean; snapshot: SettingsSnapshot | null }) {
    const { t: tr } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [searxngUrl, setSearxngUrl] = useState('');
    // The hosted search backends: one write-only key each. The server reports
    // only whether a key is saved, never its value.
    const [searchKeyInputs, setSearchKeyInputs] = useState<Record<SearchProvider, string>>({ tavily: '', brave: '', jina: '' });
    const [searchKeySaved, setSearchKeySaved] = useState<Record<SearchProvider, boolean>>({ tavily: false, brave: false, jina: false });
    const savedSearchKeysRef = useRef<Record<SearchProvider, string>>({ tavily: '', brave: '', jina: '' });
    // Whether each key WORKS, which is a different question from whether one is
    // saved and can only be answered by spending a search. `unknown` is the
    // honest state for a key that was saved in an earlier session and has not
    // been asked anything since — the panel says "Not checked", never green.
    const [searchKeyStatus, setSearchKeyStatus] = useState<Record<SearchProvider, { state: 'none' | 'unknown' | 'checking' | 'ok' | 'failed'; detail?: string }>>(
        { tavily: { state: 'none' }, brave: { state: 'none' }, jina: { state: 'none' } },
    );
    // Whether an ANSWER may reach the web. On in a new library, kept as it was
    // in one an older build made (server/database.js); the model decides per
    // question whether to search, and each answer shows what it searched for.
    const [webSearch, setWebSearch] = useState(false);
    const searxngInputRef = useRef<HTMLInputElement>(null);
    const searxngSkipBlurRef = useRef(false);
    // The settings read tells what the server holds only if no address write
    // was out when this Settings opened and none has been saved since: one
    // refused or still out has not changed what the server holds.
    const searxngSavedAtOpen = useRef(searxngOut === 0 ? searxngSavedCount : -1);
    // The writes saved when this Settings opened and asked for the read: one
    // saved after may have landed after the read, so it outranks it.
    const searxngCountAtOpen = useRef(searxngSavedCount);
    // Whether the learner came back to the field while its save was out.
    // Ctrl+S's own refocus comes in the same task as the leaving, so it is
    // told apart by `searxngLeavingRef`, set for that task only.
    const searxngReturnedRef = useRef(false);
    const searxngLeavingRef = useRef(false);
    // Whether the learner has typed in the field. Until then an empty field
    // may only mean the settings read has not come back (or failed), and
    // leaving it must not save that empty value over the saved address.
    const searxngEditedRef = useRef(false);

    // A refused address puts back the saved one, or a newer one still on its
    // way, unless the field has moved on since (typed again, or "Use the
    // default" pressed while the save was out). The address put back is not
    // one the learner typed, so a settings read may fill the field again.
    useEffect(() => {
        const putBack = (sent: string) =>
            setSearxngUrl((current) => {
                if (current.trim() !== sent) return current;
                searxngEditedRef.current = false;
                return searxngAhead;
            });
        searxngRefused.add(putBack);
        return () => { searxngRefused.delete(putBack); };
    }, []);

    // This section's half of the one settings read (see settingsSnapshot.ts).
    useEffect(() => {
        if (!snapshot?.ok) return;
        const settings = snapshot.values;
        api.getSearchKeys().then(status => {
            setSearchKeySaved({
                tavily: !!status.tavily, brave: !!status.brave, jina: !!status.jina,
            });
            // A key from an earlier session is UNKNOWN, not connected. Only
            // a request can turn that green, and one is not spent to draw a
            // panel the learner may only be passing through.
            setSearchKeyStatus(s => {
                const next = { ...s };
                for (const { id } of SEARCH_PROVIDERS) {
                    next[id] = { state: status[id] ? 'unknown' : 'none' };
                }
                return next;
            });
        }).catch(() => { });
        // A trusted read fills the field unless the learner has typed in it
        // (a field showing the old saved address, or nothing, is not typed in).
        // Else the read may be older than a write (one from an earlier visit
        // still out, or one saved while the read was): show the address on its
        // way, unless the field has one already. A write out at opening that
        // was refused before the read came back changed nothing: with none out
        // now and none saved since opening, the read is trusted too.
        if (searxngSavedAtOpen.current === searxngSavedCount
            || (searxngOut === 0 && searxngCountAtOpen.current === searxngSavedCount)) {
            const before = searxngSaved;
            const read = settings.searxng_url || '';
            searxngSaved = read.trim();
            searxngRead = null;
            if (searxngOut === 0) searxngAhead = searxngSaved;
            // An empty field the learner typed in is an address emptied on
            // purpose, saved, on its way or still to be left: it stays empty.
            const emptying = searxngEditedRef.current;
            // An empty field equal to an empty saved address is no baseline to
            // replace: it is either untouched (filled above) or that choice.
            setSearxngUrl((current) => ((!current && !emptying) || (current.trim() !== '' && current.trim() === before) ? read : current));
        } else {
            if (searxngOut > 0) searxngRead = { address: (settings.searxng_url || '').trim(), savedCount: searxngCountAtOpen.current };
            // The same for an address emptied on purpose, whether or not the
            // write that was out when Settings opened has come back since.
            setSearxngUrl((current) => current || (searxngEditedRef.current ? '' : searxngAhead));
        }
        setWebSearch(settings.ai_web_search === 'on');
    }, [snapshot]);

    // Hosted search backends: save on blur (an empty field blurring out does
    // nothing — clearing is the Clear button's job), the same semantics as the
    // provider key above.
    const handleSearchKeyBlur = async (p: SearchProvider) => {
        const value = searchKeyInputs[p].trim();
        if (!value || value === savedSearchKeysRef.current[p]) return;
        try {
            await api.setSearchKey(p, value);
            savedSearchKeysRef.current = { ...savedSearchKeysRef.current, [p]: value };
            setSearchKeySaved(s => ({ ...s, [p]: true }));
            addToast('success', tr("Search key saved"));
            // Saving is the moment the answer is wanted, and a key is typed
            // once — so the one request a test costs is spent here rather than
            // leaving a green-looking row that has never been asked anything.
            testSearchKey(p);
        } catch (e: any) {
            addToast('error', tr("Failed to save search key"), e?.message);
        }
    };

    /** Ask the service whether the saved key works. One real search, so it runs
     *  only on a save and on the Test button — never on load. */
    const testSearchKey = async (p: SearchProvider) => {
        setSearchKeyStatus(s => ({ ...s, [p]: { state: 'checking' } }));
        try {
            const r = await api.testSearchKey(p);
            setSearchKeyStatus(s => ({
                ...s,
                [p]: r.ok ? { state: 'ok' }
                    : r.configured ? { state: 'failed', detail: serverText(r) }
                        : { state: 'none' },
            }));
        } catch (e: any) {
            setSearchKeyStatus(s => ({ ...s, [p]: { state: 'failed', detail: e?.message } }));
        }
    };

    const clearSearchKey = async (p: SearchProvider) => {
        try {
            await api.clearSearchKey(p);
            savedSearchKeysRef.current = { ...savedSearchKeysRef.current, [p]: '' };
            setSearchKeyInputs(s => ({ ...s, [p]: '' }));
            setSearchKeySaved(s => ({ ...s, [p]: false }));
            setSearchKeyStatus(s => ({ ...s, [p]: { state: 'none' } }));
            addToast('success', tr("Search key removed"));
        } catch (e: any) {
            addToast('error', tr("Failed to remove search key"), e?.message);
        }
    };

    // Save SearXNG URL (triggered on blur or Enter). A refused one is put back
    // by the listener above, in this Settings and any other open one.
    const handleSearxngSave = async () => {
        if (searxngSkipBlurRef.current) return;
        // Leaving the field without changing it saves nothing and says nothing.
        if (!searxngEditedRef.current || searxngUrl.trim() === searxngAhead) return;
        searxngSkipBlurRef.current = true;
        searxngReturnedRef.current = false;
        searxngLeavingRef.current = true;
        setTimeout(() => { searxngLeavingRef.current = false; }, 0);
        const sent = searxngUrl;
        try {
            await writeSearxng(sent);
            addToast('success', tr("SearXNG URL saved"));
        } catch (e) {
            console.error('Autosave searxng_url failed:', e);
            addToast('error', tr("Failed to save SearXNG URL"), e instanceof Error ? e.message : undefined);
        }
        // Typed on since (Ctrl+S gives the field back while the save is out),
        // or came back to the field: it stays as it is, and leaving it saves
        // a newer address.
        const field = searxngInputRef.current;
        if (!field || field.value !== sent || searxngReturnedRef.current) return;
        // Else leave the field, and that blur saves nothing: Ctrl+S's refocus
        // cleared the flag, and a refused save's blur sent it a second time.
        searxngSkipBlurRef.current = true;
        field.blur();
    };

    const handleTestSearxng = async () => {
        if (!searxngUrl.trim()) {
            addToast('error', tr("Please enter a SearXNG URL first"));
            return;
        }
        try {
            const result = await api.testSearxng(searxngUrl);
            if (result.ok) {
                addToast('success', tr("SearXNG is reachable"));
            } else {
                addToast('error', serverText(result) || tr("Cannot reach SearXNG"));
            }
        } catch {
            addToast('error', tr("Cannot reach SearXNG at this URL"));
        }
    };

    const SEARXNG_DEFAULT_URL = 'http://localhost:8080';

    const handleSetDefaultSearxng = async () => {
        setSearxngUrl(SEARXNG_DEFAULT_URL);
        try {
            await writeSearxng(SEARXNG_DEFAULT_URL);
            addToast('success', tr("SearXNG URL set to default"));
        } catch (e) {
            console.error('Failed to set default searxng_url:', e);
            addToast('error', tr("Failed to set default SearXNG URL"), e instanceof Error ? e.message : undefined);
        }
    };

    // Mastery & gating

    // Mirrored into the store as well as the database: this is the only thing
    // that decides whether a chat turn carries a web lookup, so the line under
    // both composers reads it straight back and says which kind of answer the
    // learner is about to get.
    const saveWebSearch = async (enabled: boolean) => {
        const previous = webSearch;
        setWebSearch(enabled);
        try {
            await api.setSetting('ai_web_search', enabled ? 'on' : 'off');
            useStore.setState({ aiWebSearch: enabled });
            addToast('success', tr("Saved"), enabled
                ? tr("The assistant will look things up when it judges it is needed. Each answer says what it searched for.")
                : tr("Answers stay local. Nothing is sent to a search engine."));
        } catch (e: any) {
            setWebSearch(previous);
            addToast('error', tr("Failed to save"), e.message);
        }
    };

    return (
        <>
            {/* ANSWERING WITH THE WEB — the switch and the engine it
                searches, in one section, so no cross-reference between
                peers is needed. The text under the switch says what
                leaves the machine while it is on, because search terms
                written from a typed question are more personal than a
                topic title (SECURITY.md, "Web search for answers"). */}
            <section className={active ? 'mb-8' : 'hidden'}>
                <SectionHeader title={tr("Answering with the web")} icon={Globe} />
                <Panel flush className="divide-y divide-slate-100 dark:divide-slate-700/60">
                    {/* ONE SWITCH. It was three states — never, ask
                        each question, whenever it helps — and two of
                        them described the same wire: the model decides
                        mid-answer whether it needs a lookup, so "ask"
                        and "whenever it helps" both mean the tool is
                        there. A choice whose options cannot be told
                        apart by what happens is not a choice, and the
                        per-question switch beside the composer asked
                        the same permission a second time. What replaced
                        it is a line under the composer saying the
                        answer CAN search — state, not a control. */}
                    <div id={settingTargetId('web-answers')} className="p-4">
                        <div className="flex items-center justify-between gap-4">
                            <div className="min-w-0">
                                <p className="font-medium text-slate-900 dark:text-white">{tr("Let answers use the web")}</p>
                                <p className="text-sm text-slate-500 dark:text-slate-400">
                                    {tr("The assistant decides when to search. Each answer shows its searches and links the pages it used.")}
                                </p>
                            </div>
                            <Switch checked={webSearch} onChange={saveWebSearch} label={tr("Let answers use the web")} />
                        </div>
                        {/* Under the switch it is about, folded: read once. */}
                        <Explain summary={tr("What is sent")} className="mt-3">
                            {tr("With it on, the search terms the assistant writes go to DuckDuckGo, Wikipedia and GitHub, plus any engine under Advanced search, and it opens the pages it picks. The terms may include words from your question, and every answer lists the terms it used. Off, answers send nothing to a search engine.")}
                        </Explain>
                    </div>
                    {/* ADVANCED SEARCH: a self-hosted engine and paid keys.
                        Both only ADD to the built-in sources, which work
                        without either, so they wait behind one row instead of
                        standing between the switch and everything below. */}
                    <ExpandableSection
                        id={settingTargetId('advanced-search')}
                        variant="row"
                        icon={SlidersHorizontal}
                        title={tr("Advanced search")}
                        desc={tr("Your own search engine, or a key for a paid one. Optional.")}
                        // Folded, the row still says whether something in it
                        // is set, so a key saved here last month is not hidden.
                        aside={searxngUrl.trim() || SEARCH_PROVIDERS.some(({ id }) => searchKeySaved[id]) ? tr("In use") : undefined}
                        flushBody
                    >
                        <div className="divide-y divide-slate-100 dark:divide-slate-700/60">
                            <div className="p-4">
                                <Field
                                    label={<>{tr("Search engine")}{' '}<span className="font-normal text-slate-500 dark:text-slate-400">{tr("(optional)")}</span></>}
                                    help={tr("A self-hosted SearXNG instance. Its results are added on top of the built-in Wikipedia, DuckDuckGo and GitHub sources — both when the AI curates learning resources and when it answers with the web.")}
                                    hint={<>{tr("Self-hosted meta-search engine. Run")}{' '}<code className="bg-slate-100 dark:bg-slate-700 px-1 rounded">docker run -d -p 8080:8080 searxng/searxng</code> {tr("to get started.")}</>}
                                >
                                    {id => (
                                        // The buttons beside the field while the ROW
                                        // has room (the field keeps 12rem), under it
                                        // when not; `sm:` keyed it on the window.
                                        <div className="flex flex-wrap gap-2">
                                            <TextInput
                                                className="flex-[1_1_12rem]"
                                                id={id}
                                                ref={searxngInputRef}
                                                value={searxngUrl}
                                                onChange={e => {
                                                    searxngSkipBlurRef.current = false;
                                                    searxngEditedRef.current = true;
                                                    setSearxngUrl(e.target.value);
                                                }}
                                                onFocus={() => {
                                                    searxngSkipBlurRef.current = false;
                                                    if (!searxngLeavingRef.current) searxngReturnedRef.current = true;
                                                }}
                                                onBlur={handleSearxngSave}
                                                onKeyDown={e => {
                                                    if (e.key === 'Enter') {
                                                        e.preventDefault();
                                                        handleSearxngSave();
                                                    }
                                                }}
                                                spellCheck={false}
                                                autoComplete="off"
                                                placeholder="http://localhost:8080"
                                            />
                                            {/* Two buttons BESIDE each other at every width.
                                                They were `w-full` below `sm`, which on a
                                                phone drew the field and both actions as
                                                three stacked full-width bars — a shape that
                                                says "three equal things to do" about one
                                                field and two small actions on it. They are
                                                short words; they fit a 390px row with room
                                                to spare. */}
                                            <div className="flex gap-2 shrink-0">
                                                <Button onClick={handleTestSearxng}>{tr("Test")}</Button>
                                                <Button onClick={handleSetDefaultSearxng}>{tr("Use the default")}</Button>
                                            </div>
                                        </div>
                                    )}
                                </Field>
                            </div>
                            <div className="p-4">
                                {/* One line at the surface, the why behind the
                                    disclosure: the paragraph that rode on the
                                    first field was the longest text left in the
                                    open page, and it was about all three keys,
                                    not Tavily's. */}
                                {/* One line and no "Why add a key" disclosure under
                                    it: that one, opened inside this opened row, was
                                    a block inside a block. */}
                                <p className="mb-4 max-w-prose text-sm text-slate-500 dark:text-slate-400">
                                    {tr("A key joins that engine to every search, on top of the built-in ones — stored in your database, sent only to its own service.")}
                                </p>
                                {/* THREE CARDS ACROSS, not three stacked rows. They
                                    are the same control three times over — one
                                    field, one optional pair of buttons — and stacked
                                    they read as three separate settings and cost
                                    three screenfuls of scroll on a phone to say one
                                    thing. The grid is CONTAINER-driven
                                    (`auto-fit` + a minimum), never a breakpoint: this
                                    panel is also drawn in a ~390px workspace column
                                    on a wide screen, where `sm:` would promise room
                                    that is not there. Three across on a desktop
                                    panel, two in a narrow one, one on a phone, and
                                    nothing in the markup knows which.

                                    `auto-rows-fr` + `mt-auto` keeps the buttons on a
                                    line when only one card has a key saved — the
                                    Projects grid's device, and never a reserved
                                    invisible row. */}
                                <div className="grid gap-3 auto-rows-fr grid-cols-[repeat(auto-fit,minmax(13rem,1fr))]">
                                    {SEARCH_PROVIDERS.map(({ id: pid, label }) => {
                                        const status = searchKeyStatus[pid];
                                        // A key that is saved but was never asked
                                        // anything is grey, not green: only a real
                                        // request can say "connected", and this panel
                                        // does not spend one to draw itself.
                                        const badge = status.state === 'checking' ? <StatusDot tone="busy">{tr("Checking…")}</StatusDot>
                                            : status.state === 'ok' ? <StatusDot tone="ok">{tr("Connected")}</StatusDot>
                                                : status.state === 'failed' ? <StatusDot tone="bad" title={status.detail}>{tr("Not connected")}</StatusDot>
                                                    : status.state === 'unknown' ? <StatusDot tone="idle">{tr("Not checked")}</StatusDot>
                                                        : undefined;
                                        return (
                                            <div key={pid} className="flex flex-col rounded-lg border border-slate-300 dark:border-slate-600 p-3">
                                                <Field label={label} aside={badge}>
                                                    {id => (
                                                        <PasswordInput
                                                            id={id}
                                                            kind="key"
                                                            value={searchKeyInputs[pid]}
                                                            onChange={e => setSearchKeyInputs(s => ({ ...s, [pid]: e.target.value }))}
                                                            onBlur={() => handleSearchKeyBlur(pid)}
                                                            autoComplete="off"
                                                            spellCheck={false}
                                                            placeholder={searchKeySaved[pid] ? tr("Key saved (hidden)") : tr("API key")}
                                                        />
                                                    )}
                                                </Field>
                                                {/* Why it is not connected, in the service's
                                                    status: "answered HTTP 401" is a
                                                    mistyped key and "answered HTTP 429" is a
                                                    quota, and the two want opposite actions. */}
                                                {status.state === 'failed' && status.detail && (
                                                    <p className="mt-1.5 text-xs text-red-700 dark:text-red-400 break-words">{status.detail}</p>
                                                )}
                                                {searchKeySaved[pid] && (
                                                    <div className="mt-auto flex gap-2 pt-3">
                                                        <Button
                                                            size="sm"
                                                            variant="neutral"
                                                            onClick={() => testSearchKey(pid)}
                                                            busy={status.state === 'checking'}
                                                        >
                                                            {tr("Test")}
                                                        </Button>
                                                        <Button
                                                            size="sm"
                                                            variant="neutral"
                                                            onClick={() => clearSearchKey(pid)}
                                                        >
                                                            {tr("Clear")}
                                                        </Button>
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                    </ExpandableSection>
                </Panel>
            </section>
        </>
    );
}
