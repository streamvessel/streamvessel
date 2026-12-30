package com.streamvessel.be.assistant.aiservice;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.net.URI;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** One AI service a user brought. {@code apiKey} is ciphertext under {@code salt}; never answered. */
@Entity
@Table(name = "assistant_ai_services")
@Getter
@Setter
public class AiService {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false, updatable = false)
    private Long userId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private AiServiceKind kind;

    @Column(nullable = false, length = 100)
    private String name;

    /** Set only for {@link AiServiceKind#OPENAI_COMPATIBLE}. */
    @Column(length = 2048)
    private String baseUrl;

    @Column(nullable = false, length = 200)
    private String model;

    @Column(nullable = false, columnDefinition = "TEXT")
    private String apiKey;

    @Column(nullable = false, length = 64)
    private String salt;

    /** The key's last four characters, or null: see {@link ApiKeyHint}. Not secret, but never logged. */
    @Column(length = 4)
    private String apiKeyHint;

    /** When the key was last saved; null for a row saved before it was kept. */
    private Instant apiKeySavedAt;

    @Column(nullable = false)
    private boolean isDefault;

    @Column(nullable = false, updatable = false)
    private Instant createdAt;

    /** A new key: its ciphertext, with the hint and date taken from the plaintext, which is not kept. */
    public void storeKey(String ciphertext, String plaintext, Instant savedAt) {
        this.apiKey = ciphertext;
        this.apiKeyHint = ApiKeyHint.of(plaintext);
        this.apiKeySavedAt = savedAt;
    }

    /** Who runs the service, and so receives what the assistant reads: "Anthropic", "OpenAI", or a custom address's host. */
    public String runBy() {
        return switch (kind) {
            case ANTHROPIC -> "Anthropic";
            case OPENAI -> "OpenAI";
            case OPENAI_COMPATIBLE -> {
                String host = baseUrl == null ? null : URI.create(baseUrl).getHost();
                yield host == null ? name : host;
            }
        };
    }
}
