'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ButtonLink } from '@/components/ui/button-link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { z } from 'zod';
import {
  DEFAULT_CURRENCY,
  HEX_COLOR_PATTERN,
  DEFAULT_TIMEZONE,
  GYM_LOGO_MAX_WIDTH,
  REPORT_CATALOG,
  REPORT_SEGMENT_LABEL,
  STAFF_COLUMN_FIELDS,
  STAFF_SECTION_FIELDS,
  WEEKDAYS,
  formatInvoiceNumber,
  groupReportsBySegment,
  gymReportsSettingsSchema,
  gymStaffDirectorySettingsSchema,
  invoiceNumberFormatSchema,
  isValidDayWindow,
  isValidTimeZone,
  type AdminLocationRow,
  type GymPaymentMethodList,
  type GymReportsSettings,
  type GymSettings,
  type GymStaffDirectorySettings,
  type InvoiceNumberFormat,
  type ReportCatalogResponse,
  type ReportToggle,
  type StaffRole,
  type UpdateGymSettingsInput,
  type Weekday,
  type WeeklyHours,
} from '@fit/types';
import { Button, Card, Checkbox, Switch } from '@fit/ui-kit';
import {
  Controller,
  Form,
  Icon,
  fieldErrorText,
  useFormContext,
  useToast,
  useWatch,
  useZodForm,
  type FieldErrors,
  type IconName,
} from '@/components/ui';
import { AccentColorField } from '@/components/accent-color-field';
import { NumberField, SelectField, TextField } from '@/components/ui/form-fields';
import {
  finalizeGymLogoAction,
  renameLocationAction,
  requestLogoUploadAction,
  updateGymSettingsAction,
} from './actions';
import {
  RolePermissionsSection,
  permissionsFormDefaults,
  permissionsFormSchema,
  type PermissionsFormValues,
} from './role-permissions-panel';
import { PaymentMethodsSection } from './payment-methods-section';

/**
 * Accepted logo MIME types. Narrowed to the two raster formats `pdfkit` can embed,
 * because the logo is drawn on the invoice PDF as well as in the app — accepting a
 * WebP or SVG here would produce a logo that shows on screen but silently vanishes
 * from every invoice.
 */
const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png'];
/** Client-side size ceiling (bytes) — a friendly guard before the signed PUT. */
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
/** `HH:MM` 24-hour time, mirroring the schema pattern in `@fit/types`. */
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The furthest ahead a membership start date may be allowed to land, mirroring
 * `gymStartDatePolicySchema.maxDaysAhead`'s ceiling in `@fit/types`. Past a year
 * the date is a guess rather than a plan, and the API rejects it anyway — stated
 * here so the form refuses the same value without a round trip.
 */
const MAX_START_DATE_DAYS_AHEAD = 365;

/**
 * The currencies a gym may price in — GEL (the platform default) and USD. A gym
 * already stored on some other ISO code still sees its own code in the list (via
 * {@link withCurrent}), so opening Settings can never silently re-price it.
 */
const COMMON_CURRENCIES = [DEFAULT_CURRENCY, 'USD'];

/**
 * The zones offered at the top of the picker, before the full IANA list. The
 * console's own market first, then the zones its gyms and their head offices are
 * actually run from — enough that nobody scrolls past `Africa/…` to find home.
 */
const COMMON_TIMEZONES = [
  'Asia/Tbilisi',
  'Europe/Istanbul',
  'Asia/Baku',
  'Asia/Yerevan',
  'Europe/Kyiv',
  'Europe/Moscow',
  'Europe/Berlin',
  'Europe/London',
  'Asia/Dubai',
  'America/New_York',
  'America/Los_Angeles',
  'UTC',
];

/** A reasonable fallback set when `Intl.supportedValuesOf` is unavailable. */
const FALLBACK_TIMEZONES = [
  'UTC',
  'Asia/Tbilisi',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Moscow',
  'America/New_York',
  'America/Los_Angeles',
];

/** The Tailwind `animate-ping` echo, reproduced as a StyleX keyframe. */
const ping = stylex.keyframes({
  '75%, 100%': { transform: 'scale(2)', opacity: 0 },
});

