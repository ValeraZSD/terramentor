/**
 * The share of a scroller's content in view, when a bar should say it scrolls
 * sideways (visuals/ScrollMeter); 0 when nothing does, or when the browser's
 * own scrollbar already takes room under it (its height less the borders,
 * beyond the client height).
 */
export function meterShare(st: { scrollWidth: number; clientWidth: number; offsetHeight: number; clientHeight: number }, borders = 0): number {
    const room = st.scrollWidth - st.clientWidth;
    const ownBar = st.offsetHeight - st.clientHeight - borders;
    return room > 1 && ownBar <= 0 ? st.clientWidth / st.scrollWidth : 0;
}
