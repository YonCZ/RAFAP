export interface FontMetricsTable {
  lineHeightMultipliers: Record<string, number>;
  postScriptNames: Record<string, string>;
  exactRationalFamilies?: string[];
}

export function parseFontMetricsTable(raw: unknown): FontMetricsTable | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  if (typeof t.lineHeightMultipliers !== "object" || t.lineHeightMultipliers === null) return null;
  if (typeof t.postScriptNames !== "object" || t.postScriptNames === null) return null;
  const exact = Array.isArray(t.exactRationalFamilies)
    ? t.exactRationalFamilies.filter((f): f is string => typeof f === "string")
    : undefined;
  return {
    lineHeightMultipliers: t.lineHeightMultipliers as Record<string, number>,
    postScriptNames: t.postScriptNames as Record<string, string>,
    ...(exact ? { exactRationalFamilies: exact } : {}),
  };
}

interface FontProbeSample {
  size: number;
  linePx: number;
}

interface FontProbeEntry {
  family: string;
  style: string;
  samples?: FontProbeSample[];
  error?: string;
}

interface FontProbeResult {
  fonts?: FontProbeEntry[];
  probedAt?: string;
}

interface FontProbeAdded {
  family: string;
  multiplier: number;
  exact: boolean;
  precision: number;
}

interface FontProbeMergeReport {
  added: FontProbeAdded[];
  rejected: { family: string; reason: string }[];
}

function robustFontSampleWindow(
  samples: FontProbeSample[],
): { lo: number; hi: number } | null {
  let hi = Infinity;
  const cs: number[] = [];
  let n = 0;
  for (const s of samples) {
    if (!s || typeof s !== "object") return null;
    if (typeof s.size !== "number" || typeof s.linePx !== "number") return null;
    if (!Number.isFinite(s.size) || s.size <= 0 || !Number.isFinite(s.linePx)) return null;
    cs.push((s.linePx - 0.5) / s.size);
    hi = Math.min(hi, (s.linePx + 0.5) / s.size);
    n++;
  }
  if (n < 8) return null;
  let lo = -Infinity;
  for (const c of cs) {
    if (c <= hi && c > lo) lo = c;
  }
  return Number.isFinite(lo) && lo <= hi ? { lo, hi } : null;
}

const MAX_RATIONAL_DENOMINATOR = 16384;