const styles = stylex.create({
  /** Icon size inside a kit `Button`. */
  kitGlyph: { height: '1rem', width: '1rem' },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1.5rem',
    paddingBottom: '6rem',
  },
  // The `<form>` adds no box of its own: its sections lay out in the column as
  // they did when the whole page was the form.
  formContents: {
    display: 'contents',
  },
  breadcrumb: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.375rem',
    fontSize: '0.75rem',
    fontWeight: 500,
    color: 'var(--color-text-secondary)',
  },
  breadcrumbCurrent: {
    color: 'var(--color-text-primary)',
  },
  crumbIcon: {
    width: '0.875rem',
    height: '0.875rem',
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.25rem',
  },
  title: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: 'clamp(1.5rem, 4vw, 1.875rem)',
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  subtitle: {
    margin: 0,
    maxWidth: '42rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  layout: {
    display: 'grid',
    gap: '1.25rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 1024px)': '230px 1fr',
    },
  },
  minCol: {
    minWidth: 0,
  },
  // General section
  stack5: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1.25rem',
  },
  subSection: {
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--color-border)',
    paddingTop: '1.25rem',
  },
  legend: {
    margin: 0,
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.15em',
    color: 'var(--color-text-secondary)',
  },
  localeGrid: {
    marginTop: '1rem',
    display: 'grid',
    gap: '1rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 640px)': 'repeat(2, 1fr)',
    },
  },
  grid2: {
    display: 'grid',
    gap: '1rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 640px)': 'repeat(2, 1fr)',
    },
  },
  spanTwo: {
    gridColumn: {
      default: 'auto',
      '@media (min-width: 640px)': 'span 2 / span 2',
    },
  },
  maxXs: {
    maxWidth: '20rem',
  },
  stack2: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
  },
  stack4: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
  },
  stack5col: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1.25rem',
  },
  // Switch rows
  switchList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
  },
  // Dresses the kit Switch's own row as a settings card; the Switch supplies
  // the layout (label + description left, track right) itself.
  switchShell: {
    borderRadius: 'var(--radius-container)',
    backgroundColor: 'var(--color-background-muted)',
    paddingInline: '1rem',
    paddingBlock: '0.875rem',
    boxShadow: 'inset 0 0 0 1px var(--color-border)',
  },
  // Start-date window — dimmed while the toggle it qualifies is off, so the
  // card reads as subordinate to that switch rather than as a second, unrelated
  // setting. The controls inside are `disabled` too; this is only the signal.
  policyOff: {
    opacity: 0.55,
  },
  // The "what this number means" line under the days input — rendered rather
  // than left to the reader, because `0` looks like "off" and is not.
  policyNote: {
    margin: 0,
    fontSize: '0.8125rem',
    color: 'var(--color-text-secondary)',
  },
  // Why the controls above are inert, on the muted surface the switch rows use.
  policyHint: {
    margin: 0,
    borderRadius: 'var(--radius-container)',
    backgroundColor: 'var(--color-background-muted)',
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
    fontSize: '0.8125rem',
    color: 'var(--color-text-secondary)',
    boxShadow: 'inset 0 0 0 1px var(--color-border)',
  },
  // Section rail
  railWrap: {
    height: 'fit-content',
    position: {
      default: 'static',
      '@media (min-width: 1024px)': 'sticky',
    },
    top: {
      default: 'auto',
      '@media (min-width: 1024px)': '88px',
    },
  },
  railCard: {
    padding: '0.375rem',
  },
  railList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.125rem',
  },
  railBtn: {
    display: 'flex',
    height: '2.5rem',
    alignItems: 'center',
    gap: '0.75rem',
    width: '100%',
    borderStyle: 'none',
    borderRadius: 'var(--radius-element)',
    paddingInline: '0.75rem',
    fontSize: '0.8125rem',
    fontWeight: 600,
    textAlign: 'left',
    cursor: 'pointer',
    transitionProperty: 'background-color, color',
    transitionDuration: '150ms',
  },
  railBtnActive: {
    backgroundColor: 'var(--color-accent)',
    backgroundImage: 'var(--brand-fill-image, none)',
    color: 'var(--color-on-accent)',
    boxShadow: '0 6px 20px -8px var(--color-shadow)',
  },
  railBtnInactive: {
    backgroundColor: {
      default: 'transparent',
      ':hover': 'var(--color-background-muted)',
    },
    color: {
      default: 'var(--color-text-secondary)',
      ':hover': 'var(--color-text-primary)',
    },
  },
  railIcon: {
    width: '1.125rem',
    height: '1.125rem',
    flexShrink: 0,
  },
  railLabel: {
    flex: 1,
    textAlign: 'left',
  },
  // Section card
  card: {
    padding: {
      default: '1.25rem',
      '@media (min-width: 640px)': '1.5rem',
    },
  },
  cardTitle: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1rem',
    fontWeight: 700,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  cardDesc: {
    marginTop: '0.125rem',
    marginBottom: '1.25rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  // Logo field
  fieldLabel: {
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  logoRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '1rem',
  },
  logoImg: {
    height: '4rem',
    width: '4rem',
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    objectFit: 'contain',
  },
  logoNone: {
    display: 'flex',
    height: '4rem',
    width: '4rem',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 'var(--radius-container)',
    backgroundColor: 'var(--color-accent-muted)',
    fontSize: '0.75rem',
    fontWeight: 600,
    color: 'var(--color-text-accent)',
  },
  logoControls: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.25rem',
  },
  fileInput: {
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
    opacity: {
      default: 1,
      ':disabled': 0.5,
    },
    '::file-selector-button': {
      marginRight: '0.75rem',
      borderStyle: 'none',
      borderRadius: 'var(--radius-element)',
      paddingInline: '0.75rem',
      paddingBlock: '0.375rem',
      fontSize: '0.875rem',
      fontWeight: 500,
      backgroundColor: {
        default: 'var(--color-accent-muted)',
        ':hover': 'var(--color-accent-muted)',
      },
      color: 'var(--color-text-accent)',
      cursor: 'pointer',
    },
  },
  logoHintRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  removeBtn: {
    borderStyle: 'none',
    background: 'none',
    padding: 0,
    cursor: 'pointer',
    fontWeight: 500,
    color: {
      default: 'var(--color-text-secondary)',
      ':hover': 'var(--color-error)',
    },
  },
  uploadError: {
    margin: 0,
    borderRadius: 'var(--radius-container)',
    backgroundColor: 'var(--color-warning-muted)',
    paddingInline: '0.75rem',
    paddingBlock: '0.5rem',
    fontSize: '0.875rem',
    color: 'var(--color-warning)',
  },
  deviceZoneBtn: {
    alignSelf: 'flex-start',
    borderStyle: 'none',
    background: 'none',
    padding: 0,
    cursor: 'pointer',
    fontSize: '0.8125rem',
    fontWeight: 600,
    textDecorationLine: {
      default: 'none',
      ':hover': 'underline',
    },
    color: 'var(--color-text-accent)',
  },
  // Locations card
  locationRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.75rem',
    borderRadius: 'var(--radius-container)',
    backgroundColor: 'var(--color-background-muted)',
    padding: '0.75rem',
    boxShadow: 'inset 0 0 0 1px var(--color-border)',
  },
  locationInput: {
    minWidth: '12rem',
    flex: '1 1 16rem',
    height: '2.5rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':focus': 'var(--color-accent)',
    },
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '0.625rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-primary)',
    outline: 'none',
  },
  locationMeta: {
    flexBasis: '100%',
    margin: 0,
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  locationInactive: {
    borderRadius: 'var(--radius-element)',
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '0.5rem',
    paddingBlock: '0.125rem',
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    color: 'var(--color-text-secondary)',
  },
  locationError: {
    margin: 0,
    flexBasis: '100%',
    fontSize: '0.75rem',
    color: 'var(--color-error)',
  },
  // Day row
  dayRow: {
    borderRadius: 'var(--radius-container)',
    backgroundColor: 'var(--color-background-muted)',
    padding: '0.75rem',
    boxShadow: 'inset 0 0 0 1px var(--color-border)',
  },
  dayInner: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.75rem',
  },
  dayLabel: {
    width: '6rem',
    flexShrink: 0,
    fontSize: '0.875rem',
    fontWeight: 600,
  },
  dayLabelOpen: {
    color: 'var(--color-text-primary)',
  },
  dayLabelClosed: {
    color: 'var(--color-text-disabled)',
  },
  closedText: {
    flex: 1,
    fontSize: '0.875rem',
    color: 'var(--color-text-disabled)',
  },
  timeRange: {
    display: 'flex',
    flex: 1,
    alignItems: 'center',
    gap: '0.5rem',
  },
  timeInput: {
    height: '2.5rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':focus': 'var(--color-accent)',
    },
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '0.625rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-primary)',
    outline: 'none',
  },
  timeDash: {
    color: 'var(--color-text-disabled)',
  },
  toggleWrap: {
    marginLeft: 'auto',
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
  },
  toggleLabel: {
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  dayError: {
    marginTop: '0.5rem',
    fontSize: '0.75rem',
    fontWeight: 500,
    color: 'var(--color-error)',
  },
  // Save bar
  saveBar: {
    position: 'fixed',
    bottom: '1.25rem',
    left: '50%',
    zIndex: 40,
    transitionProperty: 'transform, opacity',
    transitionDuration: '300ms',
  },
  saveBarVisible: {
    transform: 'translateX(-50%) translateY(0)',
    opacity: 1,
  },
  saveBarHidden: {
    transform: 'translateX(-50%) translateY(1rem)',
    opacity: 0,
    pointerEvents: 'none',
  },
  saveBarInner: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-popover)',
    paddingBlock: '0.625rem',
    paddingLeft: '1rem',
    paddingRight: '0.625rem',
    color: 'var(--color-text-primary)',
    boxShadow: '0 24px 60px -16px var(--color-shadow)',
  },
  pingWrap: {
    position: 'relative',
    display: 'grid',
    height: '0.625rem',
    width: '0.625rem',
    placeItems: 'center',
  },
  pingEcho: {
    position: 'absolute',
    inset: 0,
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-warning)',
    opacity: 0.6,
    animationName: ping,
    animationDuration: '1s',
    animationTimingFunction: 'cubic-bezier(0, 0, 0.2, 1)',
    animationIterationCount: 'infinite',
  },
  pingDot: {
    position: 'relative',
    height: '0.625rem',
    width: '0.625rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-warning)',
  },
  saveBarText: {
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-secondary)',
  },
  saveBarDivider: {
    marginInline: '0.125rem',
    height: '1.25rem',
    width: '1px',
    backgroundColor: 'var(--color-border)',
  },
  discardBtn: {
    height: '2.25rem',
    borderStyle: 'none',
    borderRadius: 'var(--radius-element)',
    paddingInline: '0.75rem',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
    color: {
      default: 'var(--color-text-secondary)',
      ':hover': 'var(--color-text-primary)',
    },
    backgroundColor: {
      default: 'transparent',
      ':hover': 'var(--color-background-muted)',
    },
    opacity: {
      default: 1,
      ':disabled': 0.4,
    },
  },
});

/** All IANA time zones the runtime knows, falling back to a small curated set. */
function timeZones(): string[] {
  const fn = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
    .supportedValuesOf;
  try {
    return typeof fn === 'function' ? fn('timeZone') : FALLBACK_TIMEZONES;
  } catch {
    return FALLBACK_TIMEZONES;
  }
}

