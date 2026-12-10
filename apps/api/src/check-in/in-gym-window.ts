/**
 * How long an arrival counts as "in the gym now". The turnstile records entries
 * only, so leaving is assumed: a member is taken to be inside for this long after
 * their latest check-in, and gone after it. The gym's owner set the figure.
 */
export const IN_GYM_WINDOW_MS = 60 * 60 * 1000;

/** The earliest check-in time that still counts as "in the gym now" at `now`. */
export function inGymSince(now: Date): Date {
  return new Date(now.getTime() - IN_GYM_WINDOW_MS);
}
