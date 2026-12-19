import { CoachScreen, CoachRow } from '../../../components/coach/ui';
import { useI18n } from '../../../providers/I18nProvider';
export default function CoachLanguage() {
  const { t, locale, locales, localeNames, setLocale } = useI18n();
  return (
    <CoachScreen title={t('coach.profile.language')} back onRefresh={() => undefined}>
      {locales.map((value) => (
        <CoachRow
          key={value}
          title={localeNames[value]}
          value={value === locale ? t('coach.profile.selected') : ''}
          onPress={() => setLocale(value)}
        />
      ))}
    </CoachScreen>
  );
}
