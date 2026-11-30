import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ExternalLink, FileUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Modal from './Modal';
import Switch from './ui/Switch';
import { Button } from './ui/Button';
import { Field, Select, TextArea, TextInput } from './ui/Field';
import { languageName, useLanguages } from './ProjectFormFields';
import { api } from '../api';
import { useStore } from '../store';
import { isAIUsable } from '../utils/aiStatus';
import { failureText } from '../utils/failureText';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { currentLocale, isSupportedLanguage } from '../i18n';
import { uiLocale } from '../utils/locale';
import {
    parseWordList, WORD_FIELD_MAX, WORD_LIST_MAX_CHARS, WORD_LIST_MAX_ROWS,
    type WordProblem,
} from '../utils/wordList';
import type { WordListStarter } from '../types';

/** The starter list the empty dialog offers (server/wordLists/). */
const STARTER_ID = 'nl-cvte-supplement';
/** Rows of the preview drawn; the count above says how many there are. */
const PREVIEW_ROWS = 8;
/** Lines left out that are listed one by one before "and N more". */
const PROBLEM_ROWS = 5;

/**
 * Make a deck from a word list: pasted, opened from a .csv/.tsv/.txt file, or
 * the starter list the app ships.
 *
 * The list is read as it is typed, by the same reader the server uses
 * (`utils/wordList.ts`), so the preview is the deck: every row a card, every
 * line left out named with its line number and why. The separator is found,
 * never asked: one word per line, or the word then its meaning after a tab, a
 * semicolon or a comma, the way spreadsheets and other card apps export.
 *
 * A word with no meaning, and the example sentence on each card, are a model's
 * job; they arrive as a task after the deck exists, each checked before it is
 * written. Without a model the cards that have a meaning are made at once and
 * the rest wait for one, which this dialog says before the press.
 */
