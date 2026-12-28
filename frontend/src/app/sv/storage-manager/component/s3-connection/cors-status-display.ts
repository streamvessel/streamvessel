import { CorsOutcome, CorsStatus } from '../../service/dto/CorsOutcome';
import { S3Bucket } from '../../service/dto/s3Bucket';

export interface CorsStatusDisplay {
    severity: 'success' | 'info' | 'warn' | 'danger';
    label: string;
    tooltip: string;
}

export interface CorsToast {
    severity: 'success' | 'error';
    summary: string;
    life?: number;
}

// A CORS failure means browser uploads may silently break, so its toast stays
// effectively sticky (~100 min) rather than auto-dismissing after a few seconds.
export const CORS_ERROR_TOAST_LIFE_MS = 6_000_000;

const DISPLAY: Record<CorsStatus, CorsStatusDisplay> = {
    CONFIGURED: {
        severity: 'success',
        label: 'Configured',
        tooltip: 'CORS rule applied — browser uploads/downloads work'
    },
    NOT_SUPPORTED: {
        severity: 'info',
        label: 'No CORS support',
        tooltip: 'Provider has no CORS API and allows all origins — nothing to configure'
    },
    NOT_CONFIGURED: {
        severity: 'warn',
        label: 'Not configured',
        tooltip: 'No matching CORS rule — use Apply CORS'
    },
    FAILED: {
        severity: 'danger',
        label: 'Failed',
        tooltip: 'Browser uploads may be blocked'
    },
    PROVIDER_MANAGED: {
        severity: 'success',
        label: 'Set by your provider',
        tooltip: 'Your storage provider sets the CORS rules — browser uploads/downloads work'
    },
    SKIPPED: {
        severity: 'info',
        label: 'Skipped',
        tooltip: 'No browser origin was supplied'
    },
};

// Legacy boolean can't distinguish CONFIGURED from NOT_SUPPORTED, so the
// fallback keeps the old non-committal wording instead of claiming "Configured".
const LEGACY_VALID: CorsStatusDisplay = {
    severity: 'success',
    label: 'Valid',
    tooltip: 'Browser can reach this bucket'
};
const LEGACY_INVALID: CorsStatusDisplay = {
    severity: 'warn',
    label: 'Invalid or N/A',
    tooltip: 'CORS may not be configured — use Apply CORS'
};

export function corsStatusDisplay(bucket: S3Bucket): CorsStatusDisplay {
    const display = bucket.corsStatus && DISPLAY[bucket.corsStatus];
    if (display) {
        if (bucket.corsStatus === 'FAILED' && bucket.corsError) {
            return { ...display, tooltip: `Browser uploads may be blocked (${bucket.corsError})` };
        }
        return display;
    }
    return bucket.cors ? LEGACY_VALID : LEGACY_INVALID;
}

export function summarizeCorsOutcomes(outcomes: unknown): CorsToast[] {
    if (!Array.isArray(outcomes) || outcomes.length === 0) {
        return [];
    }
    const list = outcomes as CorsOutcome[];
    const failed = list.filter(o => o?.status === 'FAILED');
    if (failed.length) {
        const details = failed.map(o => `${o.bucket}: ${o.error ?? 'unknown error'}`).join('; ');
        return [{
            severity: 'error',
            summary: `CORS failed for ${details} — browser uploads may be blocked.`,
            life: CORS_ERROR_TOAST_LIFE_MS
        }];
    }
    const configured = list.filter(o => o?.status === 'CONFIGURED').length;
    const notSupported = list.filter(o => o?.status === 'NOT_SUPPORTED' || o?.status === 'PROVIDER_MANAGED').length;
    const parts: string[] = [];
    if (configured) parts.push(`${configured} bucket(s) configured`);
    if (notSupported) parts.push(`${notSupported} provider-managed`);
    if (!parts.length) {
        return [];
    }
    return [{ severity: 'success', summary: `CORS applied — ${parts.join(', ')}.` }];
}
