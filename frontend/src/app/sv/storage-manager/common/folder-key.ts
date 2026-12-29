/**
 * A folder id in the one spelling the views and the connectors agree on: terminated by '/',
 * never doubled, and empty at the scope root. Shared by the connectors that build keys rather
 * than read them back from a server (WebDAV, Azure, This PC).
 */
export function asFolderKey(id: string): string {
    const bare = (id ?? '').replace(/\/+$/, '');
    return bare ? bare + '/' : '';
}
