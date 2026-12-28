import { AbstractControl } from '@angular/forms';
import { extractUrlParts, guessHostKind } from '@stream-vessel/s3-endpoint-kit';
import { endpointValidator } from '../../common/validators/validators';
import { ConnectionTypeEnum, S3Connection } from '../service/dto/S3Connection';

/**
 * One entry of an export file: ready to save on this device, or why it cannot be. The discriminant
 * is a string, not a boolean: with strictNullChecks off, `true`/`false` literals do not narrow.
 */
export type ImportEntry =
    | { kind: 'ready'; connection: S3Connection }
    | { kind: 'refused'; label: string; reason: string };

/**
 * Holds an entry to the rules the device form enforces, so a hand-edited file cannot save a
 * connection the form would have refused. A blank or absent endpoint is AWS's global one, which is
 * what the form saves for an AWS connection; an IP address gets path-style, which the form insists on.
 */
export function readImportEntry(entry: unknown, position: number): ImportEntry {
    const conn = (entry && typeof entry === 'object' ? entry : {}) as S3Connection;
    const label = typeof conn.connectionName === 'string' && conn.connectionName.trim()
        ? `"${conn.connectionName}"`
        : `Entry ${position}`;
    const refuse = (reason: string): ImportEntry => ({ kind: 'refused', label, reason });

    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return refuse('it is not a connection');
    }
    if (typeof conn.connectionName !== 'string' || !conn.connectionName.trim()) {
        return refuse('it has no name');
    }
    if (!isFilled(conn.accessKey) || !isFilled(conn.secretKey)) {
        return refuse('its access key or secret key is missing');
    }
    const endpoint = conn.serviceEndpoint ?? '';
    if (typeof endpoint !== 'string' || endpointValidator({ value: endpoint } as AbstractControl)) {
        return refuse('its service endpoint is not a valid address');
    }
    const hostKind = guessHostKind(extractUrlParts(endpoint).host);
    return {
        kind: 'ready',
        connection: {
            ...conn,
            serviceEndpoint: endpoint.trim(),
            pathStyle: conn.pathStyle || hostKind === 'ipv4' || hostKind === 'ipv6',
            type: ConnectionTypeEnum.local,
            connectionId: undefined, // createConnection assigns one
        },
    };
}

/**
 * The summary shown once every entry has been tried. Names come from the file, and the confirm dialog
 * renders its message as HTML, so they are escaped.
 */
export function importSummary(imported: number, failures: { label: string; reason: string }[]): string {
    const done = imported > 0 ? `Imported ${imported} connection${imported === 1 ? '' : 's'}.` : 'Nothing was imported.';
    if (failures.length === 0) {
        return done;
    }
    const why = failures.map(f => `${escapeHtml(f.label)}: ${f.reason}.`).join(' ');
    return `${done} Could not import ${failures.length}: ${why}`;
}

function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function isFilled(value: unknown): boolean {
    return typeof value === 'string' && value.trim() !== '';
}
