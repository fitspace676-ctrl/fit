import { useEffect, useState } from 'react';
import { coveringPack } from '@fit/types';
import { View } from 'react-native';
import { EmptyState, PersonRow, Sheet, Text, TextField, spacing } from '@fit/ui-mobile';
import { useI18n } from '../../../providers/I18nProvider';
import { MEMBER_SEARCH_MIN, useMemberSearch, useOwnClients } from '../../../hooks/queries/useCoach';
import { useIsOnline } from '../../auth/use-online';
import { trainerInitials } from '../../trainers/trainer-filters';
import { CoachLoading, CoachNote } from '../ui';
import { scheduleErrorKey, type PickedSlot } from './model';

/**
 * Who to book into a slot. The coach's own clients are listed without typing and
 * whatever branch they are registered at; the search below covers the rest of the
 * branch. A pack slot lists only the members whose pack can pay for it, because
 * the API refuses everyone else.
 */
export function MemberPicker({
  open,
  slot,
  pending,
  onClose,
  onSelect,
}: {
  open: boolean;
  slot: PickedSlot | null;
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
  const packOnly = slot?.packOnly ?? false;
  const query = useMemberSearch(open && !packOnly ? term : '');
  const own = useOwnClients(open);
  const typed = search.trim().toLocaleLowerCase();
  const mine = (own.data?.clients ?? [])
    .map((client) => ({ ...client, pack: slot ? coveringPack(client.packs, slot) : null }))
    .filter((client) => !packOnly || client.pack !== null);
  const shown = mine.filter((client) => client.name.toLocaleLowerCase().includes(typed));
  const known = new Set(mine.map((client) => client.memberId));
  const others = (query.data?.data ?? []).filter((member) => !known.has(member.id));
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
        {own.isPending ? (
          <CoachLoading height={72} />
        ) : own.isError && packOnly ? (
          <EmptyState
            layout="bare"
            icon="info"
            title={t(scheduleErrorKey(own.error))}
            action={{
              label: t('coach.common.retry'),
              onPress: () => {
                void own.refetch();
              },
            }}
          />
        ) : shown.length > 0 ? (
          <>
            <Text variant="eyebrow" color="textSecondary">
              {t(packOnly ? 'coach.slot.pick.holders' : 'coach.clients.mineTitle')}
            </Text>
            {shown.map((client) => (
              <PersonRow
                key={client.memberId}
                name={client.name}
                initials={trainerInitials(client.name)}
                {...(packOnly && client.pack
                  ? {
                      meta: t('coach.slot.facts.leftOf', {
                        remaining: client.pack.remainingCredits,
                        total: client.pack.totalCredits,
                      }),
                    }
                  : {})}
                accessibilityLabel={t('coach.slot.pick.book', { name: client.name })}
                onPress={() => {
                  if (!locked) onSelect(client.memberId);
                }}
              />
            ))}
          </>
        ) : packOnly ? (
          <EmptyState
            layout="bare"
            icon="ticket"
            title={t(mine.length === 0 ? 'coach.slot.pick.noHolders' : 'coach.slot.pick.empty')}
          />
        ) : null}
        {packOnly ? null : term.length < MEMBER_SEARCH_MIN ? (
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
        ) : others.length === 0 ? (
          shown.length > 0 ? null : (
            <EmptyState layout="bare" icon="search" title={t('coach.slot.pick.empty')} />
          )
        ) : (
          <>
            {shown.length > 0 ? (
              <Text variant="eyebrow" color="textSecondary">
                {t('coach.slot.pick.others')}
              </Text>
            ) : null}
            {others.map((member) => {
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
            })}
          </>
        )}
      </View>
    </Sheet>
  );
}
