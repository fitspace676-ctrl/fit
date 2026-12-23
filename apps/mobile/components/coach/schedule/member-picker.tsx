import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { EmptyState, PersonRow, Sheet, Text, TextField, spacing } from '@fit/ui-mobile';
import { useI18n } from '../../../providers/I18nProvider';
import { MEMBER_SEARCH_MIN, useMemberSearch } from '../../../hooks/queries/useCoach';
import { useIsOnline } from '../../auth/use-online';
import { trainerInitials } from '../../trainers/trainer-filters';
import { CoachLoading, CoachNote } from '../ui';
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
  const locked = pending || !online;
  return (
    <Sheet
      open={open}
      title={t('coach.slot.pick.title')}
      onClose={onClose}
      closeAccessibilityLabel={t('coach.common.close')}
    >
      <View style={{ gap: spacing[3] }}>
        <TextField
          label={t('coach.slot.pick.search')}
          labelHidden
          startIcon="search"
          placeholder={t('coach.slot.pick.placeholder')}
          value={search}
          onChangeText={setSearch}
          maxLength={100}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
        />
        {!online ? <CoachNote>{t('coach.schedule.offline')}</CoachNote> : null}
        {term.length < MEMBER_SEARCH_MIN ? (
          <Text variant="bodySmall" color="textSecondary">
            {t('coach.slot.pick.hint')}
          </Text>
        ) : searching || query.isPending ? (
          <CoachLoading height={72} />
        ) : query.isError ? (
          <EmptyState
            layout="bare"
            icon="info"
            title={t(scheduleErrorKey(query.error))}
            action={{
              label: t('coach.common.retry'),
              onPress: () => {
                void query.refetch();
              },
            }}
          />
        ) : query.data.data.length === 0 ? (
          <EmptyState layout="bare" icon="search" title={t('coach.slot.pick.empty')} />
        ) : (
          query.data.data.map((member) => {
            const name = member.name || member.email;
            const contact = [member.phone, member.email].filter(Boolean).join(' · ');
            return (
              <PersonRow
                key={member.id}
                name={name}
                initials={trainerInitials(name)}
                {...(member.photoUrl ? { avatarSource: { uri: member.photoUrl } } : {})}
                {...(contact ? { meta: contact } : {})}
                accessibilityLabel={t('coach.slot.pick.book', { name })}
                onPress={() => {
                  if (!locked) onSelect(member.id);
                }}
              />
            );
          })
        )}
      </View>
    </Sheet>
  );
}
