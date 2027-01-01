import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../../utils/settingTarget';
import { useStore } from '../../store';
import { Code2, Check, Copy, ArrowDownCircle, RefreshCw, RotateCw, Bug } from 'lucide-react';
import { Button, ButtonLink } from '../ui/Button';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import Switch from '../ui/Switch';
import { GROUP_CAPTION, SettingNote, SettingRow } from '../ui/SettingRow';
import ReportProblemDialog from '../ReportProblemDialog';
import LicensesDialog from './LicensesDialog';
import { diagnosticsBlock } from '../../utils/report';
import { copyText } from '../../utils/clipboard';
import { phoneApp } from '../../phoneApp';
import { uiLocale } from '../../utils/locale';
import { Panel } from './SettingsParts';
import { Select } from '../ui/Field';
import { CountedFields } from '../InstallCount';
import { chooseCount, useInstallCount } from '../../hooks/useInstallCount';
import UpdateDialog from '../update/UpdateDialog';
import { isOfflineError, updateView } from '../update/updateView';
import type { UpdateChannel } from '../../types';

// Where the Corresponding Source lives. Surfaced in Settings → About because
// AGPL-3.0 §13 requires network users be offered it; update this if the repo moves.
const SOURCE_URL = 'https://github.com/ValeraZSD/terramentor';

