/**
 * The circle a topic wears on the map, for everywhere else the atlas names a
 * topic's state: empty is not started, half is in progress, full is proven.
 *
 * One drawing in the panel's progress line, the index's rows and the hover
 * card, which is what makes that line the map's key without a legend.
 */
export default function TopicMark({ status, className = '', color }: {
    status: 'completed' | 'in_progress' | 'skipped' | 'not_started';
    className?: string;
    /** The course's strongest colour, where the mark stands for one topic. */
    color?: string;
}) {
    return (
        <svg viewBox="0 0 12 12" aria-hidden="true" className={`w-3 h-3 shrink-0 ${className}`} style={color ? { color } : undefined}>
            {status === 'completed' && <circle cx="6" cy="6" r="5" fill="currentColor" />}
            {status === 'in_progress' && <path d="M6 1a5 5 0 0 0 0 10z" fill="currentColor" />}
            <circle cx="6" cy="6" r="4.9" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray={status === 'skipped' ? '2 1.6' : undefined} />
        </svg>
    );
}
