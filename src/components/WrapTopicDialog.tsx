import { FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import Modal from './Modal';
import { Button } from './ui/Button';
import { Field, TextInput } from './ui/Field';

/**
 * A row was about to go under a topic the learner has already studied (the
 * server's 409 `topic_has_work`). Nothing goes inside a studied topic, so this
 * asks to put the topic in a new phase (a section, one level down) first: the
 * topic keeps its id and everything studied, and the new or dropped row goes
 * in after it. Mounted once, beside the toasts; the store opens it.
 */
export default function WrapTopicDialog() {
    const { t } = useTranslation();
    const ask = useStore(s => s.wrapAsk);
    const wrapTopic = useStore(s => s.wrapTopic);
    const close = useStore(s => s.closeWrapAsk);
    const formId = useId();
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);

    // A new ask starts from the topic's own title: the phase is usually named
    // after what it now holds, and the field is selected so typing replaces it.
    // Set while rendering, not in an effect: the dialog focuses (and so
    // selects) the field when it opens, and an empty field selects nothing.
    const [shownAsk, setShownAsk] = useState(ask);
    if (ask !== shownAsk) {
        setShownAsk(ask);
        if (ask) setName(ask.topic.title);
        setBusy(false);
    }

    const section = ask?.topic.parent_id != null;
    const title = ask?.topic.title ?? '';
    const added = ask?.add ?? ask?.moveTitle;

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!name.trim() || busy) return;
        setBusy(true);
        const ok = await wrapTopic(name);
        if (!ok) setBusy(false);
    };

    return (
        <Modal
            isOpen={ask != null}
            onClose={() => { if (!busy) close(); }}
            title={section
                ? t('Put "{{title}}" in a new section?', { title })
                : t('Put "{{title}}" in a new phase?', { title })}
            maxWidth="max-w-md"
            footer={(
                <div className="flex flex-wrap gap-2 ms-auto">
                    <Button variant="quiet" onClick={close} disabled={busy}>{t('Cancel')}</Button>
                    <Button type="submit" form={formId} variant="primary" busy={busy} disabled={!name.trim()}>
                        {section ? t('Put it in a section') : t('Put it in a phase')}
                    </Button>
                </div>
            )}
        >
            <form id={formId} onSubmit={submit} className="space-y-4">
                <div className="space-y-2 text-sm text-slate-600 dark:text-slate-300">
                    <p className="break-words">
                        {section
                            ? t('"{{title}}" keeps its lessons, cards and progress, and becomes the first topic of the new section.', { title })
                            : t('"{{title}}" keeps its lessons, cards and progress, and becomes the first topic of the new phase.', { title })}
                    </p>
                    {added && <p className="break-words">{t('"{{added}}" goes in after it.', { added })}</p>}
                </div>
                <Field label={section ? t('Section name') : t('Phase name')}>
                    {id => (
                        <TextInput
                            id={id}
                            value={name}
                            onChange={e => setName(e.target.value)}
                            onFocus={e => e.currentTarget.select()}
                            disabled={busy}
                        />
                    )}
                </Field>
            </form>
        </Modal>
    );
}
