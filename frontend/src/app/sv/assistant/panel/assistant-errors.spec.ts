import { isStop, runErrorFailure, runFailure, settingsFailure } from './assistant-errors';

describe('assistant failures', () => {
    // Every RUN_ERROR code has words and a remedy.
    const codes: [string, string][] = [
        ['AiServiceRejectedKey', 'ai-services'], ['AiServiceRateLimited', 'retry'], ['AiServiceUnavailable', 'retry'],
        ['AiServiceRefused', 'retry'], ['ContextTooLong', 'new-conversation'], ['ToolsUnsupported', 'ai-services'],
        ['ThreadExpired', 'new-conversation'], ['RunLimitReached', 'continue'], ['AssistantFailed', 'retry'], ['AssistantSuperseded', 'new-conversation'],
    ];
    for (const [code, remedy] of codes) {
        it(`reads RUN_ERROR ${code}`, () => {
            const failure = runErrorFailure({ code, message: 'x' });
            expect(failure.code).toBe(code);
            expect(failure.remedy).toBe(remedy);
            expect(failure.message.length).toBeGreaterThan(10);
        });
    }

    it('says in the server\'s words that a conversation stays on its AI service, and offers a new one', () => {
        const said = 'This chat runs on another AI service. Start a new chat to use api.openai.com.';
        const failure = runErrorFailure({ code: 'AiServiceChanged', message: said });
        expect(failure).toEqual(expect.objectContaining({ code: 'AiServiceChanged', message: said, remedy: 'new-conversation' }));
        expect(runErrorFailure({ code: 'AiServiceChanged' }).message).toContain('another AI service');
    });

    it('keeps the AI service a conversation runs on, so the chat can offer to stay on it', () => {
        expect(runErrorFailure({ code: 'AiServiceChanged', message: 'x', conversationAiServiceId: 'ai-1' }).conversationAiServiceId)
            .toBe('ai-1');
    });

    it('keeps what the AI service said', () => {
        expect(runErrorFailure({ code: 'AiServiceRefused', aiService: { status: 400, message: 'bad model' } }).aiService)
            .toEqual({ status: 400, message: 'bad model' });
    });

    it('reads a failure before the stream from its errorCode, never its status alone', () => {
        const error = Object.assign(new Error('HTTP 400'), { status: 400, payload: { httpStatus: 400, message: 'x', errorCode: 'AiServiceRequired' } });
        expect(runFailure(error).code).toBe('AiServiceRequired');
        expect(runFailure(Object.assign(new Error('x'), { status: 429, payload: { errorCode: 'AssistantBusy' } })).remedy).toBe('retry');
        expect(runFailure(Object.assign(new Error('x'), { status: 409, payload: { errorCode: 'SecretKeyUnreadable' } })).remedy).toBe('ai-services');
    });

    it('reads a switched-off assistant and a lost network', () => {
        expect(runFailure(Object.assign(new Error('x'), { status: 404 })).code).toBe('Off');
        expect(runFailure(new TypeError('Failed to fetch')).code).toBe('Unavailable');
        expect(runFailure(Object.assign(new Error('x'), { status: 401 })).remedy).toBe('sign-in');
    });

    it('words a settings failure with the AI service\'s answer', () => {
        const message = settingsFailure({ error: { httpStatus: 422, message: 'x', errorCode: 'ToolsUnsupported', aiService: { status: 200, message: 'no tools' } } });
        expect(message).toContain('cannot use tools');
        expect(message).toContain('no tools');
    });

    it('tells a stop from a failure', () => {
        expect(isStop({ code: 'abort' })).toBe(true);
        expect(isStop(new DOMException('x', 'AbortError'))).toBe(true);
        expect(isStop({ code: 'AiServiceRefused' })).toBe(false);
        expect(isStop(new TypeError('Failed to fetch'))).toBe(false);
    });

    it('knows whether the stream had started', () => {
        expect(runErrorFailure({ code: 'AiServiceUnavailable' }).afterStart).toBe(true);
        expect(runFailure(Object.assign(new Error('x'), { status: 429, payload: { errorCode: 'AssistantBusy' } })).afterStart).toBe(false);
    });
});
