import { getLocale, getTranslations } from 'next-intl/server';
import { createDateTimeFormat } from '@fit/i18n';
import { ApiError } from '@/lib/api';
import { gymCalendarContext } from '@/lib/gym-time';

const KEYS = {
  TRAINER_HAS_CLASS: 'hasClass',
  TRAINER_HAS_SESSION: 'hasSession',
} as const;

/**
 * The message for a trainer who is already teaching then, with the day and time of
 * what is in the way on the gym's clock, or null for any other error. A recurring
 * class can collide weeks from the day on screen, so the time has to be named.
 */
export async function trainerClashMessage(error: unknown): Promise<string | null> {
  if (!(error instanceof ApiError)) return null;
  const key = KEYS[error.message as keyof typeof KEYS];
  const startsAt = (error.data as { startsAt?: string } | undefined)?.startsAt;
  if (!key || !startsAt) return null;
  const [t, locale, { timeZone }] = await Promise.all([
    getTranslations('admin.trainerClash'),
    getLocale(),
    gymCalendarContext(),
  ]);
  const when = createDateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  }).format(new Date(startsAt));
  return t(key, { when });
}
