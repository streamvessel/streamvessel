/** Above this the editor asks before reading: the text is held about twice over (`content` and
 *  Monaco's model), and on web the backend relays all of it. The compare window reads no side
 *  larger than this either. */
export const TEXT_GUARD_BYTES = 5 * 1024 * 1024;
