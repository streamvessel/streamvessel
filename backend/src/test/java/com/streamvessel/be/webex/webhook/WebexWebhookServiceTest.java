package com.streamvessel.be.webex.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.archive.ArchiveRuleRepository;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class WebexWebhookServiceTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final OAuthConnectionTokenRepository tokens = mock(OAuthConnectionTokenRepository.class);
    private final ArchiveRuleRepository rules = mock(ArchiveRuleRepository.class);
    private final WebexWebhookService service =
            new WebexWebhookService(tokens, rules, Clock.fixed(NOW, ZoneOffset.UTC));
    private final ArchiveRule rule = new ArchiveRule();

    @BeforeEach
    void setUp() {
        OAuthConnectionToken grant = new OAuthConnectionToken();
        grant.setConnectionId(CONNECTION);
        grant.setProvider("webex");
        grant.setExternalUserId("person-1");
        grant.setExternalAccountId("org-1");
        grant.setStatus(OAuthConnectionToken.ACTIVE);
        when(tokens.findById(CONNECTION)).thenReturn(Optional.of(grant));
        rule.setEnabled(true);
        rule.setNextRunAt(NOW.plusSeconds(3600));
        when(rules.findBySourceConnectionId(CONNECTION)).thenReturn(Optional.of(rule));
    }

    private static JsonNode event(String resource, String name, String createdBy, String orgId) {
        return JSON.readTree("{\"resource\":\"" + resource + "\",\"event\":\"" + name + "\",\"createdBy\":\""
                + createdBy + "\",\"orgId\":\"" + orgId + "\"}");
    }

    @Test
    void aNewRecordingMakesTheRuleDueNow() {
        service.handle(CONNECTION, event("recordings", "created", "person-1", "org-x"));

        assertThat(rule.getNextRunAt()).isEqualTo(NOW);
        verify(rules).save(rule);
    }

    @Test
    void anEventFromSomeoneElseOrOfAnotherKindIsIgnored() {
        service.handle(CONNECTION, event("recordings", "created", "person-2", "org-2"));
        service.handle(CONNECTION, event("meetings", "created", "person-1", "org-1"));
        service.handle(CONNECTION, event("recordings", "deleted", "person-1", "org-1"));

        verify(rules, never()).save(any());
    }

    @Test
    void aZoomOrUnknownConnectionIsIgnored() {
        when(tokens.findById(CONNECTION)).thenReturn(Optional.empty());

        service.handle(CONNECTION, event("recordings", "created", "person-1", "org-1"));

        verify(rules, never()).save(any());
    }
}
