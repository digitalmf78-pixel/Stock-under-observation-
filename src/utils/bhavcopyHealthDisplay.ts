import type { BhavcopyHealthReport } from '../types/trading.ts';

export interface BhavcopyHealthDisplay {
  tone: 'ok' | 'warn' | 'err';
  label: string;
}

/** Format archive continuity evidence for the Overview dashboard without hiding gaps. */
export function formatBhavcopyHealthDisplay(
  health: BhavcopyHealthReport | null | undefined
): BhavcopyHealthDisplay {
  if (!health) {
    return { tone: 'warn', label: 'Archive health unavailable' };
  }
  const statusLabel = health.dataContinuityStatus.replace(/_/g, ' ');
  const tone =
    health.dataContinuityStatus === 'COMPLETE'
      ? 'ok'
      : health.dataContinuityStatus === 'INVALID_FILES_DETECTED'
        ? 'err'
        : 'warn';
  return {
    tone,
    label: `Archive ${statusLabel} · ${health.validatedFileCount}/${health.expectedTradingSessionCount} valid · ${health.missingSessionCount} missing · ${health.invalidFileCount} invalid`,
  };
}
