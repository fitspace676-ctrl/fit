import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import localFont from 'next/font/local';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, setRequestLocale } from 'next-intl/server';
import { isLocale } from '@fit/i18n';
import { routing } from '@/src/i18n/routing';
import { ThemeProvider } from '@/src/components/theme/theme-provider';
import { THEME_COOKIE, resolveTheme, type Theme } from '@/src/lib/theme';
import { AstryxProvider } from '@/src/components/theme/astryx-provider';
import { getBrandSkin } from '@/lib/brand-skins';
import { PortalThemeScope } from '@/src/components/theme/portal-theme-scope';
import {
  getActiveGymBrand,
  getActiveGymPortalSkin,
  getActiveGymPresence,
  getActiveGymSlug,
} from '@/lib/active-gym';
import { gymMetadata, gymViewport } from '@/lib/gym-metadata';
import { SentryInit } from '../sentry-init';
import { GymNotFound } from './_components/gym-not-found';
import '../globals.css';
// Astryx component styles (layer `astryx-base`) load AFTER globals.css so the
// layer is declared last and outranks Tailwind's `tw-base` preflight — see the
// cascade note in globals.css (T11.7). A CSS `@import` inside globals.css would
// load before its own rules and invert this order, so it is imported here.
import '@astryxdesign/core/astryx.css';

/**
 * The one UI family — Noto Sans Georgian, body AND display.
 *
 * The FormaCore direction runs Georgian and Latin on the same skeleton at every
 * weight. Manrope/Archivo (the Aurora-glass pair this replaces) ship no Georgian
 * coverage, so every Georgian string fell back to a system face mid-paragraph —
 * two type systems fighting inside one heading. Noto Sans Georgian covers both
 * scripts in one variable file. The full weight range is kept: the direction
 * leans on weight for hierarchy, and headings sit at 800/900.
 *
 * Both font files live in the app's `fonts` folder (variable woff2, from Google
 * Fonts, SIL Open Font License) rather than coming from `next/font/google`: that
 * one downloads them during `next build`, and a bad answer from Google failed
 * the whole deploy.
 */
const notoGeorgian = localFont({
  src: '../fonts/noto-sans-georgian.woff2',
  weight: '100 900',
  variable: '--font-noto-georgian',
  display: 'swap',
});

/**
 * Data/mono font — JetBrains Mono (`font-mono`). Not a utility face here: the
 * direction's signature move is the giant cropped numeral (a class time, a
 * credit balance, a total), so this family carries the page's visual accent.
 */
const jetbrains = localFont({
  src: '../fonts/jetbrains-mono.woff2',
  weight: '100 800',
  variable: '--font-jetbrains',
  display: 'swap',
});

/**
 * The tab, favicon and share card name the gym this host serves, and fall back
 * to FormaCore where none is in scope (apex, `app.<root>`, a preview URL, an
 * unknown slug). Per request, like the layout itself: the tenant is the Host.
 * The lookup is the same one the layout body makes, deduped within the render.
 */
export async function generateMetadata(): Promise<Metadata> {
  return gymMetadata(await getActiveGymBrand());
}

export async function generateViewport(): Promise<Viewport> {
  return gymViewport(await getActiveGymBrand());
}

/** Pre-render every supported locale at build time. */
export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) {
    notFound();
  }
  // Opt this layout into static rendering for the resolved locale.
  setRequestLocale(locale);

  // The tenant's skin is resolved HERE, in the layout that renders `<html>`, so
  // the gym's colours are in the first painted markup rather than swapped in a
  // frame later. This layout was already per-request (it reads the theme
  // cookie), so the lookup adds one round trip and no rendering mode change. It
  // is deliberately not cached: a colour saved in the console has to be on the
  // next visit, not five minutes later. A gym that has chosen no portal colour
  // resolves to no override at all.
  //
  // The same lookup also says whether the host names a gym at all. One
  // that does not (`typo.<root>`) renders "gym not found" in place of every page
  // — here, because this is the one layout every route on the host shares. A
  // lookup that merely failed renders the page as before.
  const [messages, cookieStore, portal, presence, slug] = await Promise.all([
    getMessages(),
    cookies(),
    getActiveGymPortalSkin(),
    getActiveGymPresence(),
    getActiveGymSlug(),
  ]);

  // Seed the theme from the cookie so the painted `<html>` class matches the
  // client provider on first render — the member portal defaults to the dark
  // "Lime Block" skin until the visitor flips the header toggle.
  const theme: Theme = resolveTheme(cookieStore.get(THEME_COOKIE)?.value);

  return (
    <html
      lang={locale}
      data-theme={getBrandSkin(slug) ? theme : undefined}
      className={`${notoGeorgian.variable} ${jetbrains.variable} ${theme === 'dark' ? 'dark' : ''}`}
      suppressHydrationWarning
    >
      {/* The canvas is the theme's own body token in both modes — an ink-100
          page in light, ink-950 in dark — so the not-yet-migrated shell and the
          Astryx screens it wraps sit on one surface. */}
      <body className="min-h-screen bg-ink-100 font-sans text-ink-950 antialiased dark:bg-ink-950 dark:text-white">
        <SentryInit />
        <NextIntlClientProvider locale={locale} messages={messages}>
          <ThemeProvider initial={theme}>
            <AstryxProvider>
              {/* Inside `AstryxProvider`, never outside it: the compiled theme
                  declares its tokens on that wrapper, so an override above it
                  would be shadowed by the palette it is replacing. */}
              <PortalThemeScope colors={portal} slug={presence === 'not-found' ? null : slug}>
                {presence === 'not-found' ? <GymNotFound /> : children}
              </PortalThemeScope>
            </AstryxProvider>
          </ThemeProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
