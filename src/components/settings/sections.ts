import type { ComponentType } from 'react';
import { Accessibility, BookOpen, Cloud, Cpu, Globe, Library, Palette, ShieldCheck } from 'lucide-react';
import { k } from '../../i18n';
import { SETTINGS_SUBPAGES, settingEntry } from '../../../server/settingsIndex.js';
import { parseSettingsHash } from '../../utils/settingTarget';

export { SETTINGS_SUBPAGES };
/** A page inside a section (`SubPage.tsx`), an address of its own: `/settings#visuals`. */
export type SettingsSubPage = keyof typeof SETTINGS_SUBPAGES;

/**
 * The parts of Settings, in the order a phone lists them and a wide window
 * rails them. Each is an address, `/settings#<id>`. Seven everywhere, and
 * "Account & sync" in the desktop app (`sectionShown`): putting the library
 * online is something only a computer's own copy of the app does.
 *
 * `summary` is the line under the name on the phone's list: what someone looks
 * for, in their words, so "password" is findable without opening four sections
 * (Android's and WhatsApp's settings lists carry the same line).
 */
export type SettingsSection = 'general' | 'sync' | 'accessibility' | 'learning' | 'ai' | 'web' | 'devices' | 'library';

export const SETTINGS_SECTIONS: {
    id: SettingsSection;
    label: string;
    summary: string;
    icon: ComponentType<{ className?: string }>;
}[] = [
    { id: 'general', label: k("General"), summary: k("Theme, colours, text size, language"), icon: Palette },
    { id: 'sync', label: k("Account & sync"), summary: k("Your library online, the same on every computer"), icon: Cloud },
    { id: 'accessibility', label: k("Accessibility"), summary: k("Contrast, motion, spacing, read aloud"), icon: Accessibility },
    { id: 'learning', label: k("Learning"), summary: k("Quizzes and proof, your feed, about you"), icon: BookOpen },
    { id: 'ai', label: k("AI & Models"), summary: k("Connect an AI, choose its model"), icon: Cpu },
    { id: 'web', label: k("Web & research"), summary: k("Answers from the web, search links"), icon: Globe },
    { id: 'devices', label: k("Devices & security"), summary: k("Your phone, other devices, password lock"), icon: ShieldCheck },
    { id: 'library', label: k("Library & about"), summary: k("Backup, import, downloads, updates"), icon: Library },
];

/** Library & about inside the phone app, which keeps the daily reminder there. */
export const PHONE_LIBRARY_SUMMARY = k("Reminder, import, export, version");

/**
 * Whether a section is offered. "Account & sync" only where this copy can
 * connect (the desktop app), and on another device only once it is connected:
 * turning sync on is done at the computer itself, so a phone has nothing to
 * press there before. Not known yet (`sync` null) is not shown.
 */
export function sectionShown(id: SettingsSection, sync: { available: boolean; onComputer: boolean; connection?: unknown } | null): boolean {
    if (id !== 'sync') return true;
    return !!sync?.available && (sync.onComputer || !!sync.connection);
}

/** Addresses from before these sections, still followed: a bookmark, a link in an
 *  older build's notice. "Data" held the files, the devices and the password;
 *  its files are the larger half. */
const RENAMED: Record<string, SettingsSection> = { search: 'web', data: 'library' };

/** The section an address's first hash segment names, or null for none. */
export function sectionOf(tab: string): SettingsSection | null {
    if (SETTINGS_SECTIONS.some(s => s.id === tab)) return tab as SettingsSection;
    return isRenamedSection(tab) ? RENAMED[tab] : null;
}

/** True when the segment is an old name that should be rewritten in place.
 *  Own keys only: `#constructor` or `#toString` is not an old section. */
export function isRenamedSection(tab: string): boolean {
    return Object.prototype.hasOwnProperty.call(RENAMED, tab);
}

/**
 * The width, in rem, below which Settings is one pane at a time: the list,
 * then a section. Two panes need a 12rem rail, a 2rem gap and a column that
 * still reads (~28rem). Measured on Settings' own box, never the viewport:
 * a narrow desktop window gets the list, a phone on its side gets the rail.
 */
export const TWO_PANE_REM = 45;

/**
 * Where an address leads: the section, and the page inside it when it names one.
 * A row's own name settles it first (`#general/background`), so a link made
 * before the row moved to another page still opens the page it is on now.
 */
export function placeOf(tab: string, target: string | null): { section: SettingsSection | null; sub: SettingsSubPage | null; address: string } {
    const entry = target ? settingEntry(target) : null;
    const named = entry ? entry.sub ?? entry.page : tab;
    if (Object.prototype.hasOwnProperty.call(SETTINGS_SUBPAGES, named)) {
        const sub = named as SettingsSubPage;
        return { section: SETTINGS_SUBPAGES[sub].page, sub, address: sub };
    }
    const section = sectionOf(named);
    return { section, sub: null, address: section ?? '' };
}

/** The same, from the address's whole hash. */
export function settingsPlaceOf(hash: string) {
    const { tab, target } = parseSettingsHash(hash);
    return { tab, target, ...placeOf(tab, target) };
}
