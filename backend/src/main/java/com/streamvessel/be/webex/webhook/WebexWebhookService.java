package com.streamvessel.be.webex.webhook;

import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.archive.ArchiveRuleRepository;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.util.JsonNodes;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.time.Clock;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Acts on a verified Webex event: a new recording ({@code recordings}/{@code created}) makes the
 * connection's archive rule due now. The event must also come from the person or organization the
 * connection was granted by, so a valid signature for one connection cannot wake another. Every
 * other event is ignored; a revoked grant shows at the next refresh, as {@code invalid_grant}.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class WebexWebhookService {

    private final OAuthConnectionTokenRepository tokens;
    private final ArchiveRuleRepository rules;
    private final Clock clock;

    @Transactional
    public void handle(UUID connectionId, JsonNode event) {
        if (!"recordings".equals(JsonNodes.text(event.get("resource")))
                || !"created".equals(JsonNodes.text(event.get("event")))) {
            return;
        }
        OAuthConnectionToken grant = tokens.findById(connectionId)
                .filter(t -> WebexTokenService.PROVIDER.equals(t.getProvider()))
                .filter(t -> !t.revoked())
                .orElse(null);
        if (grant == null || !sameOwner(grant, event)) {
            return;
        }
        rules.findBySourceConnectionId(connectionId)
                .filter(ArchiveRule::isEnabled)
                .ifPresent(rule -> {
                    Instant now = clock.instant();
                    rule.setNextRunAt(now);
                    rule.setUpdatedAt(now);
                    rules.save(rule);
                });
    }

    private static boolean sameOwner(OAuthConnectionToken grant, JsonNode event) {
        String createdBy = JsonNodes.text(event.get("createdBy"));
        String orgId = JsonNodes.text(event.get("orgId"));
        return Objects.equals(createdBy, grant.getExternalUserId())
                || (orgId != null && Objects.equals(orgId, grant.getExternalAccountId()));
    }
}
