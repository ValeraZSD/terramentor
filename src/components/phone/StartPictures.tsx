import { useId } from 'react';

/** One picture, drawn in 140 by 140 on its own ground. Its colours belong to the drawing, the same in every theme. */
interface Picture { ground: string; art: React.ReactNode }

/** A ringed planet. */
const space: Picture = {
    ground: '#1E3A8A',
    art: (
        <>
            <g fill="#fff"><circle cx="24" cy="26" r="2.5" /><circle cx="112" cy="20" r="2" /><circle cx="122" cy="104" r="2.5" /><circle cx="30" cy="112" r="2" /><circle cx="58" cy="14" r="1.5" /><circle cx="14" cy="72" r="1.5" /></g>
            <g transform="rotate(-20 70 70)"><path d="M12 70 a58 17 0 0 1 116 0" fill="none" stroke="#FCD34D" strokeWidth="7" /><circle cx="70" cy="70" r="35" fill="#FB923C" /><path d="M37 58 h66 M36 80 h68" stroke="#FDBA74" strokeWidth="7" /><path d="M12 70 a58 17 0 0 0 116 0" fill="none" stroke="#FCD34D" strokeWidth="7" strokeLinecap="round" /></g>
        </>
    ),
};

/** Two people greeting in Spanish and Chinese. */
const talk: Picture = {
    ground: '#EDE9FE',
    art: (
        <>
            <path d="M20 20 H84 a10 10 0 0 1 10 10 V52 a10 10 0 0 1 -10 10 H42 L28 76 V62 H20 a10 10 0 0 1 -10 -10 V30 a10 10 0 0 1 10 -10Z" fill="#7C3AED" />
            <text x="52" y="49" textAnchor="middle" fontSize="21" fontWeight="600" fill="#fff">¡Hola!</text>
            <path d="M58 72 H120 a10 10 0 0 1 10 10 V104 a10 10 0 0 1 -10 10 H112 V128 L98 114 H58 a10 10 0 0 1 -10 -10 V82 a10 10 0 0 1 10 -10Z" fill="#fff" stroke="#7C3AED" strokeWidth="3.5" strokeLinejoin="round" />
            <text x="89" y="101" textAnchor="middle" fontSize="22" fontWeight="600" fill="#5B21B6">你好</text>
        </>
    ),
};

/** A temple in ruins. */
const past: Picture = {
    ground: '#FEF3C7',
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
};

/** A heart with its beat. */
const body: Picture = {
    ground: '#FFE4E6',
    art: (
        <>
            <path d="M70 116 C24 84 16 62 22 45 C29 25 56 22 70 44 C84 22 111 25 118 45 C124 62 116 84 70 116Z" fill="#E11D48" />
            <path d="M8 70 H132" stroke="#E11D48" strokeWidth="5.5" strokeLinecap="round" />
            <path d="M27 70 H46 L54 54 L66 90 L78 46 L86 70 H113" fill="none" stroke="#fff" strokeWidth="5.5" strokeLinejoin="round" strokeLinecap="round" />
        </>
    ),
};

/** Water, its bonds 104.5 degrees apart. */
const water: Picture = {
    ground: '#E0F2FE',
    art: (
        <>
            <path d="M29.7 87.2 L70 56 L110.3 87.2" fill="none" stroke="#64748B" strokeWidth="10" />
            <circle cx="70" cy="56" r="29" fill="#DC2626" />
            <text x="70" y="66" textAnchor="middle" fontSize="28" fontWeight="700" fill="#fff">O</text>
            <circle cx="29.7" cy="87.2" r="20" fill="#fff" stroke="#64748B" strokeWidth="3" />
            <text x="29.7" y="95.2" textAnchor="middle" fontSize="22" fontWeight="700" fill="#334155">H</text>
            <circle cx="110.3" cy="87.2" r="20" fill="#fff" stroke="#64748B" strokeWidth="3" />
            <text x="110.3" y="95.2" textAnchor="middle" fontSize="22" fontWeight="700" fill="#334155">H</text>
        </>
    ),
};

/** Pythagoras, on a 3-4-5 triangle. */
const maths: Picture = {
    ground: '#CCFBF1',
    art: (
        <>
            <polygon points="49.3,54.4 49.3,85.7 18,85.7 18,54.4" fill="#F59E0B" />
            <polygon points="49.3,85.7 90.7,85.7 90.7,127.1 49.3,127.1" fill="#0EA5E9" />
            <polygon points="49.3,54.4 90.7,85.7 122,44.3 80.6,13" fill="#0F766E" />
            <polygon points="49.3,54.4 49.3,85.7 90.7,85.7" fill="#fff" stroke="#134E4A" strokeWidth="3" strokeLinejoin="round" />
            <text x="33.7" y="76.1" textAnchor="middle" fontSize="17" fontWeight="700" fontStyle="italic" fontFamily="Georgia,serif" fill="#451A03">a²</text>
            <text x="70" y="112.4" textAnchor="middle" fontSize="17" fontWeight="700" fontStyle="italic" fontFamily="Georgia,serif" fill="#082F49">b²</text>
            <text x="85.6" y="55.4" textAnchor="middle" fontSize="17" fontWeight="700" fontStyle="italic" fontFamily="Georgia,serif" fill="#fff">c²</text>
        </>
    ),
};