export default function WordListModal() {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const open = useStore(s => s.wordListOpen);
    const close = useStore(s => s.closeWordList);
    const consumeFile = useStore(s => s.consumeWordListFile);
    const openProject = useStore(s => s.openProject);
    const loadProjects = useStore(s => s.loadProjects);
    const addToast = useStore(s => s.addToast);

    const [name, setName] = useState('');
    const [text, setText] = useState('');
    const [wordLanguage, setWordLanguage] = useState('');
    const [examples, setExamples] = useState(true);
    const [starter, setStarter] = useState<WordListStarter | null>(null);
    const [loadingStarter, setLoadingStarter] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // undefined: still asking; null: no server answer (treated as no model).
    const [aiUsable, setAiUsable] = useState<boolean | undefined>(undefined);
    const fileRef = useRef<HTMLInputElement>(null);
    // Bumped on every reset: a file or starter read that lands after the
    // dialog closed must not fill the next one.
    const session = useRef(0);
    const languages = useLanguages(open);

    const reset = () => {
        session.current++;
        setName(''); setText(''); setWordLanguage(''); setExamples(true);
        setStarter(null); setError(null); setBusy(false);
    };

    const readFile = async (file: File) => {
        const mine = session.current;
        setError(null);
        // A byte bound before reading: a 1 GB file is not read to be refused.
        if (file.size > WORD_LIST_MAX_CHARS * 4) {
            setError(t("This list is longer than {{limit}} characters. Split it into smaller lists.", { limit: num(WORD_LIST_MAX_CHARS) }));
            return;
        }
        try {
            const body = await file.text();
            if (mine !== session.current) return;
            if (body.length > WORD_LIST_MAX_CHARS) {
                setError(t("This list is longer than {{limit}} characters. Split it into smaller lists.", { limit: num(WORD_LIST_MAX_CHARS) }));
                return;
            }
            // A spreadsheet saved as plain "CSV" on Windows is not UTF-8, and
            // every accented letter would arrive as a replacement mark.
            if (body.includes('\uFFFD')) {
                setError(t("This file is not saved as UTF-8 text, so some letters would be lost. Save it again as \"CSV UTF-8\" and open it."));
                return;
            }
            setText(body);
            setStarter(null);
            if (!name.trim()) setName(file.name.replace(/\.(csv|tsv|txt)$/i, '').slice(0, 200));
        } catch (err) {
            if (mine === session.current) setError(failureText(err, t("This file could not be read.")));
        }
    };

    // Opened: ask whether a model can write, and read a file handed over by
    // the import zone (read once, like the Anki file).
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setAiUsable(undefined);
        api.getAIStatus()
            .then(s => { if (!cancelled) setAiUsable(isAIUsable(s)); })
            .catch(() => { if (!cancelled) setAiUsable(false); });
        const file = consumeFile();
        if (file) void readFile(file);
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const deferred = useDeferredValue(text);
    const parsed = useMemo(() => parseWordList(deferred), [deferred]);
    const withMeaning = parsed.rows.filter(r => r.translation).length;
    const withoutMeaning = parsed.rows.length - withMeaning;
    const model = aiUsable === true;
    // What the press makes now: every row with a model, the rows with a
    // meaning without one (the rest wait for a model).
    const cards = model ? parsed.rows.length : withMeaning;
    // As the server counts it: every row past the limit, not one line for them.
    const leftOut = parsed.problemCount + Math.max(parsed.overLimit - 1, 0);
    // The server refuses such a text; the preview reads only its start.
    const tooLong = text.length > WORD_LIST_MAX_CHARS;
    const starterWords = useMemo(() => new Set(starter ? starter.text.split('\n') : []), [starter]);

    const loadStarter = async () => {
        const mine = session.current;
        setLoadingStarter(true);
        setError(null);
        try {
            const list = await api.getWordListStarter(STARTER_ID);
            if (mine !== session.current) return;
            setStarter(list);
            setText(list.text);
            setWordLanguage(list.language);
            if (!name.trim()) setName(list.title);
        } catch (err) {
            if (mine === session.current) setError(failureText(err, t("The starter list could not be loaded.")));
        } finally {
            setLoadingStarter(false);
        }
    };

    // A choice for this deck only: nothing is saved, so nothing can fail to save.
    const chooseExamples = (on: boolean) => { setExamples(on); };

    const dismiss = () => {
        if (busy) return;
        reset();
        close();
    };

    const create = async () => {
        if (!cards || tooLong || busy) return;
        setBusy(true);
        setError(null);
        const ui = currentLocale().split('-')[0];
        try {
            const made = await api.createWordListDeck({
                name: name.trim() || t("Word list"),
                text,
                wordLanguage: wordLanguage || null,
                translateTo: isSupportedLanguage(ui) ? ui : 'en',
                // With no model yet the sentences wait in the deck, like the meanings.
                examples,
            });
            await loadProjects();
            reset();
            close();
            void openProject(made.projectId);
            const after: string[] = [];
            if (made.modelWork && made.waitingTranslation) {
                after.push(t("{{count}} more words get a meaning written by AI, checked, then added.", { count: made.waitingTranslation }));
            }
            if (made.modelWork && made.waitingExample) {
                after.push(t("Example sentences are being written and checked; they appear on the cards as they pass."));
            }
            if (!made.modelWork && made.waitingTranslation) {
                after.push(t("{{count}} words wait for an AI model. Connect one in Settings and they are added.", { count: made.waitingTranslation }));
            }
            if (made.skipped) after.push(t("{{count}} lines left out.", { count: made.skipped }));
            // Every card may still be on its way (a list of words alone): the
            // title then says the deck exists, the line under it what follows.
            addToast('success', made.cards ? t("Deck made with {{count}} cards", { count: made.cards }) : t("Deck made"),
                after.join(' ') || undefined);
        } catch (err) {
            setBusy(false);
            setError(failureText(err, t("The deck could not be made. Your list is still here; try again.")));
        }
    };

    const languageOptions = useMemo(() => languages
        .map(l => ({ code: l.code, local: languageName(l.code, languages) }))
        .sort((a, b) => a.local.localeCompare(b.local, uiLocale())), [languages]);

    const reasonText = (p: WordProblem): string => {
        switch (p.reason) {
            case 'no-word': return t("No word before the separator");
            case 'too-long': return t("Longer than {{count}} characters", { count: WORD_FIELD_MAX });
            case 'duplicate': return t("Same as line {{line}}", { line: p.firstLine });
            case 'header': return t("Column titles");
            // `overLimit` counts this line too.
            case 'over-limit': return parsed.overLimit > 1
                ? t("Past the limit of {{limit}} words, with {{more}} more", { limit: num(WORD_LIST_MAX_ROWS), more: num(parsed.overLimit - 1) })
                : t("Past the limit of {{limit}} words", { limit: num(WORD_LIST_MAX_ROWS) });
        }
    };

    const footer = (
        <>
            <Button variant="quiet" onClick={dismiss} disabled={busy}>{t("Cancel")}</Button>
            <Button variant="primary" onClick={create} busy={busy} disabled={!cards || tooLong || aiUsable === undefined}>
                {cards ? t("Make {{count}} cards", { count: cards }) : t("Make cards")}
            </Button>
        </>
    );

    return (
        <Modal isOpen={open} onClose={dismiss} title={t("Make a deck from a word list")} maxWidth="max-w-3xl" footer={footer} closable={!busy}>
            <div className="space-y-5">
                {error && (
                    <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                        <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                        <span>{error}</span>
                    </div>
                )}

                <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(14rem,1fr))]">
                    <Field label={t("Deck name")}>
                        {id => (
                            <TextInput id={id} value={name} maxLength={200} disabled={busy}
                                placeholder={t("Word list")} onChange={e => setName(e.target.value)} />
                        )}
                    </Field>
                    <Field label={t("Words are in")}>
                        {id => (
                            <Select id={id} value={wordLanguage} onChange={setWordLanguage} disabled={busy}>
                                <option value="">{t("Automatic")}</option>
                                {languageOptions.map(l => <option key={l.code} value={l.code}>{l.local}</option>)}
                            </Select>
                        )}
                    </Field>
                </div>

                <Field
                    label={t("Words")}
                    help={t("One word per line. To give its meaning, put a tab, a semicolon or a comma after the word.")}
                    aside={(
                        <Button size="sm" icon={<FileUp size={16} aria-hidden="true" />} disabled={busy}
                            onClick={() => fileRef.current?.click()}>
                            {t("Open a file")}
                        </Button>
                    )}
                >
                    {id => (
                        <TextArea id={id} rows={8} value={text} spellCheck={false} disabled={busy}
                            className="font-mono"
                            placeholder={`${t("word")}\t${t("meaning")}\n${t("word")}; ${t("meaning")}\n${t("word")}`}
                            onChange={e => {
                                const value = e.target.value;
                                setText(value);
                                // The source line stays while the list is still the starter's
                                // (edited or cut down), and goes once none of its words is left.
                                if (starter && !value.split(/\r\n|\n|\r/).some(l => starterWords.has(l.trim()))) setStarter(null);
                            }} />
                    )}
                </Field>
                <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" className="hidden"
                    onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void readFile(f); }} />

                {starter && (
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                        {t("{{title}}, {{publisher}}. Free to reuse under {{licence}}. The publisher did not make or check these cards.", {
                            title: starter.title, publisher: starter.publisher, licence: starter.licence,
                        })}{' '}
                        <a href={starter.source} target="_blank" rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-accent-fg underline-offset-2 hover:underline">
                            {t("Source")}<ExternalLink size={14} aria-hidden="true" />
                        </a>
                    </p>
                )}

                {!text.trim() ? (
                    // The empty list: the one place the starter is offered, so it
                    // is gone the moment the learner has a list of their own.
                    <div className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300">
                        <p>{t("No words yet. Paste a list, open a .csv or .txt file, or start from the word list for the Dutch state exam (Nt2).")}</p>
                        <Button size="sm" className="mt-3" busy={loadingStarter} disabled={busy} onClick={loadStarter}>
                            {t("Use the Nt2 word list")}
                        </Button>
                    </div>
                ) : (
                    <section aria-labelledby="word-list-preview" className="space-y-3">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                            <h3 id="word-list-preview" className="text-sm font-semibold text-slate-900 dark:text-white">{t("Preview")}</h3>
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                                {t("{{count}} words", { count: parsed.rows.length })}
                                {leftOut > 0 && <> · {t("{{count}} lines left out", { count: leftOut })}</>}
                            </p>
                        </div>

                        {parsed.rows.length > 0 && (
                            <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
                                <table className="w-full table-fixed text-sm">
                                    <thead className="bg-slate-50 text-start text-slate-600 dark:bg-slate-900/40 dark:text-slate-300">
                                        <tr>
                                            <th scope="col" className="px-3 py-2 text-start font-medium">{t("Word")}</th>
                                            <th scope="col" className="px-3 py-2 text-start font-medium">{t("Meaning")}</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                                        {parsed.rows.slice(0, PREVIEW_ROWS).map(r => (
                                            <tr key={r.line}>
                                                <td className="break-words px-3 py-2 text-slate-900 dark:text-slate-100">{r.word}</td>
                                                <td className="break-words px-3 py-2">
                                                    {r.translation
                                                        ? <span className="text-slate-900 dark:text-slate-100">{r.translation}</span>
                                                        : <span className="text-slate-500 dark:text-slate-400">
                                                            {model ? t("Written by AI") : t("Waits for an AI model")}
                                                        </span>}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                {parsed.rows.length > PREVIEW_ROWS && (
                                    <p className="border-t border-slate-200 px-3 py-2 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
                                        {t("And {{count}} more words", { count: parsed.rows.length - PREVIEW_ROWS })}
                                    </p>
                                )}
                            </div>
                        )}

                        {parsed.problems.length > 0 && (
                            <div>
                                <h4 className="mb-1 text-sm font-medium text-slate-900 dark:text-white">{t("Left out")}</h4>
                                <ul className="space-y-1 text-sm text-slate-600 dark:text-slate-300">
                                    {parsed.problems.slice(0, PROBLEM_ROWS).map(p => (
                                        <li key={`${p.line}-${p.reason}`} className="flex min-w-0 gap-2">
                                            <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">{t("Line {{line}}", { line: p.line })}</span>
                                            <span className="min-w-0 truncate font-mono">{p.text}</span>
                                            <span className="shrink-0 text-slate-500 dark:text-slate-400">{reasonText(p)}</span>
                                        </li>
                                    ))}
                                </ul>
                                {leftOut > PROBLEM_ROWS && (
                                    <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t("And {{count}} more lines", { count: leftOut - PROBLEM_ROWS })}</p>
                                )}
                            </div>
                        )}

                        {tooLong && (
                            <p role="alert" className="text-sm text-amber-800 dark:text-amber-200">
                                {t("This list is longer than {{limit}} characters. Split it into smaller lists.", { limit: num(WORD_LIST_MAX_CHARS) })}
                            </p>
                        )}
                        {!model && aiUsable !== undefined && withoutMeaning > 0 && (
                            <p className="text-sm text-slate-600 dark:text-slate-300">
                                {withMeaning
                                    ? t("{{count}} words have no meaning yet. They become cards once an AI model is connected in Settings.", { count: withoutMeaning })
                                    // Nothing could be made now: the button is greyed, and this says why.
                                    : t("No word has a meaning yet. Connect an AI model in Settings to write them, or put a meaning after each word.")}
                            </p>
                        )}
                    </section>
                )}

                <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                        <label htmlFor="word-list-examples" className="text-sm font-medium text-slate-900 dark:text-white">
                            {t("Example sentence on each card")}
                        </label>
                        <p id="word-list-examples-help" className="text-sm text-slate-500 dark:text-slate-400">
                            {model
                                ? t("AI writes a short sentence that uses the word, and it is checked before it goes on the card.")
                                : t("A short sentence that uses the word, written and checked once an AI model is connected in Settings.")}
                        </p>
                    </div>
                    <Switch id="word-list-examples" label={t("Example sentence on each card")}
                        describedBy="word-list-examples-help"
                        checked={examples} disabled={busy} onChange={chooseExamples} />
                </div>
            </div>
        </Modal>
    );
}
