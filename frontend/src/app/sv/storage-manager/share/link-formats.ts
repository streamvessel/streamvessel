import { BatchPresignResult } from '../service/dto/BatchPresignResult';
import { baseName } from '../common/file-types';

export type LinkFormat = 'plain' | 'markdown' | 'json';

export const LINK_FORMATS: { value: LinkFormat; label: string }[] = [
    { value: 'plain', label: 'Plain' },
    { value: 'markdown', label: 'Markdown' },
    { value: 'json', label: 'JSON' },
];

export function formatLinks(results: readonly BatchPresignResult[], format: LinkFormat): string {
    const ok = results.filter(r => !!r.presignedLink);
    switch (format) {
        case 'markdown':
            return ok.map(r => `- [${baseName(r.key)}](${r.presignedLink})`).join('\n');
        case 'json':
            return JSON.stringify(ok.map(r => ({ key: r.key, url: r.presignedLink })), null, 2);
        default:
            return ok.map(r => r.presignedLink).join('\n');
    }
}
