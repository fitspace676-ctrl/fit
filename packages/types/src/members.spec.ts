import { describe, expect, it } from 'vitest';
import {
  createMemberNoteSchema,
  createMemberSchema,
  createMemberTaskSchema,
  listMembersQuerySchema,
  updateMemberSchema,
  updateMemberTaskSchema,
  resolveMemberKind,
} from './members';

describe('createMemberSchema', () => {
  it('accepts a minimal member (name + email) and defaults status to ACTIVE', () => {
    const parsed = createMemberSchema.parse({ name: '  Ana Beridze ', email: 'ANA@Example.com' });
    expect(parsed.name).toBe('Ana Beridze');
    expect(parsed.email).toBe('ana@example.com');
    expect(parsed.status).toBe('ACTIVE');
    // Omitted profile fields stay undefined so the service leaves columns untouched.
    expect(parsed.dateOfBirth).toBeUndefined();
    expect(parsed.gender).toBeUndefined();
  });

  it('carries profile extras + an optional plan enrolment', () => {
    const parsed = createMemberSchema.parse({
      name: 'Nino',
      email: 'nino@example.com',
      gender: 'FEMALE',
      address: '12 Rustaveli Ave',
      emergencyContactName: 'Data',
      emergencyContactPhone: '+995 555 00 00 00',
      medicalNotes: 'None',
      planId: 'plan_1',
      startDate: '2026-07-01',
      paymentMethod: 'CASH',
    });
    expect(parsed.gender).toBe('FEMALE');
    expect(parsed.planId).toBe('plan_1');
    expect(parsed.startDate).toBe('2026-07-01');
  });

  it('takes a member without an email: absent, empty and null all mean none', () => {
    for (const email of [undefined, '', '  ', null]) {
      const parsed = createMemberSchema.parse({ name: 'Ana', email });
      expect(parsed.email).toBeUndefined();
    }
  });

  it('rejects an invalid email and an unknown gender', () => {
    expect(createMemberSchema.safeParse({ name: 'x', email: 'nope' }).success).toBe(false);
    expect(
      createMemberSchema.safeParse({ name: 'x', email: 'x@y.z', gender: 'ROBOT' }).success,
    ).toBe(false);
  });
});

describe('updateMemberSchema', () => {
  it('reads an emptied email as "remove it", and an omitted one as "leave it"', () => {
    expect(updateMemberSchema.parse({ name: 'Ana', phone: null, email: ' ' }).email).toBeNull();
    expect(updateMemberSchema.parse({ name: 'Ana', phone: null }).email).toBeUndefined();
  });

  it('accepts and normalises an optional email', () => {
    expect(
      updateMemberSchema.parse({
        name: 'Example Member',
        phone: null,
        email: ' FIRST@Example.com ',
      }).email,
    ).toBe('first@example.com');
    expect(
      updateMemberSchema.safeParse({ name: 'Example Member', phone: null, email: 'invalid' })
        .success,
    ).toBe(false);
  });

  it('clears an emptied profile field to null but leaves omitted fields undefined', () => {
    const parsed = updateMemberSchema.parse({ name: 'Ana', phone: '', address: '   ' });
    expect(parsed.phone).toBeNull();
    expect(parsed.address).toBeNull();
    expect(parsed.medicalNotes).toBeUndefined();
  });

  // The admin parses the form, then sends the *parsed* body to the API, which
  // parses it again with this same schema. So the schema's output has to be valid
  // input — otherwise every edit that empties a field 400s on the second parse.
  it('accepts its own output, so a parsed body survives the trip to the API', () => {
    const fromForm = updateMemberSchema.parse({
      name: 'Ana',
      phone: '',
      dateOfBirth: '',
      address: '',
      emergencyContactName: '',
      emergencyContactPhone: '',
      medicalNotes: '',
    });

    // What actually crosses the wire — `undefined` keys drop out of the JSON.
    const overTheWire = JSON.parse(JSON.stringify(fromForm)) as unknown;

    const atTheApi = updateMemberSchema.safeParse(overTheWire);
    expect(atTheApi.success).toBe(true);
  });

  it('round-trips a cleared field as still-cleared rather than re-reading it as text', () => {
    const once = updateMemberSchema.parse({ name: 'Ana', phone: '', address: '' });
    const twice = updateMemberSchema.parse(JSON.parse(JSON.stringify(once)));
    expect(twice.phone).toBeNull();
    expect(twice.address).toBeNull();
  });
});