/** Build an option list that always contains `current`, even if not in `base`. */
function withCurrent(base: string[], current: string): string[] {
  return base.includes(current) ? base : [current, ...base];
}

/** The settings form value shape — one flat mirror of `GymSettings` the form edits. */
interface SettingsFormValues {
  brand: { name: string; logoUrl: string | null };
  /** The console's own colour; `null` is the default sky blue. */
  console: { primaryColor: string | null };
  /**
   * Form-only: put the console colour on the member portal too. Not stored as a
   * flag; it is derived on load from whether the two colours already match, and
   * on save it writes the console colour into `memberPortal.primaryColor`.
   */
  syncMemberPortal: boolean;
  business: { address: string; phone: string; email: string; website: string };
  locale: { currency: string; timezone: string };
  hours: WeeklyHours;
  memberIntake: {
    name: boolean;
    surname: boolean;
    email: boolean;
    phone: boolean;
    gender: boolean;
    dateOfBirth: boolean;
    startDate: boolean;
    personalId: boolean;
    address: boolean;
    emergencyContact: boolean;
    membershipPlan: boolean;
    paymentMethod: boolean;
    medicalNotes: boolean;
  };
  /**
   * The window the `memberIntake.startDate` picker is bounded to. A sibling
   * section rather than part of `memberIntake`, because that block is
   * all-boolean by contract and a window is a number — see
   * `gymStartDatePolicySchema`.
   */
  startDatePolicy: { maxDaysAhead: number; allowPast: boolean };
  freeAccount: { enabled: boolean; name: string; description: string };
  memberLogin: { personalIdPassword: boolean };
  reception: { cardDesk: boolean };
  staffDirectory: GymStaffDirectorySettings;
  reports: GymReportsSettings;
  invoice: { prefix: string; startNumber: number; format: InvoiceNumberFormat };
  receipt: { emailEnabled: boolean; printEnabled: boolean };
  /**
   * What each editable staff role may do at this gym. OWNER has no entry: it is
   * the locked system role, so there is nothing here for a checkbox to write and
   * nothing for the save to send — see `role-permissions-panel.tsx`.
   */
  permissions: PermissionsFormValues;
}

/** Every boolean form path — the `name`s {@link SwitchRow} may bind to. */
type BoolFieldName =
  | 'receipt.emailEnabled'
  | 'receipt.printEnabled'
  | 'memberIntake.name'
  | 'memberIntake.surname'
  | 'memberIntake.email'
  | 'memberIntake.phone'
  | 'memberIntake.gender'
  | 'memberIntake.dateOfBirth'
  | 'memberIntake.startDate'
  | 'memberIntake.personalId'
  | 'memberIntake.address'
  | 'memberIntake.emergencyContact'
  | 'memberIntake.membershipPlan'
  | 'memberIntake.paymentMethod'
  | 'memberIntake.medicalNotes'
  | 'startDatePolicy.allowPast'
  | 'freeAccount.enabled'
  | 'memberLogin.personalIdPassword'
  | 'reception.cardDesk'
  | 'staffDirectory.lastName'
  | 'staffDirectory.role'
  | 'staffDirectory.location'
  | 'staffDirectory.email'
  | 'staffDirectory.phone'
  | 'staffDirectory.status'
  | 'staffDirectory.joined'
  | 'staffDirectory.whosWorking'
  | 'staffDirectory.roles'
  | `reports.${ReportToggle}`;

/** The rail sections, in order — each maps onto a slice of the real settings contract. */
type SectionKey =
  | 'general'
  | 'business'
  | 'locations'
  | 'hours'
  | 'membership'
  | 'staff'
  | 'reports'
  | 'payments'
  | 'invoice'
  | 'receipt'
  | 'permissions';

const SECTIONS: { key: SectionKey; icon: IconName }[] = [
  { key: 'general', icon: 'home' },
  { key: 'business', icon: 'phone' },
  { key: 'locations', icon: 'pin' },
  { key: 'hours', icon: 'clock' },
  { key: 'membership', icon: 'shield' },
  { key: 'staff', icon: 'users' },
  { key: 'reports', icon: 'chart' },
  { key: 'payments', icon: 'card' },
  { key: 'invoice', icon: 'tag' },
  { key: 'receipt', icon: 'mail' },
  { key: 'permissions', icon: 'lock' },
];

/** Which rail section holds the first validation error, so a failed save jumps there. */
function sectionForErrors(errors: FieldErrors<SettingsFormValues>): SectionKey | null {
  if (errors.brand || errors.console || errors.locale) return 'general';
  if (errors.business) return 'business';
  if (errors.hours) return 'hours';
  // The start-date window sits in the Membership card, under the toggle it
  // qualifies, so its errors have to land on that tab too — an out-of-range
  // `maxDaysAhead` reported on a tab the user is not looking at reads as a save
  // that failed for no reason.
  if (errors.memberIntake || errors.startDatePolicy || errors.freeAccount || errors.memberLogin)
    return 'membership';
  if (errors.staffDirectory) return 'staff';
  if (errors.reports) return 'reports';
  if (errors.invoice) return 'invoice';
  if (errors.receipt) return 'receipt';
  if (errors.permissions) return 'permissions';
  return null;
}

/**
 * The gym settings form (T2.12 / T12.17), rebuilt to the formacore settings
 * artboard on the shared form kit (T1.7) and extended to gym-admin parity. A
 * section rail (General · Business · Business hours · Booking · No-show · Freeze ·
 * Guest passes · Trials · Membership · Payments · Invoicing ·
 * Receipts · Auto-renewal · Notifications) swaps between cards over one
 * `useZodForm` instance, and a sticky save bar surfaces the moment the form is
 * dirty — Discard resets to the last-saved truth, Save submits the whole
 * `PATCH /gyms/settings`. Every section is backed by the real settings contract
 * (T12.16); nothing here is a mock.
 *
 * The logo is uploaded straight to R2 via a presigned `PUT` and persisted through
 * {@link finalizeGymLogoAction}; the returned URL is folded into the form so the
 * next Save keeps it. On a clean submit the form resets to the server's normalised
 * response, clearing the dirty state and dismissing the save bar.
 */