/** Settings → Library & about → About. */
export default function AboutSection() {
    const { t: tr } = useTranslation();
    // About: identity, the update check, and the bug-report door. State is local
    // to the panel; the facts themselves live in the store so the banner and the
    // report builder read the same answer.
    const appVersion = useStore(st => st.appVersion);
    // The store's mirrored AI facts, not this panel's own draft state: a report
    // must describe what the app is RUNNING, not an unsaved edit in a form.
    const reportAiProvider = useStore(st => st.aiProvider);
    const reportAiModel = useStore(st => st.aiModel);
    const updateStatus = useStore(st => st.updateStatus);
    const checkForUpdates = useStore(st => st.checkForUpdates);
    const setAutoUpdateCheck = useStore(st => st.setAutoUpdateCheck);
    const setUpdateChannel = useStore(st => st.setUpdateChannel);
    const downloadUpdate = useStore(st => st.downloadUpdate);
    const view = updateView(updateStatus);
    // A device in without the password reads this panel and presses nothing
    // on it: the server refuses every update press from it.
    const canPress = updateStatus?.controls !== false;
    // No Updates row in the phone app (the server is the site's, and the store
    // updates the app), nor where whoever runs the server updates it: nobody
    // reading this page could ever use it. Until one of the two answers is in
    // (the store asks for both at once), the row waits instead of showing and
    // going away again; one that failed does not hide it.
    const showUpdates = !phoneApp() && !!(appVersion || updateStatus) && updateStatus?.offered !== false;
    const count = useInstallCount();
    const [updateOpen, setUpdateOpen] = useState(false);
    const [checkingUpdate, setCheckingUpdate] = useState(false);
    const [copiedVersion, setCopiedVersion] = useState(false);
    const [reportOpen, setReportOpen] = useState(false);
    const [licensesOpen, setLicensesOpen] = useState(false);

    return (
        <>
            {/* ABOUT / SOURCE — AGPL-3.0 §13 obligation, not decoration.
                This app is served over a network (the PWA on a phone reaches the
                desktop over Tailscale), which makes every remote user a "user
                interacting remotely through a computer network". The licence
                requires they be offered the Corresponding Source, and the GPL's own
                "How to Apply" section names a Source link in the interface as the
                way a web application does it. */}
            <section className="mb-section">
                <h2 className={GROUP_CAPTION}>{tr("About")}</h2>
                {/* `flush` + the divider classes, matching the model-tier
                    card: four rows with nothing between them read as one
                    continuous block, and "Updates" and "Found a problem?"
                    are separate concerns that happen to share a card. */}
                <Panel flush className="divide-y divide-hairline">
                    {/* WHICH BUILD IS THIS. Until this row existed a bug
                        report said "latest", which could mean a
                        three-week-old clone or this morning's pull — and
                        an update check has nothing to compare against. */}
                    {/* Every row here is a `SettingRow`: the action sits
                        beside the name while the ROW has room for it and
                        under it only when it does not. These were hand-made
                        rows that stacked below `sm:`, a viewport width, so a
                        phone put every button under its text with the right
                        half of the card empty beside the Channel menu. */}
                    <SettingRow
                        id={settingTargetId('version')}
                        label={appVersion ? tr("Version {{version}}", { version: appVersion.version }) : tr("Version unavailable")}
                        detail={<span className="break-words">
                            {appVersion
                                ? [
                                    // Identifiers, as the diagnostics block prints them: a
                                    // sentence round them ("desktop install") would be English
                                    // under every interface language.
                                    appVersion.commitShort,
                                    appVersion.deployment,
                                    `Node ${appVersion.node}`,
                                ].filter(Boolean).join(' \u00b7 ')
                                : tr("This server is too old to report its version.")}
                        </span>}
                        control={appVersion && (
                            <Button
                                onClick={async () => {
                                    // The tick only when the text reached the clipboard.
                                    if (!await copyText(
                                        diagnosticsBlock({ version: appVersion, aiProvider: reportAiProvider, aiModel: reportAiModel }))) return;
                                    setCopiedVersion(true);
                                    setTimeout(() => setCopiedVersion(false), 1500);
                                }}
                                icon={copiedVersion
                                    ? <Check className="w-4 h-4 text-success" aria-hidden="true" />
                                    : <Copy className="w-4 h-4" aria-hidden="true" />}
                            >
                                {copiedVersion ? tr("Copied") : tr("Copy details")}
                            </Button>
                        )}
                    />

                    {/* UPDATES. The button is user-initiated and therefore
                        allowed to reach the network; the toggle below is the
                        only thing that makes the app do it unattended, and it
                        ships off so SECURITY.md's idle-and-capture procedure
                        stays true on a default install. */}
                    {showUpdates && <SettingRow
                        id={settingTargetId('updates')}
                        label={tr("Updates")}
                        detail={<>
                                <span className="block">
                                    {view.kind === 'ready'
                                        ? tr("Version {{version}} is downloaded. Restart to install it.", { version: view.version })
                                        : view.kind === 'downloading'
                                            ? tr("Downloading version {{version}}.", { version: view.version })
                                            : view.kind === 'failed'
                                                ? tr("The download of version {{version}} failed.", { version: view.version })
                                                : view.kind === 'available'
                                                    ? tr("Version {{version}} is available.", { version: view.version })
                                                    : updateStatus?.ahead
                                                        ? tr("This copy is newer than the newest release on this channel.")
                                                        : updateStatus?.checkedAt
                                            ? tr("Up to date as of {{value}}.", { value: new Date(updateStatus.checkedAt).toLocaleString(uiLocale(), { dateStyle: 'medium', timeStyle: 'short' }) })
                                            : tr("Not checked yet.")}
                                    {updateStatus?.error && (
                                        <span className="text-warning"> {isOfflineError(updateStatus.error)
                                            ? tr("The last check could not reach GitHub. Check the internet connection.")
                                            : tr("Couldn't check for updates just now. Try again later.")}</span>
                                    )}
                                </span>
                                {!canPress && (
                                    <span className="block">{tr("Updates are downloaded and set up on the computer Terramentor runs on, or from a device signed in with the password.")}</span>
                                )}
                        </>}
                        control={canPress && <ActionLine>
                                {/* The header button's twin: it downloads at once when
                                    there is something to download, and otherwise opens
                                    the same dialog, named for what it shows. */}
                                {view.kind !== 'none' && (
                                    <Button
                                        variant={view.kind === 'ready' || (view.kind === 'available' && view.canInstall) ? 'primary' : 'neutral'}
                                        icon={view.kind === 'ready' ? <RotateCw className="w-4 h-4" aria-hidden="true" /> : <ArrowDownCircle className="w-4 h-4" aria-hidden="true" />}
                                        onClick={() => (view.kind === 'available' && view.canInstall ? downloadUpdate() : setUpdateOpen(true))}
                                    >
                                        {view.kind === 'ready' ? tr("Restart to update")
                                            : view.kind === 'available' ? (view.canInstall ? tr("Download update") : tr("How to update"))
                                                : view.kind === 'downloading' ? tr("Show progress")
                                                    : tr("What went wrong")}
                                    </Button>
                                )}
                                <Button
                                    onClick={async () => {
                                        setCheckingUpdate(true);
                                        try { await checkForUpdates(); } finally { setCheckingUpdate(false); }
                                    }}
                                    busy={checkingUpdate}
                                    icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
                                >
                                    {tr("Check now")}
                                </Button>
                            </ActionLine>}
                        more={<>
                        <UpdateDialog isOpen={updateOpen} onClose={() => setUpdateOpen(false)} />

                        {/* Channel and the automatic check belong to Updates, so
                            they stay in its row as its smaller lines; their
                            control was already on the right. `mt-3` over the
                            row's own `mt-3`: 24px, because with Check now beside
                            the status nothing stands between "Not checked yet."
                            and Channel any more, and at 16px the setting read as
                            part of the status line. */}
                        <div className="mt-3 flex flex-wrap items-center gap-3">
                            <div className={ACTION_LINE_TEXT}>
                                <p className="text-sm font-medium text-strong">{tr("Channel")}</p>
                                <SettingNote>
                                    {tr("Stable gets tested releases; Nightly a new build most days. Switching never installs an older version.")}
                                </SettingNote>
                            </div>
                            {/* shrink-0: beside two lines of copy a fit select
                                was squeezed to "Nig". */}
                            <ActionLine>
                                <Select
                                    fit
                                    disabled={!canPress}
                                    aria-label={tr("Update channel")}
                                    value={updateStatus?.channel || 'stable'}
                                    onChange={v => setUpdateChannel(v as UpdateChannel)}
                                >
                                    <option value="stable">{tr("Stable")}</option>
                                    <option value="nightly">{tr("Nightly")}</option>
                                </Select>
                            </ActionLine>
                        </div>

                        <div className="mt-4 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-sm font-medium text-strong">{tr("Check automatically")}</p>
                                {/* Six lines of it stood open on a phone, under a
                                    switch whose label already says what it does.
                                    "Off by default" beside a switch that was ON
                                    read as the app having turned it on itself. */}
                                <SettingNote>
                                    {/* Not "the app's only unattended outbound
                                        call": background AI jobs and resource
                                        hunting reach out unattended too
                                        (SECURITY.md lists them all). */}
                                    {tr("Asks GitHub every few hours, sending only the version. Nothing is downloaded until you ask.")}
                                </SettingNote>
                            </div>
                            <Switch
                                label={tr("Check for updates automatically")}
                                checked={!!updateStatus?.enabled}
                                disabled={!canPress}
                                onChange={next => setAutoUpdateCheck(next)}
                            />
                        </div>
                        </>}
                    />}

                    {/* Not where nothing is ever counted: a checkout, a hosted site. */}
                    {count?.counts && <SettingRow
                        id={settingTargetId('install-count')}
                        label={tr("Count this installation")}
                        hint={count.byEnvironment
                            ? tr("Turned off where this app is started (TERRAMENTOR_COUNT or DO_NOT_TRACK).")
                            : `${tr("Tells us that Terramentor is in use here, since when and on which system.")} ${tr("It sends no name, no ID and nothing from your courses.")}`}
                        htmlFor="install-count"
                        control={
                            <Switch
                                id="install-count"
                                label={tr("Count this installation")}
                                checked={count.on}
                                disabled={count.byEnvironment || !count.controls}
                                onChange={next => void chooseCount(next)}
                            />
                        }
                        more={<CountedFields link />}
                    />}

                    {/* REPORTING. The details a maintainer needs are exactly
                        the ones a non-programmer cannot look up, so the app
                        fills them in and the person writes the rest. */}
                    {/* Two rows, one shape. Both are "here is a thing
                        you might do next", so both are a sentence on
                        the left and a button on the right — a Source link
                        buried as prose in the middle of the licence text
                        would make the one control the AGPL actually
                        requires the hardest to find on the page. */}
                    <SettingRow
                        id={settingTargetId('report-problem')}
                        label={tr("Found a problem?")}
                        detail={tr("You see the details first and submit it yourself.")}
                        control={
                            <Button
                                onClick={() => setReportOpen(true)}
                                icon={<Bug className="w-4 h-4" aria-hidden="true" />}
                            >
                                {tr("Report a problem")}
                            </Button>
                        }
                    />

                    {/* AGPL-3.0 section 13, not decoration. This app is served
                        over a network (the PWA on a phone reaches the desktop
                        over Tailscale), which makes every remote user a "user
                        interacting remotely through a computer network". The
                        licence requires they be offered the Corresponding
                        Source, and the GPL's own "How to Apply" section names a
                        Source link in the interface as the way a web
                        application does it. */}
                    <SettingRow
                        id={settingTargetId('source-code')}
                        label={tr("Source code")}
                        // The licence by name, linked; what it lets you do is
                        // the licence's own page.
                        detail={
                            <a
                                href="https://www.gnu.org/licenses/agpl-3.0.html"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-accent-fg hover:underline"
                            >
                                {tr("GNU AGPL v3 or later")}
                            </a>
                        }
                        control={
                            <ButtonLink
                                href={appVersion?.repoUrl || SOURCE_URL}
                                target="_blank"
                                rel="noopener noreferrer"
                                icon={<Code2 className="w-4 h-4" aria-hidden="true" />}
                            >
                                {tr("Get the source code")}
                            </ButtonLink>
                        }
                    />

                    {/* The licences of what the app is built from ask to travel
                        with it: the build carries them, and this shows them. */}
                    <SettingRow
                        id={settingTargetId('licences')}
                        label={tr("Open-source software")}
                        detail={tr("What the app is built from, with each licence.")}
                        control={<Button onClick={() => setLicensesOpen(true)}>{tr("Show licences")}</Button>}
                    />
                </Panel>
                <ReportProblemDialog open={reportOpen} onClose={() => setReportOpen(false)} />
                <LicensesDialog open={licensesOpen} onClose={() => setLicensesOpen(false)} />
            </section>
        </>
    );
}
