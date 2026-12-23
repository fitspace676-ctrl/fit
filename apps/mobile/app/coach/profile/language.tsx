import { Icon, Surface } from '@fit/ui-mobile';
import { CoachScreen, CoachRow } from '../../../components/coach/ui';
import { useI18n } from '../../../providers/I18nProvider';

export default function CoachLanguage() {
  const { t, locale, locales, localeNames, setLocale } = useI18n();
  return (
    <CoachScreen
      title={t('coach.profile.language')}
      testID="coach-language-screen"
      back="/coach/profile"
    >
      <Surface tone="card">
        {locales.map((value) => (
          <CoachRow
            key={value}
            testID={`coach-language-${value}`}
            title={localeNames[value]}
            accessibilityLabel={
              value === locale
                ? `${localeNames[value]}, ${t('coach.profile.selected')}`
                : localeNames[value]
            }
            chevron={false}
            trailing={value === locale ? <Icon name="check" size={18} color="accent" /> : null}
            onPress={() => setLocale(value)}
          />
        ))}
      </Surface>
    </CoachScreen>
  );
}