export function SettingsForm({
  initial,
  locations = [],
  staffCountByRole = null,
  reportCatalog = { reports: REPORT_CATALOG, segments: REPORT_SEGMENT_LABEL },
  paymentMethods = null,
}: {
  initial: GymSettings;
  /** The gym's branches, for the Locations card's inline rename. Empty is normal. */
  locations?: AdminLocationRow[];
  /**
   * How many staff hold each role right now, counted from the live roster by the
   * page — or `null` when that roster could not be read, which draws no counts
   * rather than "0 staff members" under every role.
   */
  staffCountByRole?: Partial<Record<StaffRole, number>> | null;
  /**
   * The WHOLE report catalogue in the reader's language (hidden reports too),
   * from `GET /admin/reports?all=true`, so the toggles read as the hub does.
   * Falls back to the English definitions when the page has none to give.
   */
  reportCatalog?: ReportCatalogResponse;
  /**
   * Every payment method, switched-off ones too (`GET /payment-methods?all=true`),
   * for Settings → Payment methods; `null` when that read failed.
   */
  paymentMethods?: GymPaymentMethodList | null;
}) {
  const t = useTranslations('admin.settings');
  const router = useRouter();
  const { toast } = useToast();
  const [section, setSection] = useState<SectionKey>('general');

  const timezoneOptions = useMemo(
    () => withCurrent(timeZones(), initial.locale.timezone),
    [initial.locale.timezone],
  );
  const currencyOptions = useMemo(
    () => withCurrent(COMMON_CURRENCIES, initial.locale.currency),
    [initial.locale.currency],
  );

  // Built with translated messages so inline validation reads in the active locale.
  const schema = useMemo(() => {
    const emailOrEmpty = z
      .string()
      .trim()
      .refine((v) => v === '' || z.string().email().safeParse(v).success, {
        message: t('errors.email'),
      });
    const day = z
      .object({
        closed: z.boolean(),
        open: z.string().regex(TIME_PATTERN, t('errors.time')),
        close: z.string().regex(TIME_PATTERN, t('errors.time')),
      })
      // `00:00` closes the day at midnight rather than before it opens — see
      // `isValidDayWindow`. Without it a gym open until midnight had to say 23:59.
      .refine((d) => d.closed || isValidDayWindow(d.open, d.close), {
        message: t('errors.closeAfterOpen'),
        path: ['close'],
      });
    // Shared numeric validator with translated bounds — the source of truth for
    // every min/max lives in the `@fit/types` schemas; these mirror them so the
    // form rejects the same values the API would, only with localised copy.
    const num = (opts: { min: number; max: number; int?: boolean }) => {
      const base = z.number({ invalid_type_error: t('errors.number') });
      const bounded = opts.int ? base.int(t('errors.integer')) : base;
      return bounded
        .min(opts.min, t('errors.min', { min: opts.min }))
        .max(opts.max, t('errors.max', { max: opts.max }));
    };
    return z.object({
      brand: z.object({
        name: z.string().trim().min(1, t('errors.nameRequired')).max(100),
        logoUrl: z.string().url().nullable(),
      }),
      console: z.object({
        primaryColor: z
          .string()
          .regex(HEX_COLOR_PATTERN, t('general.consoleColor.invalid'))
          .nullable(),
      }),
      syncMemberPortal: z.boolean(),
      business: z.object({
        address: z.string().trim().max(200),
        phone: z.string().trim().max(40),
        email: emailOrEmpty,
        website: z.string().trim().max(200),
      }),
      locale: z.object({
        currency: z.string().regex(/^[A-Z]{3}$/, t('errors.currency')),
        timezone: z.string().refine(isValidTimeZone, t('errors.timezone')),
      }),
      hours: z.object({ mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day }),
      memberIntake: z.object({
        name: z.boolean(),
        surname: z.boolean(),
        email: z.boolean(),
        phone: z.boolean(),
        gender: z.boolean(),
        dateOfBirth: z.boolean(),
        startDate: z.boolean(),
        personalId: z.boolean(),
        address: z.boolean(),
        emergencyContact: z.boolean(),
        membershipPlan: z.boolean(),
        paymentMethod: z.boolean(),
        medicalNotes: z.boolean(),
      }),
      // The window the start-date picker is bounded to. Sent on every save
      // whether or not the toggle above is on: the numbers are the gym's stored
      // policy, and blanking them because the field is currently hidden would
      // lose the setting the moment someone switched the field off and on again.
      startDatePolicy: z.object({
        maxDaysAhead: num({ min: 0, max: MAX_START_DATE_DAYS_AHEAD, int: true }),
        allowPast: z.boolean(),
      }),
      // The offer's wording is the gym's own, so both strings may be blank —
      // the member portal falls back to its translated default copy. Only the
      // lengths are enforced, and they mirror the contract's.
      freeAccount: z.object({
        enabled: z.boolean(),
        name: z.string().trim().max(60),
        description: z.string().trim().max(240),
      }),
      // The staff-page toggles are a plain boolean map, so the contract's own
      // schema is the form schema — no field-by-field restatement to drift.
      memberLogin: z.object({ personalIdPassword: z.boolean() }),
      reception: z.object({ cardDesk: z.boolean() }),
      staffDirectory: gymStaffDirectorySettingsSchema,
      // Same reasoning — the contract's own schema is the form schema.
      reports: gymReportsSettingsSchema,
      invoice: z.object({
        prefix: z.string().trim().max(10),
        startNumber: num({ min: 1, max: 1_000_000_000, int: true }),
        format: invoiceNumberFormatSchema,
      }),
      receipt: z.object({
        emailEnabled: z.boolean(),
        printEnabled: z.boolean(),
      }),
      // The role editor writes complete rows through the contract's own shape;
      // nothing here is restated, so the form and the PATCH body cannot drift.
      permissions: permissionsFormSchema,
    });
  }, [t]);

  const form = useZodForm(schema, { defaultValues: toFormValues(initial) });
  const submitCount = form.formState.submitCount;

  // On a failed save, surface the offending section so the error isn't hidden in
  // a rail tab the user isn't looking at.
  useEffect(() => {
    if (submitCount === 0) return;
    const target = sectionForErrors(form.formState.errors);
    if (target) setSection(target);
  }, [submitCount, form]);

  async function handleSubmit(values: SettingsFormValues): Promise<void> {
    const input: UpdateGymSettingsInput = {
      brand: {
        name: values.brand.name,
        logoUrl: values.brand.logoUrl,
      },
      console: values.console,
      // Only when ticked: unticked leaves the member portal on its own colour.
      ...(values.syncMemberPortal
        ? { memberPortal: { primaryColor: values.console.primaryColor } }
        : {}),
      business: {
        address: values.business.address.trim() || null,
        phone: values.business.phone.trim() || null,
        email: values.business.email.trim() || null,
        website: values.business.website.trim() || null,
      },
      locale: values.locale,
      hours: values.hours,
      memberIntake: values.memberIntake,
      startDatePolicy: values.startDatePolicy,
      freeAccount: values.freeAccount,
      memberLogin: values.memberLogin,
      reception: values.reception,
      staffDirectory: values.staffDirectory,
      reports: values.reports,
      // `payments` is not sent: Settings → Payment methods saves the list method by
      // method through its own endpoints, which keep the legacy toggles in step.
      // Echoing the toggles loaded with this page could undo a change made there.
      invoice: values.invoice,
      receipt: values.receipt,
      // OWNER is deliberately absent. The contract normalises it to full access
      // even when a client echoes it back, but not sending it at all means this
      // screen never has to be trusted about the one row that could lock the gym
      // out of its own settings.
      permissions: {
        MANAGER: values.permissions.MANAGER,
        RECEPTIONIST: values.permissions.RECEPTIONIST,
        TRAINER: values.permissions.TRAINER,
      },
    };
    const result = await updateGymSettingsAction(input);
    if (result.ok) {
      // Resync to the server's normalised truth, which also clears the dirty state.
      form.reset(toFormValues(result.data));
      toast(t('toast.saved'), { tone: 'success', icon: 'check' });
      router.refresh();
    } else {
      toast(result.error || t('toast.saveFailed'), { tone: 'danger', icon: 'info' });
    }
  }

  return (
    <div {...stylex.props(styles.form)}>
      <nav aria-label={t('breadcrumb.label')} {...stylex.props(styles.breadcrumb)}>
        <span>{t('breadcrumb.home')}</span>
        <Icon name="chevronRight" {...stylex.props(styles.crumbIcon)} />
        <span {...stylex.props(styles.breadcrumbCurrent)}>{t('breadcrumb.settings')}</span>
      </nav>

      <header {...stylex.props(styles.header)}>
        <h1 {...stylex.props(styles.title)}>{t('title')}</h1>
        <p {...stylex.props(styles.subtitle)}>{t('subtitle')}</p>
      </header>

      <div {...stylex.props(styles.layout)}>
        <SectionRail section={section} onSelect={setSection} />

        <div {...stylex.props(styles.minCol)}>
          {/*
            The settings form covers the sections saved by the Save bar. Payment
            methods sit OUTSIDE it, below: they save method by method through their
            own endpoints, so nothing in that card can submit this form or touch its
            dirty state (which is what shows the Save bar).
          */}
          <Form
            form={form}
            onSubmit={(values) => void handleSubmit(values)}
            {...stylex.props(styles.formContents)}
          >
            {section === 'general' ? (
              <SectionCard title={t('general.title')} description={t('general.subtitle')}>
                <div {...stylex.props(styles.stack5)}>
                  <LogoField />
                  <TextField
                    name="brand.name"
                    label={t('general.nameLabel')}
                    autoComplete="off"
                    required
                  />
                  {/* The console's colour, separate from the member portal's
                      (Member portal > Colours). Read by every staff role. */}
                  <AccentColorField
                    name="console.primaryColor"
                    label={t('general.consoleColor.label')}
                    description={t('general.consoleColor.desc')}
                    brand={initial.brand.primaryColor}
                    namespace="admin.settings.general.consoleColor"
                  />
                  <Controller
                    control={form.control}
                    name="syncMemberPortal"
                    render={({ field }) => (
                      <Checkbox
                        label={t('general.consoleColor.syncLabel')}
                        checked={field.value}
                        onChange={(event) => field.onChange(event.target.checked)}
                      />
                    )}
                  />
                  <div {...stylex.props(styles.subSection)}>
                    <p {...stylex.props(styles.legend)}>{t('general.localeLegend')}</p>
                    <div {...stylex.props(styles.localeGrid)}>
                      <SelectField
                        name="locale.currency"
                        label={t('general.currency')}
                        options={currencyOptions.map((code) => ({ value: code, label: code }))}
                      />
                      <TimeZoneField options={timezoneOptions} stored={initial.locale.timezone} />
                    </div>
                  </div>
                </div>
              </SectionCard>
            ) : null}

            {section === 'business' ? (
              <SectionCard title={t('business.title')} description={t('business.subtitle')}>
                <div {...stylex.props(styles.stack4)}>
                  <TextField
                    name="business.address"
                    label={t('business.addressLabel')}
                    autoComplete="off"
                  />
                  <div {...stylex.props(styles.grid2)}>
                    <TextField
                      name="business.phone"
                      type="tel"
                      label={t('business.phoneLabel')}
                      autoComplete="off"
                    />
                    <TextField
                      name="business.email"
                      type="email"
                      label={t('business.emailLabel')}
                      autoComplete="off"
                    />
                  </div>
                  <TextField
                    name="business.website"
                    label={t('business.websiteLabel')}
                    placeholder={t('business.websitePlaceholder')}
                    autoComplete="off"
                  />
                </div>
              </SectionCard>
            ) : null}

            {section === 'hours' ? (
              <SectionCard title={t('hours.title')} description={t('hours.subtitle')}>
                <div {...stylex.props(styles.stack2)}>
                  {WEEKDAYS.map((day) => (
                    <DayRow key={day} day={day} />
                  ))}
                </div>
              </SectionCard>
            ) : null}

            {section === 'membership' ? (
              <>
                <SectionCard title={t('membership.title')} description={t('membership.subtitle')}>
                  <div {...stylex.props(styles.switchList)}>
                    {(
                      [
                        'name',
                        'surname',
                        'email',
                        'phone',
                        'gender',
                        'dateOfBirth',
                        'startDate',
                        'personalId',
                        'address',
                        'emergencyContact',
                        'membershipPlan',
                        'paymentMethod',
                        'medicalNotes',
                      ] as const
                    ).map((field) => (
                      <SwitchRow
                        key={field}
                        name={`memberIntake.${field}`}
                        label={t(`membership.fields.${field}`)}
                        description={field === 'name' ? t('membership.requiredWarning') : undefined}
                      />
                    ))}
                  </div>
                </SectionCard>

                {/* The window that qualifies the start-date toggle above. Its own
                  card rather than a row inside the intake list, because the intake
                  card is a column of switches and these are a number and a switch
                  that only mean anything together. */}
                <StartDatePolicyCard />

                {/* The free-account offer is the other half of "how someone becomes a
                  member here": the intake card is what the DESK collects, this is
                  what the public join screen offers. Same section, because a gym
                  deciding its membership policy decides both in one sitting. */}
                <SectionCard title={t('freeAccount.title')} description={t('freeAccount.subtitle')}>
                  <div {...stylex.props(styles.stack4)}>
                    <SwitchRow
                      name="freeAccount.enabled"
                      label={t('freeAccount.enabledLabel')}
                      description={t('freeAccount.enabledDescription')}
                    />
                    {/* The wording is optional on purpose: a gym can switch the offer
                      on and let the portal's own copy stand, or name it itself. */}
                    <TextField
                      name="freeAccount.name"
                      label={t('freeAccount.nameLabel')}
                      placeholder={t('freeAccount.namePlaceholder')}
                      hint={t('freeAccount.wordingHint')}
                      autoComplete="off"
                    />
                    <TextField
                      name="freeAccount.description"
                      label={t('freeAccount.descriptionLabel')}
                      placeholder={t('freeAccount.descriptionPlaceholder')}
                      autoComplete="off"
                    />
                  </div>
                </SectionCard>

                <SectionCard title={t('memberLogin.title')} description={t('memberLogin.subtitle')}>
                  <SwitchRow
                    name="memberLogin.personalIdPassword"
                    label={t('memberLogin.personalIdPasswordLabel')}
                    description={t('memberLogin.personalIdPasswordDescription')}
                  />
                </SectionCard>

                <SectionCard title={t('reception.title')} description={t('reception.subtitle')}>
                  <SwitchRow
                    name="reception.cardDesk"
                    label={t('reception.cardDeskLabel')}
                    description={t('reception.cardDeskDescription')}
                  />
                </SectionCard>
              </>
            ) : null}

            {section === 'staff' ? (
              <>
                <SectionCard
                  title={t('staff.columns.title')}
                  description={t('staff.columns.subtitle')}
                >
                  <div {...stylex.props(styles.switchList)}>
                    {STAFF_COLUMN_FIELDS.map((field) => (
                      <SwitchRow
                        key={field}
                        name={`staffDirectory.${field}`}
                        label={t(`staff.fields.${field}`)}
                      />
                    ))}
                  </div>
                </SectionCard>
                <SectionCard
                  title={t('staff.sections.title')}
                  description={t('staff.sections.subtitle')}
                >
                  <div {...stylex.props(styles.switchList)}>
                    {STAFF_SECTION_FIELDS.map((field) => (
                      <SwitchRow
                        key={field}
                        name={`staffDirectory.${field}`}
                        label={t(`staff.fields.${field}`)}
                      />
                    ))}
                  </div>
                </SectionCard>
              </>
            ) : null}

            {section === 'reports' ? (
              <>
                {groupReportsBySegment(reportCatalog.reports, reportCatalog.segments).map(
                  (group) => (
                    <SectionCard
                      key={group.segment}
                      title={group.label}
                      description={t(`reports.groupHints.${group.segment}`)}
                    >
                      <div {...stylex.props(styles.switchList)}>
                        {group.reports.map((report) => (
                          <SwitchRow
                            key={report.key}
                            name={`reports.${report.key as ReportToggle}`}
                            label={report.name}
                            // The purpose is what a gym decides by — "Refunds detail" alone
                            // does not say whether it is the one they need.
                            description={report.description}
                          />
                        ))}
                      </div>
                    </SectionCard>
                  ),
                )}
              </>
            ) : null}

            {section === 'invoice' ? (
              <SectionCard title={t('invoice.title')} description={t('invoice.subtitle')}>
                <div {...stylex.props(styles.stack5col)}>
                  <div {...stylex.props(styles.grid2)}>
                    <TextField
                      name="invoice.prefix"
                      label={t('invoice.prefixLabel')}
                      autoComplete="off"
                    />
                    <NumberField
                      name="invoice.startNumber"
                      label={t('invoice.startNumberLabel')}
                      min={1}
                      max={1_000_000_000}
                      step={1}
                    />
                  </div>
                  <SelectField
                    name="invoice.format"
                    label={t('invoice.formatLabel')}
                    options={invoiceNumberFormatSchema.options.map((opt) => ({
                      value: opt,
                      label: t(`invoiceFormat.${opt}`),
                    }))}
                  />
                  {/* The worked example moved out of the field's `hint`: that slot
                      is a string, and this is a rendered sample of the numbering
                      scheme, not a sentence about it. */}
                  <InvoiceHint />
                </div>
              </SectionCard>
            ) : null}

            {section === 'receipt' ? (
              <SectionCard title={t('receipt.title')} description={t('receipt.subtitle')}>
                <div {...stylex.props(styles.switchList)}>
                  <SwitchRow
                    name="receipt.emailEnabled"
                    label={t('receipt.emailEnabledLabel')}
                    description={t('receipt.emailEnabledDesc')}
                  />
                  <SwitchRow
                    name="receipt.printEnabled"
                    label={t('receipt.printEnabledLabel')}
                    description={t('receipt.printEnabledDesc')}
                  />
                </div>
              </SectionCard>
            ) : null}

            {section === 'permissions' ? (
              // The only section that is not a single `SectionCard`: it is a rail
              // and a panel, each a card, so it brings its own heading.
              <RolePermissionsSection staffCountByRole={staffCountByRole} />
            ) : null}

            {section === 'locations' ? (
              <SectionCard title={t('locations.title')} description={t('locations.subtitle')}>
                <div {...stylex.props(styles.stack4)}>
                  <LocationNames locations={locations} />
                  <p {...stylex.props(styles.cardDesc)}>{t('locations.description')}</p>
                  <div>
                    <ButtonLink
                      href="/locations"
                      variant="primary"
                      size="inline"
                      label={t('locations.cta')}
                    />
                  </div>
                </div>
              </SectionCard>
            ) : null}
            <SaveBar />
          </Form>

          {section === 'payments' ? (
            <SectionCard title={t('payments.title')} description={t('payments.subtitle')}>
              <PaymentMethodsSection initial={paymentMethods} />
            </SectionCard>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Map the API settings shape onto the flat form values (nullable senders → ''). */
/** Two stored colours are the same, `null` (the default) included; case-insensitive. */
function sameColor(a: string | null, b: string | null): boolean {
  return (a?.toLowerCase() ?? null) === (b?.toLowerCase() ?? null);
}

function toFormValues(settings: GymSettings): SettingsFormValues {
  return {
    brand: {
      name: settings.brand.name,
      logoUrl: settings.brand.logoUrl,
    },
    // Optional-chained: an API older than the field sends no `console` block.
    console: { primaryColor: settings.console?.primaryColor ?? null },
    syncMemberPortal: sameColor(
      settings.console?.primaryColor ?? null,
      settings.memberPortal.primaryColor,
    ),
    business: {
      address: settings.business.address ?? '',
      phone: settings.business.phone ?? '',
      email: settings.business.email ?? '',
      website: settings.business.website ?? '',
    },
    locale: {
      currency: settings.locale.currency,
      timezone: settings.locale.timezone,
    },
    hours: settings.hours,
    memberIntake: {
      name: settings.memberIntake.name,
      surname: settings.memberIntake.surname,
      email: settings.memberIntake.email,
      phone: settings.memberIntake.phone,
      gender: settings.memberIntake.gender,
      dateOfBirth: settings.memberIntake.dateOfBirth,
      startDate: settings.memberIntake.startDate,
      personalId: settings.memberIntake.personalId,
      address: settings.memberIntake.address,
      emergencyContact: settings.memberIntake.emergencyContact,
      membershipPlan: settings.memberIntake.membershipPlan,
      paymentMethod: settings.memberIntake.paymentMethod,
      medicalNotes: settings.memberIntake.medicalNotes,
    },
    startDatePolicy: {
      maxDaysAhead: settings.startDatePolicy.maxDaysAhead,
      allowPast: settings.startDatePolicy.allowPast,
    },
    freeAccount: {
      enabled: settings.freeAccount.enabled,
      name: settings.freeAccount.name,
      description: settings.freeAccount.description,
    },
    memberLogin: { personalIdPassword: settings.memberLogin.personalIdPassword },
    reception: { cardDesk: settings.reception.cardDesk },
    staffDirectory: settings.staffDirectory,
    reports: settings.reports,
    invoice: {
      prefix: settings.invoice.prefix,
      startNumber: settings.invoice.startNumber,
      format: settings.invoice.format,
    },
    receipt: {
      emailEnabled: settings.receipt.emailEnabled,
      printEnabled: settings.receipt.printEnabled,
    },
    permissions: permissionsFormDefaults(settings.permissions),
  };
}

/** The sticky section-picker rail — the active tab paints the brand gradient. */
function SectionRail({
  section,
  onSelect,
}: {
  section: SectionKey;
  onSelect: (next: SectionKey) => void;
}) {
  const t = useTranslations('admin.settings');
  return (
    <div {...stylex.props(styles.railWrap)}>
      <Card padding="none" xstyle={styles.railCard}>
        <div {...stylex.props(styles.railList)}>
          {SECTIONS.map((item) => {
            const active = section === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelect(item.key)}
                aria-current={active ? 'page' : undefined}
                {...stylex.props(
                  styles.railBtn,
                  active ? styles.railBtnActive : styles.railBtnInactive,
                )}
              >
                <Icon name={item.icon} {...stylex.props(styles.railIcon)} sw={2} />
                <span {...stylex.props(styles.railLabel)}>{t(`sections.${item.key}`)}</span>
              </button>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

/** A titled settings card — the surface each rail section renders into. */
function SectionCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card padding="none" xstyle={styles.card}>
      <h3 {...stylex.props(styles.cardTitle)}>{title}</h3>
      <p {...stylex.props(styles.cardDesc)}>{description}</p>
      {children}
    </Card>
  );
}

/**
 * A labelled boolean toggle row, bound to the form by `name` through a
 * `Controller`. The kit {@link Switch} already lays out the whole row — label
 * and description on the left, the track on the right — so the text goes
 * THROUGH it, never next to it: a second copy rendered alongside used to
 * overlap the switch's own label on every settings toggle. The shell style
 * only dresses the row as a settings card.
 */
function SwitchRow({
  name,
  label,
  description,
  disabled = false,
}: {
  name: BoolFieldName;
  label: string;
  description?: string;
  /** Inert, for a switch that only means something while another one is on. */
  disabled?: boolean;
}) {
  const { control } = useFormContext<SettingsFormValues>();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Switch
          checked={Boolean(field.value)}
          onChange={field.onChange}
          label={label}
          description={description}
          disabled={disabled}
          xstyle={styles.switchShell}
        />
      )}
    />
  );
}

/**
 * The start-date window: how far ahead a membership may be scheduled to begin,
 * and whether a past date is accepted at all.
 *
 * SUBORDINATE TO THE TOGGLE ABOVE IT. The window bounds a picker that only
 * exists while `memberIntake.startDate` is on, so with the field off these
 * controls govern nothing — and a live input that changes nothing is worse than
 * no input, because it invites a gym to "configure" something it has switched
 * off. So the card dims and its controls go inert, with a line saying which
 * switch brings them back. The VALUES survive: the form still submits them, so
 * turning the field off and on again returns the window the gym had set.
 *
 * `0` gets its own sentence. Every other number in this form means "less of the
 * thing", and a zero cutoff / zero cap does mean "no limit" elsewhere here — but
 * zero days ahead means *today only*, which is the opposite of unlimited. Left
 * unexplained it reads as "disabled", so the meaning is rendered under the input
 * rather than left to the reader to guess at.
 */
function StartDatePolicyCard() {
  const t = useTranslations('admin.settings');
  const { control } = useFormContext<SettingsFormValues>();
  const enabled = useWatch({ control, name: 'memberIntake.startDate' });
  const maxDaysAhead = useWatch({ control, name: 'startDatePolicy.maxDaysAhead' });
  // An in-flight edit ('' or a half-typed value) parses to NaN; fall back to the
  // "today only" wording rather than rendering "NaN days out".
  const days = Number.isFinite(maxDaysAhead) ? Math.trunc(maxDaysAhead) : 0;

  return (
    <div {...stylex.props(!enabled && styles.policyOff)}>
      <SectionCard title={t('startDatePolicy.title')} description={t('startDatePolicy.subtitle')}>
        <div {...stylex.props(styles.stack4)}>
          {!enabled ? (
            <p {...stylex.props(styles.policyHint)}>{t('startDatePolicy.disabledHint')}</p>
          ) : null}
          <div {...stylex.props(styles.maxXs, styles.stack2)}>
            <NumberField
              name="startDatePolicy.maxDaysAhead"
              label={t('startDatePolicy.maxDaysAheadLabel')}
              hint={t('startDatePolicy.maxDaysAheadHint')}
              min={0}
              max={MAX_START_DATE_DAYS_AHEAD}
              step={1}
              disabled={!enabled}
            />
            <p {...stylex.props(styles.policyNote)}>
              {days <= 0
                ? t('startDatePolicy.maxDaysAheadToday')
                : t('startDatePolicy.maxDaysAheadDays', { days })}
            </p>
          </div>
          <SwitchRow
            name="startDatePolicy.allowPast"
            label={t('startDatePolicy.allowPastLabel')}
            description={t('startDatePolicy.allowPastDesc')}
            disabled={!enabled}
          />
        </div>
      </SectionCard>
    </div>
  );
}

/**
 * The logo uploader. Bytes go straight to R2 via a presigned PUT (after a
 * client-side type / size / width check), the API finalises them into a public
 * URL, and that URL is written into the form (marked dirty) so the next Save keeps
 * it. Removing a logo clears the form value; the removal persists on Save.
 */
function LogoField() {
  const t = useTranslations('admin.settings');
  const { control, setValue, formState } = useFormContext<SettingsFormValues>();
  const logoUrl = useWatch({ control, name: 'brand.logoUrl' });
  const name = useWatch({ control, name: 'brand.name' });
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function resetFileInput(): void {
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function onLogoChange(event: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploadError(null);

    if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) {
      setUploadError(t('logo.errorType'));
      resetFileInput();
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setUploadError(t('logo.errorSize'));
      resetFileInput();
      return;
    }

    // Reject an over-wide logo *before* fetching a signed URL.
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file);
        const { width } = bitmap;
        bitmap.close();
        if (width > GYM_LOGO_MAX_WIDTH) {
          setUploadError(t('logo.errorWidth', { width, max: GYM_LOGO_MAX_WIDTH }));
          resetFileInput();
          return;
        }
      } catch {
        setUploadError(t('logo.errorRead'));
        resetFileInput();
        return;
      }
    }

    setUploading(true);
    try {
      const signed = await requestLogoUploadAction({
        contentType: file.type,
        contentLength: file.size,
        fileName: file.name,
      });
      if (!signed.ok) {
        setUploadError(signed.error);
        return;
      }
      const put = await fetch(signed.data.url, {
        method: 'PUT',
        headers: { 'content-type': signed.data.contentType },
        body: file,
      });
      if (!put.ok) {
        setUploadError(t('logo.errorUpload', { status: put.status }));
        return;
      }
      const finalized = await finalizeGymLogoAction(signed.data.key);
      if (!finalized.ok) {
        setUploadError(finalized.error);
        return;
      }
      setValue('brand.logoUrl', finalized.data.logoUrl, { shouldDirty: true });
    } catch {
      setUploadError(t('logo.errorNetwork'));
    } finally {
      setUploading(false);
      resetFileInput();
    }
  }

  const disabled = uploading || formState.isSubmitting;

  return (
    <div {...stylex.props(styles.stack2)}>
      <span {...stylex.props(styles.fieldLabel)}>{t('logo.label')}</span>
      <div {...stylex.props(styles.logoRow)}>
        {logoUrl ? (
          <img
            src={logoUrl}
            alt={t('logo.alt', { name: name || t('logo.fallbackName') })}
            {...stylex.props(styles.logoImg)}
          />
        ) : (
          <span {...stylex.props(styles.logoNone)}>{t('logo.none')}</span>
        )}
        <div {...stylex.props(styles.logoControls)}>
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED_IMAGE_TYPES.join(',')}
            onChange={(event) => void onLogoChange(event)}
            disabled={disabled}
            {...stylex.props(styles.fileInput)}
          />
          <div {...stylex.props(styles.logoHintRow)}>
            <span>
              {uploading ? t('logo.uploading') : t('logo.hint', { max: GYM_LOGO_MAX_WIDTH })}
            </span>
            {logoUrl && !uploading ? (
              <button
                type="button"
                onClick={() => setValue('brand.logoUrl', null, { shouldDirty: true })}
                {...stylex.props(styles.removeBtn)}
              >
                {t('logo.remove')}
              </button>
            ) : null}
          </div>
        </div>
      </div>
      {uploadError ? (
        <p role="alert" {...stylex.props(styles.uploadError)}>
          {uploadError}
        </p>
      ) : null}
    </div>
  );
}

