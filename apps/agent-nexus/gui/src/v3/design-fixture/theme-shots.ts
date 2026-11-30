/**
 * Four screenshots the Theme system chat was sent (owner, 2026-11-30: "zeige beim Theme-System-Chat 4 Images, wo wir
 * das erste auf jeden Fall editieren können"): the Sessions list in four light themes, drawn as SVG (no real
 * accounts). In the first, the faint line under the selected row is hard to read — what the message asks about.
 */
const W = 640;
const H = 400;

interface Shot {
  name: string;
  bg: string;
  panel: string;
  line: string;
  text: string;
  muted: string;
  faint: string;
  select: string;
  accent: string;
}

const SHOTS: Shot[] = [
  { name: "JetBrains Light", bg: "#f7f8fa", panel: "#ffffff", line: "#ebecf0", text: "#1e1f22", muted: "#6c707e", faint: "#c4c7cf", select: "#dfe1e5", accent: "#3574f0" },
  { name: "GitHub Light", bg: "#f6f8fa", panel: "#ffffff", line: "#d0d7de", text: "#1f2328", muted: "#59636e", faint: "#818b98", select: "#ddf4ff", accent: "#0969da" },
  { name: "Solarized Light", bg: "#eee8d5", panel: "#fdf6e3", line: "#e4ddc8", text: "#073642", muted: "#586e75", faint: "#839496", select: "#eee8d5", accent: "#b58900" },
  { name: "Catppuccin Latte", bg: "#e6e9ef", panel: "#eff1f5", line: "#ccd0da", text: "#4c4f69", muted: "#6c6f85", faint: "#8c8fa1", select: "#dce0e8", accent: "#8839ef" },
];

const ROWS: [string, string, string][] = [
  ["v3 engine: event store + ingest", "work · feat/event-store · #142", "#2e7d32"],
  ["Theme system, Darcula default", "personal · feat/themes · #145", "#e3a008"],
  ["as-hook p95 benchmark", "work · perf/as-hook", "#9aa0aa"],
  ["Release plan agent-config 1.9", "lab · main", "#2e7d32"],
];

function svg(s: Shot): string {
  const rows = ROWS.map(([title, sub, dot], i) => {
    const y = 112 + i * 66;
    const sel = i === 1;
    return `
  <rect x="44" y="${y}" width="552" height="58" rx="8" fill="${sel ? s.select : s.panel}" stroke="${sel ? s.accent : s.line}"/>
  <circle cx="68" cy="${y + 21}" r="5" fill="${dot}"/>
  <text x="86" y="${y + 26}" font-size="17" fill="${s.text}">${title}</text>
  <text x="86" y="${y + 47}" font-size="14" fill="${sel ? s.faint : s.muted}">${sub}</text>
  <text x="580" y="${y + 47}" font-size="14" fill="${sel ? s.faint : s.muted}" text-anchor="end">${["now", "7m ago", "14m ago", "21m ago"][i]}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, Inter, sans-serif">
  <rect width="${W}" height="${H}" fill="${s.bg}"/>
  <rect x="24" y="20" width="592" height="360" rx="14" fill="${s.panel}" stroke="${s.line}"/>
  <text x="44" y="56" font-size="18" font-weight="600" fill="${s.text}">Sessions</text>
  <text x="596" y="56" font-size="14" fill="${s.muted}" text-anchor="end">${s.name}</text>
  <rect x="44" y="72" width="552" height="28" rx="7" fill="${s.bg}"/>
  <rect x="48" y="76" width="176" height="20" rx="5" fill="${s.panel}"/>
  <text x="136" y="91" font-size="13" fill="${s.text}" text-anchor="middle">Needs you 6</text>
  <text x="320" y="91" font-size="13" fill="${s.muted}" text-anchor="middle">Current 7</text>
  <text x="504" y="91" font-size="13" fill="${s.muted}" text-anchor="middle">24h 7</text>${rows}
</svg>`;
}

export const THEME_SHOTS: readonly { name: string; src: string }[] = SHOTS.map((s) => ({ name: `${s.name.toLowerCase().replace(/ /g, "-")}.png`, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg(s))}` }));
