import { CSSProperties, useLayoutEffect, useMemo, useRef, useState } from 'react';

/**
 * Carry the workspace's accent across a portal.
 *
 * `Layout` themes the whole app with the current project's colour by setting
 * `--accent-rgb` / `--accent-fg-rgb` on a descendant of `<html>`. Anything
 * rendered at the end of the BODY — every dialog, and the review session —
 * leaves that subtree, so `text-accent-fg` there resolves to the default accent
 * instead of the project's. Read the two variables where the overlay was
 * WRITTEN and hand them to the portalled root.
 *
 * Render `anchor` where the overlay sits in the JSX and spread `accent` onto
 * the portalled element's `style`. The anchor is `display: none`, so it costs
 * no layout — it exists only as a place to read inherited custom properties
 * from, which is why it cannot be replaced by reading `document.documentElement`.
 * Read again when the page turns dark or light under an open dialog (a system
 * that does so at sunset): the accent's text colour is another one there.
 */
export function usePortalAccent(active: boolean) {
    const anchor = useRef<HTMLSpanElement>(null);
    /** The two variables in one string, so an unchanged colour sets no state. */
    const [read, setRead] = useState('');

    useLayoutEffect(() => {
        if (!active || !anchor.current) { setRead(''); return; }
        let frame = 0;
        const look = () => {
            if (!anchor.current) return;
            const cs = getComputedStyle(anchor.current);
            setRead(`${cs.getPropertyValue('--accent-rgb').trim()}|${cs.getPropertyValue('--accent-fg-rgb').trim()}`);
        };
        look();
        // The next frame: the workspace writes its own accent after the page has its theme.
        const themed = new window.MutationObserver(() => { window.cancelAnimationFrame(frame); frame = window.requestAnimationFrame(look); });
        themed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
        return () => { if (frame) window.cancelAnimationFrame(frame); themed.disconnect(); };
    }, [active]);
    const accent = useMemo(() => {
        const [rgb, fg] = read.split('|');
        return rgb || fg ? ({ '--accent-rgb': rgb, '--accent-fg-rgb': fg } as CSSProperties) : undefined;
    }, [read]);

    return { anchor, accent };
}
