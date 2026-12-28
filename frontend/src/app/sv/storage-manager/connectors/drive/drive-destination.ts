export interface DriveDestination {
    id: string;
    name: string;
}

/** The user closed the picker or declined consent. Callers show no error for it. */
export class GrantCancelled extends Error {
}
