/**
 * Marks an error whose `message` is already written for the person reading it.
 *
 * The two-pane Explorer replaces any error it does not recognise with the fixed
 * "Could not load this folder." — deliberately, because a raw SDK message is noise. The
 * cost is that an error carrying real guidance is thrown away with the rest, which is how
 * a proxy misconfiguration and a too-large scan both arrived as the same sentence.
 *
 * A marker rather than a list of classes, because the recogniser lives in the eager
 * `app/service/` layer and the errors live in lazy connectors. Importing them there would
 * drag a connector, and its SDK, into the initial bundle.
 *
 * Only mark an error whose message names what happened AND what to do about it. Anything
 * else belongs in the generic sentence.
 */

const MARKER = 'svUserFacing';

export function userFacing<E extends Error>(error: E): E {
    return Object.assign(error, { [MARKER]: true });
}

export function isUserFacing(error: any): boolean {
    return error?.[MARKER] === true && typeof error?.message === 'string' && !!error.message;
}
