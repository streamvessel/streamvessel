export interface FieldError {
    field: string;
    errorCode: string;
    /** Shown in place of the code's own wording, e.g. one that names what the user typed. Client-only. */
    message?: string;
}
