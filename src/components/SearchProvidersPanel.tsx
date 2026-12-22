import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { SearchProvider, providerName, providerDescription, providerHost } from '../utils/searchProviders';
import { useTranslation } from 'react-i18next';
import { iconFor, PROVIDER_ICON_NAMES } from './ExternalSearchButton';
import { Button, IconButton } from './ui/Button';
import { ListRow, ListSection } from './ui/List';
import { SettingRow } from './ui/SettingRow';
import Switch from './ui/Switch';
import { TextInput, TextArea, Field } from './ui/Field';
import { cx, FOCUS_RING } from './ui/vocabulary';
import { k } from '../i18n';

/**
 * Settings → Web & research → Search links.
 *
 * Deliberately plain. A provider here is a JSON manifest that names a place to
 * look something up — there is no code to review, no permission prompt to click
 * through, and nothing it can reach that the learner did not click. It is a
 * list of search engines, not an extension marketplace, and the UI should make
 * it feel as small as it is.
 *
 * Each is a row of the grouped list every settings page is made of: the
 * destination's own icon and its own name (`name`, not the link's `label` —
 * see `server/searchProviders.js`), the host it sends you to, and the app's one
 * Switch at the end. They were cards that were themselves the switch, lit when
 * on; the only page in Settings where on and off looked like that, and each
 * card spent a second and third line on the way.
 *
 * No card saying "these are links, not plugins" above the list and no sample
 * topic under it: a list of Google, Wikipedia and YouTube with a tick needs
 * neither (three strangers, 1 Nov 2026, all said so unprompted). The section's
 * one line says the only thing worth saying, that a link is clicked, not read
 * by the AI.
 */

/**
 * A translated sentence with some literals in it, drawn with those literals in
 * `<code>`. The sentence is ONE key, so a translator moves the words and the
 * literals wherever their language needs them; this only finds them again.
 * Literals are matched longest-first, so one that contains another still wins.
 */
function CodeSentence({ text, code }: { text: string; code: string[] }) {
    const pattern = [...code].sort((a, b) => b.length - a.length)
        .map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    return (
        <>
            {text.split(new RegExp(`(${pattern})`)).map((part, i) => (
                code.includes(part)
                    ? <code key={i} className="text-xs">{part}</code>
                    : <span key={i}>{part}</span>
            ))}
        </>
    );
}

