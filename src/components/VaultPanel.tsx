import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { announce } from '../utils/a11y';
import HelpMark from './ui/HelpMark';
import { api } from '../api';
import { Document, UploadedDocument } from '../types';
import {
    Download, FileText, FileSpreadsheet, FileCode, Presentation, File as FileIcon,
    Trash2, ExternalLink, Loader2, AlertCircle, X, Eye, Sigma,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton, IconLink } from './ui/Button';
import ScanReader, { scanOpen } from './ScanReader';
import DocumentTextDialog, { TextDocument } from './DocumentTextDialog';
import i18n, { k } from '../i18n';
import { num } from '../utils/numberFormat';
import { noRoomNotice, serverText } from '../utils/serverText';
import { useNumberFormat } from '../hooks/useNumberFormat';
import OwnLine from './ui/OwnLine';
import { KEEP_ORIGINAL_BYTES, MAX_FILE_BYTES, uploadBatches } from '../utils/uploadLimits';
import { scrollerFor, scrollIntoViewWithin, scrollPageTo } from '../utils/scrollWithin';

// Anything binary that the server can't read as text is rejected on upload and
// surfaced as a "failed" doc, so we intentionally don't restrict selection here
// — a learner's reference material is anything (sql, ps1, bat, py, configs…).
// PDF/DOCX/XLSX/PPTX get a dedicated parser; everything else is accepted iff it
// decodes as text.

function extOf(name: string): string {
    const m = /\.([a-z0-9]+)$/i.exec(name);
    return m ? m[1].toLowerCase() : '';
}

function humanSize(bytes?: number | null): string {
    if (bytes === undefined || bytes === null) return '';
    if (bytes < 1024) return `${bytes} B`;
    // Through num(), like humanChars below: toFixed() always writes a point,
    // whatever separator the reader chose.
    // Whole kilobytes up to 999: a size that rounds to 1,000 KB or more reads as
    // megabytes, so a grouping separator never appears in a kilobyte figure.
    const kb = Math.round(bytes / 1024);
    if (kb < 1000) return `${num(kb, { decimals: 0 })} KB`;
    return `${num(bytes / 1024 / 1024, { decimals: 1 })} MB`;
}

// Compact "12,340 chars" for the amount of text extracted from a file.
function humanChars(n?: number | null): string {
    if (n === undefined || n === null) return '';
    return i18n.t("{{value}} chars", { count: n, value: num(n) });
}

// A short human label for how a PDF's dropped math was recovered, from the
// recovery_meta JSON ({ method, recovered, degradedPages, reason, cancelled, … }).
// `whole`: every page that had lost formulas was read back.
function recoveryDetail(meta?: string | null): { method: string; recovered: number; reason: string; cancelled: boolean; whole: boolean } {
    try {
        const m = JSON.parse(meta || '{}');
        const recovered = m.recovered || 0;
        const whole = !m.cancelled && recovered >= (m.degradedPages?.length ?? 0);
        return { method: m.method || 'ocr', recovered, reason: m.reason || '', cancelled: !!m.cancelled, whole };
    } catch { return { method: 'ocr', recovered: 0, reason: '', cancelled: false, whole: true }; }
}

// Why a recovery attempt produced nothing, in words the user can act on. The
// values are KEYS — every read site passes them through tr() — and k() marks
// them so the extractor keeps them in en.json.
const RECOVERY_FAIL_REASONS: Record<string, string> = {
    'no-vision-or-ocr': k('No vision model was available and OCR produced nothing — connect a vision model in Settings → AI & Models and re-run.'),
    'no-gain': k("Re-reading the rendered pages didn't beat the existing text layer."),
};

// More files than this added at once can be taken out again with one press: a
// few are removed on their own rows, a whole folder dropped by mistake is not.
const BULK_UNDO_THRESHOLD = 10;

// The vaults on the screen, each by its own quiet re-read, which takes the files
// just removed: their rows go even if the list cannot be read. An upload or an
// Undo can end after its panel was closed and another one opened.
const openVaults = new Set<(removed?: number[]) => void>();

