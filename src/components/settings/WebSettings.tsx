import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../../utils/settingTarget';
import { SettingNote } from '../ui/SettingRow';
import { ListSection } from '../ui/List';
import { MainPage, SubPage, SubPageRow } from './SubPage';
import SearchProvidersPanel from '../SearchProvidersPanel';
import WebAnswersSection from './WebAnswersSection';
import type { SettingsSnapshot } from './settingsSnapshot';

/** Settings → Web & research: what the assistant may look up on the web, and
 *  the search links the app offers you. Two different things that both start
 *  with "search", so they sit together and each says which it is. */
export default function WebSettings({ active, snapshot }: { active: boolean; snapshot: SettingsSnapshot | null }) {
    const { t: tr } = useTranslation();
    return (
        <>
            <MainPage active={active}>
                <WebAnswersSection active snapshot={snapshot} />
                <ListSection>
                    <SubPageRow to="search-links" hint={tr("Where a topic or a wrong answer can send you to read more")} />
                </ListSection>
            </MainPage>

            <SubPage id="search-links" active={active}>
                <section id={settingTargetId('search-links')}>
                    <SettingNote className="mb-stack px-1">
                        {tr("Turned-on links appear on topics and on answers you got wrong. The AI never reads them.")}
                    </SettingNote>
                    <SearchProvidersPanel />
                </section>
            </SubPage>
        </>
    );
}