export default function SearchProvidersPanel() {
    const { t } = useTranslation();
    const providers = useStore(s => s.searchProviders) as SearchProvider[];
    const setSearchProviderEnabled = useStore(s => s.setSearchProviderEnabled);
    const addSearchProvider = useStore(s => s.addSearchProvider);
    const removeSearchProvider = useStore(s => s.removeSearchProvider);
    const showConfirm = useStore(s => s.showConfirm);

    const [showAdd, setShowAdd] = useState(false);
    const [advanced, setAdvanced] = useState(false);
    const [draft, setDraft] = useState('');
    const [name, setName] = useState('');
    const [url, setUrl] = useState('');
    const [icon, setIcon] = useState('search');
    const [busy, setBusy] = useState(false);

    const closeAdd = () => {
        setShowAdd(false);
        setAdvanced(false);
        setDraft(''); setName(''); setUrl(''); setIcon('search');
    };

    /**
     * A provider's id is machine-readable and the form never asks for one: it
     * is the name, slugged, with a number if that id is taken. An id that
     * collides with a built-in is refused by the server (a third-party manifest
     * must not be able to repoint "youtube"), so it is avoided here too.
     */
    const idFor = (label: string): string => {
        const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'provider';
        const taken = new Set(providers.map(p => p.id));
        if (!taken.has(base)) return base;
        for (let n = 2; n < 100; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
        return `${base}-${Date.now()}`;
    };

    const handleAddForm = async () => {
        setBusy(true);
        const ok = await addSearchProvider({
            id: idFor(name),
            kind: 'search_provider',
            // `label` is what the link says, `name` what the place is called.
            // A person typing "PubChem" means both, and inventing an English
            // verb phrase around it ("Look up on PubChem") would be wrong in
            // every other interface language.
            label: name.trim(),
            name: name.trim(),
            icon,
            urlTemplate: url.trim(),
            surfaces: ['topic', 'missed_answer'],
        });
        setBusy(false);
        if (ok) closeAdd();
    };

    const handleAddJson = async () => {
        let parsed: unknown;
        try {
            parsed = JSON.parse(draft);
        } catch (e: any) {
            useStore.getState().addToast('error', t("That is not valid JSON"), e.message);
            return;
        }
        setBusy(true);
        const ok = await addSearchProvider(parsed);
        setBusy(false);
        if (ok) closeAdd();
    };

    const handleRemove = async (provider: SearchProvider) => {
        const confirmed = await showConfirm({
            title: t("Remove search provider"),
            message: t("Remove \"{{label}}\"? You can add it again later.", { label: providerName(provider) }),
            confirmLabel: t("Remove"),
            variant: 'danger',
        });
        if (confirmed) await removeSearchProvider(provider.id);
    };

    // "built in" only tells the reader something once one of these is NOT built
    // in. On a fresh install every card carries it, which is a label on the list,
    // not on the card — so it appears the moment the list is mixed and not before.
    const hasCustom = providers.some(p => !p.builtin);
    const urlLooksRight = url.includes('{query}');
    const canAddForm = name.trim().length > 0 && urlLooksRight;

    return (
        <>
            {providers.length === 0 ? (
                <ListSection><ListRow label={t("No search providers yet.")} /></ListSection>
            ) : (
                <ListSection>
                    {providers.map(provider => {
                        const Icon = iconFor(provider.icon);
                        const host = providerHost(provider);
                        const id = `search-link-${provider.id}`;
                        return (
                            <SettingRow
                                key={provider.id}
                                id={`search-provider-${provider.id}`}
                                htmlFor={id}
                                label={
                                    <span className="flex items-center gap-3">
                                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-fill text-secondary" aria-hidden="true">
                                            <Icon className="h-5 w-5" />
                                        </span>
                                        <span className="min-w-0">
                                            <span className="block">
                                                {providerName(provider)}
                                                {provider.builtin && hasCustom && (
                                                    <span className="ms-2 rounded bg-fill px-1.5 py-0.5 text-xs font-normal text-secondary">{t("built in")}</span>
                                                )}
                                            </span>
                                            {/* What it is good for where that is not
                                                obvious from the name, else the host: "where
                                                does this send me" is the question. The
                                                template is one hover away. */}
                                            <span id={`${id}-what`} className="block text-help font-normal text-muted" title={provider.urlTemplate}>
                                                {provider.description ? providerDescription(provider) : host}
                                            </span>
                                        </span>
                                    </span>
                                }
                                control={
                                    <span className="flex items-center gap-2">
                                        {!provider.builtin && (
                                            <IconButton
                                                size="sm"
                                                onClick={() => handleRemove(provider)}
                                                label={t("Remove {{name}}", { name: providerName(provider) })}
                                                icon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
                                            />
                                        )}
                                        <Switch id={id} label={providerName(provider)} describedBy={`${id}-what`} checked={provider.enabled} onChange={on => void setSearchProviderEnabled(provider.id, on)} />
                                    </span>
                                }
                            />
                        );
                    })}
                </ListSection>
            )}

            <div>
                {!showAdd ? (
                    <Button
                        variant="primary"
                        onClick={() => setShowAdd(true)}
                        icon={<Plus className="w-4 h-4" aria-hidden="true" />}
                    >
                        {t("Add one")}
                    </Button>
                ) : (
                    <div className="bg-surface rounded-xl p-4 shadow-sm">
                        <p className="font-medium text-strong mb-1">{t("Add a place to search")}</p>

                        {advanced ? (
                            <>
                                {/* The manifest sentence is ONE key, not four.
                                    "Must use" + "and contain" + ". See" put the
                                    verbs in English order and left five locales
                                    conjugating a fragment ("y contienen" after
                                    "must use"). The three literals stay literals
                                    and are re-wrapped wherever the translation
                                    puts them. */}
                                <Field
                                    label={t("The manifest")}
                                    help={<CodeSentence
                                        text={t("Must use {{scheme}} and contain {{token}}. See {{doc}}.", {
                                            scheme: 'https', token: '{query}', doc: 'docs/SEARCH_PROVIDERS.md',
                                        })}
                                        code={['https', '{query}', 'docs/SEARCH_PROVIDERS.md']}
                                    />}
                                >
                                    {id => (
                                        <TextArea
                                            id={id}
                                            value={draft}
                                            onChange={e => setDraft(e.target.value)}
                                            rows={8}
                                            spellCheck={false}
                                            className="font-mono text-xs"
                                        />
                                    )}
                                </Field>
                                <div className="flex flex-wrap justify-end gap-2 mt-3">
                                    {/* Reading a placeholder and retyping JSON by hand is not
                                        a thing anyone should have to do: the example goes IN,
                                        and then it is something to edit. */}
                                    <Button
                                        variant="quiet"
                                        className="me-auto"
                                        onClick={() => setDraft(EXAMPLE_MANIFEST)}
                                    >
                                        {t("Fill in an example")}
                                    </Button>
                                    <Button variant="quiet" onClick={closeAdd}>{t("Cancel")}</Button>
                                    <Button variant="primary" onClick={handleAddJson} busy={busy} disabled={!draft.trim()}>
                                        {t("Add")}
                                    </Button>
                                </div>
                            </>
                        ) : (
                            <>
                                {/* ONE sentence for the pair, then two labels.
                                    Per-field help put the fields on different
                                    baselines — "Search address" needed two lines
                                    of it where "Name" needed one, so the boxes
                                    sat at different heights and the hint moved
                                    them again as you typed. Above the row it
                                    cannot do that, and it is one thing to read
                                    rather than two. The placeholder demonstrates
                                    the shape; the sentence says the one part a
                                    person could not guess. */}
                                <p className="text-sm text-muted mb-3">
                                    <CodeSentence
                                        text={t("Its name, and that site's own search page with {{token}} where the words go.", { token: '{query}' })}
                                        code={['{query}']}
                                    />
                                </p>
                                {/* A name is short and an address is long, so
                                    the columns are not equal; both wrap to full
                                    width when the panel is narrow. */}
                                <div className="flex flex-wrap gap-3">
                                    <Field label={t("Name")} className="flex-[1_1_11rem]">
                                        {id => (
                                            <TextInput
                                                id={id}
                                                value={name}
                                                onChange={e => setName(e.target.value)}
                                                placeholder={t("PubChem")}
                                                className="w-full"
                                            />
                                        )}
                                    </Field>
                                    <Field
                                        label={t("Search address")}
                                        className="flex-[2_1_20rem]"
                                        hint={url && !urlLooksRight
                                            ? <span className="text-warning">{t("Put {query} where the search words belong.")}</span>
                                            : undefined}
                                    >
                                        {id => (
                                            <TextInput
                                                id={id}
                                                value={url}
                                                onChange={e => setUrl(e.target.value)}
                                                placeholder="https://pubchem.ncbi.nlm.nih.gov/#query={query}"
                                                spellCheck={false}
                                                className="font-mono"
                                            />
                                        )}
                                    </Field>
                                </div>

                                <p className="text-sm font-medium text-strong mt-4 mb-2">{t("Icon")}</p>
                                <div role="radiogroup" aria-label={t("Icon")} className="flex flex-wrap gap-1.5">
                                    {PROVIDER_ICON_NAMES.map(nameOfIcon => {
                                        const Icon = iconFor(nameOfIcon);
                                        const chosen = icon === nameOfIcon;
                                        return (
                                            <button
                                                key={nameOfIcon}
                                                type="button"
                                                role="radio"
                                                aria-checked={chosen}
                                                aria-label={nameOfIcon}
                                                onClick={() => setIcon(nameOfIcon)}
                                                className={cx(
                                                    'grid place-items-center w-9 h-9 rounded-lg transition-colors',
                                                    chosen
                                                        ? 'bg-accent text-on-accent'
                                                        : 'bg-fill text-secondary can-hover:hover:bg-fill-strong',
                                                    FOCUS_RING,
                                                )}
                                            >
                                                <Icon className="w-5 h-5" aria-hidden="true" />
                                            </button>
                                        );
                                    })}
                                </div>

                                <div className="flex flex-wrap justify-end gap-2 mt-4">
                                    <Button
                                        variant="quiet"
                                        className="me-auto"
                                        onClick={() => { setAdvanced(true); if (!draft) setDraft(EXAMPLE_MANIFEST); }}
                                    >
                                        {t("Paste a manifest instead")}
                                    </Button>
                                    <Button variant="quiet" onClick={closeAdd}>{t("Cancel")}</Button>
                                    <Button variant="primary" onClick={handleAddForm} busy={busy} disabled={!canAddForm}>
                                        {t("Add")}
                                    </Button>
                                </div>
                            </>
                        )}
                    </div>
                )}
            </div>
        </>
    );
}

const EXAMPLE_MANIFEST = JSON.stringify({
    id: 'pubchem',
    kind: 'search_provider',
    label: k("Find on PubChem"),
    name: 'PubChem',
    icon: 'microscope',
    description: k("Look up a compound in the NIH chemical database."),
    urlTemplate: 'https://pubchem.ncbi.nlm.nih.gov/#query={query}',
    surfaces: ['topic'],
}, null, 2);
