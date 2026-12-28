import { InjectionToken } from '@angular/core';
import { ConnectionScope } from '../common/connection-scope';
import { S3Object } from '../service/dto/s3-object';

export interface SearchScope {
    storageDescriptor: ConnectionScope;
    prefix: string;          // absolute; the scope root means "everything in scope"
}

export interface MatchOptions {
    matchFullPath: boolean;
    wildcards: boolean;
}

export type ScanStatus =
    | 'scanning'
    | 'paused-cost'
    | 'complete'
    | 'cancelled'
    | 'error';

export interface SearchCacheEntry {
    scopeKey: string;
    files: S3Object[];
    status: ScanStatus;
    scannedCount: number;
    pageCount: number;
    nextContinuationToken?: string;
    promptsShown: number;
    nextPromptAt: number;
    error?: string;
}

export interface LocateRequest {
    bucket: string;
    key: string;
}

export const COST_PROMPT_INTERVAL = new InjectionToken<number>('COST_PROMPT_INTERVAL', {
    providedIn: 'root',
    factory: () => {
        const override = (window as any).__COST_PROMPT_INTERVAL_OVERRIDE;
        return typeof override === 'number' ? override : 200_000_000;
    },
});

export const MAX_COST_PROMPTS = new InjectionToken<number>('MAX_COST_PROMPTS', {
    providedIn: 'root',
    factory: () => 5,
});

export const MAX_DISPLAYED_MATCHES = new InjectionToken<number>('MAX_DISPLAYED_MATCHES', {
    providedIn: 'root',
    factory: () => 1_000,
});

export function buildScopeKey(scope: SearchScope): string {
    return `${scope.storageDescriptor.connectionId}|${scope.storageDescriptor.rootId}|${scope.prefix}`;
}
