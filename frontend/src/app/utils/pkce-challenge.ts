export async function pkceChallenge(): Promise<{
    code_verifier: string;
    code_challenge: string;
}> {
    const generateCodeVerifier = (length = 128): string => {
        const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
        const randomValues = new Uint8Array(length);
        crypto.getRandomValues(randomValues);
        return Array.from(randomValues)
            .map((v) => charset[v % charset.length])
            .join('');
    };

    const base64UrlEncode = (arrayBuffer: ArrayBuffer): string => {
        return btoa(String.fromCharCode(...new Uint8Array(arrayBuffer)))
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '');
    };

    const sha256 = async (plain: string): Promise<ArrayBuffer> => {
        const encoder = new TextEncoder();
        const data = encoder.encode(plain);
        return crypto.subtle.digest('SHA-256', data);
    };

    const code_verifier = generateCodeVerifier();
    const hashed = await sha256(code_verifier);
    const code_challenge = base64UrlEncode(hashed);

    return {
        code_verifier,
        code_challenge,
    };
}
