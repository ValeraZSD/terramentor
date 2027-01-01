import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import { BrandMark } from './BrandMark';
import { FOCUS_RING } from './ui/vocabulary';

/**
 * The logo: the mark and, with `word`, the name beside it. One size wherever it
 * stands, 24 / 18 / 8 (mark, name, gap), the proportions and weights of
 * `brand/terramentor-wordmark.svg` (`wordmarkSvg` in tools/brand.mjs). Real
 * text, so it follows the interface size. The mark is the app icon's cut
 * (Detailed or Simple), as in the assistant's header. `wordClass` is for a
 * place that hides the name where the window is narrow.
 */
export function BrandLockup({ word, wordClass = '' }: { word: boolean; wordClass?: string }) {
    const detailed = useStore(s => s.appIcon.style === 'full');
    return (
        <span dir="ltr" translate="no" className="flex items-center gap-2 whitespace-nowrap text-strong">
            <BrandMark grid={detailed} className="w-6 h-6 shrink-0" />
            {word && <span className={`text-lg tracking-[-0.02em] ${wordClass}`}><span className="font-semibold">Terra</span>mentor</span>}
        </span>
    );
}

/** The logo at the start of the top bar. It goes to Today, the app's first page. */
export default function BrandLogo({ word }: { word: boolean }) {
    const { t } = useTranslation();
    const setView = useStore(s => s.setView);
    const name = `Terramentor · ${t("Today")}`;
    return (
        <button
            type="button"
            data-logo={word ? 'full' : 'mark'}
            aria-label={name}
            title={name}
            onClick={() => setView('today')}
            className={`flex h-10 min-w-10 touch:min-h-11 touch:min-w-11 shrink-0 items-center rounded-lg px-1.5 ${word ? '' : 'touch:ps-2'} ${FOCUS_RING}`}
        >
            <BrandLockup word={word} />
        </button>
    );
}
