package com.streamvessel.be.zoom.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.archive.ArchiveItemRepository;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.archive.ArchiveRuleRepository;
import com.streamvessel.be.recording.archive.ArchiveUploads;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.zoom.ZoomKind;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import tools.jackson.databind.json.JsonMapper;

class ZoomWebhookServiceTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final UUID RULE = UUID.fromString("99999999-2222-3333-4444-555555555555");

    private final OAuthConnectionTokenRepository tokens = mock(OAuthConnectionTokenRepository.class);
    private final ArchiveRuleRepository rules = mock(ArchiveRuleRepository.class);
    private final ArchiveItemRepository items = mock(ArchiveItemRepository.class);
    private final ArchiveUploads uploads = mock(ArchiveUploads.class);
    private final ZoomWebhookService service =
            new ZoomWebhookService(tokens, rules, items, Clock.fixed(NOW, ZoneOffset.UTC), uploads);
    private final JsonMapper json = JsonMapper.builder().build();

    private static OAuthConnectionToken token(String status) {
        OAuthConnectionToken token = new OAuthConnectionToken();
        token.setConnectionId(CONNECTION);
        token.setStatus(status);
        return token;
    }

    private static ArchiveRule rule(String zoomUserIds) {
        ArchiveRule rule = new ArchiveRule();
        rule.setId(RULE);
        rule.setSourceConnectionId(CONNECTION);
        rule.setEnabled(true);
        rule.setSourceUserIds(zoomUserIds);
        rule.setNextRunAt(NOW.plusSeconds(3600));
        return rule;
    }

    @Test
    void aCompletedRecordingMakesTheHostsRuleDueNow() {
        when(tokens.findAllByProviderAndGrantKindAndExternalUserId("zoom", "personal", "host-1"))
                .thenReturn(List.of(token(OAuthConnectionToken.ACTIVE)));
        ArchiveRule rule = rule(null);
        when(rules.findAllBySourceConnectionIdIn(List.of(CONNECTION))).thenReturn(List.of(rule));

        service.handle(
                ZoomKind.PERSONAL,
                json.readTree("{\"event\":\"recording.completed\",\"payload\":{\"account_id\":\"acc\","
                        + "\"object\":{\"host_id\":\"host-1\"}}}"));

        assertThat(rule.getNextRunAt()).isEqualTo(NOW);
        verify(rules).save(rule);
    }

    @Test
    void aCompanyRuleNamingTheHostsZoomIdIsMadeDue() {
        when(tokens.findAllByProviderAndGrantKindAndExternalAccountId("zoom", "company", "acc"))
                .thenReturn(List.of(token(OAuthConnectionToken.ACTIVE)));
        ArchiveRule rule = rule("someone-else,host-1");
        when(rules.findAllBySourceConnectionIdIn(List.of(CONNECTION))).thenReturn(List.of(rule));

        service.handle(
                ZoomKind.COMPANY,
                json.readTree("{\"event\":\"recording.completed\",\"payload\":{\"account_id\":\"acc\","
                        + "\"object\":{\"host_id\":\"host-1\",\"host_email\":\"ann@corp.test\"}}}"));

        assertThat(rule.getNextRunAt()).isEqualTo(NOW);
        verify(rules).save(rule);
    }

    @Test
    void anEventWithoutAHostLeavesARuleThatNamesUsersAlone() {
        when(tokens.findAllByProviderAndGrantKindAndExternalAccountId("zoom", "company", "acc"))
                .thenReturn(List.of(token(OAuthConnectionToken.ACTIVE)));
        ArchiveRule named = rule("host-1");
        ArchiveRule everyone = rule(null);
        when(rules.findAllBySourceConnectionIdIn(List.of(CONNECTION))).thenReturn(List.of(named, everyone));

        service.handle(
                ZoomKind.COMPANY,
                json.readTree(
                        "{\"event\":\"recording.completed\",\"payload\":{\"account_id\":\"acc\"," + "\"object\":{}}}"));

        assertThat(named.getNextRunAt()).isEqualTo(NOW.plusSeconds(3600));
        assertThat(everyone.getNextRunAt()).isEqualTo(NOW);
    }

    @Test
    void aCompanyRuleLimitedToOtherUsersIsLeftAlone() {
        when(tokens.findAllByProviderAndGrantKindAndExternalAccountId("zoom", "company", "acc"))
                .thenReturn(List.of(token(OAuthConnectionToken.ACTIVE)));
        ArchiveRule rule = rule("someone-else,another");
        when(rules.findAllBySourceConnectionIdIn(List.of(CONNECTION))).thenReturn(List.of(rule));

        service.handle(
                ZoomKind.COMPANY,
                json.readTree("{\"event\":\"recording.completed\",\"payload\":{\"account_id\":\"acc\","
                        + "\"object\":{\"host_id\":\"host-1\"}}}"));

        assertThat(rule.getNextRunAt()).isEqualTo(NOW.plusSeconds(3600));
        verify(rules, never()).save(any());
    }

    @Test
    void deauthorizationDeletesTheTokensAndTheArchiveItems() {
        when(tokens.findAllByProviderAndGrantKindAndExternalAccountId("zoom", "company", "acc"))
                .thenReturn(List.of(token(OAuthConnectionToken.ACTIVE)));
        ArchiveRule rule = rule(null);
        when(rules.findAllBySourceConnectionIdIn(List.of(CONNECTION))).thenReturn(List.of(rule));

        service.handle(
                ZoomKind.COMPANY,
                json.readTree(
                        "{\"event\":\"app_deauthorized\",\"payload\":{\"account_id\":\"acc\",\"user_id\":\"u\"}}"));

        // An item is the only record of its open upload, so the uploads go first.
        InOrder order = inOrder(uploads, items);
        order.verify(uploads).abandon(any());
        order.verify(items).deleteByRuleId(RULE);
        verify(tokens).deleteByConnectionId(CONNECTION);
    }

    @Test
    void anUnknownEventDoesNothing() {
        service.handle(ZoomKind.COMPANY, json.readTree("{\"event\":\"meeting.started\",\"payload\":{}}"));

        verify(rules, never()).save(any());
        verify(tokens, never()).deleteByConnectionId(any());
    }
}
