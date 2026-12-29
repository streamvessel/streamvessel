/** What a share lets its recipient do with a file's old versions and deleted files, as the server sends it:
 *  nothing, see them (and restore where the level writes), or also delete versions for good. */
export type HistoryAccess = 'NONE' | 'SEE' | 'PURGE';
