import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../../utils/settingTarget';
import { SettingNote, GROUP_CAPTION } from '../ui/SettingRow';
import SearchProvidersPanel from '../SearchProvidersPanel';
import WebAnswersSection from './WebAnswersSection';
import { MainPage } from './SubPage';
import type { SettingsSnapshot } from './settingsSnapshot';

/** Settings → Web & research: what the assistant may look up on the web, and
 *  the search links the app offers you. Two different things that both start
 *  with "search", so they sit together and each says which it is. */
export default function WebSettings({ active, snapshot }: { active: boolean; snapshot: SettingsSnapshot | null }) {
    const { t: tr } = useTranslation();
    return (
        <MainPage active={active}>
            <WebAnswersSection active snapshot={snapshot} />
            <section id={settingTargetId('search-links')}>
                <h2 className={GROUP_CAPTION}>{tr("Search links")}</h2>
                <SettingNote className="mb-stack px-1">
                    {tr("Turned-on links appear on topics and on answers you got wrong. The AI never reads them.")}
                </SettingNote>
                <SearchProvidersPanel />
            </section>
        </MainPage>
    );
}