// The vault list should read like a file explorer, not upload order: natural,
// case-insensitive, numeric-aware so "…B 2" sorts before "…B 10" (a plain
// string sort would interleave them) and "EN" before "Uitwerking".
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function sortDocs(docs: Document[]): Document[] {
    return [...docs].sort((a, b) =>
        NAME_COLLATOR.compare(a.title || a.original_filename || '', b.title || b.original_filename || ''));
}

// Extensions we treat as "code/markup" for iconography only (purely cosmetic).
const CODE_EXT = new Set([
    'ps1', 'bat', 'cmd', 'sh', 'sql', 'py', 'js', 'ts', 'tsx', 'jsx', 'json',
    'yaml', 'yml', 'xml', 'html', 'css', 'c', 'cpp', 'h', 'java', 'go', 'rs',
    'rb', 'php', 'toml', 'ini', 'conf', 'log',
]);

// Pick a display kind for an icon from the stored file_type plus the original
// filename (text-kind docs all share file_type='text', so we lean on the ext).
function displayKind(fileType?: string, filename?: string | null): string {
    if (fileType && fileType !== 'text') return fileType;
    const ext = extOf(filename || '');
    if (CODE_EXT.has(ext)) return 'code';
    return 'text';
}

function FileKindIcon({ type }: { type?: string }) {
    const cls = 'w-4 h-4 shrink-0';
    if (type === 'xlsx') return <FileSpreadsheet className={`${cls} text-emerald-500`} />;
    if (type === 'pdf') return <FileIcon className={`${cls} text-red-500`} />;
    if (type === 'docx') return <FileText className={`${cls} text-blue-500`} />;
    if (type === 'pptx') return <Presentation className={`${cls} text-orange-500`} />;
    if (type === 'code') return <FileCode className={`${cls} text-amber-500`} />;
    return <FileText className={`${cls} text-slate-500 dark:text-slate-400`} />;
}

interface VaultPanelProps {
    /** Live mode: upload immediately and attach to this project. */
    projectId?: number;
    /** Live mode: attach to a specific node instead of the whole project. */
    nodeId?: number;
    /** Staging mode (project not created yet): hold Files until creation. */
    stagedFiles?: File[];
    onStagedFilesChange?: (files: File[]) => void;
    className?: string;
}

/**
 * The project Vault. Drop any reference material — PDF/DOCX/XLSX/PPTX get a
 * dedicated parser, and any text-based file (sql, ps1, bat, py, configs, logs…)
 * is accepted as long as the server can read it as text. The backend extracts
 * the text, stores the original in a content-addressed blob store, and indexes
 * it so the AI can ground its answers in your own materials. Binary files the
 * server can't read are returned as "failed" with a reason.
 *
 * Two modes:
 *  - Live (projectId/nodeId set): uploads immediately, lists stored documents.
 *  - Staging (onStagedFilesChange set): collects Files in the creation modal so
 *    they survive switching between manual and AI creation; the parent uploads
 *    them once the project exists.
 */
