import { useId, useState, type CSSProperties, type MouseEvent } from 'react';
import { cx } from '../ui/vocabulary';
import './startPictures.css';

/** One picture, drawn in 140 by 140 on its own ground. Its colours belong to the drawing, the same in every theme. */
interface Picture {
    ground: string;
    art: React.ReactNode;
    /** What a tap plays, in ms; the moves are in `startPictures.css`, and each ends where it began. */
    ms: number;
    /** Drawn over the picture only while it plays. */
    extra?: React.ReactNode;
}

/** A step of a picture's play, later than the first. */
const after = (ms: number): CSSProperties => ({ animationDelay: `${ms}ms` });

/** A ringed planet. */
const space: Picture = {
    ground: '#1E3A8A',
    ms: 2600,
    art: (
        <>
            <g fill="#fff" className="sp-stars"><circle cx="24" cy="26" r="2.5" /><circle cx="112" cy="20" r="2" /><circle cx="122" cy="104" r="2.5" /></g>
            <g fill="#fff" className="sp-stars" style={after(450)}><circle cx="30" cy="112" r="2" /><circle cx="58" cy="14" r="1.5" /><circle cx="14" cy="72" r="1.5" /></g>
            <g transform="rotate(-20 70 70)">
                <path d="M12 70 a58 17 0 0 1 116 0" fill="none" stroke="#FCD34D" strokeWidth="7" />
                {/* A moon waits behind the planet: a tap sends it once round, in front and back. */}
                <g className="sp-far"><g className="sp-x"><circle cx="70" cy="70" r="7" fill="#E2E8F0" className="sp-y" /></g></g>
                <circle cx="70" cy="70" r="35" fill="#FB923C" />
                <path d="M37 58 h66 M36 80 h68" stroke="#FDBA74" strokeWidth="7" />
                <path d="M12 70 a58 17 0 0 0 116 0" fill="none" stroke="#FCD34D" strokeWidth="7" strokeLinecap="round" />
                <g className="sp-near"><g className="sp-x"><circle cx="70" cy="70" r="7" fill="#E2E8F0" className="sp-y" /></g></g>
            </g>
        </>
    ),
};

/** Two people greeting in Spanish and Chinese. */
const talk: Picture = {
    ground: '#EDE9FE',
    ms: 1700,
    art: (
        <>
            <g className="sp-hello">
            <path d="M20 20 H84 a10 10 0 0 1 10 10 V52 a10 10 0 0 1 -10 10 H42 L28 76 V62 H20 a10 10 0 0 1 -10 -10 V30 a10 10 0 0 1 10 -10Z" fill="#7C3AED" />
            <text x="52" y="49" textAnchor="middle" fontSize="21" fontWeight="600" fill="#fff">¡Hola!</text>
            </g>
            <g className="sp-answer">
            <path d="M58 72 H120 a10 10 0 0 1 10 10 V104 a10 10 0 0 1 -10 10 H112 V128 L98 114 H58 a10 10 0 0 1 -10 -10 V82 a10 10 0 0 1 10 -10Z" fill="#fff" stroke="#7C3AED" strokeWidth="3.5" strokeLinejoin="round" />
            <text x="89" y="101" textAnchor="middle" fontSize="22" fontWeight="600" fill="#5B21B6">你好</text>
            </g>
        </>
    ),
};

/** A temple in ruins. */
const past: Picture = {
    ground: '#FEF3C7',
    ms: 3400,
    art: (
        <>
            <circle cx="112" cy="32" r="12" fill="#F59E0B" />
            <path d="M16 50 L70 20 L81 26 L77 33 L86 38 L83 45 L89 50Z" fill="#92400E" />
            <path d="M42 45 L70 30 L73 31.7 L70 37 L78 42 L77 45Z" fill="#FDE68A" />
            <path d="M20 51 H92 L88 55 L93 59 H20Z" fill="#B45309" />
            <path d="M25 60 h14 V102 h-14z" fill="#B45309" />
            <path d="M30 63 V100 M34.5 63 V100" stroke="#FEF3C7" strokeWidth="1.6" />
            <path d="M50 60 h14 V102 h-14z" fill="#B45309" />
            <path d="M55 63 V100 M59.5 63 V100" stroke="#FEF3C7" strokeWidth="1.6" />
            <path d="M75 60 h14 V102 h-14z" fill="#B45309" />
            <path d="M80 63 V100 M84.5 63 V100" stroke="#FEF3C7" strokeWidth="1.6" />
            <path d="M99 80 l5 -5 4 4 5 -6 V102 h-14z" fill="#B45309" />
            <path d="M104 83 V100 M108.5 83 V100" stroke="#FEF3C7" strokeWidth="1.6" />
            <path d="M20 103 h100 v8 h-100z M12 112 h116 v9 h-116z" fill="#92400E" />
        </>
    ),
    // What time took comes back and stands whole for a moment.
    extra: (
        <>
            <g className="sp-stone">
                <path d="M99 60 h14 V82 h-14z" fill="#B45309" />
                <path d="M104 63 V84 M108.5 63 V84" stroke="#FEF3C7" strokeWidth="1.6" />
            </g>
            <path d="M87 51 H120 V59 H87z" fill="#B45309" className="sp-stone" style={after(180)} />
            <g className="sp-stone" style={after(360)}>
                <path d="M70 20 L124 50 H76 V30Z" fill="#92400E" />
                <path d="M69 30 L98 45 H69Z" fill="#FDE68A" />
            </g>
        </>
    ),
};

