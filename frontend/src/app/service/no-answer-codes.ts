/** The server's error codes for a storage provider that never answered: its 502 carries one of these. */
export const NO_ANSWER_CODES: ReadonlySet<string> = new Set(['UnknownHost', 'StorageUnreachable', 'StorageTlsFailed']);
