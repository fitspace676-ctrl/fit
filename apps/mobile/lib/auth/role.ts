// @fit/mobile — which of the app's shells a session belongs to.
//
// The app was a member app only: every session was a `MEMBER` and there was one
// shell. A coach now signs in to the same app with their staff account and gets
// their own shell under `/coach`. The token's `role` claim is what tells the two
// apart, and this file is the only place that reads it for routing.
//
// ## Why three answers and not two
//
// A gym's staff accounts are not only coaches. An owner, a manager or a
// receptionist can type a correct staff password into the app, and the honest
// outcome is neither shell: the member screens would 403 on every request, and
// the coach screens are built from "what is mine", which a manager has none of.
// They get one screen that says the console is where their work is, and a way
// out. That is `staff`.
//
// ## Fail to `member`
//
// An unknown or absent role is `member`. Absent is a real state (a signed-in
// user with no gym has no `role` claim), and a role name this build has never
// heard of must not be handed the coach shell on a guess.

/** The app's three post-sign-in destinations. */
export type SessionShell = 'member' | 'coach' | 'staff';

/** The staff roles the app has no screens for. */
const CONSOLE_ONLY_ROLES: readonly string[] = ['OWNER', 'MANAGER', 'RECEPTIONIST'];

/** The role that gets the coach shell. */
export const COACH_ROLE = 'TRAINER';

/** The shell a session with this `role` claim belongs to. */
export function shellForRole(role: string | null | undefined): SessionShell {
  if (role === COACH_ROLE) return 'coach';
  if (role !== null && role !== undefined && CONSOLE_ONLY_ROLES.includes(role)) return 'staff';
  return 'member';
}