/** A heart with its beat. */
const body: Picture = {
    ground: '#FFE4E6',
    ms: 1800,
    art: (
        <>
            <path d="M70 116 C24 84 16 62 22 45 C29 25 56 22 70 44 C84 22 111 25 118 45 C124 62 116 84 70 116Z" fill="#E11D48" className="sp-beat" />
            <path d="M8 70 H132" stroke="#E11D48" strokeWidth="5.5" strokeLinecap="round" />
            <path d="M27 70 H46 L54 54 L66 90 L78 46 L86 70 H113" fill="none" stroke="#fff" strokeWidth="5.5" strokeLinejoin="round" strokeLinecap="round" pathLength={100} className="sp-trace" />
        </>
    ),
};

/** Water, its bonds 104.5 degrees apart. */
const water: Picture = {
    ground: '#E0F2FE',
    ms: 1700,
    art: (
        <>
            <g className="sp-bend">
                <path d="M29.7 87.2 L70 56" stroke="#64748B" strokeWidth="10" />
                <circle cx="29.7" cy="87.2" r="20" fill="#fff" stroke="#64748B" strokeWidth="3" />
                <text x="29.7" y="95.2" textAnchor="middle" fontSize="22" fontWeight="700" fill="#334155">H</text>
            </g>
            <g className="sp-bend sp-bend-other">
                <path d="M110.3 87.2 L70 56" stroke="#64748B" strokeWidth="10" />
                <circle cx="110.3" cy="87.2" r="20" fill="#fff" stroke="#64748B" strokeWidth="3" />
                <text x="110.3" y="95.2" textAnchor="middle" fontSize="22" fontWeight="700" fill="#334155">H</text>
            </g>
            <circle cx="70" cy="56" r="29" fill="#DC2626" />
            <text x="70" y="66" textAnchor="middle" fontSize="28" fontWeight="700" fill="#fff">O</text>
        </>
    ),
};

const UNIT = 10.35;
/** The 9 unit squares of a² and the 16 of b², and where each fits among the 25 of c². */
const UNITS = Array.from({ length: 25 }, (_, i) => {
    const small = i < 9;
    const [x, y] = small ? [18 + UNIT * (i % 3 + 0.5), 54.4 + UNIT * (Math.floor(i / 3) + 0.5)] : [49.3 + UNIT * ((i - 9) % 4 + 0.5), 85.7 + UNIT * (Math.floor((i - 9) / 4) + 0.5)];
    const [along, up] = [i % 5 + 0.5, Math.floor(i / 5) + 0.5];
    const [toX, toY] = [49.3 + UNIT * (0.8 * along + 0.6 * up), 54.4 + UNIT * (0.6 * along - 0.8 * up)];
    return { x, y, fill: small ? '#F59E0B' : '#0EA5E9', style: { '--x': `${(toX - x).toFixed(2)}px`, '--y': `${(toY - y).toFixed(2)}px`, ...after(i * 24) } as CSSProperties };
});

