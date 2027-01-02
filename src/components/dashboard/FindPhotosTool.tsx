import { useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import type { useCoursePhotos } from '../../hooks/usePhotoPractice';
import type { PhotoPracticeState } from '../../types';
import { serverText } from '../../utils/serverText';
import { ToolRow } from './DashboardSection';

/**
 * Find photos for a course that has none: one made before the app looked for
 * photos, or with that turned off when it was made (server/topicPhotos.js).
 * Shown only while the course has no photo and no run has been through it,
 * and spinning while a run looks; once the run the learner started is over,
 * a toast says what came of it and the tile goes.
 */
export function FindPhotosTool({ photos }: { photos: ReturnType<typeof useCoursePhotos> }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const { state, find } = photos;
    const [asking, setAsking] = useState(false);
    // The run this page started: only its end is reported here (a run the
    // course's creation started reports in the task list).
    const [pressed, setPressed] = useState(false);
    const wasFinding = useRef(false);

    useEffect(() => {
        const finding = !!state?.finding;
        if (wasFinding.current && !finding && pressed) {
            setPressed(false);
            const run = state?.lastRun;
            if (run) tell(run);
        }
        wasFinding.current = finding;
        // Runs when the course's state changes; `pressed` is read as it is
        // then, and `tell` reads only `t` and `addToast`, both stable.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state]);

    function tell(run: NonNullable<PhotoPracticeState['lastRun']>) {
        if (run.outcome === 'cancelled') return;
        if (run.outcome === 'failed') return addToast('error', t("Could not look for photos"), serverText(run.refusal));
        if (run.outcome === 'busy' && !run.found) return addToast('info', serverText(run.refusal) ?? t("Could not look for photos"));
        if (run.found > 0) return addToast('success', t("Found {{count}} photos", { count: run.found }));
        if (run.topics === 0) return addToast('info', t("No topic in this course is learned by looking, so it needs no photos."));
        addToast('info', t("No freely licensed photo fit these topics."));
    }

    const press = async () => {
        setAsking(true);
        setPressed(true);
        try {
            const next = await find();
            if (next && !next.finding) setPressed(false);
        } catch (e: any) {
            setPressed(false);
            addToast('error', t("Could not look for photos"), e.message);
        } finally {
            setAsking(false);
        }
    };

    // Offered while the course has no photo and no run went through it. Once
    // pressed it stays, spinning, until that run is over, even after its first
    // photos arrive; a topic's Look again elsewhere never brings it back.
    if (!state) return null;
    if (!(state.photos === 0 && !state.looked) && !(pressed && state.finding)) return null;
    const busy = asking || !!state.finding;
    return (
        <ToolRow
            icon={ImagePlus}
            title={busy ? t("Finding photos…") : t("Find photos")}
            hint={busy ? t("You can keep studying while it looks.") : t("Photos and drawings for the topics you learn by looking")}
            busy={busy}
            onClick={() => { void press(); }}
        />
    );
}
