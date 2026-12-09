import type { ZkWallTime } from '../zkdevice/zkdevice-types';

export type { ZkWallTime };

export interface ZkC3Connection {
  host: string;
  port?: number;
  /** The controller's communication password (ComPwd); empty when none is set. */
  password?: string;
}

/** What the controller reports about itself; absent when the firmware omits a parameter. */
export interface ZkC3Info {
  serialNumber?: string;
  deviceName?: string;
  firmwareVersion?: string;
  /** Number of doors (locks) the panel drives: 1, 2 or 4. */
  lockCount?: number;
  readerCount?: number;
  userCount?: number;
  userCapacity?: number;
}

/** One table of the controller, as described by its own layout (command 0x06). */
export interface ZkC3Table {
  name: string;
  index: number;
  fields: ZkC3Field[];
}
export interface ZkC3Field {
  name: string;
  id: number;
  /** `i` integer, `s` string, `B` binary (2-byte length). */
  type: 'i' | 's' | 'B';
}
export type ZkC3Value = number | string;
export type ZkC3Row = Record<string, ZkC3Value>;

export interface ZkC3UserInput {
  /** The gym's PIN for the member, numeric. */
  pin: number;
  /** Card number; 0 clears it. */
  cardNumber: number;
  /** Doors (1-4) the member may open, with the controller's timezone 1 (always). */
  doors: readonly number[];
  /** ASCII name, only written when the firmware's user table has a Name field. */
  name?: string;
}

/** One row of the controller's `transaction` table. */
export interface ZkC3Transaction {
  cardNumber: number;
  pin: number;
  verified: number;
  doorId: number;
  eventType: number;
  inOutState: number;
  /** Controller-local wall clock in the gym's zone, never a UTC instant. */
  time: ZkWallTime;
  /** The raw packed `Time_second`, part of the idempotency key. */
  timeSecond: number;
}
