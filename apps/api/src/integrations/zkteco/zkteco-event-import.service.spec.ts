/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers are typed any */
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ZKTECO_C3_SETTINGS } from '@fit/types';
import { ZktecoEventImport } from './zkteco-event-import.service';
import type { ZktecoTarget } from './zkteco-gateway';

// Invented controller and member; no database or network.
describe('C3 import acknowledgement', () => {
  it.each([null, 'c3:2:2026-11-20T12:00:00:1795176000000'])(
    'keeps the previous cursor %s when a claimed passage fails',
    async (oldCursor) => {
      const now = new Date('2026-11-20T08:01:00Z');
      const db = {
        zktecoSyncState: {
          findUnique: vi.fn().mockResolvedValue(oldCursor ? { eventCursor: oldCursor } : null),
          upsert: vi.fn().mockResolvedValue({}),
        },
        zktecoMember: {
          findMany: vi.fn().mockResolvedValue([{ pin: '201', gymMemberId: 'member-test' }]),
        },
        zktecoEvent: {
          create: vi.fn().mockResolvedValue({}),
          deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        checkIn: { findFirst: vi.fn().mockResolvedValue(null) },
      };
      const gateway = {
        readEvents: vi.fn().mockResolvedValue({
          cursor: 'next-batch',
          skipped: 0,
          events: [{ key: 'c3:TEST:864000001:201:1', pin: '201', at: now, deviceSn: 'TEST' }],
        }),
      };
      const checkIns = {
        recordCheckIn: vi.fn().mockRejectedValueOnce(new Error('invented failure')),
      };
      type Args = ConstructorParameters<typeof ZktecoEventImport>;
      const importer = new ZktecoEventImport(
        { client: db } as unknown as Args[0],
        gateway as unknown as Args[1],
        checkIns as unknown as Args[2],
      );
      const target: ZktecoTarget = {
        type: 'c3',
        c3: { host: '203.0.113.20' },
        options: { ...DEFAULT_ZKTECO_C3_SETTINGS, importEvents: true, deviceLocations: {} },
      };
      expect(await importer.importGym('gym-test', target, now)).toMatchObject({ failed: 1 });
      expect(db.zktecoEvent.deleteMany).toHaveBeenCalled();
      expect(db.zktecoSyncState.upsert).toHaveBeenLastCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ eventCursor: oldCursor }),
          update: expect.objectContaining({ eventCursor: oldCursor }),
        }),
      );
      checkIns.recordCheckIn.mockResolvedValueOnce({ checkIn: { id: 'check-in-test' } });
      expect(await importer.importGym('gym-test', target, now)).toMatchObject({
        imported: 1,
        failed: 0,
      });
      expect(db.zktecoSyncState.upsert).toHaveBeenLastCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ eventCursor: 'next-batch' }),
        }),
      );
    },
  );
});
