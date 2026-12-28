import { inactive, isRunning, needsAttention, activityText, actorText, ago, answerText, duration, inTime, originOf, statusDetail, statusLabel, statusRank } from './automation-wording';
import { automation } from './testing/automation-fixtures';

describe('automation wording', () => {
    const now = Date.parse('2026-11-08T12:00:00Z');

    it("names each status in the design's words", () => {
        expect(statusLabel('failing')).toBe("Can't reach your app");
        expect(statusLabel('pending_approval')).toBe('Needs your approval');
        expect(statusLabel('too_large')).toBe('Folder too large');
        expect(statusLabel('disabled')).toBe('Turned off');
    });

    it('puts attention first, as the server orders the list', () => {
        expect(statusRank('pending_approval')).toBeLessThan(statusRank('failing'));
        expect(statusRank('failing')).toBeLessThan(statusRank('paused'));
        expect(statusRank('paused')).toBeLessThan(statusRank('active'));
    });

    it('sorts each status into running, needs attention and paused or off', () => {
        const all = ['active', 'failing', 'pending_approval', 'too_large', 'paused', 'disabled'] as const;
        expect(all.filter(isRunning)).toEqual(['active', 'failing']);
        expect(all.filter(needsAttention)).toEqual(['failing', 'pending_approval', 'too_large']);
        expect(all.filter(inactive)).toEqual(['paused', 'disabled']);
    });

    it('says how long a failing automation has failed, and with what', () => {
        const a = automation({ status: 'failing', lastStatusCode: 502, failingSince: '2026-11-08T10:00:00Z' });
        expect(statusDetail(a, now)).toBe('Error 502 for 2 hours');
    });

    it('counts the files a turned-off automation did not send', () => {
        expect(statusDetail(automation({ status: 'disabled', missedEvents: 812 }), now)).toBe("812 new files weren't sent.");
        expect(statusDetail(automation({ status: 'disabled' }), now)).toBe('');
    });

    it('tells who set it up: n8n, you, or the agent by name', () => {
        expect(originOf(automation({ kind: 'managed' }))).toEqual(expect.objectContaining({ badge: 'n8n' }));
        expect(originOf(automation()).line).toBe('Set up by you');
        expect(originOf(automation({ createdBy: { type: 'oauth', name: 'Claude', tokenId: 't1' } })).line)
            .toBe('Set up by Claude');
    });

    it('names who acted in the activity', () => {
        expect(actorText({ type: 'web', name: null, tokenId: null })).toBe('You, in the web app');
        expect(actorText({ type: 'token', name: 'Claude', tokenId: 't' })).toBe('Claude, through MCP');
        expect(actorText(null)).toBe('StreamVessel');
        expect(activityText('secret_revealed')).toBe('Signing secret shown');
    });

    it('reads times relative to now', () => {
        expect(ago(null, now)).toBeNull();
        expect(ago('2026-11-08T11:59:30Z', now)).toBe('Just now');
        expect(ago('2026-11-08T11:58:00Z', now)).toBe('2 min ago');
        expect(ago('2026-11-04T12:00:00Z', now)).toBe('4 days ago');
        expect(inTime('2026-11-08T12:00:12Z', now)).toBe('In 12 seconds');
        expect(inTime('2026-11-08T12:30:00Z', now)).toBe('In 30 min');
        expect(duration(90 * 60_000)).toBe('1 hour');
    });

    it("words the receiver's answer", () => {
        expect(answerText(200, 300, null)).toBe('OK, after 0.3 s');
        expect(answerText(502, 1200, null)).toBe('Bad gateway, after 1.2 s');
        expect(answerText(null, null, 'Connection refused')).toBe('Connection refused');
    });
});