/** A few lines of code. */
const code: Picture = {
    ground: '#334155',
    art: (
        <>
            <circle cx="22" cy="22" r="4.5" fill="#F87171" />
            <circle cx="36" cy="22" r="4.5" fill="#FBBF24" />
            <circle cx="50" cy="22" r="4.5" fill="#34D399" />
            <text x="16" y="54" fontFamily="ui-monospace, monospace" fontSize="15.2" fontWeight="600" fill="#E2E8F0"><tspan fill="#7DD3FC">if</tspan> raining:</text>
            <text x="34" y="76" fontFamily="ui-monospace, monospace" fontSize="15.2" fontWeight="600" fill="#E2E8F0">umbrella()</text>
            <text x="16" y="98" fontFamily="ui-monospace, monospace" fontSize="15.2" fontWeight="600" fill="#7DD3FC">else<tspan fill="#E2E8F0">:</tspan></text>
            <text x="34" y="120" fontFamily="ui-monospace, monospace" fontSize="15.2" fontWeight="600" fill="#E2E8F0">walk()</text>
        </>
    ),
};

/** Two notes on a staff, each in its space. */
const music: Picture = {
    ground: '#FCE7F3',
    art: (
        <>
            <path d="M0 38 H140" stroke="#F472B6" strokeWidth="2.2" />
            <path d="M0 56 H140" stroke="#F472B6" strokeWidth="2.2" />
            <path d="M0 74 H140" stroke="#F472B6" strokeWidth="2.2" />
            <path d="M0 92 H140" stroke="#F472B6" strokeWidth="2.2" />
            <path d="M0 110 H140" stroke="#F472B6" strokeWidth="2.2" />
            <path d="M54.5 98 V38 M104.5 80 V24" fill="none" stroke="#9D174D" strokeWidth="5" />
            <path d="M52 34 L107 20 V33 L52 47Z" fill="#9D174D" />
            <ellipse cx="44" cy="101" rx="12.5" ry="8.6" transform="rotate(-18 44 101)" fill="#9D174D" />
            <ellipse cx="94" cy="83" rx="12.5" ry="8.6" transform="rotate(-18 94 83)" fill="#9D174D" />
        </>
    ),
};

/** White light through a prism. */
const light: Picture = {
    ground: '#3730A3',
    art: (
        <>
            <path d="M90.4 63.0 L150 74.0 V83.0 L91.8 65.4Z" fill="#F87171" />
            <path d="M91.8 65.4 L150 82.6 V91.6 L93.1 67.8Z" fill="#FB923C" />
            <path d="M93.1 67.8 L150 91.2 V100.2 L94.4 70.2Z" fill="#FACC15" />
            <path d="M94.4 70.2 L150 99.8 V108.8 L95.8 72.6Z" fill="#4ADE80" />
            <path d="M95.8 72.6 L150 108.4 V117.4 L97.1 75.0Z" fill="#38BDF8" />
            <path d="M97.1 75.0 L150 117.0 V126.0 L98.4 77.4Z" fill="#A78BFA" />
            <path d="M70 26 L112 102 H28Z" fill="#6366F1" />
            <path d="M46.5 68.5 L90.4 63 L98.4 77.4Z" fill="#fff" fillOpacity=".55" />
            <path d="M-10 86 L45.5 69" stroke="#fff" strokeWidth="5" />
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
 */
export function StartPictures({ className }: { className?: string }) {
    const corners = `start-${useId().replace(/[^\w-]/g, '')}`;
    return (
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className={className} aria-hidden="true" direction="ltr">
            <clipPath id={corners}><rect width={SIDE} height={SIDE} rx="23" /></clipPath>
            {COLUMNS.flatMap((column, x) => column.map(({ ground, art }, y) => (
                <g key={`${x}-${y}`} transform={`translate(${x * (SIDE + GAP)} ${y * (SIDE + GAP) + (x === 1 ? DROP : 0)})`} clipPath={`url(#${corners})`}>
                    <rect width={SIDE} height={SIDE} fill={ground} />
                    {art}
                </g>
            )))}
        </svg>
    );
}
