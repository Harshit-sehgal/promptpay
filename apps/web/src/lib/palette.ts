/**
 * Homepage background palettes: the data, the storage rules and the pre-paint
 * bootstrap. Values come from the redesign spec's "Palettes" table.
 */

export type PaletteId = 'warm' | 'midnight' | 'graphite';

export interface Palette {
  id: PaletteId;
  label: string;
  /** Dark palettes set color-scheme: dark and the .dark class dashboards use. */
  dark: boolean;
  page: string;
  /** The four colour-field colours. */
  c: [string, string, string, string];
  fieldOpacity: number;
  ink: string;
  copy: string;
  quiet: string;
  /**
   * Muted text on the non-home public and auth pages: lighter than copy where a
   * value still clears 4.5:1 over the half-strength page fields (two
   * overlapping, bare or under glass); otherwise copy itself.
   */
  muted: string;
  /** Space-separated rgb() form: the contrast test parses it. */
  glass: string;
}

/* One light theme ("Sunny": Apple-style daylight greys with a single blue) and its dark twin. The ids stay 'warm' and 'midnight' so
   stored choices, the bootstrap and the .dark toggle keep working; a visitor
   who stored a retired palette falls back to the system default. */
export const PALETTES: readonly Palette[] = [
  {
    id: 'warm',
    label: 'Sunny',
    dark: false,
    page: '#f5f5f7',
    c: ['#fbe27c', '#cfe2ff', '#ff8a7a', '#d4ecdd'],
    fieldOpacity: 0.7,
    ink: '#1d1d1f',
    copy: '#424245',
    quiet: '#6e6e73',
    muted: '#424245',
    glass: 'rgb(255 255 255 / .55)',
  },
  {
    id: 'midnight',
    label: 'Midnight',
    dark: true,
    page: '#141722',
    c: ['#f5b72f', '#3d8bfd', '#ff7a59', '#2bbf8a'],
    fieldOpacity: 0.42,
    ink: '#fdf8ec',
    copy: '#dcdee6',
    quiet: '#b8bbc7',
    muted: '#dcdee6',
    glass: 'rgb(30 34 48 / .62)',
  },
  /* Apple's dark appearance: a true black page, #1c1c1e surfaces, the iOS
     dark system colours for the fields and one blue for actions. */
  {
    id: 'graphite',
    label: 'Graphite',
    dark: true,
    page: '#000000',
    c: ['#ffd60a', '#0a84ff', '#ff453a', '#30d158'],
    fieldOpacity: 0.38,
    ink: '#f5f5f7',
    copy: '#d1d1d6',
    quiet: '#a1a1a6',
    muted: '#d1d1d6',
    glass: 'rgb(28 28 30 / .62)',
  },
];

/** The dark palette a visitor gets from the system setting before choosing one. */
export const SYSTEM_DARK_ID: PaletteId = 'graphite';

const DARK_IDS: readonly PaletteId[] = PALETTES.filter((p) => p.dark).map((p) => p.id);

export const PALETTE_STORAGE_KEY = 'ateva-palette';
/** The retired light/dark toggle's key, read once to migrate `dark` to Midnight. */
export const LEGACY_THEME_KEY = 'ateva-landing-theme';

export function isPaletteId(v: unknown): v is PaletteId {
  return PALETTES.some((p) => p.id === v);
}

/**
 * Picks the palette for this visit. `chosen` is false when the result is only
 * the system default. Also migrates a legacy `dark` choice to Midnight, once.
 * Never throws: unreadable storage falls back to the system default.
 */
export function resolvePalette(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
  prefersDark: boolean,
): { id: PaletteId; chosen: boolean } {
  const system: { id: PaletteId; chosen: boolean } = {
    id: prefersDark ? SYSTEM_DARK_ID : 'warm',
    chosen: false,
  };
  try {
    const stored = storage?.getItem(PALETTE_STORAGE_KEY) ?? null;
    if (isPaletteId(stored)) return { id: stored, chosen: true };
    if (stored === null && storage?.getItem(LEGACY_THEME_KEY) === 'dark') {
      try {
        storage.setItem(PALETTE_STORAGE_KEY, 'midnight');
        storage.removeItem(LEGACY_THEME_KEY);
      } catch {
        // The migration is best effort; Midnight still applies for this visit.
      }
      return { id: 'midnight', chosen: true };
    }
  } catch {
    // Storage is blocked or throws: use the system default.
  }
  return system;
}

export function applyPalette(id: PaletteId, root: HTMLElement = document.documentElement): void {
  root.dataset.palette = id;
  root.classList.toggle('dark', DARK_IDS.includes(id));
}

/**
 * Runs before first paint (inlined in the root layout), so it cannot import:
 * it repeats resolvePalette + applyPalette. Keep the two in step; the parity
 * test in palette.test.ts compares them case by case.
 */
export const paletteBootstrapScript = `
(() => {
  const root = document.documentElement;
  try {
    const ids = ${JSON.stringify(PALETTES.map((p) => p.id))};
    const darkIds = ${JSON.stringify(DARK_IDS)};
    const dark = !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    let id = dark ? '${SYSTEM_DARK_ID}' : 'warm';
    try {
      const s = window.localStorage;
      const stored = s.getItem('${PALETTE_STORAGE_KEY}');
      if (ids.includes(stored)) {
        id = stored;
      } else if (stored === null && s.getItem('${LEGACY_THEME_KEY}') === 'dark') {
        id = 'midnight';
        try {
          s.setItem('${PALETTE_STORAGE_KEY}', 'midnight');
          s.removeItem('${LEGACY_THEME_KEY}');
        } catch {}
      }
    } catch {}
    root.dataset.palette = id;
    root.classList.toggle('dark', darkIds.includes(id));
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      root.dataset.motion = 'enabled';
    }
  } catch {
    root.dataset.palette = 'warm';
    root.classList.remove('dark');
  }
})();
`;
