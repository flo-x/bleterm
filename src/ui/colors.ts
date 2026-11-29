const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
/** DashIO's default colour; invisible on the terminal's dark background, so shown as default text. */
const DEFAULT_ALIASES = new Set(["black", "#000", "#000000"]);

/** Named colours whose CSS values are too dark or harsh on the terminal background. */
const DARK_BACKGROUND_PALETTE: Record<string, string> = {
  red: "#ff6b6b",
  green: "#5fd068",
  lime: "#a6f05a",
  blue: "#5c9dff",
  navy: "#7f8cff",
  yellow: "#f2d64b",
  orange: "#ffa94d",
  purple: "#c58cff",
  magenta: "#ff79e1",
  fuchsia: "#ff79e1",
  cyan: "#56d8e8",
  aqua: "#56d8e8",
  teal: "#3cc4b4",
  maroon: "#e0707a",
  olive: "#c9c25a",
  brown: "#d09a6a",
  pink: "#ffa0c8",
  gray: "#a0a8b3",
  grey: "#a0a8b3",
  white: "#ffffff",
};

/**
 * Maps a DashIO colour to a CSS colour, or undefined for the default text colour.
 * Hex codes are used as given; names go through the dark-background palette, then CSS.
 */
export function cssColor(color: string | undefined): string | undefined {
  const c = color?.trim().toLowerCase();
  if (!c || DEFAULT_ALIASES.has(c)) return undefined;
  if (HEX.test(c)) return c;
  if (DARK_BACKGROUND_PALETTE[c]) return DARK_BACKGROUND_PALETTE[c];
  if (/^[a-z]+$/.test(c) && typeof CSS !== "undefined" && CSS.supports("color", c)) return c;
  return undefined;
}
