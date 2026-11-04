import { formatUm, scalebarLabelWidth, scalebarMetrics } from './scalebar';

/**
 * The scale bar burned into a 2D export (Save As), planned the way the
 * backend plans it so the dialog can say up front whether the bar fits.
 *
 * Conventions match a Plate PDF cell of the same width: strokes and label
 * grow with the output width (clamped), the default length is a round value
 * near 20% of the width, and a bar that does not fit is refused rather than
 * clipped or shortened. The backend repeats these checks with real font
 * metrics per image, so a batch with another pixel size is still verified.
 */

export const SAVE_SCALEBAR_SIZE_MIN = 25;
export const SAVE_SCALEBAR_SIZE_MAX = 400;
export const SAVE_SCALEBAR_SIZE_DEFAULT = 100;

/** Stroke/label multiplier for an output width, before the user's own size %. */
export function saveScalebarVisualScale(outW: number, sizePercent: number): number {
  return Math.min(4, Math.max(0.75, outW / 600)) * (sizePercent / 100);
}

/** A round length near 20% of the output width (at most 55%), or null without calibration. */
export function defaultSaveScalebarUm(pixelSizeUm: number, outW: number): number | null {
  if (!(pixelSizeUm > 0) || !(outW > 0)) return null;
  return scalebarMetrics(
    pixelSizeUm, 1, null, Math.max(40, outW * 0.2), Math.max(8, outW * 0.55),
  )?.um ?? null;
}

export interface SaveScalebarPreview {
  /** Length of the bar in output pixels. */
  barPx: number;
  /** Bar length as a fraction of the output width. */
  fraction: number;
  /** '' when the bar fits, otherwise why the backend would refuse it. */
  problem: string;
}

/** Whether `um` fits an output of `outW`×`outH` at this size, and how big it is. */
export function saveScalebarPreview(
  um: number,
  pixelSizeUm: number,
  outW: number,
  outH: number,
  sizePercent: number,
): SaveScalebarPreview {
  if (!(pixelSizeUm > 0)) {
    return { barPx: 0, fraction: 0, problem: '画素サイズ（µm/px）が記録されていない画像です。' };
  }
  if (!Number.isFinite(um) || !(um > 0)) {
    return { barPx: 0, fraction: 0, problem: '長さは 0 より大きい値（µm）にしてください。' };
  }
  if (!Number.isFinite(sizePercent)
      || sizePercent < SAVE_SCALEBAR_SIZE_MIN || sizePercent > SAVE_SCALEBAR_SIZE_MAX) {
    return {
      barPx: 0, fraction: 0,
      problem: `大きさは ${SAVE_SCALEBAR_SIZE_MIN}〜${SAVE_SCALEBAR_SIZE_MAX}% の範囲で指定してください。`,
    };
  }
  const visual = saveScalebarVisualScale(outW, sizePercent);
  const pad = Math.round(15 * visual);
  const barPx = um / pixelSizeUm;
  const fraction = outW > 0 ? barPx / outW : 0;
  const available = outW - 2 * pad;
  const blockH = Math.max(8, Math.round(12 * visual)) + Math.max(2, Math.round(5 * visual))
    + Math.max(Math.max(1, Math.round(3 * visual)) + 2, Math.round(6 * visual));
  if (barPx > available || scalebarLabelWidth(um, visual) > available) {
    return {
      barPx, fraction,
      problem: `${formatUm(um)}（${Math.round(barPx)} px）は保存画像の幅 ${outW} px に収まりません。長さを短くするか、大きさを下げてください。`,
    };
  }
  if (blockH > outH - 2 * pad) {
    return { barPx, fraction, problem: `保存画像の高さ ${outH} px に対してスケールバーが大きすぎます。大きさを下げてください。` };
  }
  return { barPx, fraction, problem: '' };
}

/** '#rrggbb' to [r, g, b]; anything else is the default white. */
export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