function snapToRational(
  window: { lo: number; hi: number },
  samples: FontProbeSample[],
): { value: number; denominator: number } | null {
  const mid = (window.lo + window.hi) / 2;
  let best: number | null = null;
  let bestD = Infinity;
  for (let d = 1; d <= MAX_RATIONAL_DENOMINATOR; d++) {
    const k = Math.round(mid * d);
    if (k <= 0) continue;
    const cand = k / d;
    if (cand < window.lo || cand > window.hi) continue;
    let ok = true;
    for (const s of samples) {
      const e = s.linePx - cand * s.size;
      if (e < -0.5 - 1e-6 || e > 1.5 + 1e-6) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (d < bestD) {
      best = cand;
      bestD = d;
    }
  }
  return best === null ? null : { value: best, denominator: bestD };
}

const FALLBACK_MAX_HALF_WIDTH = 1e-6;

export function mergeFontProbeResult(
  table: FontMetricsTable,
  probe: FontProbeResult,
): FontProbeMergeReport {
  const added: FontProbeAdded[] = [];
  const rejected: { family: string; reason: string }[] = [];

  const byFamily = new Map<string, { samples: FontProbeSample[]; errors: string[] }>();
  for (const f of probe.fonts ?? []) {
    if (!f || typeof f.family !== "string" || !f.family) continue;
    let g = byFamily.get(f.family);
    if (!g) {
      g = { samples: [], errors: [] };
      byFamily.set(f.family, g);
    }
    if (f.error) {
      g.errors.push(f.error);
      continue;
    }
    if (Array.isArray(f.samples)) {
      for (const s of f.samples) {
        if (
          s &&
          typeof s.size === "number" &&
          Number.isFinite(s.size) &&
          s.size > 0 &&
          typeof s.linePx === "number" &&
          Number.isFinite(s.linePx)
        ) {
          g.samples.push(s);
        }
      }
    }
  }

  for (const [family, g] of byFamily) {
    if (typeof table.lineHeightMultipliers[family] === "number") {
      rejected.push({ family, reason: "already in table — corpus value kept" });
      continue;
    }
    if (!g.samples.length) {
      rejected.push({ family, reason: `probe error: ${g.errors[0] ?? "no samples"}` });
      continue;
    }
    let window = robustFontSampleWindow(g.samples);
    if (window) {
      const mid = (window.lo + window.hi) / 2;
      const diverged = g.samples.some((s) => {
        const e = s.linePx - mid * s.size;
        return e > 2.5 || e < -1.5;
      });
      if (diverged) window = null;
    }
    if (!window) {
      rejected.push({
        family,
        reason:
          g.errors.length > 0
            ? `inconsistent samples — probed styles disagree (${g.errors.length} style(s) errored)`
            : "inconsistent samples — styles disagree or layout is non-linear",
      });
      continue;
    }
    const width = window.hi - window.lo;
    const snapped = snapToRational(window, g.samples);
    if (snapped !== null && width < 1 / (snapped.denominator * snapped.denominator)) {
      table.lineHeightMultipliers[family] = snapped.value;
      if (!table.exactRationalFamilies) table.exactRationalFamilies = [];
      if (!table.exactRationalFamilies.includes(family)) table.exactRationalFamilies.push(family);
      added.push({ family, multiplier: snapped.value, exact: true, precision: width / 2 });
      continue;
    }
    if (width / 2 > FALLBACK_MAX_HALF_WIDTH) {
      rejected.push({
        family,
        reason: `insufficient precision — multiplier window ±${(width / 2).toExponential(2)}`,
      });
      continue;
    }
    const mid = (window.lo + window.hi) / 2;
    table.lineHeightMultipliers[family] = mid;
    added.push({ family, multiplier: mid, exact: false, precision: width / 2 });
  }
  return { added, rejected };
}

function rewriteStyle(
  style: Record<string, any>,
  table: FontMetricsTable,
  opts: { isSotEntry: boolean; base?: Record<string, any> },
): void {
  const family = style.fontFamily ?? opts.base?.fontFamily;
  const size = style.fontSize ?? opts.base?.fontSize;

  if (style.lineHeightUnit === "INTRINSIC_%") {
    const mult = typeof family === "string" ? table.lineHeightMultipliers[family] : undefined;
    if (typeof mult === "number" && typeof size === "number" && size > 0) {
      style.lineHeightPx = table.exactRationalFamilies?.includes(family as string)
        ? Math.fround(size * Math.fround(mult))
        : mult * size;
    }
  }

  if (
    opts.isSotEntry &&
    typeof style.fontSize === "number" &&
    style.fontSize > 0 &&
    !("lineHeightUnit" in style) &&
    opts.base?.lineHeightUnit === "INTRINSIC_%" &&
    typeof opts.base.fontSize === "number" &&
    style.fontSize !== opts.base.fontSize
  ) {
    const mult = typeof family === "string" ? table.lineHeightMultipliers[family] : undefined;
    if (typeof mult === "number") {
      style.lineHeightUnit = "INTRINSIC_%";
      style.lineHeightPercent = typeof opts.base.lineHeightPercent === "number" ? opts.base.lineHeightPercent : 100;
      style.lineHeightPx = table.exactRationalFamilies?.includes(family as string)
        ? Math.fround(style.fontSize * Math.fround(mult))
        : mult * style.fontSize;
    }
  }

  if (
    style.lineHeightUnit === "PIXELS" &&
    typeof style.lineHeightPx === "number" &&
    typeof family === "string"
  ) {
    const mult = table.lineHeightMultipliers[family];
    if (typeof mult === "number" && typeof size === "number" && size > 0) {
      style.lineHeightPercent = (style.lineHeightPx / (mult * size)) * 100;
    }
  }

  const fontStyle = style.fontStyle ?? opts.base?.fontStyle;
  if (typeof family === "string" && typeof fontStyle === "string") {
    const ps = table.postScriptNames[`${family}/${fontStyle}`];
    if (ps !== undefined) {
      const shouldEmit = !opts.isSotEntry || "fontFamily" in style || "fontPostScriptName" in style;
      if (shouldEmit) style.fontPostScriptName = ps;
    } else if (opts.isSotEntry && "fontFamily" in style && !("fontPostScriptName" in style)) {
      style.fontPostScriptName = null;
    }
  }
}

export function rewriteFontMetrics(frame: any, table: FontMetricsTable): void {
  const stack: any[] = [frame?.document ?? frame];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n !== "object") continue;
    if (n.type === "TEXT") {
      const base = n.style;
      if (base) rewriteStyle(base, table, { isSotEntry: false });
      const sot = n.styleOverrideTable;
      if (sot && typeof sot === "object") {
        for (const e of Object.values(sot)) {
          if (e && typeof e === "object") rewriteStyle(e, table, { isSotEntry: true, base });
        }
      }
    }
    if (Array.isArray(n.children)) {
      for (const c of n.children) stack.push(c);
    }
  }
}