/**
 * This browser's own IANA zone, or `null` when the runtime will not name one.
 *
 * Resolved after mount rather than during render: the server render has no device
 * to ask (it would answer with the *server's* zone), and a value that differs
 * between the two renders is a hydration mismatch.
 */
function useDeviceTimeZone(): string | null {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    try {
      const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
      setZone(resolved && isValidTimeZone(resolved) ? resolved : null);
    } catch {
      setZone(null);
    }
  }, []);
  return zone;
}

/**
 * The gym's time zone.
 *
 * The IANA database has ~430 zones, and a flat alphabetical list of them is a
 * scroll from `Africa/Abidjan` to wherever the gym actually is. So the picker
 * opens on a short **Suggested** group — this computer's zone, the gym's saved
 * one, the platform default, and the handful this console is actually used from —
 * with the complete list still underneath for everyone else. A one-click "use
 * where you are now" sits below the field while the two differ.
 *
 * The device zone is a suggestion, never an override. The zone every displayed
 * time is rendered in belongs to the *gym*, not to whichever staff laptop is
 * signed in — a manager opening the console from another country must not silently
 * re-stamp the class schedule. So it is offered and the choice stays explicit.
 */
function TimeZoneField({ options, stored }: { options: string[]; stored: string }) {
  const t = useTranslations('admin.settings');
  const { control, setValue } = useFormContext<SettingsFormValues>();
  const current = useWatch({ control, name: 'locale.timezone' });
  const device = useDeviceTimeZone();

  // Keyed off `stored`, not the live field value: the shortlist must not reshuffle
  // under the cursor while the select is open and the user is changing zones.
  const suggested = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const tz of [device, stored, DEFAULT_TIMEZONE, ...COMMON_TIMEZONES]) {
      if (!tz || seen.has(tz) || !isValidTimeZone(tz)) continue;
      seen.add(tz);
      out.push(tz);
    }
    return out;
  }, [device, stored]);

  // A zone the browser reports but `Intl.supportedValuesOf` omits still has to be
  // selectable, or the shortcut would set a value with no matching option.
  const list = useMemo(() => (device ? withCurrent(options, device) : options), [options, device]);

  return (
    <div {...stylex.props(styles.spanTwo, styles.stack2)}>
      <SelectField
        name="locale.timezone"
        label={t('general.timezone')}
        hint={t('general.timezoneHint')}
        options={[
          {
            label: t('general.timezoneSuggested'),
            options: suggested.map((tz) => ({ value: tz, label: tz })),
          },
          {
            label: t('general.timezoneAll'),
            options: list.map((tz) => ({ value: tz, label: tz })),
          },
        ]}
      />
      {device && device !== current ? (
        <div>
          <button
            type="button"
            onClick={() => setValue('locale.timezone', device, { shouldDirty: true })}
            {...stylex.props(styles.deviceZoneBtn)}
          >
            {t('general.useDeviceTimezone', { zone: device })}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The Locations card's inline rename list: one row per branch, each a name box and
 * a Save that is live only while the name differs from the stored one.
 *
 * Deliberately outside the settings `useZodForm` — a branch name is a
 * `PATCH /admin/locations/:id`, not part of `PATCH /gyms/settings`, so renaming
 * here must not arm the settings save bar (and its Save button is a `type="button"`,
 * since the whole page already sits inside one form). Everything else about a
 * branch — address, hours, photo, status — stays in the full locations manager.
 */
function LocationNames({ locations }: { locations: AdminLocationRow[] }) {
  const t = useTranslations('admin.settings');
  const router = useRouter();
  const { toast } = useToast();
  // Saved names start from the server payload and advance only on a confirmed
  // rename, so each row can tell "edited" from "already stored".
  const [saved, setSaved] = useState<Record<string, string>>(() =>
    Object.fromEntries(locations.map((location) => [location.id, location.name])),
  );
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(locations.map((location) => [location.id, location.name])),
  );
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [errorId, setErrorId] = useState<string | null>(null);

  if (locations.length === 0) {
    return <p {...stylex.props(styles.cardDesc)}>{t('locations.empty')}</p>;
  }

  async function rename(id: string): Promise<void> {
    const next = (drafts[id] ?? '').trim();
    if (!next || next === saved[id]) return;
    setPendingId(id);
    setErrorId(null);
    try {
      const result = await renameLocationAction(id, next);
      if (result.ok) {
        setSaved((current) => ({ ...current, [id]: result.data.name }));
        setDrafts((current) => ({ ...current, [id]: result.data.name }));
        toast(t('locations.renamed', { name: result.data.name }), {
          tone: 'success',
          icon: 'check',
        });
        router.refresh();
      } else {
        setErrorId(id);
        toast(result.error, { tone: 'danger', icon: 'info' });
      }
    } finally {
      setPendingId(null);
    }
  }

  return (
    <div {...stylex.props(styles.stack2)}>
      {locations.map((location) => {
        const draft = drafts[location.id] ?? '';
        const dirty = draft.trim() !== saved[location.id] && draft.trim().length > 0;
        const pending = pendingId === location.id;
        return (
          <div key={location.id} {...stylex.props(styles.locationRow)}>
            <input
              type="text"
              value={draft}
              maxLength={120}
              aria-label={t('locations.nameAria', { name: saved[location.id] ?? location.name })}
              onChange={(event) =>
                setDrafts((current) => ({ ...current, [location.id]: event.target.value }))
              }
              // Enter saves the row instead of submitting the settings form around it.
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                if (dirty && !pending) void rename(location.id);
              }}
              disabled={pending}
              {...stylex.props(styles.locationInput)}
            />
            {location.status === 'INACTIVE' ? (
              <span {...stylex.props(styles.locationInactive)}>{t('locations.inactive')}</span>
            ) : null}
            <Button
              variant="secondary"
              size="inline"
              type="button"
              onClick={() => void rename(location.id)}
              disabled={!dirty || pending}
              icon={<Icon name="check" {...stylex.props(styles.kitGlyph)} />}
              label={pending ? t('locations.renaming') : t('locations.rename')}
            />
            {location.address ? (
              <p {...stylex.props(styles.locationMeta)}>{location.address}</p>
            ) : null}
            {errorId === location.id ? (
              <p role="alert" {...stylex.props(styles.locationError)}>
                {t('locations.renameFailed')}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** One weekday's opening-hours row: an Open switch, time range, and inline error. */
function DayRow({ day }: { day: Weekday }) {
  const t = useTranslations('admin.settings');
  const {
    register,
    control,
    formState: { errors },
  } = useFormContext<SettingsFormValues>();
  const closed = useWatch({ control, name: `hours.${day}.closed` });
  const closeError = fieldErrorText(errors, `hours.${day}.close`);
  const label = t(`weekday.${day}`);

  return (
    <div {...stylex.props(styles.dayRow)}>
      <div {...stylex.props(styles.dayInner)}>
        <span
          {...stylex.props(styles.dayLabel, closed ? styles.dayLabelClosed : styles.dayLabelOpen)}
        >
          {label}
        </span>
        {closed ? (
          <span {...stylex.props(styles.closedText)}>{t('hours.closed')}</span>
        ) : (
          <div {...stylex.props(styles.timeRange)}>
            <input
              type="time"
              aria-label={t('hours.openAria', { day: label })}
              {...register(`hours.${day}.open`)}
              {...stylex.props(styles.timeInput)}
            />
            <span {...stylex.props(styles.timeDash)}>-</span>
            <input
              type="time"
              aria-label={t('hours.closeAria', { day: label })}
              {...register(`hours.${day}.close`)}
              {...stylex.props(styles.timeInput)}
            />
          </div>
        )}
        <div {...stylex.props(styles.toggleWrap)}>
          <span {...stylex.props(styles.toggleLabel)}>{t('hours.open')}</span>
          <Controller
            control={control}
            name={`hours.${day}.closed`}
            render={({ field }) => (
              <Switch
                checked={!field.value}
                onChange={(open) => field.onChange(!open)}
                label={t('hours.toggleAria', { day: label })}
                // The row already says "open" next to the track; the per-day
                // label is for screen readers, not a second visible caption.
                hideLabel
              />
            )}
          />
        </div>
      </div>
      {closeError ? <p {...stylex.props(styles.dayError)}>{closeError}</p> : null}
    </div>
  );
}

/**
 * A live sample invoice number, reflecting the chosen prefix + format.
 *
 * Built with the API's own {@link formatInvoiceNumber} rather than a copy of the rule,
 * so the sample shown here is the reference the next invoice is actually stamped with.
 */
function InvoiceHint() {
  const t = useTranslations('admin.settings');
  const { control } = useFormContext<SettingsFormValues>();
  const prefix = useWatch({ control, name: 'invoice.prefix' });
  const start = useWatch({ control, name: 'invoice.startNumber' });
  const format = useWatch({ control, name: 'invoice.format' });
  const seq = Number.isFinite(start) ? Math.trunc(start) : 0;
  const sample = formatInvoiceNumber(new Date().getFullYear(), seq, {
    prefix: prefix ?? '',
    format,
  });
  return <>{t('invoice.preview', { sample })}</>;
}

/** The sticky "unsaved changes" bar — appears on any edit, gone once saved/reset. */
function SaveBar() {
  const t = useTranslations('admin.settings');
  const {
    reset,
    formState: { isDirty, isSubmitting },
  } = useFormContext<SettingsFormValues>();
  return (
    <div
      // Kept mounted for the fade transition; `inert` while hidden so its
      // controls are neither focusable nor announced until there are changes.
      inert={!isDirty}
      aria-hidden={!isDirty}
      {...stylex.props(styles.saveBar, isDirty ? styles.saveBarVisible : styles.saveBarHidden)}
    >
      <div {...stylex.props(styles.saveBarInner)}>
        <span {...stylex.props(styles.pingWrap)}>
          <span {...stylex.props(styles.pingEcho)} />
          <span {...stylex.props(styles.pingDot)} />
        </span>
        <span {...stylex.props(styles.saveBarText)}>{t('saveBar.unsaved')}</span>
        <div {...stylex.props(styles.saveBarDivider)} />
        <button
          type="button"
          onClick={() => reset()}
          disabled={isSubmitting}
          {...stylex.props(styles.discardBtn)}
        >
          {t('saveBar.discard')}
        </button>
        <Button
          variant="primary"
          size="inline"
          type="submit"
          disabled={isSubmitting}
          icon={<Icon name="check" {...stylex.props(styles.kitGlyph)} />}
          label={isSubmitting ? t('saveBar.saving') : t('saveBar.save')}
        />
      </div>
    </div>
  );
}