/** Pythagoras, on a 3-4-5 triangle. */
const maths: Picture = {
    ground: '#CCFBF1',
    ms: 3600,
    art: (
        <>
            <polygon points="49.3,54.4 49.3,85.7 18,85.7 18,54.4" fill="#F59E0B" className="sp-emptied" />
            <polygon points="49.3,85.7 90.7,85.7 90.7,127.1 49.3,127.1" fill="#0EA5E9" className="sp-emptied" />
            <polygon points="49.3,54.4 90.7,85.7 122,44.3 80.6,13" fill="#0F766E" />
            <polygon points="49.3,54.4 49.3,85.7 90.7,85.7" fill="#fff" stroke="#134E4A" strokeWidth="3" strokeLinejoin="round" />
            <g className="sp-units">
                {UNITS.map(({ x, y, fill, style }, i) => (
                    <g key={i} className="sp-unit" style={style}>
                        <rect x={x - UNIT / 2} y={y - UNIT / 2} width={UNIT} height={UNIT} fill={fill} stroke="#fff" strokeWidth="1" />
                    </g>
                ))}
            </g>
            <text x="33.7" y="76.1" textAnchor="middle" fontSize="17" fontWeight="700" fontStyle="italic" fontFamily="Georgia,serif" fill="#451A03">a²</text>
            <text x="70" y="112.4" textAnchor="middle" fontSize="17" fontWeight="700" fontStyle="italic" fontFamily="Georgia,serif" fill="#082F49">b²</text>
            <text x="85.6" y="55.4" textAnchor="middle" fontSize="17" fontWeight="700" fontStyle="italic" fontFamily="Georgia,serif" fill="#fff">c²</text>
        </>
    ),
};

/** Drops of rain, each on its own way down. */
const RAIN = Array.from({ length: 14 }, (_, i) => ({ x: 6 + (i * 53) % 134, late: (i * 170) % 900 }));

/** A few lines of code: an umbrella when it rains, a walk either way. */
const code: Picture = {
    ground: '#334155',
    ms: 2600,
    art: (
        <>
            <circle cx="22" cy="22" r="4.5" fill="#F87171" />
            <circle cx="36" cy="22" r="4.5" fill="#FBBF24" />
            <circle cx="50" cy="22" r="4.5" fill="#34D399" />
            {/* The line that runs. */}
            <rect x="8" y="42" width="124" height="22" rx="5" fill="#64748B" className="sp-line" />
            <text x="16" y="58" fontFamily="ui-monospace, monospace" fontSize="15.2" fontWeight="600" fill="#E2E8F0"><tspan fill="#7DD3FC">if</tspan> raining:</text>
            <text x="34" y="84" fontFamily="ui-monospace, monospace" fontSize="15.2" fontWeight="600" fill="#E2E8F0">umbrella()</text>
            <text x="16" y="110" fontFamily="ui-monospace, monospace" fontSize="15.2" fontWeight="600" fill="#E2E8F0">walk()</text>
        </>
    ),
    extra: (
        <g stroke="#7DD3FC" strokeWidth="2.4" strokeLinecap="round">
            {RAIN.map(({ x, late }, i) => <path key={i} d={`M${x} -12 l-2 9`} className="sp-drop" style={after(late)} />)}
        </g>
    ),
};

/** Two notes on a staff, each in its space. */
const music: Picture = {
    ground: '#FCE7F3',
    ms: 1900,
    art: (
        <>
            <path d="M0 38 H140" stroke="#F472B6" strokeWidth="2.2" className="sp-string" />
            <path d="M0 56 H140" stroke="#F472B6" strokeWidth="2.2" className="sp-string" style={after(70)} />
            <path d="M0 74 H140" stroke="#F472B6" strokeWidth="2.2" className="sp-string" style={after(140)} />
            <path d="M0 92 H140" stroke="#F472B6" strokeWidth="2.2" className="sp-string" style={after(210)} />
            <path d="M0 110 H140" stroke="#F472B6" strokeWidth="2.2" className="sp-string" style={after(280)} />
            <g className="sp-tune">
            <path d="M54.5 98 V38 M104.5 80 V24" fill="none" stroke="#9D174D" strokeWidth="5" />
            <path d="M52 34 L107 20 V33 L52 47Z" fill="#9D174D" />
            <ellipse cx="44" cy="101" rx="12.5" ry="8.6" transform="rotate(-18 44 101)" fill="#9D174D" />
            <ellipse cx="94" cy="83" rx="12.5" ry="8.6" transform="rotate(-18 94 83)" fill="#9D174D" />
            </g>
        </>
    ),
    extra: (
        <g fill="#DB2777">
            {[[22, 70, 0], [120, 62, 350], [74, 74, 700]].map(([x, y, late]) => (
                <g key={x} className="sp-float" style={after(late)}>
                    <ellipse cx={x} cy={y} rx="6" ry="4.3" transform={`rotate(-18 ${x} ${y})`} />
                    <path d={`M${x + 5} ${y - 1} V${y - 23} q1 6 8 9`} fill="none" stroke="#DB2777" strokeWidth="2.6" strokeLinecap="round" />
                </g>
            ))}
        </g>
    ),
};

