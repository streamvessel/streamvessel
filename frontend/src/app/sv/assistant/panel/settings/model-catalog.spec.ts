import {
    choiceForKey, choiceOf, kindOfChoice, OPEN, openModelMaker, openModelWords, shortName,
    describeModel, EARLIER, filterModels, hasCatalog, MODEL_CATALOG, modelOptions, OTHER, RECOMMENDED, recommendedModel,
    spokenModel,
} from './model-catalog';

const ids = (groups: { label: string; items: { id: string }[] }[]) =>
    Object.fromEntries(groups.map(group => [group.label, group.items.map(model => model.id)]));

describe('model catalog', () => {

    it('recommends one model per provider, with words on every current one', () => {
        for (const [kind, models] of Object.entries(MODEL_CATALOG)) {
            expect(models.filter(model => model.recommended).length, kind).toBe(1);
            for (const model of models.filter(m => !m.earlier)) {
                expect(model.blurb?.split(' ').length, model.id).toBeLessThanOrEqual(7);
            }
            expect(new Set(models.map(model => model.id)).size, kind).toBe(models.length);
        }
        expect(recommendedModel('ANTHROPIC')).toBe('claude-sonnet-5-5');
        expect(recommendedModel('OPENAI')).toBe('gpt-6.2-sol');
    });

    it('has no list for a service at an address of its own', () => {
        expect(hasCatalog('OPENAI_COMPATIBLE')).toBe(false);
        expect(recommendedModel('OPENAI_COMPATIBLE')).toBe('');
        expect(modelOptions('OPENAI_COMPATIBLE')).toEqual([]);
    });

    it('groups the catalog: recommended first, earlier versions last', () => {
        expect(ids(modelOptions('ANTHROPIC'))).toEqual({
            [RECOMMENDED]: ['claude-sonnet-5-5'],
            [OTHER]: ['claude-opus-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'],
            [EARLIER]: ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5'],
        });
    });

    it('knows a dated snapshot as its model, and nothing that only starts like one', () => {
        expect(describeModel('ANTHROPIC', 'claude-haiku-4-5-20251001')?.label).toBe('Claude Haiku 4.5');
        expect(describeModel('OPENAI', 'gpt-5.5-2026-04-23')?.label).toBe('GPT-5.5');
        expect(describeModel('ANTHROPIC', ' CLAUDE-OPUS-5-5 ')?.label).toBe('Claude Opus 5.5');
        // Opus 5 is not Opus 5.5, though one id starts with the other.
        expect(describeModel('ANTHROPIC', 'claude-opus-5-5')?.id).toBe('claude-opus-5-5');
        expect(describeModel('ANTHROPIC', 'claude-opus-5-preview')).toBeUndefined();
        expect(describeModel('ANTHROPIC', '')).toBeUndefined();
        expect(describeModel('OPENAI_COMPATIBLE', 'claude-opus-5-5')).toBeUndefined();
    });

    describe('with the service\'s own list', () => {

        it('offers only what the account can use, folding snapshots into the catalog\'s entries', () => {
            const groups = modelOptions('ANTHROPIC', {
                live: [
                    { id: 'claude-sonnet-5-5', createdAt: '2026-10-01T00:00:00Z' },
                    { id: 'claude-haiku-4-5-20251001', createdAt: '2025-10-01T00:00:00Z' },
                    { id: 'claude-mythos-5-2', displayName: 'Claude Mythos 5.2', createdAt: '2026-11-01T00:00:00Z' },
                    { id: 'claude-something-new', createdAt: '2026-12-01T00:00:00Z' },
                ],
            });
            expect(ids(groups)).toEqual({
                [RECOMMENDED]: ['claude-sonnet-5-5'],
                // Models the catalog does not know follow, newest first.
                [OTHER]: ['claude-something-new', 'claude-mythos-5-2'],
                [EARLIER]: ['claude-haiku-4-5'],
            });
            expect(groups[1].items[1].label).toBe('Claude Mythos 5.2');
        });

        it('keeps the saved model though the list lacks it', () => {
            expect(ids(modelOptions('ANTHROPIC', { live: [{ id: 'claude-sonnet-5-5' }], keep: 'claude-opus-5' }))).toEqual({
                [RECOMMENDED]: ['claude-sonnet-5-5'],
                [EARLIER]: ['claude-opus-5'],
            });
        });

        it('takes the server\'s words over its own', () => {
            const groups = modelOptions('ANTHROPIC', {
                live: [{ id: 'claude-opus-5-5', description: 'Our pick', recommended: true }, { id: 'claude-sonnet-5-5', recommended: false }],
            });
            expect(groups[0]).toEqual({ label: RECOMMENDED, items: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', blurb: 'Our pick', recommended: true }] });
            expect(groups[1].items.map(model => model.id)).toEqual(['claude-sonnet-5-5']);
        });

        it('leaves out an OpenAI account\'s models that cannot chat', () => {
            const live = ['gpt-6.2-sol', 'text-embedding-3-large', 'whisper-1', 'gpt-image-2.6-flare', 'gpt-realtime-2.1',
                'gpt-transcribe', 'tts-1', 'o9-mini', 'davinci-002', 'gpt-6-cyber'].map(id => ({ id }));
            expect(ids(modelOptions('OPENAI', { live }))).toEqual({
                [RECOMMENDED]: ['gpt-6.2-sol'],
                [OTHER]: ['gpt-6-cyber', 'o9-mini'],
            });
        });

        it('leaves out models that cannot chat on any service, and puts open models first where users came for them', () => {
            const groups = modelOptions('OPENAI_COMPATIBLE', { live: [
                { id: 'house-model' }, { id: 'llama-4' }, { id: 'nomic-embed-text' }, { id: 'bge-reranker-v2' }, { id: 'text-embedding-v4' },
            ] });
            expect(groups.map(group => group.label)).toEqual([OPEN, OTHER]);
            expect(ids(groups)).toEqual({ [OPEN]: ['llama-4'], [OTHER]: ['house-model'] });
        });
    });

    it('filters by id or name, and drops a group left empty', () => {
        const groups = modelOptions('ANTHROPIC');
        expect(ids(filterModels(groups, 'haiku'))).toEqual({ [OTHER]: ['claude-haiku-5-5'], [EARLIER]: ['claude-haiku-4-5'] });
        expect(ids(filterModels(groups, 'Sonnet 5.5'))).toEqual({ [RECOMMENDED]: ['claude-sonnet-5-5'] });
        expect(filterModels(groups, '  ')).toBe(groups);
        expect(filterModels(groups, 'nothing-like-it')).toEqual([]);
    });

    it('reads a row whole', () => {
        expect(spokenModel({ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', blurb: 'Fast and capable, moderate cost', recommended: true }))
            .toBe('Claude Sonnet 5.5, recommended, Fast and capable, moderate cost, claude-sonnet-5-5');
        expect(spokenModel({ id: 'llama-4' })).toBe('llama-4');
    });

    describe('open models', () => {

        it('are known by family whatever the host calls them', () => {
            expect(openModelMaker('qwen/qwen3-coder')).toBe('Alibaba (Qwen)');
            expect(openModelMaker('Qwen/Qwen3-235B-A22B-Instruct')).toBe('Alibaba (Qwen)');
            expect(openModelMaker('moonshotai/kimi-k3')).toBe('Moonshot AI (Kimi)');
            expect(openModelMaker('z-ai/glm-5.1')).toBe('Zhipu (GLM)');
            expect(openModelMaker('openai/gpt-oss-120b')).toBe('OpenAI');
            expect(openModelMaker('anthropic/claude-x')).toBeUndefined();
            expect(openModelMaker('gpt-6.2-sol')).toBeUndefined();
        });

        it('say only what their name says they are for, since the group already says they are open', () => {
            expect(openModelWords('qwen/qwen3-coder')).toBe('Made for code');
            expect(openModelWords('qwen3-coder:30b')).toBe('Made for code');
            expect(openModelWords('mistralai/devstral-medium')).toBe('Made for code');
            expect(openModelWords('deepseek/deepseek-r1')).toBe('Thinks first, slower');
            expect(openModelWords('Qwen/Qwen3-235B-A22B-Instruct')).toBeUndefined();
            expect(openModelWords('anthropic/claude-x-coder')).toBeUndefined();
        });

        it('get a group of their own in an account\'s list', () => {
            const groups = modelOptions('OPENROUTER', { live: [{ id: 'anthropic/claude-x' }, { id: 'meta-llama/llama-4-maverick' }] });
            expect(groups.map(group => group.label)).toEqual([OPEN, OTHER]);
            expect(ids(groups)).toEqual({ [OTHER]: ['anthropic/claude-x'], [OPEN]: ['meta-llama/llama-4-maverick'] });
            expect(groups[0].items[0].blurb).toBeUndefined();
            // Elsewhere the provider's own models lead.
            expect(modelOptions('QWEN', { live: [{ id: 'qwen-plus' }, { id: 'house-model' }, { id: 'llama-4' }] })
                .map(group => group.label)).toEqual([RECOMMENDED, OTHER, OPEN]);
        });

        it('keep words the server sends over the family\'s', () => {
            const groups = modelOptions('OPENAI_COMPATIBLE', { live: [{ id: 'qwen3-coder:30b', description: 'Our coder' }] });
            expect(groups[0].items[0].blurb).toBe('Our coder');
        });
    });

    it('names a row by its id without the host\'s maker prefix', () => {
        expect(shortName('meta-llama/llama-4-maverick')).toBe('llama-4-maverick');
        expect(shortName('gpt-6.2-sol')).toBe('gpt-6.2-sol');
    });

    it('knows a service from its key\'s prefix only where the prefix is certain', () => {
        expect(choiceForKey('sk-ant-api03-abc')).toBe('ANTHROPIC');
        expect(choiceForKey('  sk-or-v1-abc')).toBe('OPENROUTER');
        expect(choiceForKey('sk-proj-abc')).toBe('OPENAI');
        expect(choiceForKey('sk-svcacct-abc')).toBe('OPENAI');
        // A bare sk- is Qwen's, older OpenAI keys' and many others'.
        expect(choiceForKey('sk-abc')).toBeUndefined();
        expect(choiceForKey('')).toBeUndefined();
        expect(choiceForKey(null)).toBeUndefined();
    });

    it('saves Qwen and OpenRouter as OpenAI-compatible services, and knows them again by address', () => {
        expect(kindOfChoice('QWEN')).toBe('OPENAI_COMPATIBLE');
        expect(kindOfChoice('ANTHROPIC')).toBe('ANTHROPIC');
        expect(choiceOf('OPENAI_COMPATIBLE', 'https://openrouter.ai/api/v1/')).toBe('OPENROUTER');
        expect(choiceOf('OPENAI_COMPATIBLE', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1')).toBe('QWEN');
        expect(choiceOf('OPENAI_COMPATIBLE', 'https://llm.example.com/v1')).toBe('OPENAI_COMPATIBLE');
        expect(choiceOf('OPENAI', null)).toBe('OPENAI');
        expect(recommendedModel('QWEN')).toBe('qwen-plus');
    });

    it('knows a model a host serves under its maker\'s name, with dots for dashes', () => {
        const groups = modelOptions('OPENROUTER', { live: [
            { id: 'openai/gpt-6.2-sol' }, { id: 'anthropic/claude-sonnet-5.5', displayName: 'Anthropic: Claude Sonnet 5.5' }, { id: 'acme/unknown-1' },
        ] });
        const other = groups.find(group => group.label === OTHER).items;
        expect(other.find(model => model.id === 'openai/gpt-6.2-sol')).toEqual(
            { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', blurb: 'Balanced, quick, moderate cost', recommended: undefined });
        expect(other.find(model => model.id === 'anthropic/claude-sonnet-5.5')).toEqual(
            { id: 'anthropic/claude-sonnet-5.5', label: 'Anthropic: Claude Sonnet 5.5', blurb: 'Fast and capable, moderate cost', recommended: undefined });
        expect(other.find(model => model.id === 'acme/unknown-1').blurb).toBeUndefined();
    });
});
