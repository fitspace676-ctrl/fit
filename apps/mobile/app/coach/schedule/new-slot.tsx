import { useState } from 'react';
import { Switch } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, Text, TextField, useToast } from '@fit/ui-mobile';
import { useI18n } from '../../../providers/I18nProvider';
import { useOwnServices } from '../../../hooks/queries/useCoach';
import { useOpenSlot } from '../../../hooks/mutations/useCoachMutations';
import { SchedulePage } from '../../../components/coach/schedule/ui';
import { scheduleErrorKey, validateSlot } from '../../../components/coach/schedule/model';
import { localDayKey } from '../../../components/services/date-format';
import { useIsOnline } from '../../../components/auth/use-online';
import type { MessageKey } from '../../../lib/i18n/keys';

export default function NewCoachSlot() {
  const { t } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const online = useIsOnline();
  const query = useOwnServices();
  const mutation = useOpenSlot();
  const [picked, setServiceId] = useState('');
  const [day, setDay] = useState(() => localDayKey(new Date()));
  const [time, setTime] = useState('');
  const [packOnly, setPackOnly] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  // A trainer with one service has nothing to choose: it is the choice.
  const services = query.data?.services ?? [];
  const serviceId = picked || (services.length === 1 ? (services[0]?.id ?? '') : '');
  const submit = () => {
    if (mutation.isPending || !online) return;
    const validated = validateSlot(
      query.data?.services.some((service) => service.id === serviceId) ? serviceId : '',
      day,
      time,
      Date.now(),
    );
    setError(validated.error);
    if (validated.error !== null) return;
    mutation.mutate(
      { serviceId, startsAt: validated.startsAt, notes: '', packOnly },
      {
        onSuccess: (slot) => {
          toast.success(t('coach.newSlot.opened'));
          router.replace({
            pathname: '/coach/schedule/slot/[id]',
            params: { id: slot.id, startsAt: slot.startsAt },
          });
        },
        onError: (failure) => toast.error(t(scheduleErrorKey(failure))),
      },
    );
  };
  return (
    <SchedulePage title={t('coach.newSlot.title')} queries={[query]}>
      {query.data?.services.length === 0 ? (
        <>
          <Text>{t('coach.newSlot.noServicesTitle')}</Text>
          <Text>{t('coach.newSlot.noServicesBody')}</Text>
        </>
      ) : (
        <>
          <Text>{t('coach.newSlot.subtitle')}</Text>
          <Text accessibilityRole="header">{t('coach.newSlot.service')}</Text>
          {query.data?.services.map((service) => (
            <Button
              key={service.id}
              label={`${service.name} · ${t('coach.common.minutes', { count: service.durationMinutes })}`}
              variant={serviceId === service.id ? 'primary' : 'secondary'}
              disabled={mutation.isPending}
              onPress={() => setServiceId(service.id)}
            />
          ))}
          <TextField
            label={t('coach.newSlot.day')}
            hint={t('coach.newSlot.dayHint')}
            value={day}
            onChangeText={setDay}
            placeholder="YYYY-MM-DD"
            autoCapitalize="none"
          />
          <TextField
            label={t('coach.newSlot.time')}
            hint={t('coach.newSlot.timeHint')}
            value={time}
            onChangeText={setTime}
            placeholder="18:30"
            keyboardType="numbers-and-punctuation"
          />
          <Text>{t('coach.schedule.deviceTime')}</Text>
          <Text>{t('coach.newSlot.packOnly')}</Text>
          <Switch
            accessibilityLabel={t('coach.newSlot.packOnly')}
            value={packOnly}
            onValueChange={setPackOnly}
            disabled={mutation.isPending}
          />
          {error ? <Text accessibilityRole="alert">{t(error)}</Text> : null}
          <Button
            label={t(mutation.isPending ? 'coach.newSlot.busy' : 'coach.newSlot.submit')}
            variant="primary"
            disabled={mutation.isPending || !online}
            onPress={submit}
          />
        </>
      )}
    </SchedulePage>
  );
}
