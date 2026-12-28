import { summarizeError } from '../../service/app-messages.service';
import { AutomationErrorCode, errorCodeOf, TestResult } from './automation';
import { answerText } from './automation-wording';

/** User-facing text for each server error code. */
const TEXT: Partial<Record<AutomationErrorCode, string>> = {
    TargetUrlInvalid: 'Enter an https address, with no user name, password or # part.',
    PrivateAddress: 'This address leads to a private network. Use a public https address.',
    HeaderNotAllowed: "This header name can't be used, because it would change how the request is sent. Try one like X-Api-Key.",
    ConfirmationMismatch: "That isn't the address. Type it exactly as shown.",
    ReceiverAuthRequired: 'Keep the signature or add an extra header, so your app can tell the files come from StreamVessel.',
    AutomationsNotAllowed: "Automations aren't available for your account.",
    WebSessionRequired: 'Only you can do this, in the web app.',
    AutomationManaged: 'This automation was set up in n8n. Change it in the workflow there.',
    AddressNotApproved: 'Approve the address first, then try again.',
    FolderTooLarge: "The folder has more than 10,000 files, so it can't be watched. Choose a smaller folder, or turn off subfolders.",
    AutomationLimit: 'You already have 25 automations, the most you can have. Delete one to add another.',
    SignatureDisabled: 'The signature is turned off for this automation.',
    NoHeader: 'This automation has no extra header.',
    TestNotAvailable: "Sending a test file isn't available yet. Once checks start, your app gets each new file.",
    SecretKeyUnreadable: "The stored secret can't be read. Rotate it or set your own.",
};

/** Error text: ours for a known code, else the server's message. */
export function automationErrorText(error: any, header: string): string {
    const code = errorCodeOf(error);
    if (code && TEXT[code]) return TEXT[code]!;
    if (error?.status === 404) return "It wasn't found. It may have been deleted, or the connection or folder is gone.";
    return summarizeError(error, header);
}

export function testResultText(result: TestResult): string {
    if (result.delivered) {
        return `Test sent. Your app answered ${result.statusCode ?? ''} ${answerText(result.statusCode, result.durationMs, null)}.`
            .replace(/\s+/g, ' ');
    }
    const answer = result.statusCode != null
        ? `answered ${result.statusCode} ${answerText(result.statusCode, result.durationMs, result.reason)}`
        : `didn't answer: ${answerText(null, result.durationMs, result.reason)}`;
    return `The test wasn't accepted. Your app ${answer}.`;
}