/** White light through a prism: one beam goes in as wide as it came, and spreads into its colours on the way out. */
const light: Picture = {
    ground: '#3730A3',
    ms: 2000,
    art: (
        <>
            <linearGradient id="start-prism" gradientUnits="userSpaceOnUse" x1="50.5" y1="68.5" x2="95" y2="70">
                <stop offset="0" stopColor="#fff" />
                <stop offset="1" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
            <path d="M70 26 L112 102 H28Z" fill="#6366F1" />
            <g className="sp-rays">
                <path d="M90.4 63 L150 74 V83.27 L91.97 65.83Z" fill="#F87171" />
                <path d="M91.73 65.4 L150 82.67 V91.93 L93.31 68.23Z" fill="#FB923C" />
                <path d="M93.07 67.8 L150 91.33 V100.6 L94.64 70.63Z" fill="#FACC15" />
                <path d="M94.4 70.2 L150 100 V109.27 L95.97 73.03Z" fill="#4ADE80" />
                <path d="M95.73 72.6 L150 108.67 V117.93 L97.31 75.43Z" fill="#38BDF8" />
                <path d="M97.07 75 L150 117.33 V126 L98.4 77.4Z" fill="#A78BFA" />
            </g>
            <g className="sp-inside">
                <path d="M48.94 64.09 L90.4 63 L91.97 65.83 L47.98 65.83Z" fill="#F87171" />
                <path d="M48.12 65.56 L91.73 65.4 L93.31 68.23 L47.17 67.3Z" fill="#FB923C" />
                <path d="M47.31 67.03 L93.07 67.8 L94.64 70.63 L46.35 68.76Z" fill="#FACC15" />
                <path d="M46.5 68.5 L94.4 70.2 L95.97 73.03 L45.54 70.23Z" fill="#4ADE80" />
                <path d="M45.69 69.97 L95.73 72.6 L97.31 75.43 L44.73 71.7Z" fill="#38BDF8" />
                <path d="M44.88 71.44 L97.07 75 L98.4 77.4 L44.06 72.91Z" fill="#A78BFA" />
                <path d="M48.94 64.09 L90.4 63 L98.4 77.4 L44.06 72.91Z" fill="url(#start-prism)" />
            </g>
            <path d="M-17.98 84.6 L48.94 64.09 L44.06 72.91 L-22.86 93.42Z" fill="#fff" className="sp-beam" />
            <path d="M70 26 L112 102 H28Z" fill="none" stroke="#E0E7FF" strokeWidth="4.5" strokeLinejoin="round" />
        </>
    ),
};

const COLUMNS = [[space, talk, past], [body, water, maths], [code, music, light]];
const SIDE = 140, GAP = 15, DROP = 30;
const WIDTH = 3 * SIDE + 2 * GAP;
const HEIGHT = 3 * SIDE + 2 * GAP + DROP;

/**
 * What there is to learn, in nine pictures: each says its subject by itself,
 * with no word to translate. One drawing, so it scales as a whole into
 * whatever room a phone leaves above the words. Decoration: the text says it.
 *
 * A tap plays the picture it lands on, once. Nothing says so and nothing needs
 * it, so the pictures stay out of the way of a screen reader and the keyboard.
 */
export function StartPictures({ className }: { className?: string }) {
    const corners = `start-${useId().replace(/[^\w-]/g, '')}`;
    const [playing, setPlaying] = useState<readonly string[]>([]);
    const play = (e: MouseEvent<SVGSVGElement>) => {
        const at = (e.target as Element).closest('[data-picture]')?.getAttribute('data-picture');
        // One that plays is left to finish: started again halfway it would jump.
        if (at) setPlaying(now => now.includes(at) ? now : [...now, at]);
    };
    return (
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className={cx('select-none', className)} aria-hidden="true" direction="ltr" onClick={play}>
            <clipPath id={corners}><rect width={SIDE} height={SIDE} rx="23" /></clipPath>
            {COLUMNS.flatMap((column, x) => column.map(({ ground, art, extra, ms }, y) => {
                const at = `${x}-${y}`;
                const on = playing.includes(at);
                return (
                    <g key={at} transform={`translate(${x * (SIDE + GAP)} ${y * (SIDE + GAP) + (x === 1 ? DROP : 0)})`} clipPath={`url(#${corners})`}>
                        <g
                            data-picture={at}
                            className={on ? 'playing' : undefined}
                            style={on ? { animationDuration: `${ms}ms` } : undefined}
                            // Its own end, not that of a part of it.
                            onAnimationEnd={e => { if (e.target === e.currentTarget) setPlaying(now => now.filter(p => p !== at)); }}
                        >
                            <rect width={SIDE} height={SIDE} fill={ground} />
                            {art}
                            {on && extra}
                        </g>
                    </g>
                );
            }))}
        </svg>
    );
}
