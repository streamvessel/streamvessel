import { Message } from '@ag-ui/core';
import { chatRows, choiceOf, notRunResult } from './chat-rows';

describe('chatRows', () => {
    const messages: Message[] = [
        { id: 'u-1', role: 'user', content: 'Delete old/' },
        {
            id: 'a-1', role: 'assistant', content: 'Checking.', toolCalls: [
                { id: 'call-1', type: 'function', function: { name: 'stat_prefix', arguments: '{"prefix":"old/"}' } },
                { id: 'call-2', type: 'function', function: { name: 'confirm_change', arguments: '{"confirmationId":' } },
            ],
        },
        { id: 't-1', role: 'tool', toolCallId: 'call-1', content: '{"objects":3}' },
    ];

    it('shows a tool\'s result on its call\'s row, never as a row of its own', () => {
        const rows = chatRows(messages, [], new Set(['call-1']), true, false);
        expect(rows.map(row => row.kind)).toEqual(['user', 'assistant', 'tool', 'tool']);
        expect(rows[2]).toEqual(expect.objectContaining({
            call: expect.objectContaining({ name: 'stat_prefix', status: 'complete', args: { prefix: 'old/' }, result: '{"objects":3}' }),
        }));
        // Its arguments still streaming: no arguments yet, and in progress.
        expect(rows[3]).toEqual(expect.objectContaining({ call: expect.objectContaining({ status: 'in-progress', args: {} }) }));
    });

    it('waits on a call whose arguments have arrived, or whose run has ended', () => {
        expect((chatRows(messages, [], new Set(['call-1', 'call-2']), true, false)[3] as { call: { status: string } }).call.status).toBe('executing');
        expect((chatRows(messages, [], new Set(), false, false)[3] as { call: { status: string } }).call.status).toBe('executing');
    });

    it('lists queued messages after the rest, and says a stopped run stopped', () => {
        const rows = chatRows(messages.slice(0, 1), [{ id: 'q-1', text: 'And videos' }], new Set(), true, true);
        expect(rows).toEqual([
            { kind: 'user', id: 'u-1', text: 'Delete old/', pending: false },
            { kind: 'user', id: 'q-1', text: 'And videos', pending: true },
            { kind: 'stopped', id: 'stopped' },
        ]);
    });

    it('reads the answer\'s choice, or the decision of an answer from before choices', () => {
        expect(choiceOf('{"confirmationId":"x","choice":"ALLOW"}')).toBe('ALLOW');
        expect(choiceOf('{"confirmationId":"x","decision":"DENY"}')).toBe('DENY');
        expect(choiceOf('{"confirmationId":"x","choice":"ALLOW","decision":"DENY"}')).toBe('ALLOW');
        expect(choiceOf('{"confirmationId":"x"}')).toBeUndefined();
        expect(choiceOf('not json')).toBeUndefined();
        expect(choiceOf(undefined)).toBeUndefined();
    });

    describe('a write that did not run', () => {
        const call = (id: string, name: string, args: object = {}) =>
            ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
        const card = (id: string, write: string) => call(id, 'confirm_change', { confirmationId: 'x', toolCallId: write });
        const result = (id: string, content: string): Message => ({ id: `r-${id}`, role: 'tool', toolCallId: id, content });
        const answered = (id: string, choice: string) => result(id, JSON.stringify({ confirmationId: 'x', choice }));
        // The server's answer for a card the user moved on from.
        const left = (id: string) => result(id, JSON.stringify({ confirmationId: 'x', decision: 'NO_ANSWER' }));
        const stateOf = (rows: ReturnType<typeof chatRows>) => rows.filter(row => row.kind === 'tool')
            .map(row => row.kind === 'tool' ? `${row.call.name}:${row.call.notRun ? `${row.call.notRun.kind}(${row.call.notRun.why})` : '-'}` : '');

        // As the server sends it: the card alone, then the write and its result in the run that answers it.
        it('says whether its card was declined or left, by the write the card names', () => {
            const rows = chatRows([
                { id: 'u-1', role: 'user', content: 'Move it' },
                { id: 'a-1', role: 'assistant', toolCalls: [card('k-1', 'w-1')] },
                answered('k-1', 'DENY'),
                { id: 'a-2', role: 'assistant', toolCalls: [call('w-1', 'move_prefix')] },
                result('w-1', 'Refused: The user declined this change. Nothing was changed.'),
                { id: 'u-2', role: 'user', content: 'Delete it' },
                { id: 'a-3', role: 'assistant', toolCalls: [card('k-2', 'w-2')] },
                left('k-2'),
                { id: 'a-4', role: 'assistant', toolCalls: [call('w-2', 'delete_prefix')] },
                result('w-2', 'Refused: The user did not answer.'),
                { id: 'u-3', role: 'user', content: 'Copy it' },
                { id: 'a-5', role: 'assistant', toolCalls: [card('k-3', 'w-3')] },
                answered('k-3', 'ALLOW'),
                { id: 'a-6', role: 'assistant', toolCalls: [call('w-3', 'copy_prefix')] },
                result('w-3', 'Done.'),
            ], [], new Set(), false, false);
            expect(stateOf(rows)).toEqual([
                'confirm_change:-', 'move_prefix:DENY(You declined.)', 'confirm_change:-', 'delete_prefix:NO_ANSWER(You sent another message instead.)', 'confirm_change:-', 'copy_prefix:-',
            ]);
        });

        it('reads any choice but Allow as declined', () => {
            const rows = chatRows([
                { id: 'u-1', role: 'user', content: 'Move it' },
                { id: 'a-1', role: 'assistant', toolCalls: [card('k-1', 'w-1')] },
                answered('k-1', 'KEEP_BOTH'),
                { id: 'a-2', role: 'assistant', toolCalls: [call('w-1', 'move_prefix')] },
                result('w-1', 'Refused: The user declined this change.'),
            ], [], new Set(), false, false);
            expect(stateOf(rows)).toEqual(['confirm_change:-', 'move_prefix:DENY(You declined.)']);
            const cardRow = rows.find(row => row.kind === 'tool' && row.call.name === 'confirm_change');
            expect(cardRow.kind === 'tool' && cardRow.call.choice).toBe('KEEP_BOTH');
        });

        it('gives the server\'s reason for a write refused without a card, and leaves a done one alone', () => {
            const rows = chatRows([
                { id: 'u-1', role: 'user', content: 'Delete' },
                { id: 'a-1', role: 'assistant', toolCalls: [call('w-1', 'delete_object'), call('w-2', 'write_object')] },
                result('w-1', 'Refused: Access denied.'), result('w-2', 'Done.'),
            ], [], new Set(), false, false);
            expect(stateOf(rows)).toEqual(['delete_object:REFUSED(Access denied.)', 'write_object:-']);
        });

        // The server puts the model's own instructions after the first line: the user reads only that line.
        it('shows only the user\'s line of a refusal, and tells an allowed card its write was refused', () => {
            const rows = chatRows([
                { id: 'u-1', role: 'user', content: 'Copy it' },
                { id: 'a-1', role: 'assistant', toolCalls: [card('k-1', 'w-1')] },
                answered('k-1', 'ALLOW'),
                { id: 'a-2', role: 'assistant', toolCalls: [call('w-1', 'copy_prefix')] },
                result('w-1', 'Refused: photos/ in backup already has files.\nPass overwrite=true to write into it anyway.'),
            ], [], new Set(), false, false);
            expect(stateOf(rows)).toEqual(['confirm_change:-', 'copy_prefix:REFUSED(photos/ in backup already has files.)']);
            const cardRow = rows.find(row => row.kind === 'tool' && row.call.name === 'confirm_change');
            expect(cardRow.kind === 'tool' && cardRow.call.writeNotRun).toEqual({ kind: 'REFUSED', why: 'photos/ in backup already has files.' });
            expect(notRunResult('Nothing to do: Nothing here.\nfor the model')).toEqual({ kind: 'NOTHING', why: 'Nothing here.' });
        });

        // An empty folder gets no card: the server moves nothing and says so.
        it('reads a write that had nothing to change as not done', () => {
            const rows = chatRows([
                { id: 'u-1', role: 'user', content: 'Move it' },
                { id: 'a-1', role: 'assistant', toolCalls: [call('w-1', 'move_prefix')] },
                result('w-1', 'Nothing to do: Nothing under reports/2024/ in media: no files to move. Nothing was changed.'),
            ], [], new Set(), false, false);
            expect(stateOf(rows)).toEqual(['move_prefix:NOTHING(Nothing under reports/2024/ in media: no files to move. Nothing was changed.)']);
            expect(notRunResult('Refused: ')).toEqual({ kind: 'REFUSED', why: 'Nothing was changed.' });
            expect(notRunResult('Done.')).toBeNull();
            expect(notRunResult({ ok: true })).toBeNull();
        });
    });
});
