import i18n from '../i18n';
import { num } from './numberFormat';

/**
 * A percentage as the interface language writes it: "45%", German "45 %",
 * Turkish "%45". The one way a percentage is put on screen on its own; inside
 * a sentence the sentence's own key carries the sign. A range arrives as text
 * ("60–70").
 */
export const percent = (value: number | string): string =>
    i18n.t("{{pct}}%", { pct: typeof value === 'number' ? num(Math.round(value)) : value });
