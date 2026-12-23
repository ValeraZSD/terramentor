import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import type { ReleaseNotes } from '../../types';
import ReleaseNotesList, { NotesLink } from './ReleaseNotes';
import { releasePage, unbroken } from './updateView';

/**
 * What changed in the version now running, after an update: the notes the
 * update brought with it (`install.notes`), read in the app rather than on a
 * release page written for people downloading a zip. The release page stays
 * one link away at the end. "Got it" acknowledges the update (`onGotIt`); the
 * ✕, Escape, the backdrop and Back only close (`onClose`).
 */
export default function WhatsNewDialog({ isOpen, onClose, onGotIt, version, notes, repoUrl }: {
    isOpen: boolean;
    onClose: () => void;
    onGotIt: () => void;
    version: string;
    notes: ReleaseNotes;
    repoUrl: string;
}) {
    const { t } = useTranslation();
    return (
        <Modal isOpen={isOpen} onClose={onClose} title={t("What's new in {{version}}", { version: unbroken(version) })} maxWidth="max-w-lg" footer={<>
            <NotesLink inList={false} href={releasePage(repoUrl, version)}>{t("Release page")}</NotesLink>
            <div className="ms-auto"><Button variant="neutral" onClick={onGotIt}>{t("Got it")}</Button></div>
        </>}>
            <ReleaseNotesList notes={notes} repoUrl={repoUrl} />
        </Modal>
    );
}