export default function VaultPanel({
    projectId, nodeId, stagedFiles, onStagedFilesChange, className = '',
}: VaultPanelProps) {
    const { t: tr } = useTranslation();
    // The sizes and counts below are written through `num()`, which reads the
    // number style outside React; subscribing here re-renders them when it changes.
    useNumberFormat();
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);
    const staging = !!onStagedFilesChange;

    const [docs, setDocs] = useState<Document[]>([]);
    const [loading, setLoading] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [dragOver, setDragOver] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    // The files that have just landed. The list is sorted by name, so in a long
    // one they can land anywhere: the first is brought into view and their rows
    // are ringed for a moment, which is the answer to the upload.
    const [justAdded, setJustAdded] = useState<number[]>([]);
    const [marked, setMarked] = useState(false);
    const listRef = useRef<HTMLUListElement>(null);
    // How many landed, until the list has answered it.
    const unsaid = useRef('');
    useEffect(() => {
        if (!justAdded.length) return;
        const added = [...listRef.current?.querySelectorAll<HTMLElement>('[data-just-added]') ?? []];
        const row = added[0];
        const last = added[added.length - 1];
        // The page is what scrolls, not the window: a phone's bars stand under it.
        const page = row && scrollerFor(row, document.body)?.getBoundingClientRect();
        const top = Math.max(0, page?.top ?? 0);
        const bottom = Math.min(window.innerHeight, page?.bottom ?? window.innerHeight);
        const shown = (el: HTMLElement) => {
            const box = el.getBoundingClientRect();
            return box.top >= top && box.bottom <= bottom;
        };
        if (row && !shown(row) && !scrollIntoViewWithin(row, { boundary: document.body, block: 'center' })) {
            scrollPageTo(row, { block: 'center' });
        }
        // Rows the page cannot show together leave the reader wondering about
        // the ones further down: then the count is said, else only heard.
        if (unsaid.current) {
            if (row && shown(row) && shown(last)) announce(unsaid.current);
            else addToast('success', unsaid.current);
            unsaid.current = '';
        }
        const timer = setTimeout(() => setMarked(false), 2000);
        return () => clearTimeout(timer);
    }, [justAdded]);

    // What a file the index refused costs, and where to try again.
    const refusedHelp = tr("The search by meaning could not read this file, so the AI finds it by its exact words only. Try again with “Re-index all” in Settings → AI & Models → Model jobs.");
    const firstRefused = docs.find(d => d.status !== 'failed' && d.embedding_status === 'error')?.id;

    // "View extracted text": the doc whose text the dialog shows (it fetches the
    // text itself; the docs list doesn't carry it).
    const [viewDoc, setViewDoc] = useState<TextDocument | null>(null);
    const openText = (doc: Document) => setViewDoc({
        id: doc.id, title: doc.title, original: !!doc.file_hash && doc.status !== 'failed',
    });

    // Docs the user manually sent to math recovery via the Σ button. When one of
    // them settles, toast the outcome — a manual action deserves a verdict even
    // when it's "nothing needed doing" (a silently vanishing badge reads as a bug).
    const manualRecoverIds = useRef<Set<number>>(new Set());
    const toastManualRecoveryOutcomes = (next: Document[]) => {
        for (const d of next) {
            if (!manualRecoverIds.current.has(d.id)) continue;
            if (d.recovery_status === 'running' || d.recovery_status === 'pending') continue;
            manualRecoverIds.current.delete(d.id);
            const { method, recovered, reason } = recoveryDetail(d.recovery_meta);
            if (d.recovery_status === 'recovered') {
                addToast('success', tr("Math recovered"), tr("\"{{title}}\": {{count}} pages re-read via {{method}}.", { title: d.title, count: recovered, method: method === 'vision' ? tr("a vision model") : method === 'mixed' ? tr("a vision model and OCR") : 'OCR' }));
            } else if (d.recovery_status === 'failed') {
                addToast('error', tr("The maths in your PDF wasn't restored"), `"${d.title}": ${RECOVERY_FAIL_REASONS[reason] ? tr(RECOVERY_FAIL_REASONS[reason]) : tr("the pages could not be re-read.")}`);
            } else if (d.recovery_status === 'skipped') {
                addToast('info', tr("No recovery needed"), tr("\"{{title}}\": the text layer looks clean — no dropped formulas detected.", { title: d.title }));
            }
        }
    };

    // `silent` refreshes in place without flipping the loading spinner — used by
    // the background-recovery poller so the list doesn't flicker to "Loading…"
    // every few seconds while a doc is being re-read.
    // Answers whether the list was read.
    const refresh = async (silent = false): Promise<boolean> => {
        if (staging || (!projectId && !nodeId)) return false;
        if (!silent) setLoading(true);
        try {
            const next = sortDocs(await api.getDocuments(nodeId, projectId));
            toastManualRecoveryOutcomes(next);
            setDocs(next);
            return true;
        } catch (e: any) {
            if (!silent) addToast('error', tr("Couldn't load your files"), e.message);
            return false;
        } finally {
            if (!silent) setLoading(false);
        }
    };

    useEffect(() => {
        refresh();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [projectId, nodeId]);

    const reread = useRef(() => { });
    reread.current = () => { void refresh(true); };
    const onScreen = useRef(false);
    useEffect(() => {
        const read = (removed: number[] = []) => {
            if (removed.length) setDocs(prev => prev.filter(d => !removed.includes(d.id)));
            reread.current();
        };
        onScreen.current = true;
        openVaults.add(read);
        return () => { onScreen.current = false; openVaults.delete(read); };
    }, []);

    // While any PDF is having its math re-read in the background, poll (silently,
    // no loading flicker) so the badge advances on its own. Depend on the boolean,
    // not `docs`, so the interval isn't torn down and recreated on every poll.
    // projectId/nodeId are in the deps so a scope change re-creates the interval
    // with a fresh closure — otherwise it would keep polling the OLD scope.
    const recoveryActive = docs.some(d => d.recovery_status === 'running' || d.recovery_status === 'pending');
    useEffect(() => {
        if (!recoveryActive) return;
        const t = setInterval(() => refresh(true), 5000);
        return () => clearInterval(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [recoveryActive, projectId, nodeId]);

    // Manually (re-)run math recovery — e.g. after connecting a vision model, to
    // upgrade an OCR result to clean LaTeX. Optimistically flips to 'pending' so
    // the poller above takes over.
    const handleRecover = async (doc: Document) => {
        try {
            await api.recoverDocument(doc.id);
            manualRecoverIds.current.add(doc.id);
            setDocs(ds => ds.map(d => (d.id === doc.id ? { ...d, recovery_status: 'pending' } : d)));
        } catch (e: any) {
            addToast('error', tr("Couldn't start math recovery"), e.message);
        }
    };

    const handleFiles = async (fileList: FileList | null) => {
        if (!fileList || fileList.length === 0) return;
        // No client-side filtering: the server decides what it can read as text
        // and returns a per-file accepted/declined result.
        const files = Array.from(fileList);
        if (inputRef.current) inputRef.current.value = '';
        if (files.length === 0) return;

        if (staging) {
            // Dedupe against already-staged files by name + size.
            const seen = new Set((stagedFiles || []).map(f => `${f.name}:${f.size}`));
            const merged = [...(stagedFiles || [])];
            files.forEach(f => {
                const key = `${f.name}:${f.size}`;
                if (!seen.has(key)) { merged.push(f); seen.add(key); }
            });
            onStagedFilesChange!(merged);
            return;
        }

        // Too big to read at all: said here, never sent.
        const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
        files.filter(f => f.size > MAX_FILE_BYTES).forEach(f => addToast('error', tr("Couldn't read \"{{title}}\"", { title: f.name }),
            tr("Over the {{mb}} MB limit for one file.", { mb: mb(MAX_FILE_BYTES) })));
        const sendable = files.filter(f => f.size <= MAX_FILE_BYTES);
        if (!sendable.length) return;

        setUploading(true);
        const added: number[] = [];
        // Every row the upload made, a file that could not be read included:
        // Undo takes back the whole drop.
        const rows: number[] = [];
        try {
            // In batches, one after another: one request carries at most one
            // largest file (server/routes/documents.js).
            // Each batch says what it did as it lands, so a later one failing
            // does not hide what the earlier ones added.
            for (const batch of uploadBatches(sendable, f => f.size)) {
                const { documents } = await api.uploadDocumentFiles(batch, { projectId, nodeId });
                added.push(...documents.filter(d => d.ok).map(d => d.id));
                rows.push(...documents.filter(d => d.id).map(d => d.id));
                reportBatch(documents);
            }
        } catch (e: any) {
            // The batches before the failed one were added.
            addToast('error', tr("The upload didn't finish"), e.message);
        }
        const read = await refresh(true);
        setUploading(false);
        const landed = tr("Added {{count}} files to the vault", { count: added.length });
        if (added.length && rows.length <= BULK_UNDO_THRESHOLD && onScreen.current && read) unsaid.current = landed;
        setMarked(true);
        setJustAdded(added);
        if (!onScreen.current) openVaults.forEach(again => again());
        if (rows.length > BULK_UNDO_THRESHOLD) {
            addToast('info', added.length ? landed : tr("{{count}} could not be read", { count: rows.length }), undefined, { label: tr("Undo"), run: () => takeBack(rows) });
        } else if (added.length && !(onScreen.current && read)) {
            // The list cannot show it: its page was left, or it was not read again.
            addToast('success', landed);
        }
    };

    /** Undo of a big batch. A file that will not go is said and stays listed. */
    const takeBack = async (ids: number[]) => {
        let refused = '';
        const gone: number[] = [];
        for (const id of ids) {
            try { await api.deleteDocument(id); gone.push(id); }
            catch (e: any) {
                // Already removed on its own row: gone is what was asked.
                if (e?.status === 404) gone.push(id);
                else refused = e?.message || tr("Something went wrong");
            }
        }
        // Whichever vault is open now, this one or the one opened since.
        openVaults.forEach(again => again(gone));
        if (refused) addToast('error', tr("Couldn't undo that"), refused);
    };

    const reportBatch = (documents: UploadedDocument[]) => {
        const failed = documents.filter(d => !d.ok);
        documents.filter(d => d.ok && d.text_only).forEach(d => addToast('info', tr("Only the text of \"{{title}}\" is kept", { title: d.title }),
            tr("The file is over {{mb}} MB, so the file itself is not stored.", { mb: Math.round(KEEP_ORIGINAL_BYTES / 1024 / 1024) })));
        documents.filter(d => d.ok && d.truncated).forEach(d => addToast('info', tr("Only part of \"{{title}}\" is used", { title: d.title }),
            tr("Only the first part of its text is used: it is longer than one file may be.")));
        // Nothing is wrong with these files, and one sentence holds for them all. It stands on
        // the notice itself: which files, how full the library is and how to make room, not behind a press.
        const noRoom = failed.filter(f => f.reason === 'no_room');
        if (noRoom.length) {
            const [message, names] = noRoomNotice(noRoom) ?? [tr("The upload didn't finish")];
            addToast('error', message, names && `${tr("{{count}} files were not added", { count: noRoom.length })}\n${names}`);
        }
        failed.filter(f => f.reason !== 'no_room').forEach(f => addToast('error', tr("Couldn't read \"{{title}}\"", { title: f.title }), serverText(f) ?? f.error));
    };

    const handleDeleteDoc = async (doc: Document) => {
        const confirmed = await showConfirm({
            title: tr("Remove file"),
            message: tr("Remove \"{{title}}\" from the vault? Its extracted text will no longer be used for AI context.", { title: doc.title }),
            confirmLabel: tr("Remove"),
            variant: 'danger',
        });
        if (!confirmed) return;
        try {
            await api.deleteDocument(doc.id);
            setDocs(prev => prev.filter(d => d.id !== doc.id));
        } catch (e: any) {
            addToast('error', tr("The file wasn't removed"), e.message);
        }
    };

    const onDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setDragOver(false);
        handleFiles(e.dataTransfer.files);
    };

    const staged = stagedFiles || [];

    return (
        <div className={className}>
            <button
                type="button"
                onClick={() => inputRef.current?.click()}
                onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDrop}
                disabled={uploading}
                className={`w-full flex flex-col items-center justify-center gap-1 px-4 py-5 border-2 border-dashed rounded-xl transition text-center
                    ${dragOver
                        ? 'border-accent bg-accent/10'
                        : 'border-slate-300 dark:border-slate-600 hover:border-accent'}`}
            >
                {uploading
                    ? <Loader2 className="w-5 h-5 text-accent-fg animate-spin" />
                    : <Download className="w-5 h-5 text-slate-400" />}
                <span className="text-sm font-medium text-slate-600 dark:text-slate-300">
                    {uploading ? tr("Processing…") : tr("Choose files, or drop them here")}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                    {tr("PDF, Office & any text-based file (code, configs…) · used as AI context · up to {{mb}} MB each", { mb: Math.round(MAX_FILE_BYTES / 1024 / 1024) })}
                </span>
            </button>
            <input
                ref={inputRef}
                type="file"
                multiple
                onChange={e => handleFiles(e.target.files)}
                className="hidden"
            />

            {/* Staging-mode list (files held until the project is created) */}
            {staging && staged.length > 0 && (
                <ul className="mt-3 space-y-1.5">
                    {staged.map((f, i) => (
                        <li key={`${f.name}:${f.size}:${i}`} className="flex items-center gap-3 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-700/40">
                            <FileKindIcon type={displayKind(undefined, f.name)} />
                            <div className="min-w-0 flex-1">
                                <div className="truncate text-sm text-slate-700 dark:text-slate-200"><OwnLine>{f.name}</OwnLine></div>
                                <div className="text-xs text-slate-500 dark:text-slate-400">{tr("{{humanSize}} · will be processed on create", { humanSize: humanSize(f.size) })}</div>
                            </div>
                            <IconButton size="sm" onClick={() => onStagedFilesChange!(staged.filter((_, idx) => idx !== i))} label={tr("Remove")} icon={<X className="w-4 h-4" />} />
                        </li>
                    ))}
                </ul>
            )}

            {/* Live-mode list (stored documents) */}
            {!staging && (
                <div className="mt-3">
                    {loading ? (
                        <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400 py-2">
                            <Loader2 className="w-4 h-4 animate-spin" /> {tr("Loading vault…")}
                        </div>
                    ) : docs.length === 0 ? (
                        <p className="text-sm text-slate-500 dark:text-slate-400 py-2">{tr("No files yet.")}</p>
                    ) : (
                        <ul ref={listRef} className="space-y-1.5">
                            {docs.map(doc => (
                                <li
                                    key={doc.id}
                                    data-just-added={justAdded.includes(doc.id) || undefined}
                                    className={`flex items-center gap-3 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-700/40 ${(doc.embedding_status === 'error' && doc.status !== 'failed') || scanOpen(doc.scan) ? 'flex-wrap' : ''} ${marked && justAdded.includes(doc.id) ? 'ring-2 ring-accent/70' : ''}`}
                                >
                                    {doc.status === 'failed'
                                        ? <AlertCircle className="w-4 h-4 shrink-0 text-red-500" />
                                        : <FileKindIcon type={displayKind(doc.file_type, doc.original_filename)} />}
                                    {/* On a phone the buttons of a file with something to
                                        settle go under its name, so both are read whole. */}
                                    <div className={`min-w-0 flex-1 ${doc.embedding_status === 'error' || scanOpen(doc.scan) ? 'basis-40' : ''}`}>
                                        <div className="truncate text-sm text-slate-700 dark:text-slate-200"><OwnLine>{doc.title}</OwnLine></div>
                                        {/* What is wrong with a file wraps: it is the one line the reader
                                            must read whole, and a translated one runs longer. */}
                                        <div className={`text-xs text-slate-500 dark:text-slate-400 ${doc.status === 'failed' || doc.embedding_status === 'error' ? 'break-words' : 'truncate'}`}>
                                            {doc.status === 'failed'
                                                ? <span className="text-red-500">{tr("Failed: {{error}}", { error: serverText(doc) })}</span>
                                                : <>
                                                    {(doc.file_type === 'text'
                                                        ? (extOf(doc.original_filename || '') || 'text')
                                                        : (doc.file_type || 'file')).toUpperCase()}
                                                    {doc.file_size ? ` · ${humanSize(doc.file_size)}` : ''}
                                                    {doc.page_count
                                                        ? ` · ${doc.file_type === 'pptx' ? tr("{{count}} slides", { count: doc.page_count }) : tr("{{count}} pages", { count: doc.page_count })}`
                                                        : ''}
                                                    {doc.char_count != null ? ` · ${humanChars(doc.char_count)}` : ''}
                                                    {/* Only the file the index refused: one it has is
                                                        like every other, and one that waits for a model
                                                        is indexed by itself when the model is back. */}
                                                    {doc.embedding_status === 'error'
                                                        ? <span className="text-warning" title={refusedHelp}> <span className="inline-block">{tr("· not indexed")}</span></span>
                                                        : ''}
                                                    {doc.recovery_status === 'running'
                                                        ? <span className="text-amber-500" title={tr("Re-reading dropped formulas from the rendered pages")}> · <Loader2 className="inline w-3 h-3 animate-spin -mt-0.5" /> {tr("recovering math")}</span>
                                                        : doc.recovery_status === 'pending'
                                                            ? <span className="text-slate-500 dark:text-slate-400" title={tr("Queued for math recovery — one file is processed at a time")}> {tr("· math queued")}</span>
                                                        : doc.recovery_status === 'recovered'
                                                            ? (() => {
                                                                const { method, recovered, cancelled, whole } = recoveryDetail(doc.recovery_meta);
                                                                // Read back in full: the text is as it should be.
                                                                if (method === 'vision' && whole) return null;
                                                                return <span className="text-emerald-500" title={`${tr("Recovered formulas on {{count}} pages via {{method}}", { count: recovered, method: method === 'vision' ? tr("a vision model") : method === 'mixed' ? tr("a vision model and OCR") : 'OCR' })}${cancelled ? tr(" — stopped early, some pages were not re-read") : ''}`}> {tr("· math recovered")}{method === 'ocr' ? ` ${tr("(OCR)")}` : ''}{!whole ? ` ${tr("(partial)")}` : ''}</span>;
                                                            })()
                                                        : doc.recovery_status === 'failed'
                                                            ? (() => {
                                                                const { reason } = recoveryDetail(doc.recovery_meta);
                                                                return <span className="text-red-400" title={RECOVERY_FAIL_REASONS[reason] ? tr(RECOVERY_FAIL_REASONS[reason]) : tr("Math recovery failed — the pages could not be re-read.")}> {tr("· math recovery failed")}</span>;
                                                            })()
                                                            : ''}
                                                </>}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-3 shrink-0 ms-auto">
                                        {/* Once, on the first: a (?) on every row is one to skip. */}
                                        {doc.id === firstRefused && <HelpMark topic={doc.title}>{refusedHelp}</HelpMark>}
                                        {doc.status !== 'failed' && (
                                            <IconButton size="sm" onClick={() => openText(doc)} label={tr("View extracted text")} icon={<Eye className="w-4 h-4" />} />
                                        )}
                                        {doc.file_hash && doc.status !== 'failed' && (
                                            <IconLink
                                                size="sm"
                                                href={api.documentOriginalUrl(doc.id)}
                                                target="_blank"
                                                rel="noreferrer"
                                                label={tr("Open original")}
                                                icon={<ExternalLink className="w-4 h-4" />}
                                            />
                                        )}
                                        {doc.file_type === 'pdf' && doc.file_hash && doc.status !== 'failed'
                                            && doc.recovery_status !== 'running' && doc.recovery_status !== 'pending' && (
                                            <IconButton
                                                size="sm"
                                                onClick={() => handleRecover(doc)}
                                                icon={<Sigma className="w-4 h-4" />}
                                                label={doc.recovery_status === 'recovered'
                                                    ? tr("Re-run math recovery (e.g. to upgrade OCR to a vision model)")
                                                    : doc.recovery_status === 'skipped'
                                                        ? tr("Text layer looks clean — run math recovery anyway")
                                                    : doc.recovery_status === 'failed'
                                                        ? tr("Retry math recovery")
                                                        : tr("Recover formulas dropped by the PDF text layer")}
                                            />
                                        )}
                                        <IconButton size="sm" onClick={() => handleDeleteDoc(doc)} label={tr("Remove")} icon={<Trash2 className="w-4 h-4" />} />
                                    </div>
                                    {doc.scan && scanOpen(doc.scan) && (
                                        <div className="basis-full -mt-3">
                                            <ScanReader scan={doc.scan} onDone={() => { void refresh(true); }} />
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}

            {/* Extracted-text preview: shows exactly what the AI sees for this file. */}
            <DocumentTextDialog doc={viewDoc} onClose={() => setViewDoc(null)} />
        </div>
    );
}
