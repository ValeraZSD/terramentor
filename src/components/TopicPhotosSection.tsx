import { useCallback, useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, Images, Loader2, Search } from 'lucide-react';
import { usePhotoPractice } from '../hooks/usePhotoPractice';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useStore } from '../store';
import { Button } from './ui/Button';
import { TopicPhotoGrid } from './TopicPhoto';
import type { TopicPhotos } from '../types';
import { serverText } from '../utils/serverText';

/**
 * A topic's photos on its page, for a topic learned by sight
 * (server/topicPhotos.js). A topic that is not learned by sight shows nothing
 * at all. While a run is finding them the section says so and checks back;
 * when none were found it offers to look again.
 */
export default function TopicPhotosSection({ nodeId }: { nodeId: number }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const setWorkspaceView = useStore(s => s.setWorkspaceView);
    // The course's photo practice, offered from here once two topics have photos.
    const sight = usePhotoPractice(useStore(s => s.currentProjectId));
    const [data, setData] = useState<TopicPhotos | null>(null);
    const [failures, setFailures] = useState(0);
    const [asking, setAsking] = useState(false);
    // Look again, and a new topic, start a new era: a read sent in an earlier
    // one is dropped, so it cannot undo Look again. A check-back tick waits
    // while a read is still out, so a slow server still gets its answer shown.
    const era = useRef(0);
    const reading = useRef(false);

    const load = useCallback(async ({ tick = false } = {}) => {
        if (tick && reading.current) return;
        const mine = era.current;
        reading.current = true;
        try {
            const next = await api.getTopicPhotos(nodeId);
            if (mine !== era.current) return;
            setData(next);
            setFailures(0);
        } catch {
            if (mine === era.current) setFailures(n => n + 1);
        } finally {
            if (mine === era.current) reading.current = false;
        }
    }, [nodeId]);

    useEffect(() => {
        era.current++;
        reading.current = false;
        setData(null);
        setFailures(0);
        void load();
    }, [load]);

    // A run has no stream of its own: check back while it works on this
    // topic, while it is still deciding which topics get photos, or while it
    // marks this topic's photos.
    const pending = data?.state === 'pending' || !!data?.planning || !!data?.marking;
    useEffect(() => {
        if (!pending) return;
        const timer = setInterval(() => { void load({ tick: true }); }, 3000);
        return () => clearInterval(timer);
    }, [pending, load]);

    // A first read that failed is tried again a few times before the section
    // gives up, so a moment offline does not hide the photos until a reload.
    useEffect(() => {
        if (!failures || failures > 3 || data) return;
        const timer = setTimeout(() => { void load(); }, 5000 * failures);
        return () => clearTimeout(timer);
    }, [failures, data, load]);

    const lookAgain = async () => {
        setAsking(true);
        const mine = ++era.current;
        reading.current = false;
        try {
            const next = await api.findTopicPhotos(nodeId);
            if (mine === era.current) setData(next);
        } catch (e: any) {
            addToast('error', t("Could not look for photos"), e.message);
        } finally {
            setAsking(false);
        }
    };

    // Not learned by sight, or not known yet: nothing to show.
    if (!data || data.state === null) return null;

    return (
        <div className="pt-2 border-t border-slate-200 dark:border-slate-700" data-topic-photos={data.state}>
            <div className="flex items-center justify-between gap-3 mb-3 min-h-8">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-300 flex items-center gap-1.5">
                    <ImageIcon className="w-3 h-3" aria-hidden="true" />
                    {t("Photos")}
                </span>
                {data.photos.length > 0 && sight?.available && (
                    <Button
                        size="sm"
                        variant="quiet"
                        onClick={() => setWorkspaceView('sight')}
                        icon={<Images className="w-4 h-4" aria-hidden="true" />}
                    >
                        {t("Tell them apart")}
                    </Button>
                )}
                {data.state === 'none' && (
                    <Button
                        size="sm"
                        variant="quiet"
                        onClick={() => void lookAgain()}
                        busy={asking}
                        icon={<Search className="w-4 h-4" aria-hidden="true" />}
                    >
                        {t("Look again")}
                    </Button>
                )}
            </div>
            {data.photos.length > 0 && <TopicPhotoGrid photos={data.photos} />}
            {data.state === 'pending' && (
                <p className={`flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400 ${data.photos.length > 0 ? 'mt-3' : ''}`} role="status">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    {t("Finding photos…")}
                </p>
            )}
            {data.state === 'none' && (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                    {serverText(data.refusal) ?? t("No photo was found for this topic yet.")}
                </p>
            )}
        </div>
    );
}
