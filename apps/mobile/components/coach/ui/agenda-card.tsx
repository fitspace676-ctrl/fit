// @fit/mobile — one agenda item as a card: Today's lists and the Schedule day.
//
// A coach scans a day by TIME first, then by what it is and who is in it, so
// the card is a time column (start, duration) beside the title, with the facts
// a coach acts on underneath: the room, the seats or the member, and — on the
// "Everyone" schedule — whose it is. The status sits top right as a pill:
// Now / Next against the clock, then the slot's own state.
//
// The whole card is ONE button. Its spoken label is composed here from the
// same strings the card shows, so VoiceOver reads one sentence, not six stops.

import { Pressable, View } from 'react-native';
import { Divider, Icon, Pill, Surface, Text, spacing, type PillTone } from '@fit/ui-mobile';

import type { AgendaItem } from '../agenda';
import { coachServiceTitle } from '../schedule/model';
import { formatTime } from '../../services/date-format';
import { useI18n } from '../../../providers/I18nProvider';

const SLOT_TONE: Record<string, PillTone> = {
  OPEN: 'outline',
  BOOKED: 'booked',
  COMPLETED: 'quiet',
  NO_SHOW: 'danger',
  CANCELLED: 'quiet',
};

export interface AgendaCardProps {
  item: AgendaItem;
  onPress: () => void;
  /** Show whose item it is: the "Everyone" schedule mixes coaches. */
  showOwner?: boolean;
  testID?: string;
}

export function AgendaCard({ item, onPress, showOwner = false, testID }: AgendaCardProps) {
  const { t, locale } = useI18n();
  const time = formatTime(locale, item.startsAt);
  const duration = t('coach.common.minutes', { count: item.durationMinutes });
  const kind = t(item.kind === 'class' ? 'coach.schedule.class' : 'coach.schedule.session');
  const phase =
    item.phase === 'now'
      ? t('coach.today.phase.now')
      : item.phase === 'next'
        ? t('coach.today.phase.next')
        : null;
  const status = item.kind === 'slot' ? t(`coach.schedule.slotStatus.${item.status}`) : null;
  const who =
    item.kind === 'class'
      ? t('coach.schedule.seats', { booked: item.booked, capacity: item.capacity })
      : (item.memberName ?? t('coach.slot.facts.noMember'));
  const owner = showOwner ? (item.kind === 'class' ? item.trainerName : item.staffName) : null;
  const full = item.kind === 'class' && item.capacity > 0 && item.booked >= item.capacity;
  const done = item.phase === 'done';
  const title =
    item.kind === 'slot'
      ? coachServiceTitle(
          { type: item.serviceType, name: item.title, staffName: item.staffName },
          t,
        )
      : item.title;
  const label = [time, duration, kind, title, phase, status, who, item.place, owner]
    .filter((part): part is string => !!part)
    .join(', ');

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : done ? 0.6 : 1 })}
    >
      <Surface
        tone={item.phase === 'now' ? 'booked' : 'card'}
        radius="container"
        padding={4}
        style={{ flexDirection: 'row', gap: spacing[4], alignItems: 'stretch' }}
      >
        <View style={{ width: 56, gap: spacing[1] }}>
          <Text variant="monoLarge" numberOfLines={1} adjustsFontSizeToFit>
            {time}
          </Text>
          <Text variant="caption" color="textSecondary" numberOfLines={1}>
            {duration}
          </Text>
        </View>
        <Divider orientation="vertical" />
        <View style={{ flex: 1, minWidth: 0, gap: spacing[1.5] }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
            <Text variant="eyebrow" color="textSecondary" style={{ flex: 1 }} numberOfLines={1}>
              {kind}
            </Text>
            {phase ? (
              <Pill size="sm" tone={item.phase === 'now' ? 'accent' : 'outline'} dot>
                {phase}
              </Pill>
            ) : null}
            {item.kind === 'slot' && item.status !== 'BOOKED' ? (
              <Pill size="sm" tone={SLOT_TONE[item.status] ?? 'quiet'}>
                {status}
              </Pill>
            ) : null}
            {item.kind === 'slot' && item.packOnly ? (
              <Pill size="sm" tone="quiet">
                {t('coach.schedule.packOnly')}
              </Pill>
            ) : null}
          </View>
          <Text variant="subheading" numberOfLines={2}>
            {title}
          </Text>
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              columnGap: spacing[3],
              rowGap: spacing[1],
            }}
          >
            <Meta icon={item.kind === 'class' ? 'users' : 'user'} text={who} strong={full} />
            {item.place ? <Meta icon="pin" text={item.place} /> : null}
            {owner ? <Meta icon="dumbbell" text={owner} /> : null}
          </View>
        </View>
        <View style={{ justifyContent: 'center' }}>
          <Icon name="chevronRight" size={16} color="iconDisabled" />
        </View>
      </Surface>
    </Pressable>
  );
}

function Meta({
  icon,
  text,
  strong = false,
}: {
  icon: 'users' | 'user' | 'pin' | 'dumbbell';
  text: string;
  strong?: boolean;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[1], maxWidth: '100%' }}>
      <Icon name={icon} size={14} color={strong ? 'textAccent' : 'iconSecondary'} />
      <Text
        variant="bodySmall"
        color={strong ? 'textPrimary' : 'textSecondary'}
        numberOfLines={1}
        style={{ flexShrink: 1 }}
      >
        {text}
      </Text>
    </View>
  );
}
