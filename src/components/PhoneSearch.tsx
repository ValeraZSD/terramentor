import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Search } from 'lucide-react';
import SearchBar from './SearchBar';
import { useWordsFit } from '../hooks/useWordsFit';

/**
 * The search in a phone's top bar, on the places: a field in all the room the
 * page's name leaves, or the magnifier alone when its words do not fit there
 * whole (a long name, a large text size). The place it takes is the same in
 * both forms and never under a thumb's width, so the name keeps its own width
 * and the form drawn now does not change the answer.
 *
 * The bar is padded for icons, whose own inset puts them on the page's edge. A
 * field is drawn to its box, so as the bar's last thing (`atEnd`) it stands
 * 0.5rem in, where the cards end.
 */
export default function PhoneSearch({ atEnd }: { atEnd: boolean }) {
    const { t } = useTranslation();
    const ghostRef = useRef<HTMLDivElement | null>(null);
    const word = t("Search…");
    const fits = useWordsFit(ghostRef, word);
    return (
        <div data-phone-search={fits ? 'field' : 'icon'} className="relative ms-1 flex min-w-11 flex-1 shrink-0 basis-11 justify-end">
            {/* The field's inside at its natural width: never drawn. */}
            <div ref={ghostRef} aria-hidden="true" className={`absolute inset-y-0 start-0 ${atEnd ? 'end-2' : 'end-0'} overflow-hidden invisible pointer-events-none`}>
                <div data-word="">
                    <div className="flex w-max items-center gap-1.5 px-3.5 text-sm font-medium whitespace-nowrap">
                        <Search className="w-4 h-4 shrink-0" />
                        {word}
                    </div>
                </div>
            </div>
            <div className={fits ? `flex min-w-0 flex-1 ${atEnd ? 'pe-2' : ''}` : 'contents'}>
                <SearchBar field={fits} iconOnly={!fits} bare={!fits} />
            </div>
        </div>
    );
}
