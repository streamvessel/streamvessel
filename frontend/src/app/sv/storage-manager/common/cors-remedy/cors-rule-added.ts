import { ToastMessageOptions } from 'primeng/api';

/** The toast once the app's CORS rule is on a bucket, wherever it was added from. */
export function corsRuleAddedToast(bucket: string): ToastMessageOptions {
    return {
        severity: 'success', summary: `CORS rule added to ${bucket}`,
        detail: 'Previews, logs and uploads in this bucket now work from the browser.', life: 5000,
    };
}
