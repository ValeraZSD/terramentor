// Sites whose own search address is known, so that "add PubChem" is enough.
//
// A search link sends what the learner looks up to its address. A model writes that
// address, and a trusted host does not make a page on it safe: a form or a redirect
// can stand under any big site. So the assistant adds a link without a press only
// when the learner typed the whole address, or typed the name or the site of one of
// these and the address is exactly the one below (server/askedFor.js). Every other
// address waits for "Add", shown whole.
//
// A site belongs here when it is well known, opens its results for a GET with the
// words in the address, and its address was opened and seen to do so. The built-in
// links count too (server/searchProviders.js).

import { BUILTIN_PROVIDERS } from './searchProviders.js';

/** `names`: what people call it, each on its own enough to ask for it. */
const SITES = [
    { names: ['PubChem'], url: 'https://pubchem.ncbi.nlm.nih.gov/#query={query}' },
    { names: ['PubMed'], url: 'https://pubmed.ncbi.nlm.nih.gov/?term={query}' },
    { names: ['Google Scholar'], url: 'https://scholar.google.com/scholar?q={query}' },
    { names: ['Semantic Scholar'], url: 'https://www.semanticscholar.org/search?q={query}' },
    { names: ['JSTOR'], url: 'https://www.jstor.org/action/doBasicSearch?Query={query}' },
    { names: ['Nature'], url: 'https://www.nature.com/search?q={query}' },
    { names: ['Bing'], url: 'https://www.bing.com/search?q={query}' },
    { names: ['Brave', 'Brave Search'], url: 'https://search.brave.com/search?q={query}' },
    { names: ['Startpage'], url: 'https://www.startpage.com/sp/search?query={query}' },
    { names: ['Wiktionary'], url: 'https://{lang}.wiktionary.org/w/index.php?search={query}' },
    { names: ['Wikimedia Commons'], url: 'https://commons.wikimedia.org/w/index.php?search={query}' },
    { names: ['Khan Academy'], url: 'https://www.khanacademy.org/search?page_search_query={query}' },
    { names: ['MIT OpenCourseWare'], url: 'https://ocw.mit.edu/search/?q={query}' },
    { names: ['Coursera'], url: 'https://www.coursera.org/search?query={query}' },
    { names: ['WolframAlpha', 'Wolfram Alpha'], url: 'https://www.wolframalpha.com/input?i={query}' },
    { names: ['OEIS'], url: 'https://oeis.org/search?q={query}' },
    { names: ['Stack Overflow', 'StackOverflow'], url: 'https://stackoverflow.com/search?q={query}' },
    { names: ['GitHub'], url: 'https://github.com/search?q={query}' },
    { names: ['MDN'], url: 'https://developer.mozilla.org/en-US/search?q={query}' },
    { names: ['Internet Archive'], url: 'https://archive.org/search?query={query}' },
    { names: ['Open Library'], url: 'https://openlibrary.org/search?q={query}' },
    { names: ['Cambridge Dictionary'], url: 'https://dictionary.cambridge.org/search/english/direct/?q={query}' },
    { names: ['Reddit'], url: 'https://www.reddit.com/search/?q={query}' },
    ...BUILTIN_PROVIDERS.map(({ manifest }) => ({ names: [String(manifest.name)], url: manifest.urlTemplate })),
];

/** One address in one spelling: `www.`, the host's case and a slash before the `?` say nothing. */
function plainAddress(url) {
    const m = String(url).match(/^https:\/\/([^/?#]+)([^?#]*)(.*)$/i);
    return m ? `${m[1].toLowerCase().replace(/^www\./, '')}${m[2].replace(/\/$/, '')}${m[3]}` : '';
}
const byAddress = new Map(SITES.map(site => [plainAddress(site.url), site]));

/**
 * The known site this is the search address of, or null. One language of a site that
 * has many ("de.wikipedia.org") is that site.
 * @param {string} url
 * @returns {{ names: string[], url: string } | null}
 */
export function knownSearchSite(url) {
    const address = plainAddress(url);
    return byAddress.get(address) ?? byAddress.get(address.replace(/^[a-z]{2,3}\./, '{lang}.')) ?? null;
}
