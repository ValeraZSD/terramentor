import { accentSolidTriplet } from '../utils/color';
import { ProjectIcon } from './ProjectIcon';

/** A course's tile as its card draws it: the colour made safe for white, the drawing on it. */
export default function CourseTile({ icon, color, size = 'md' }: { icon: string | null | undefined; color: string | null | undefined; size?: 'sm' | 'md' }) {
    return (
        <span
            className={`flex shrink-0 items-center justify-center rounded-lg text-on-accent ${size === 'sm' ? 'h-7 w-7' : 'h-9 w-9'}`}
            style={{ backgroundColor: `rgb(${accentSolidTriplet(String(color || '#3B82F6'))})` }}
            aria-hidden="true"
        >
            <ProjectIcon icon={icon} className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
        </span>
    );
}
