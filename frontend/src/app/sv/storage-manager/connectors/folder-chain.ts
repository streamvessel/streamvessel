import { Observable, of } from 'rxjs';
import { ConnectionScope, toAbsoluteKey, toRelativeKey } from '../common/connection-scope';
import { ExplorerItem } from '../common/explorer-item';
import { scopeRootLabel } from '../component/file-explorer/explorer-mappers';

/**
 * `Connector.ancestors` for a connector whose ids encode the hierarchy (S3, WebDAV, Azure, This PC):
 * answered from the id alone, without a request. The chain starts at the scope ROOT id, which is
 * what the folder tree holds and matches on. `label` names a segment (S3 and Azure show an archive's).
 */
export function folderChain(scope: ConnectionScope, folderId: string,
                            label: (name: string) => string = name => name): Observable<ExplorerItem[]> {
    const root = toAbsoluteKey(scope, '');
    const relative = toRelativeKey(scope, folderId ?? '').replace(/\/$/, '');
    const names = relative === '' ? [] : relative.split('/');
    const chain: ExplorerItem[] = [{
        id: root, parentId: '', name: scopeRootLabel(scope), displayPath: '', isFolder: true, extension: '',
    }];
    let prefix = root;
    for (const name of names) {
        const parentId = prefix;
        prefix = prefix + name + '/';
        chain.push({
            id: prefix, parentId, name: label(name), displayPath: toRelativeKey(scope, prefix),
            isFolder: true, extension: '',
        });
    }
    return of(chain);
}
