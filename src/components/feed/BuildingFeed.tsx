import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** The stream on its way: its cards are being fetched, or the code that draws them. */
export default function BuildingFeed() {
    const { t } = useTranslation();
    // One wait to the reader, two places that draw it (FeedView, then
    // FeedScreen): the turn starts where the clock says it is, so the second
    // takes over mid-turn and the wheel does not jump back.
    const [turn] = useState(() => `${-Math.round(performance.now() % 1000)}ms`);
    return (
        <div className="h-full flex items-center justify-center page-canvas">
            <div className="text-center">
                <Loader2 className="w-10 h-10 text-accent-fg animate-spin mx-auto mb-4" style={{ animationDelay: turn }} />
                <p className="text-slate-600 dark:text-slate-300 font-medium">{t("Building your feed…")}</p>
            </div>
        </div>
    );
}
