import { useEffect, useRef, useState } from 'react';

/**
 * A "Back to top" button that appears once the page has been scrolled a fair way down.
 * It follows whichever large area the person is scrolling (the window or the page's own
 * scroll area) and ignores small scrolling boxes such as tables, drawers and pop-ups.
 */
export default function BackToTop({ after = 480 }) {
    const [on, setOn] = useState(false);
    const area = useRef(null);
    useEffect(() => {
        const onScroll = e => {
            const el = e.target === document || e.target === window ? document.scrollingElement : e.target;
            if (!el || el.nodeType !== 1) return;
            if (el.clientHeight < window.innerHeight * 0.55) return;                              // a small box inside the page
            if (el.closest && el.closest('.modal, [role="dialog"], [aria-modal="true"]')) return;   // a pop-up has its own scroll
            area.current = el;
            setOn(el.scrollTop > after);
        };
        document.addEventListener('scroll', onScroll, true);                                      // capture: scroll events do not bubble
        return () => document.removeEventListener('scroll', onScroll, true);
    }, [after]);
    const toTop = () => {
        const smooth = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
        (area.current || document.scrollingElement || document.documentElement).scrollTo({ top: 0, behavior: smooth });
        window.scrollTo({ top: 0, behavior: smooth });
    };
    return (
        <button type="button" className={`back-top${on ? ' on' : ''}`} onClick={toTop} aria-label="Back to top" tabIndex={on ? 0 : -1}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
            Back to top
        </button>
    );
}
