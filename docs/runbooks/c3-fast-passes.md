# C3 incremental event import

## Lost passes, December 2026

Production runs with `ZKTECO_C3_DURABLE_READ` off, so GETRTLOG is the only source and each
record is gone once read. The import dropped records stamped later than the start of its
poll. The controller's clock gains about a second a day, so the share dropped grew daily:
750 of 2735 entries from 10 to 29 December, 56% on the 24th, falling back on the 25th when
the clock appears to have been corrected. Now:

- a record up to an hour ahead (`C3_CLOCK_AHEAD_MS`) is kept, with its time capped at the
  moment it was read; anything further out is dropped with a warning in the log;
- `ZKTECO_C3_NIGHTLY_REPAIR=true` reads the whole table once a night at 04:20 gym time and
  adds what is missing from the last three days. One attempt a night, no retry. Off by
  default: earlier, repeated table reads were followed by the controller leaving the
  network for 35 to 60 minutes. One full read on 30 December took 83 s and the controller
  was still online six minutes later. The first run also adds the previous three days.

The rest of this document describes the original implementation.

Implementation is **not built** and has not been run against a controller. The owner must
run the checks below after integration. Do not enable production import based on this
worker's static review alone.

## Mechanism and evidence

Normal polls use GETRTLOG (`0x0B`), with one serial-number parameter request and no
transaction count/layout/full-table request. The session is then disconnected. GET_DATA
remains the durable catch-up on first use, process restart, an unacknowledged/failed batch,
and every `C3_FULL_READ_MS` (five minutes). Transaction rows are never deleted.

The implemented GET_DATA filter encodes field/value equality. It cannot express a time
range. The byte before its conditions is still undocumented in these native protocol
implementations; no evidenced wire encoding of PullSDK `NewRecord` was found. We have
not proved that the firmware cannot support it. Guessing this flag could consume a
controller-owned pointer or yield silently incomplete data, so it is not used.

Primary implementation references inspected:

- https://github.com/vwout/zkaccess-c3-py/blob/master/c3/core.py (`get_device_data`: two unknown zero bytes)
- https://github.com/Avataar120/pyzkaccess/blob/master/docs/PROTOCOL.md (GET_DATA equality conditions, unknown byte, binary RT log)
- https://github.com/Avataar120/pyzkaccess/blob/main/src/pyzkaccess_native/events.py (16/36-byte RT layouts)
- https://github.com/bdragon300/pyzkaccess/blob/master/docs/data_tables.md (SDK NewRecord read pointer, not a wire specification)

RT status records (event 255) are excluded. Both 16-byte numeric PINs and 36-byte text
PINs are decoded. Ambiguous lengths (multiples of 144), partial and nonnumeric records
fail closed and trigger durable recovery on the next poll. No unverified format guessing.

## Recovery and concurrency

The existing cursor gains a random batch token; old cursors remain readable. Its `readAt`
continues to mean the start of the last successful FULL scan. Later RT timestamps cannot
move the catch-up boundary past a missed event. Catch-up overlaps that boundary by ten
minutes. The event key remains `c3:<sn>:<timeSecond>:<pin>:<doorId>`.

Only an incoming cursor matching the last returned batch token acknowledges that batch.
Failure after consuming RT (wire decode, database error, partial check-in processing or
process death) leaves the old persisted cursor, forcing the next poll to repair from the
transaction table. Restart loses the in-memory acknowledgement cache and also forces
repair. Partial check-in failures now keep the prior C3 cursor. Claims still deduplicate
successful events. Recovery depends on the controller retaining the relevant table rows;
records already overwritten by its circular log cannot be reconstructed.

Previously there was no per-host session arbitration: a concurrent door request opened
another socket and the one-connection controller could reject it as busy. Imports now
register an AbortController shared across ZkC3Client instances in this process. A door
request aborts an active import, destroys its socket, awaits local cleanup, then sends
CONTROL exactly once. New imports fail busy while that door request is active. User
writes are not interrupted. There is no 31-second software queue behind an import.

This does **not** prove that firmware stops computing immediately after TCP close. Nor
does this coordinate different API processes, hostname aliases for the same IP, or vendor
software. These limitations must be checked before enabling import. A periodic full scan
can still cost 31 seconds when no door request preempts it.

## Owner verification

Run in the integrated target checkout (worker ran only `git diff --check`):

```sh
pnpm --filter @fit/api exec vitest run src/integrations/zkc3/zkc3-client.spec.ts src/integrations/zkc3/zkc3-protocol.spec.ts src/integrations/zkteco/zkteco-gateway-c3.spec.ts src/integrations/zkteco/zkteco-event-import.service.spec.ts
pnpm --filter @fit/api type-check
```

Then use a read-only diagnostic against the actual C3-200, AC 18.1.1.0001. Output timings,
command IDs, aggregate counts and record lengths only; do not print PIN/card data.
GETRTLOG consumes the volatile queue even though it leaves the transaction table intact.

1. Baseline a full read with the existing stored cursor; save the returned cursor locally.
   Run several subsequent polls, including one after naturally occurring new passes.
   Confirm each uses CONNECT, GET_PARAMS(serial), RTLOG, DISCONNECT, never GET_DATA or
   DELETE_DATA, and completes in about 1–2 seconds with 46k+ stored table rows.
2. Compare invented/test-credential passages against the transaction table. Check byte
   order (card versus PIN), 16/36-byte layout, entry/exit semantics, identical event keys,
   and whether events survive disconnect/reconnect between 30-second polls. Confirm a
   reconnect does not reset the RT queue to an unusable starting point. Check bursts and
   queue capacity; periodic repair must pick up any overflow.
3. Interrupt a buffered full read via AbortSignal. Immediately open a NEW read-only
   session and request the serial number. Measure whether the controller accepts it in
   under a second, without waiting for the abandoned transfer. Repeat during the initial
   GET_DATA response and during BUFFER_READ. This tests device availability without
   actuating a lock. A real mobile door-open check needs the owner's on-site approval.
4. After a successful RT response, deliberately retain the OLD cursor to simulate failed
   persistence; next poll must perform a full repair and include the same passes with the
   same keys. Also interrupt an RT response mid-frame and repeat. Restart the diagnostic
   with the old cursor and verify repair again. Do not alter/delete the controller table.
5. Advance through the five-minute catch-up interval while newer RT records arrive;
   verify the repair includes an earlier deliberately unacknowledged passage. Verify
   application retry/deduplication with the automated tests, then the running application.

Acceptance against the person's report “ბოლო ჩექინები მხოლოდ ტელეფონიდან დაფიქსირდა”:

1. Fast physical-turnstile imports: **not done** (implementation present; timing/hardware unverified).
2. Failure does not lose passes: **not done** (tests written, not run; hardware retention unverified).
3. Door opening is not starved: **not done** (local preemption implemented; firmware release and running app unverified).
4. No schema/dependency change, no transaction deletion, legacy cursor and key preservation:
   statically reviewed; **not done** as runtime verification.
5. Unit coverage: **not done** (four spec files updated/added; owner must execute).
