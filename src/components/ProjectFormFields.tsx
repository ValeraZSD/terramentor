import { useEffect, useState, type ReactNode } from 'react';
import ColorField, { PROJECT_COLORS, sameColor } from './ui/ColorField';
import { Field, TextInput, TextArea, Select } from './ui/Field';
import IconPicker from './IconPicker';
import { ProjectIcon } from './ProjectIcon';
import { accentSolidTriplet, parseCssColor } from '../utils/color';
import { useStore } from '../store';
import { api } from '../api';
import { useTranslation } from 'react-i18next';
import { uiLocale } from '../utils/locale';
import { SEARCH_WORDS_MAX } from '../../server/projectFields.js';

interface Language {
    code: string;
    name: string;
    endonym: string;
}

// Module-level so the catalog is fetched once per session rather than on every
// open of the create/edit modal. It never changes at runtime.
let languageCache: Language[] | null = null;

interface Props {
    name: string;
    setName: (v: string) => void;
    description: string;
    setDescription: (v: string) => void;
    color: string;
    setColor: (v: string) => void;
    icon: string;
    setIcon: (v: string) => void;
    /** Declared study language ('' = follow the material). Omit both language
     *  props to hide the picker entirely. */
    language?: string;
    setLanguage?: (v: string) => void;
    /** A NEW project has no material to follow: the server resolves '' from
     *  the language the name and description are written in, else the app's. */
    isNew?: boolean;
    descriptionRows?: number;
    namePlaceholder?: string;
    descriptionPlaceholder?: string;
    /** Said of the description, right under it. */
    underDescription?: ReactNode;
    nameAutoFocus?: boolean;
    /** The project being edited, so it does not mark its own colour as taken. */
    projectId?: number;
    /** What the search links put before a topic's name. Omit both to hide it. */
    searchWords?: string;
    setSearchWords?: (v: string) => void;
    /** No words written yet (`search_words` is null): the model will write them. */
    searchWordsPending?: boolean;
}

/**
 * WHAT THIS PROJECT WILL LOOK LIKE, while you are choosing it.
 *
 * The colour, the icon and the name are picked in three separate controls and
 * are only ever SEEN together afterwards, on the project card. Settings solves
 * this with theme cards that are a rendered example rather than a word; the
 * project dialog does the same.
 *
 * It also carries the one fact the swatches cannot: a project's colour becomes
 * `--accent-rgb` through `accentSolidTriplet`, which darkens it until white
 * label text clears AA, so the button is a different colour from the chip in all
 * sixteen cases. Showing the real button is more honest than a sentence about
 * it, and it is the only place a badly-chosen custom value announces itself
 * before it is saved.
 */
function AppearancePreview({ name, color, icon, placeholder }: {
    name: string; color: string; icon: string; placeholder: string;
}) {
    const { t } = useTranslation();
    const hex = parseCssColor(color) || '#0e7490';
    const solid = accentSolidTriplet(hex);
    return (
        <div className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-3">
            {/* The tile the project card draws: the button's colour, a white
                drawing on it. */}
            <span
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-xl text-white"
                style={{ backgroundColor: `rgb(${solid})` }}
                aria-hidden="true"
            >
                <ProjectIcon icon={icon} className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                    {name.trim() || placeholder}
                </p>
                <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{t("How this course will look")}</p>
            </div>
            {/* Not a control: it is the primary button this project will draw,
                shown at the size it is drawn, and wearing the word the project
                card's own button wears (a "Continue" here read as this dialog's
                next step). `aria-hidden` and inert so it is neither tabbable
                nor announced as something to press. */}
            <span
                className="inline-flex h-8 shrink-0 items-center rounded-lg px-3 text-xs font-semibold text-white"
                style={{ backgroundColor: `rgb(${solid})` }}
                aria-hidden="true"
            >
                {t("Study")}
            </span>
        </div>
    );
}

/** The study-language catalog, fetched once per session. */
export function useLanguages(enabled: boolean): Language[] {
    const [languages, setLanguages] = useState<Language[]>(languageCache || []);
    useEffect(() => {
        if (!enabled || languageCache) return;
        let cancelled = false;
        api.getLanguages()
            .then(list => {
                languageCache = list;
                if (!cancelled) setLanguages(list);
            })
            // The picker is an enhancement: without it the project simply keeps
            // the default "follow the material" behaviour.
            .catch(() => { });
        return () => { cancelled = true; };
    }, [enabled]);
    // A picker mounted before another one filled the cache reads the cache:
    // its own state would stay empty, offering only Automatic.
    return languages.length ? languages : (languageCache || languages);
}

/** A language's name in the interface's own language ("Dutch", "нидерландский"),
 *  asked of `Intl`; the catalog's English name where `Intl` has none. */
export function languageName(code: string, languages: Language[]): string {
    try {
        const name = new Intl.DisplayNames([uiLocale()], { type: 'language' }).of(code);
        if (name && name !== code) return name;
    } catch { /* an unknown code: the catalog's name below */ }
    return languages.find(l => l.code === code)?.name || '';
}

/** `languageName` as a hook: re-renders when the interface language moves. */
export function useLanguageName(code: string | null | undefined): string {
    useTranslation();
    const languages = useLanguages(!!code);
    return code ? languageName(code, languages) : '';
}

/** The project's study language. `isNew`: the empty choice is "Automatic", and
 *  `automaticAs` (a catalog code) is what Automatic will pick, said in it. */
