# Member door opening

Implementation handoff, 2026-12-05. **Not built. Tests and migrations have not been run.**

## Requirements and acceptance

1. Member Home offers “Open door” when the integration, mobile feature and branch configuration are usable. **not done (runtime verification pending)**.
2. Foreground location permission is requested on tap; a member near the gym can open the door through the existing ZKTeco service. **not done (runtime verification pending)**.
3. Reception eligibility, bounded location accuracy and per-member cooldown prevent disallowed opening. **not done (tests authored, not run)**.
4. A confirmed opening creates an `APP_DOOR` check-in and appears in today's reception list. Unconfirmed device results create no visit. **not done (tests authored, not run)**.
5. Staff can edit coordinates and radius; Georgian and English messages explain mobile states and refusals. **not done (runtime verification pending)**.

## HTTP contract

Both endpoints require the existing tenant/auth/permission guards, `ProfileManage`, and a MEMBER session. The service resolves the caller's membership; client-supplied member, gym, branch and door identifiers are rejected.

- `GET /me/door` → `200 { "visible": boolean }`. Eligibility is intentionally checked on tap; an inactive member sees the explanatory refusal.
- `POST /me/door/open` takes `{ "latitude": number, "longitude": number, "accuracy": number }`, where accuracy is metres.
- Confirmed opening + recorded visit → `200 { "opened": true, "checkInId": string }`.
- Refusals carry `{ "code": string, "message": string, "retryAfterSeconds"?: number }`. There is no automatic command retry.

| Code                         | HTTP | Meaning                                                                                      |
| ---------------------------- | ---- | -------------------------------------------------------------------------------------------- |
| `DOOR_DISABLED`              | 403  | Integration, mobile app or feature disabled; missing ZKBio door selection                    |
| `DOOR_LOCATION_UNCONFIGURED` | 409  | Missing coordinates, inactive/non-default home branch or conflicting device branch mappings  |
| `DOOR_MEMBERSHIP_INACTIVE`   | 403  | No member session, missing member or reception eligibility is not ACTIVE                     |
| `DOOR_INVALID_LOCATION`      | 400  | Invalid body, coordinate ranges, negative accuracy or extra identifiers                      |
| `DOOR_LOCATION_INACCURATE`   | 400  | Accuracy exceeds 50 metres                                                                   |
| `DOOR_TOO_FAR`               | 403  | Distance exceeds configured radius plus allowed accuracy                                     |
| `DOOR_RATE_LIMITED`          | 429  | Successful opening cooldown, concurrent command or attempt burst; includes remaining seconds |
| `DOOR_UNREACHABLE`           | 503  | Device did not confirm; do not assume the physical door stayed shut after a timeout          |
| `DOOR_UNAVAILABLE`           | 503  | Audit, Redis or other prerequisite unavailable; fail closed                                  |
| `DOOR_CHECK_IN_FAILED`       | 503  | Device confirmed but recording failed; ask reception, do not open again for this visit       |

## Defaults and limits

- `Location.latitude/longitude` are nullable. `appDoorRadiusMeters` defaults to 100 and permits 10–500 metres. Clearing either coordinate hides the action.
- `doorOpening` defaults to true for existing feature documents. Visibility still requires `mobileAppEnabled`, a verified/enabled integration and coordinates.
- At most 50 m reported accuracy is accepted; distance allowance is `radius + accuracy`. A reported 5 km accuracy is refused, even at the exact coordinates.
- Five authenticated attempts per 60 seconds is the outer abuse budget (including invalid attempts). After that it takes precedence over business refusal codes. Normal checks are integration → location → reception eligibility → position → success cooldown.
- Successful openings are at least 60 seconds apart. Redis `SET NX` reserves one in-flight command across API instances; a 120-second lease is retained for uncertain failures. Confirmed outcomes shorten it to 60 seconds. Durable APP_DOOR history also checks cooldown if Redis state was lost.
- There is only one gym-wide configured door. This version permits the default home branch only and rejects device mappings to other branches. It does not choose a door from the phone request. Explicit per-door branch targeting is still needed for general multi-branch support.
- Location comes from the authenticated client, not attested hardware. This is a proximity check for normal app use, not proof against mocked GPS or a crafted HTTP client.
- Every service attempt starts an audit row, updated with reason, member and rounded distance (never reported coordinates). Before hardware invocation the row becomes OPENING. An audit failure after confirmation must not discard the device result or invite a retry.
- Device opening and database insertion cannot form one atomic transaction. A process crash/DB outage after physical confirmation can leave an OPENING audit or DOOR_CHECK_IN_FAILED instead of a recorded visit. Reception must reconcile these. No claim of exactly-once physical delivery is made.
- Event import recognizes a nearby APP_DOOR check-in at the same branch, avoiding the ordinary later card-event duplicate. Concurrent event import/recording still follows the existing importer race limitations.

## Owner integration and verification

Integrate the location, mobile and API worker branches before checks. The mobile branch carries location translations. The API branch also wires location edit initial values and avoids a missing feature illustration asset. Regenerate the lockfile after adding `expo-location`; no lockfile was changed by workers.

Use a disposable test database for integration specs; their fixture helper truncates tables. Review/apply the new migration there, regenerate Prisma, and run:

```sh
pnpm install
pnpm --filter @fit/db db:generate
pnpm --filter @fit/db db:migrate
pnpm --filter @fit/types test -- src/me-door.spec.ts src/locations-admin.spec.ts src/mobile-app-settings.spec.ts
pnpm --filter @fit/api test -- src/me/me-door.service.spec.ts src/me/me-door.controller.spec.ts src/check-in/check-in.service.spec.ts src/integrations/zkteco/zkteco-integration.service.spec.ts src/integrations/zkteco/zkteco-event-import.spec.ts src/locations/admin-locations.service.spec.ts
pnpm --filter @fit/api test:integration -- src/me/me-door.service.int-spec.ts
pnpm --filter @fit/mobile test:rn -- --runInBand
pnpm --filter @fit/mobile test
pnpm --filter @fit/admin test
pnpm --filter @fit/i18n test
pnpm --filter @fit/types type-check
pnpm --filter @fit/api type-check
pnpm --filter @fit/admin type-check
pnpm --filter @fit/mobile type-check
pnpm --filter @fit/api build
pnpm --filter @fit/admin build
```

Also run the repository route-manifest check and lint/format checks on the integrated tree. Native location requires a rebuilt iOS/Android app, not an OTA-only update. Inspect generated permission declarations for foreground-only use and branded purpose strings. Existing camera removal PR #452 must be integrated independently; this feature never adds a camera permission.

In the running app verify both languages: default-branch coordinates save/clear/reload; visibility off when configuration/feature is off; first-tap permission and Settings recovery; precise versus approximate location; within/outside radius; inactive/frozen membership; unreachable device; two rapid taps and two simultaneous devices; 60-second cooldown; real door confirmation and exactly one corresponding APP_DOOR visit in today's reception list. Do not mark accepted from mocks alone.
