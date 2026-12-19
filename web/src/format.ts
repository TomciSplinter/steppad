export const sol = (lamports: string | bigint | number, digits = 2) => {
  const v = Number(lamports) / 1e9;
  return v.toLocaleString("en-US", { minimumFractionDigits: v !== 0 && v < 1 ? Math.max(digits, 3) : digits, maximumFractionDigits: v !== 0 && v < 1 ? Math.max(digits, 3) : digits });
};

export const tokens = (base: string | bigint | number) => {
  const v = Number(base) / 1e6;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
};

export const pct = (bps: number) => `${(bps / 100).toFixed(bps % 100 ? 1 : 0)}%`;

export const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

export function duration(secs: number) {
  if (secs <= 0) return "0s";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (d) return h ? `${d}d ${h}h` : `${d * 24}h`;
  if (h) return m ? `${h}h ${String(m).padStart(2, "0")}m` : `${h}h`;
  if (m) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

export function ago(time: number, now: number) {
  const s = Math.max(0, now - time);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

