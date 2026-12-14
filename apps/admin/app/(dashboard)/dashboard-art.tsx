import type { CSSProperties } from 'react';

/** Decorative dark renders, named exactly as in the read-only design project. */
export const ART_SRC = {
  'c-badge': '/dashboard-art/c-badge.png',
  'c-bag': '/dashboard-art/c-bag.png',
  'c-banknotes': '/dashboard-art/c-banknotes.png',
  'c-barbell': '/dashboard-art/c-barbell.png',
  'c-bell': '/dashboard-art/c-bell.png',
  'c-calendar': '/dashboard-art/c-calendar.png',
  'c-cardsfan': '/dashboard-art/c-cardsfan.png',
  'c-classes': '/dashboard-art/c-classes.png',
  'c-clipboard': '/dashboard-art/c-clipboard.png',
  'c-coins': '/dashboard-art/c-coins.png',
  'c-cone': '/dashboard-art/c-cone.png',
  'c-door': '/dashboard-art/c-door.png',
  'c-dumbbells': '/dashboard-art/c-dumbbells.png',
  'c-gauge': '/dashboard-art/c-gauge.png',
  'c-gloves': '/dashboard-art/c-gloves.png',
  'c-gymbag': '/dashboard-art/c-gymbag.png',
  'c-magnet': '/dashboard-art/c-magnet.png',
  'c-mappin': '/dashboard-art/c-mappin.png',
  'c-medal': '/dashboard-art/c-medal.png',
  'c-members': '/dashboard-art/c-members.png',
  'c-metronome': '/dashboard-art/c-metronome.png',
  'c-parcel': '/dashboard-art/c-parcel.png',
  'c-phonepay': '/dashboard-art/c-phonepay.png',
  'c-rope': '/dashboard-art/c-rope.png',
  'c-shaker': '/dashboard-art/c-shaker.png',
  'c-staff': '/dashboard-art/c-staff.png',
  'c-telescope': '/dashboard-art/c-telescope.png',
  'c-terminal': '/dashboard-art/c-terminal.png',
  'c-tickets': '/dashboard-art/c-tickets.png',
  'c-turnstile': '/dashboard-art/c-turnstile.png',
  'c-wallclock': '/dashboard-art/c-wallclock.png',
  'c-wallet': '/dashboard-art/c-wallet.png',
  'c-wristband': '/dashboard-art/c-wristband.png',
} as const;
export type DashboardArtName = keyof typeof ART_SRC;

export interface DashboardArtProps {
  name: DashboardArtName;
  /** Optional positioning; the default occupies a 76px square. */
  style?: CSSProperties;
  className?: string;
  fade?: boolean;
}

export function DashboardArt({ name, style, className, fade = false }: DashboardArtProps) {
  const basePath = process.env.NEXT_PUBLIC_ADMIN_BASE_PATH ?? '/admin';
  const mask = fade ? 'linear-gradient(to left, black 45%, transparent 100%)' : undefined;
  return (
    // These small palette PNGs are already optimised, and need their black background for screen blending.
    <img
      src={`${basePath}${ART_SRC[name]}`}
      alt=""
      aria-hidden="true"
      draggable={false}
      data-dashboard-art
      className={className}
      width={76}
      height={76}
      style={{
        objectFit: 'contain',
        pointerEvents: 'none',
        userSelect: 'none',
        mixBlendMode: 'screen',
        maskImage: mask,
        WebkitMaskImage: mask,
        ...style,
      }}
    />
  );
}
export { DashboardArt as Art };
