import { useEffect, useState } from 'react';
import { Button, Sheet, Text, TextField } from '@fit/ui-mobile';
import { useI18n } from '../../../providers/I18nProvider';
import { useMemberSearch } from '../../../hooks/queries/useCoach';
import { useIsOnline } from '../../auth/use-online';
import { Block } from './ui';
import { scheduleErrorKey } from './model';

export function MemberPicker({
  open,
  pending,
  onClose,
  onSelect,
}: {
  open: boolean;
  pending: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const { t } = useI18n();
  const online = useIsOnline();
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const query = useMemberSearch(open ? term : '');
  const searching = term !== search.trim();
  return (
    <Sheet
      open={open}
      title={t('coach.slot.pick.title')}
      onClose={onClose}
      closeAccessibilityLabel={t('coach.common.close')}
    >
      <Block>
        <TextField
          label={t('coach.slot.pick.search')}
          placeholder={t('coach.slot.pick.placeholder')}
          value={search}
          onChangeText={setSearch}
          autoCapitalize="none"
        />
        {!online ? <Text>{t('coach.schedule.offline')}</Text> : null}
        {term.length < 2 ? (
          <Text>{t('coach.slot.pick.hint')}</Text>
        ) : searching || query.isPending ? (
          <Text>{t('coach.schedule.loading')}</Text>
        ) : query.isError ? (
          <>
            <Text accessibilityRole="alert">{t(scheduleErrorKey(query.error))}</Text>
            <Button
              label={t('coach.common.retry')}
              onPress={() => {
                void query.refetch();
              }}
            />
          </>
        ) : query.data?.data.length === 0 ? (
          <Text>{t('coach.slot.pick.empty')}</Text>
        ) : (
          query.data?.data.map((member) => (
            <Block key={member.id}>
              <Button
                label={t('coach.slot.pick.book', { name: member.name || member.email })}
                disabled={pending || !online}
                onPress={() => onSelect(member.id)}
              />
              <Text variant="caption" color="textSecondary">
                {[member.phone, member.email].filter(Boolean).join(' · ')}
              </Text>
            </Block>
          ))
        )}
      </Block>
    </Sheet>
  );
}
