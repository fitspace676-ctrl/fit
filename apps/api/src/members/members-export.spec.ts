import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { Permission, type MemberRow } from '@fit/types';
import { PERMISSIONS_KEY } from '../common/decorators/require-permissions.decorator';
import { MembersController } from './members.controller';
import { buildMembersWorkbook, memberExportCells, type MemberExportRow } from './members-export';

const base: MemberRow = {
  id: 'gm-1',
  photoUrl: null,
  name: 'Luiza Fatikhova',
  email: 'luiza@example.com',
  phone: '591066687',
  status: 'ACTIVE',
  kind: 'MEMBER',
  kindOverride: null,
  planName: 'Premium',
  plan: {
    planId: 'plan-1',
    name: 'Premium',
    interval: 'MONTH',
    intervalCount: 1,
    priceAmount: 12000,
    currency: 'GEL',
    detail: '',
    color: null,
    startsAt: null,
  },
  locationName: 'MARIDJANI',
  lastVisitAt: '2026-12-09T20:30:00.000Z',
  nextBillingAt: '2026-12-25T08:00:00.000Z',
  billingState: 'due',
  outstanding: { amount: 4550, currency: 'GEL' },
  deletedAt: null,
};

const member = (over?: Partial<MemberExportRow>): MemberExportRow => ({
  ...base,
  joinedAt: new Date('2026-11-26T10:00:00.000Z'),
  dateOfBirth: new Date('1999-04-27T00:00:00.000Z'),
  gender: 'FEMALE',
  personalId: '01001012345',
  address: 'marjanishvili 6',
  emergencyContactName: 'gvantsa',
  emergencyContactPhone: '599000000',
  ...over,
});

describe('memberExportCells', () => {
  it('writes every column in order, as text, dates on the gym calendar', () => {
    const values = memberExportCells(member(), 'en', 'Asia/Tbilisi').map((cell) => cell.value);
    expect(values).toEqual([
      'Luiza Fatikhova',
      'luiza@example.com',
      '591066687',
      'Member',
      'MARIDJANI',
      'Premium',
      '2026-12-25',
      // 20:30 UTC is already the next day in Tbilisi (UTC+4).
      '2026-12-10',
      '2026-11-26',
      '1999-04-27',
      'Female',
      '01001012345',
      'marjanishvili 6',
      'gvantsa',
      '599000000',
      45.5,
    ]);
  });

  it('keeps a personal ID and a phone as text, so Excel cannot drop a leading zero', () => {
    const cells = memberExportCells(member(), 'en', 'UTC');
    expect(cells[2]).toEqual({ type: 'text', value: '591066687' });
    expect(cells[11]).toEqual({ type: 'text', value: '01001012345' });
  });

  it('leaves blanks for what the member never gave, in Georgian', () => {
    const values = memberExportCells(
      member({
        kind: 'GUEST',
        plan: null,
        nextBillingAt: null,
        lastVisitAt: null,
        dateOfBirth: null,
        gender: null,
        personalId: null,
        outstanding: null,
      }),
      'ka',
      'Asia/Tbilisi',
    ).map((cell) => cell.value);
    expect(values[3]).toBe('სტუმარი');
    expect(values.slice(5, 8)).toEqual(['', '', '']);
    expect(values[9]).toBe('');
    expect(values[10]).toBe('');
    expect(values[15]).toBe('');
  });
});

describe('buildMembersWorkbook', () => {
  it('is one sheet with a Georgian header row and no medical notes', () => {
    const text = buildMembersWorkbook([member()], 'ka', 'Asia/Tbilisi').toString('utf8');
    expect(text).toContain('წევრები');
    expect(text).toContain('პირადი ნომერი');
    expect(text).toContain('Luiza Fatikhova');
    expect(text).not.toMatch(/medical|სამედიცინო/i);
  });
});

describe('GET /members/export', () => {
  it('needs ReportExport on top of MemberRead', () => {
    const handler = Object.getOwnPropertyDescriptor(MembersController.prototype, 'export')
      ?.value as object;
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
      Permission.MemberRead,
      Permission.ReportExport,
    ]);
  });
});
