package com.streamvessel.be.assistant.aiservice;

/** Which wire format an AI service speaks. Persisted by name. */
public enum AiServiceKind {
    /** Anthropic Messages, at api.anthropic.com. */
    ANTHROPIC,
    /** OpenAI Chat Completions, at api.openai.com. */
    OPENAI,
    /** OpenAI Chat Completions at a URL the user gives: OpenRouter, Mistral, Groq, vLLM, Ollama. */
    OPENAI_COMPATIBLE
}
