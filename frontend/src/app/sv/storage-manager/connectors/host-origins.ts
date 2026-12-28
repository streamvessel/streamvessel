/**
 * The host grant for a connection whose host the user names (WebDAV, Azure): scheme and host. No port, which a
 * match pattern ignores, and no subdomains.
 */
export function hostOrigins(address: string): string[] {
    const url = parsed(address);
    return url?.hostname ? [`${url.protocol}//${url.hostname}/*`] : [];
}

export function hostOf(address: string): string {
    return parsed(address)?.hostname ?? '';
}

export function hostGrantReason(address: string): string {
    return `Stream Vessel needs permission to reach ${hostOf(address)} to read this connection.`;
}

function parsed(address: string): URL | undefined {
    try {
        return new URL((address ?? '').trim());
    } catch {
        return undefined;
    }
}
