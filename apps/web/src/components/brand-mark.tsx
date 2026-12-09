/**
 * The Ateva logo mark: an "A" folded from one ribbon. The left leg curls back
 * on itself, and the fold shows the ribbon's underside.
 *
 * This is the only copy of the mark in components. It used to be inlined per
 * page, and the old WaitLayer letter badge survived the rename on fifteen pages
 * because a grep for the name could not find a bare letter. One component, one
 * mark.
 *
 * The face uses `currentColor`, so the mark works on any surface. The underside
 * takes the active palette's accent (`--focal`): blue on Warm and Graphite,
 * amber on Midnight. `public/favicon.svg` and the OpenGraph card repeat these
 * paths with fixed colours.
 */
export const BRAND_MARK_FACE =
  'M3.2 19 L10.2 6.9 C11 5.3 13 5.3 13.8 6.9 L21 19 L16.4 19 L12.9 12.2 C12.5 11.5 11.9 11.6 11.6 12.4 C10.4 14.9 9.2 17 7.7 19 Z';
export const BRAND_MARK_FOLD =
  'M5.3 15.4 C7 13.2 9.3 11.6 10.9 11.9 C11.4 12 11.7 12.3 11.6 12.4 C11.4 12.8 11.2 13.2 11 13.6 C9.2 13.1 7 14.4 4.75 16.35 Z';

export function BrandMark({ size = 17, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="2.6 4.6 19 15"
      aria-hidden="true"
      className={className}
      focusable="false"
    >
      <path d={BRAND_MARK_FACE} fill="currentColor" />
      <path d={BRAND_MARK_FOLD} style={{ fill: 'var(--focal, #2997ff)' }} />
    </svg>
  );
}
