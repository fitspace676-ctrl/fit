// Giving up a personal-training session that was booked on a pack.
//
// One sheet for the two screens that list sessions (`services/[id]` and the
// bookings tab). The slot reopens and the session stays on the pack, which is what
// the note says; there is no invoice to unwind.

import type { MemberServiceSession } from '@fit/types';
import { ConfirmSheet, useToast } from '@fit/ui-mobile';

import { formatDayLong, formatTime } from './date-format';
import { useCancelServiceSession } from '../../hooks/mutations/useServiceSessionMutations';
import { useI18n } from '../../providers/I18nProvider';

export function CancelSessionSheet({
  session,
  onClose,
}: {
  /** The session being given up, or `null` when the sheet is closed. */
  session: MemberServiceSession | null;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const cancel = useCancelServiceSession();

  return (
    <ConfirmSheet
      testID="cancel-session"
      open={session !== null}
      onClose={() => {
        if (!cancel.isPending) onClose();
      }}
      onConfirm={() => {
        if (session === null) return;
        cancel.mutate(
          { sessionId: session.id },
          {
            onSuccess: onClose,
            onError: () => {
              toast.error(t('services.mine.cancel.error'));
            },
          },
        );
      }}
      title={t('services.mine.cancel.title')}
      closeAccessibilityLabel={t('services.mine.cancel.keep')}
      confirmLabel={t('services.mine.cancel.confirm')}
      cancelLabel={t('services.mine.cancel.keep')}
      destructive
      busy={cancel.isPending}
      note={
        session === null
          ? undefined
          : t('services.mine.cancel.body', {
              when: `${formatDayLong(locale, session.startsAt)}, ${formatTime(locale, session.startsAt)}`,
            })
      }
    />
  );
}
