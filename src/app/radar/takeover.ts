// Job Radar opens dark and hands the visitor's own theme back on the way out. The site's theme is
// the `dark` class on <html> (set before paint by the root layout from localStorage "hft-theme";
// flipped and saved by the navbar's ThemeToggle). The takeover only toggles the CLASS and never
// writes hft-theme, so the visitor's saved choice is untouched: leaving the radar re-applies it.
//
// Two halves:
// - RADAR_PREPAINT, inline at the top of the radar page, applies the takeover on a full page load
//   before the map paints (no light flash).
// - takeOver(), from RadarShell's layout effect, covers client-side navigation into the page (React
//   does not run inline scripts it inserts) and returns the restore function.

const THEME_KEY = "hft-theme";

/** Constant text, no data interpolated. */
export const RADAR_PREPAINT = `(function(){try{document.documentElement.classList.add("dark")}catch(e){}})();`;

/** The visitor's saved theme (the root layout's rule: dark only when hft-theme is "dark"). */
function savedDark(): boolean {
  try {
    return localStorage.getItem(THEME_KEY) === "dark";
  } catch {
    return false;
  }
}

/** Apply the takeover now; the returned function puts the visitor's saved theme back. If they used
 *  the toggle while on the radar, that choice is what hft-theme now holds, so it wins. */
export function takeOver(): () => void {
  const d = document.documentElement;
  d.classList.add("dark");
  return () => {
    d.classList.toggle("dark", savedDark());
  };
}
