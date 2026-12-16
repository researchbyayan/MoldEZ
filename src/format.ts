import { useEffect, useState } from 'react';
export function fmtHours(h: number) {
  if (!Number.isFinite(h)) return '–';
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0)} h`;
  return `${(h / 24).toFixed(1)} d`;
}

/** Least-squares slope of y against x (per unit x); null with fewer than two points. */
export function slope(xs: number[], ys: number[]): number | null {
  const n = xs.length; if (n < 2) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return den > 0 ? num / den : null;
}

export const csvCell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const csv = (rows: unknown[][]) => rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n';

// Display units. Everything is measured and stored in mm; this only changes what is shown, typed and exported.
export type Unit = 'mm' | 'cm';
let unit: Unit = localStorage.getItem('moldez.unit') === 'cm' ? 'cm' : 'mm';
export const getUnit = () => unit;
export function setUnit(u: Unit) { unit = u; localStorage.setItem('moldez.unit', u); window.dispatchEvent(new Event('moldez-unit')); }
/** mm → display length, mm² → display area, and back (for typed values). */
export const toL = (mm: number) => unit === 'cm' ? mm / 10 : mm;
export const toA = (mm2: number) => unit === 'cm' ? mm2 / 100 : mm2;
export const fromL = (v: number) => unit === 'cm' ? v * 10 : v;
export const fromA = (v: number) => unit === 'cm' ? v * 100 : v;
export const LU = () => unit;
export const AU = () => `${unit}²`;
/** Formatted with the unit; cm gets one extra decimal so small values keep their precision. */
export const fA = (mm2: number, d = 1) => `${toA(mm2).toFixed(unit === 'cm' ? d + 1 : d)} ${AU()}`;
export const fL = (mm: number, d = 1) => `${toL(mm).toFixed(unit === 'cm' ? d + 1 : d)} ${LU()}`;
export const nA = (mm2: number, d = 1) => toA(mm2).toFixed(unit === 'cm' ? d + 1 : d);
export const nL = (mm: number, d = 1) => toL(mm).toFixed(unit === 'cm' ? d + 1 : d);
/** Re-renders when the unit changes in Settings. */
export function useUnit() {
  const [u, setU] = useState(unit);
  useEffect(() => { const on = () => setU(unit); window.addEventListener('moldez-unit', on); return () => window.removeEventListener('moldez-unit', on); }, []);
  return u;
}
