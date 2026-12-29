const MARK = '\u0001';

/** Marks one value of a translated sentence, for `MarkedText` to set apart. */
export const marked = (value: string | number): string => `${MARK}${value}${MARK}`;

/**
 * A translated sentence with some of its values set apart: a bold number, a
 * command in code. The sentence stays ONE key, so each language puts the value
 * where its own grammar wants it:
 *
 *     <MarkedText text={t(key, { command: marked('x') })} as="code" />
 */
export default function MarkedText({ text, as: Tag = 'span', className }: { text: string; as?: 'span' | 'code'; className?: string }) {
    return <>{text.split(MARK).map((piece, i) => (i % 2 ? <Tag key={i} className={className}>{piece}</Tag> : piece))}</>;
}
