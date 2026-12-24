// Simplified national flags for the countries places can belong to. Each is drawn for a given width and a height
// of 16, so calendar tiles (square on desktop, wider on phones) and a 3:2 icon (24 wide) all keep crosses and emblems in proportion.
type Flag = (width: number) => string;

const rect = (x: number, y: number, width: number, height: number, fill: string) =>
  `<rect x="${+x.toFixed(2)}" y="${+y.toFixed(2)}" width="${+width.toFixed(2)}" height="${+height.toFixed(2)}" fill="${fill}"/>`;
const columns = (...colors: string[]): Flag => (width) =>
  colors.map((color, index) => rect(index * width / colors.length, 0, width / colors.length, 16, color)).join("");
const rows = (...colors: string[]): Flag => (width) =>
  colors.map((color, index) => rect(0, index * 16 / colors.length, width, 16 / colors.length, color)).join("");
/** A cross whose vertical arm sits at `at` of the width: the middle for Britain, towards the hoist for Nordic flags. */
const cross = (width: number, at: number, thickness: number, color: string) =>
  rect(width * at - thickness / 2, 0, thickness, 16, color) + rect(0, 8 - thickness / 2, width, thickness, color);

const flags: Record<string, Flag> = {
  IT: columns("#009246", "#fff", "#ce2b37"),
  FR: columns("#002395", "#fff", "#ed2939"),
  DE: rows("#000", "#dd0000", "#ffce00"),
  NL: rows("#ae1c28", "#fff", "#21468b"),
  AT: rows("#c8102e", "#fff", "#c8102e"),
  PL: rows("#fff", "#dc143c"),
  SG: rows("#ef3340", "#fff"),
  ES: rows("#aa151b", "#f1bf00", "#f1bf00", "#aa151b"),
  // A centred white cross with arms a sixth longer than they are wide, whatever the width.
  CH: (width) => rect(0, 0, width, 16, "#da291c") + rect(width / 2 - 1.6, 3, 3.2, 10, "#fff") + rect(width / 2 - 5, 6.4, 10, 3.2, "#fff"),
  NO: (width) => rect(0, 0, width, 16, "#ba0c2f") + cross(width, 0.36, 4, "#fff") + cross(width, 0.36, 2, "#00205b"),
  AE: (width) => rows("#00732f", "#fff", "#000")(width) + rect(0, 0, width / 4, 16, "#ff0000"),
  US: (width) => rect(0, 0, width, 16, "#fff") +
    Array.from({ length: 7 }, (_, index) => rect(0, index * 32 / 13, width, 16 / 13, "#b22234")).join("") + rect(0, 0, width * 0.42, 8.6, "#3c3b6e"),
  GB: (width) => rect(0, 0, width, 16, "#012169") +
    `<path d="M0 0 ${width} 16M${width} 0 0 16" stroke="#fff" stroke-width="3"/><path d="M0 0 ${width} 16M${width} 0 0 16" stroke="#c8102e" stroke-width="1"/>` +
    cross(width, 0.5, 4, "#fff") + cross(width, 0.5, 2.4, "#c8102e"),
};

export const hasFlag = (country: string) => Object.hasOwn(flags, country);

/** A small 3:2 inline flag, or nothing for a country without a drawing. */
export const flagIcon = (country: string) => hasFlag(country)
  ? `<svg class="flag-icon" viewBox="0 0 24 16" aria-hidden="true">${flags[country](24)}</svg>` : "";

/** SVG patterns that fill a tile of the given width-to-height ratio with a country's flag: use fill="url(#flag-XX)". */
export const flagPatterns = (countries: string[], ratio = 1) => countries.filter(hasFlag).map((country) =>
  `<pattern id="flag-${country}" width="1" height="1" patternContentUnits="objectBoundingBox">
    <svg width="1" height="1" viewBox="0 0 ${+(16 * ratio).toFixed(2)} 16" preserveAspectRatio="none">${flags[country](16 * ratio)}</svg></pattern>`).join("");
