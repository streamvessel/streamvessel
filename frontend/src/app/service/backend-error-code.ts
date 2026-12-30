/** The server creates no account for this address: only its owner and people they invite have one. */
export const SIGN_UP_CLOSED = 'SignUpClosed';
export const SIGN_UP_CLOSED_MESSAGE = 'This server does not accept new accounts. Ask its owner for an invitation.';

/**
 * The code of the server's coded refusal, which carries it at the top (`errorCode`) and on its first field
 * error. Null for any other body, a parsed one without a code or one HttpClient left unparsed (a
 * `blob` or `arraybuffer` request's error).
 */
export function backendErrorCode(body: any): string | null {
    const code = body?.errorCode ?? body?.fieldErrors?.[0]?.errorCode;
    return typeof code === 'string' ? code : null;
}