describe('member note / task schemas', () => {
  it('requires a non-empty note body', () => {
    expect(createMemberNoteSchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(createMemberNoteSchema.parse({ body: ' call back ' }).body).toBe('call back');
  });

  it('accepts a task with only a title, and an optional due date + assignee', () => {
    expect(createMemberTaskSchema.parse({ title: 'Follow up' }).dueDate).toBeUndefined();
    const full = createMemberTaskSchema.parse({
      title: 'Chase payment',
      dueDate: '2026-07-10',
      assignee: 'Front Desk',
    });
    expect(full.assignee).toBe('Front Desk');
  });

  it('constrains task status to PENDING / DONE', () => {
    expect(updateMemberTaskSchema.parse({ status: 'DONE' }).status).toBe('DONE');
    expect(updateMemberTaskSchema.safeParse({ status: 'ARCHIVED' }).success).toBe(false);
  });
});

describe('resolveMemberKind', () => {
  /** The common case: nothing pinned, an ordinary active account. */
  const base = { kindOverride: null, status: 'ACTIVE' as const };

  it('calls someone holding a live subscription a member', () => {
    expect(resolveMemberKind({ ...base, hasLiveSubscription: true, hasEverSubscribed: true })).toBe(
      'MEMBER',
    );
  });

  it('calls someone who never subscribed a guest', () => {
    // A drop-in, a free session, a walk-in who bought a drink at the till.
    expect(
      resolveMemberKind({ ...base, hasLiveSubscription: false, hasEverSubscribed: false }),
    ).toBe('GUEST');
  });

  it('separates a lapsed member from a guest by whether they ever subscribed', () => {
    // History is the only thing telling these two people apart, which is why the
    // roster carries the count rather than inferring from the live subscription.
    expect(
      resolveMemberKind({ ...base, hasLiveSubscription: false, hasEverSubscribed: true }),
    ).toBe('INACTIVE');
  });

  it('reads a suspended account as inactive whatever the billing says', () => {
    // Something may still be charging, but that person is not walking in today.
    expect(
      resolveMemberKind({
        kindOverride: null,
        status: 'SUSPENDED',
        hasLiveSubscription: true,
        hasEverSubscribed: true,
      }),
    ).toBe('INACTIVE');
  });

  it('lets a staff override win over every rule, including suspension', () => {
    // The override exists for what the rules cannot know — a lifetime member who
    // is never billed — so nothing may quietly overrule it.
    expect(
      resolveMemberKind({
        kindOverride: 'MEMBER',
        status: 'ACTIVE',
        hasLiveSubscription: false,
        hasEverSubscribed: false,
      }),
    ).toBe('MEMBER');
    expect(
      resolveMemberKind({
        kindOverride: 'GUEST',
        status: 'SUSPENDED',
        hasLiveSubscription: true,
        hasEverSubscribed: true,
      }),
    ).toBe('GUEST');
  });

  it('calls a frozen membership with nothing in force frozen, its own standing', () => {
    expect(
      resolveMemberKind({
        ...base,
        hasLiveSubscription: false,
        hasFrozenMembership: true,
        hasEverSubscribed: true,
      }),
    ).toBe('FROZEN');
    // An in-force membership wins: the person is active, not frozen.
    expect(
      resolveMemberKind({
        ...base,
        hasLiveSubscription: true,
        hasFrozenMembership: true,
        hasEverSubscribed: true,
      }),
    ).toBe('MEMBER');
  });

  it('does not call an invited account active, matching the dashboard rule', () => {
    expect(
      resolveMemberKind({
        kindOverride: null,
        status: 'INVITED',
        hasLiveSubscription: true,
        hasEverSubscribed: true,
      }),
    ).toBe('INACTIVE');
  });

  it('returns to the derivation once the override is cleared', () => {
    expect(
      resolveMemberKind({
        kindOverride: null,
        status: 'ACTIVE',
        hasLiveSubscription: true,
        hasEverSubscribed: true,
      }),
    ).toBe('MEMBER');
  });
});

describe('member home branch', () => {
  it('accepts a branch on create and leaves it undefined when omitted', () => {
    expect(
      createMemberSchema.parse({ name: 'Ana', email: 'a@b.io', locationId: 'loc_1' }).locationId,
    ).toBe('loc_1');
    expect(createMemberSchema.parse({ name: 'Ana', email: 'a@b.io' }).locationId).toBeUndefined();
  });

  it('lets an edit transfer a member between branches', () => {
    expect(
      updateMemberSchema.parse({ name: 'Ana', phone: null, locationId: 'loc_2' }).locationId,
    ).toBe('loc_2');
  });

  // Not nullable on purpose: a member can move branch, but once the backfill has
  // given everyone one, "no branch" is not a state the product re-enters.
  it('refuses to un-assign a member from every branch', () => {
    expect(
      updateMemberSchema.safeParse({ name: 'Ana', phone: null, locationId: null }).success,
    ).toBe(false);
  });

  it('narrows the roster by branch, and omits the filter for all branches', () => {
    expect(listMembersQuerySchema.parse({ locationId: 'loc_1' }).locationId).toBe('loc_1');
    expect(listMembersQuerySchema.parse({}).locationId).toBeUndefined();
  });
});
