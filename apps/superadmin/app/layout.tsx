import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import localFont from 'next/font/local';
import { Theme } from '@astryxdesign/core/theme';
import { formacoreTheme } from '@fit/astryx-theme/formacore';
import './globals.css';
// Astryx component styles load AFTER globals.css so their cascade layer is
// declared last. A CSS `@import` inside globals.css would load before its own
// rules and invert that order, so it is imported here.
import '@astryxdesign/core/astryx.css';
import { SentryInit } from './sentry-init';

/**
 * The one UI family — Noto Sans Georgian, body AND display. The same face the
 * console and the member portal wear: it covers Georgian and Latin on one
 * skeleton at every weight, so a heading that mixes them holds together.
 *
 * Both font files live in the app's `fonts` folder (variable woff2, from Google
 * Fonts, SIL Open Font License) rather than coming from `next/font/google`: that
 * one downloads them during `next build`, and a bad answer from Google failed
 * the whole deploy.
 */
const notoGeorgian = localFont({
  src: './fonts/noto-sans-georgian.woff2',
  weight: '100 900',
  variable: '--font-noto-georgian',
  display: 'swap',
});

/** Data/mono face — every id, count and timestamp in the console is set in it. */
const jetbrains = localFont({
  src: './fonts/jetbrains-mono.woff2',
  weight: '100 800',
  variable: '--font-jetbrains',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'FormaCore | SuperAdmin',
  description: 'FormaCore platform operator console.',
};

/** App-local light operator theme; tenant applications keep their own theme. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // `<Theme>` syncs `data-theme` / `data-astryx-theme` onto <html> — but only
    // in a layout effect, i.e. after hydration. The theme's tokens are `@scope`d
    // to `[data-astryx-theme="formacore"]`, so until that runs the server-rendered
    // page resolves every colour to nothing and paints on a bare white canvas.
    // Stamping both attributes here means the first paint is already themed;
    // `<Theme>` then re-applies the same values and the wrapper it renders opens
    // its own identical scope, so nothing conflicts.
    <html
      lang="en"
      data-theme="light"
      data-astryx-theme="formacore"
      className={`${notoGeorgian.variable} ${jetbrains.variable}`}
    >
      <body>
        <SentryInit />
        <Theme theme={formacoreTheme} mode="light">
          {children}
        </Theme>
      </body>
    </html>
  );
}
