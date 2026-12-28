package com.streamvessel.be.zoom.webhook;

import com.streamvessel.be.recording.archive.ArchiveItemRepository;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.archive.ArchiveRuleRepository;
import com.streamvessel.be.recording.archive.ArchiveUploads;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.util.JsonNodes;
import com.streamvessel.be.zoom.ZoomKind;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import java.time.Clock;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Acts on a verified Zoom event. {@code recording.completed} makes the matching rules due now;
 * {@code app_deauthorized} deletes the tokens and the archive's item records for that Zoom user
 * (personal) or account (company), as Zoom's data-deletion rule requires, which leaves the
 * connection revoked until its owner signs in again. Every other event is ignored.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ZoomWebhookService {

    private final OAuthConnectionTokenRepository tokens;
    private final ArchiveRuleRepository rules;
    private final ArchiveItemRepository items;
    private final Clock clock;
    private final ArchiveUploads uploads;

    @Transactional
    public void handle(ZoomKind kind, JsonNode event) {
        String name = JsonNodes.text(event.get("event"));
        JsonNode payload = event.path("payload");
        if ("recording.completed".equals(name)) {
            recordingCompleted(kind, payload);
        } else if ("app_deauthorized".equals(name)) {
            deauthorized(kind, payload);
        }
    }

    private void recordingCompleted(ZoomKind kind, JsonNode payload) {
        String accountId = JsonNodes.text(payload.get("account_id"));
        String hostId = JsonNodes.text(payload.path("object").get("host_id"));
        List<OAuthConnectionToken> matching =
                kind == ZoomKind.PERSONAL ? byUser(kind, hostId) : byAccount(kind, accountId);
        List<UUID> ids = matching.stream()
                .filter(t -> !t.revoked())
                .map(OAuthConnectionToken::getConnectionId)
                .toList();
        if (ids.isEmpty()) {
            return;
        }
        Instant now = clock.instant();
        for (ArchiveRule rule : rules.findAllBySourceConnectionIdIn(ids)) {
            if (!rule.isEnabled() || !coversHost(rule, hostId)) {
                continue;
            }
            rule.setNextRunAt(now);
            rule.setUpdatedAt(now);
            rules.save(rule);
        }
    }

    private void deauthorized(ZoomKind kind, JsonNode payload) {
        String accountId = JsonNodes.text(payload.get("account_id"));
        String userId = JsonNodes.text(payload.get("user_id"));
        List<OAuthConnectionToken> matching =
                kind == ZoomKind.PERSONAL && userId != null ? byUser(kind, userId) : byAccount(kind, accountId);
        List<UUID> ids =
                matching.stream().map(OAuthConnectionToken::getConnectionId).toList();
        for (ArchiveRule rule : rules.findAllBySourceConnectionIdIn(ids)) {
            uploads.abandon(rule);
            items.deleteByRuleId(rule.getId());
            rule.setWatermark(null);
            rule.setUpdatedAt(clock.instant());
            rules.save(rule);
        }
        ids.forEach(tokens::deleteByConnectionId);
        log.info("Zoom deauthorized {} connection(s) of kind {}", ids.size(), kind.wireName());
    }

    private List<OAuthConnectionToken> byUser(ZoomKind kind, String userId) {
        return userId == null
                ? List.of()
                : tokens.findAllByProviderAndGrantKindAndExternalUserId(
                        ZoomTokenService.PROVIDER, kind.wireName(), userId);
    }

    private List<OAuthConnectionToken> byAccount(ZoomKind kind, String accountId) {
        return accountId == null
                ? List.of()
                : tokens.findAllByProviderAndGrantKindAndExternalAccountId(
                        ZoomTokenService.PROVIDER, kind.wireName(), accountId);
    }

    /** A rule naming users covers only an event whose host is one of them, by Zoom id. */
    private static boolean coversHost(ArchiveRule rule, String hostId) {
        return rule.getSourceUserIds() == null
                || (hostId != null
                        && Arrays.asList(rule.getSourceUserIds().split(",")).contains(hostId));
    }
}
