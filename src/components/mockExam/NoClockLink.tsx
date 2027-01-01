import { useTranslation } from 'react-i18next';
import TextLink from '../ui/TextLink';
import { useAppNavigate } from '../../hooks/useAppNavigate';

/** Why an exam has no clock, and the way to the setting that says so. */
export default function NoClockLink() {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    return (
        <span className="text-sm">
            <TextLink name="time-limits" onClick={() => navigate('/settings#accessibility/time-limits')}>{t("No clock: Time limits is Off in Settings")}</TextLink>
        </span>
    );
}