export function StudyLanguageField({ language, setLanguage, isNew = false, automaticAs = null, fit = true }: {
    language: string; setLanguage: (v: string) => void; isNew?: boolean; automaticAs?: string | null;
    /** New only: as wide as its longest option. A narrow form passes false,
     *  so the box runs to the right edge with the fields above and below it. */
    fit?: boolean;
}) {
    const { t } = useTranslation();
    const languages = useLanguages(true);
    const automaticName = automaticAs ? languageName(automaticAs, languages) : '';
    const options = (
        <>
            {/* New: the learner's own language — what they typed, the app
                language they chose, their browser's, their profile's — and
                the files' only when their words name it
                (server/creationLanguage.js resolveCreationLanguage). The
                option names it plainly even when the creation's AI check may
                still weigh the learner's signals, because "probably Russian"
                reads as an app unsure which language the lessons will be in. */}
            <option value="">{isNew
                ? (automaticName ? t("Automatic ({{language}})", { language: automaticName }) : t("Automatic"))
                : t("Follow the material")}</option>
            {/* Named in the interface's language and sorted by that name, the
                language's own name after it: "Niederländisch — Nederlands" in a
                German interface, not the catalog's English. */}
            {languages
                .map(l => ({ code: l.code, local: languageName(l.code, languages), endonym: l.endonym }))
                .sort((a, b) => a.local.localeCompare(b.local, uiLocale()))
                .map(l => (
                    <option key={l.code} value={l.code}>
                        {!l.endonym || l.endonym.toLocaleLowerCase() === l.local.toLocaleLowerCase() ? l.local : `${l.local} — ${l.endonym}`}
                    </option>
                ))}
        </>
    );
    // NEW, it is one line that says what it decides — "Lessons written in
    // [Automatic]" — with a select as wide as its longest option. "Study
    // language" would leave a learner with a book in another language unsure
    // whether the LESSONS will be in it, and a full-width field with a line
    // under it, for a value almost nobody changes, is clutter. A long option
    // such as "Automatic — from your text and files" is cut off on a phone.
    // Label ABOVE, as every other field in the dialog: beside the select it
    // would be a second label style in one short form.
    if (isNew) {
        return (
            <Field label={t("Lessons written in")}>
                {fieldId => <Select id={fieldId} fit={fit} value={language || ''} onChange={setLanguage}>{options}</Select>}
            </Field>
        );
    }
    return (
        <Field label={t("Study language")} hint={t("Lessons and questions are written in this language.")}>
            {fieldId => (
                <Select id={fieldId} value={language || ''} onChange={setLanguage}>{options}</Select>
            )}
        </Field>
    );
}

/** The colours other projects carry that the palette cannot reach (seeded,
 *  imported, or chosen before the palette changed), each once. */
function useLibraryColours(projectId?: number): string[] {
    const projects = useStore(s => s.projects);
    const library: string[] = [];
    for (const p of projects) {
        if (p.id === projectId) continue;
        const hex = parseCssColor(p.color);
        if (!hex || PROJECT_COLORS.some(c => sameColor(c, hex)) || library.some(c => sameColor(c, hex))) continue;
        library.push(hex);
    }
    return library;
}

/** The project's colour, with the library's own colours offered. No swatch is
 *  marked as taken: unexplained, the dots read as noise, and explaining them
 *  added clutter. */
export function ProjectColorField({ color, setColor, projectId, hint }: {
    color: string; setColor: (v: string) => void; projectId?: number; hint?: ReactNode;
}) {
    const { t } = useTranslation();
    const library = useLibraryColours(projectId);
    return (
        <ColorField
            label={t("Colour")}
            value={color}
            onChange={setColor}
            colors={PROJECT_COLORS}
            library={library}
            hint={hint}
        />
    );
}

export default function ProjectFormFields({
    name,
    setName,
    description,
    setDescription,
    color,
    setColor,
    icon,
    setIcon,
    language,
    setLanguage,
    isNew = false,
    descriptionRows = 5,
    namePlaceholder,
    descriptionPlaceholder,
    underDescription,
    nameAutoFocus = true,
    projectId,
    searchWords,
    setSearchWords,
    searchWordsPending = false,
}: Props) {
    const { t } = useTranslation();
    // Defaulted here rather than in the parameter list: the default is a
    // sentence the reader sees, so it can only be resolved once `t` exists.
    const namePh = namePlaceholder ?? t("e.g., Machine Learning, Japanese N3…");
    const descriptionPh = descriptionPlaceholder ?? t("Describe what you want to learn…");

    return (
        <div className="space-y-4">
            <AppearancePreview name={name} color={color} icon={icon} placeholder={namePh} />

            <Field label={t("Name")}>
                {id => (
                    <TextInput
                        id={id}
                        value={name}
                        onChange={e => setName(e.target.value)}
                        placeholder={namePh}
                        autoFocus={nameAutoFocus}
                    />
                )}
            </Field>

            <Field label={t("Description")}>
                {id => (
                    <TextArea
                        id={id}
                        value={description}
                        onChange={e => setDescription(e.target.value)}
                        placeholder={descriptionPh}
                        rows={descriptionRows}
                        className="resize-none"
                    />
                )}
            </Field>
            {underDescription}

            {setLanguage && (
                <StudyLanguageField language={language || ''} setLanguage={setLanguage} isNew={isNew} />
            )}

            {setSearchWords && (
                <Field
                    label={t("Search words")}
                    help={t("Put before a topic's name when you look it up on YouTube or the web, so the search finds this subject.")}
                >
                    {id => (
                        <TextInput
                            id={id}
                            value={searchWords || ''}
                            onChange={e => setSearchWords(e.target.value)}
                            placeholder={searchWordsPending ? t("The AI writes these when it is connected") : t("e.g., Rust, pencil drawing")}
                            maxLength={SEARCH_WORDS_MAX}
                        />
                    )}
                </Field>
            )}

            <ProjectColorField color={color} setColor={setColor} projectId={projectId} />
            <IconPicker label={t("Icon")} value={icon} onChange={setIcon} color={color} />
        </div>
    );
}
