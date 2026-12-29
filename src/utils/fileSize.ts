import type { NumberOptions } from './numberFormat';

/**
 * A file's size as a person reads it. The digits follow the reader's number style (`fmt`); B, KB and MB are the symbols.
 * Whole kilobytes up to 999: a size that rounds to 1,000 KB or more reads as megabytes, so a grouping separator never
 * appears in a kilobyte figure.
 */
export function humanSize(bytes: number, fmt: (value: number, options?: NumberOptions) => string): string {
    if (bytes < 1024) return `${fmt(bytes)} B`;
    const kb = Math.round(bytes / 1024);
    return kb < 1000 ? `${fmt(kb, { decimals: 0 })} KB` : `${fmt(bytes / 1024 / 1024, { decimals: 1 })} MB`;
}
