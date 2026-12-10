import type { Gender, MemberRow, MemberStanding, ReportXlsxCell } from '@fit/types';
import { buildWorkbook } from '../reports/xlsx';

/**
 * The members roster as an Excel workbook (`GET /members/export`).
 *
 * One row per member, in the order the roster shows them, with every column a
 * front desk keeps about a person: the roster's own cells (name, contact, standing,
 * branch, plan, expiry, last visit) followed by the profile the Add-Member form
 * collects. Medical notes are deliberately left out — health data does not belong
 * in a spreadsheet that gets emailed around.
 */

/** The member fields the export needs beyond the roster row. */
export interface MemberExportProfile {
  joinedAt: Date;
  dateOfBirth: Date | null;
  gender: Gender | null;
  personalId: string | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
}

export type MemberExportRow = MemberRow & MemberExportProfile;

export type MemberExportLang = 'ka' | 'en';

const MINOR_PER_MAJOR = 100;

const HEADERS: Record<MemberExportLang, string[]> = {
  ka: [
    'სახელი',
    'ელფოსტა',
    'ტელეფონი',
    'სტატუსი',
    'ლოკაცია',
    'პაკეტი',
    'ვადა ეწურება',
    'ბოლო ვიზიტი',
    'რეგისტრაციის თარიღი',
    'დაბადების თარიღი',
    'სქესი',
    'პირადი ნომერი',
    'მისამართი',
    'საკონტაქტო პირი',
    'საკონტაქტო პირის ტელეფონი',
    'დავალიანება',
  ],
  en: [
    'Name',
    'Email',
    'Phone',
    'Status',
    'Location',
    'Plan',
    'Expires',
    'Last visit',
    'Joined',
    'Date of birth',
    'Gender',
    'Personal ID',
    'Address',
    'Emergency contact',
    'Emergency contact phone',
    'Outstanding',
  ],
};

/** The roster tabs' own words, so the file reads like the screen. */
const STANDING: Record<MemberExportLang, Record<MemberStanding, string>> = {
  ka: { MEMBER: 'წევრი', GUEST: 'სტუმარი', INACTIVE: 'არააქტიური', FROZEN: 'გაყინული' },
  en: { MEMBER: 'Member', GUEST: 'Guest', INACTIVE: 'Inactive', FROZEN: 'Frozen' },
};

const GENDER: Record<MemberExportLang, Record<Gender, string>> = {
  ka: { MALE: 'მამრობითი', FEMALE: 'მდედრობითი', OTHER: 'სხვა' },
  en: { MALE: 'Male', FEMALE: 'Female', OTHER: 'Other' },
};

const SHEET_NAME: Record<MemberExportLang, string> = { ka: 'წევრები', en: 'Members' };

function text(value: string | null | undefined): ReportXlsxCell {
  return { type: 'text', value: value ?? '' };
}

/**
 * `YYYY-MM-DD` of an instant on the gym's calendar. A date of birth is stored as
 * a midnight-UTC calendar day, so it is read in UTC rather than shifted by the
 * gym's offset into the day before.
 */
function day(value: Date | string | null, timeZone: string): string {
  if (value === null) return '';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '';
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    format = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }
  const parts = format.formatToParts(date);
  const part = (type: 'year' | 'month' | 'day') => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** One member as a row of typed cells, in {@link HEADERS} order. */
export function memberExportCells(
  row: MemberExportRow,
  lang: MemberExportLang,
  timeZone: string,
): ReportXlsxCell[] {
  return [
    text(row.name),
    text(row.email),
    text(row.phone),
    text(STANDING[lang][row.kind]),
    text(row.locationName),
    text(row.plan?.name ?? null),
    text(day(row.nextBillingAt, timeZone)),
    text(day(row.lastVisitAt, timeZone)),
    text(day(row.joinedAt, timeZone)),
    text(day(row.dateOfBirth, 'UTC')),
    text(row.gender ? GENDER[lang][row.gender] : null),
    text(row.personalId),
    text(row.address),
    text(row.emergencyContactName),
    text(row.emergencyContactPhone),
    row.outstanding
      ? { type: 'number', value: row.outstanding.amount / MINOR_PER_MAJOR }
      : text(null),
  ];
}

/** The whole export as an `.xlsx` buffer: one sheet, a header row, one row per member. */
export function buildMembersWorkbook(
  rows: MemberExportRow[],
  lang: MemberExportLang,
  timeZone: string,
): Buffer {
  return buildWorkbook([
    {
      name: SHEET_NAME[lang],
      headers: HEADERS[lang],
      rows: rows.map((row) => memberExportCells(row, lang, timeZone)),
    },
  ]);
}
