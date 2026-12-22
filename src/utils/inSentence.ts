/** A kind's label inside a sentence ("Couldn't render this diagram"): lower
 *  case only in an English interface. A translation keeps its own case:
 *  German capitalises every noun, and Dutch, Indonesian or Vietnamese open
 *  some of these sentences with the kind. A capital that starts no word stays
 *  ("3D model"). In a module of its own so a screen that
 *  only needs this does not load the visual renderers' registry. */
export function kindInSentence(label: string, lang: string | undefined): string {
    return (lang || 'en').toLowerCase().startsWith('en') ? label.replace(/\b[A-Z](?=[a-z])/g, (c) => c.toLowerCase()) : label;
}
