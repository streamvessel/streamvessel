package com.streamvessel.be.recording.archive;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.integration.AbstractPostgresIT;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The archive repositories' writes, called the way the worker calls them: with no surrounding
 * transaction. A {@code @Modifying} query without its own {@code @Transactional} throws there.
 */
@SpringBootTest
@ActiveProfiles("flyway-it")
class ArchiveRepositoriesIT extends AbstractPostgresIT {

    private static final Instant CLAIMED = Instant.parse("2026-10-31T10:00:00Z");

    @Autowired
    private ArchiveRuleRepository rules;

    @Autowired
    private ArchiveItemRepository items;

    @Autowired
    private OAuthConnectionTokenRepository tokens;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @BeforeEach
    void clear() {
        items.deleteAll();
        rules.deleteAll();
        tokens.deleteAll();
    }

    private void grant(UUID connectionId, String provider) {
        OAuthConnectionToken token = new OAuthConnectionToken();
        token.setConnectionId(connectionId);
        token.setProvider(provider);
        token.setGrantKind("personal");
        token.setAccessToken("a");
        token.setRefreshToken("r");
        token.setSalt("salt");
        token.setExpiresAt(CLAIMED);
        token.setStatus(OAuthConnectionToken.ACTIVE);
        token.setUpdatedAt(CLAIMED);
        tokens.save(token);
    }

    private ArchiveRule rule(String claimedBy) {
        ArchiveRule rule = new ArchiveRule();
        rule.setUserId(1L);
        rule.setSourceConnectionId(UUID.randomUUID());
        rule.setDestinationConnectionId(UUID.randomUUID());
        rule.setDestinationBucket("bucket");
        rule.setDestinationPrefix("");
        rule.setKinds("VIDEO");
        rule.setAfterCopy(ArchiveService.KEEP);
        rule.setIntervalHours(24);
        rule.setArchiveFrom(LocalDate.parse("2026-10-01"));
        rule.setEnabled(true);
        rule.setClaimedBy(claimedBy);
        rule.setClaimedAt(CLAIMED);
        rule.setCreatedAt(CLAIMED);
        rule.setUpdatedAt(CLAIMED);
        return rules.save(rule);
    }

    private ArchiveItem item(UUID ruleId, String fileId) {
        ArchiveItem item = new ArchiveItem();
        item.setRuleId(ruleId);
        item.setSourceUserId("me");
        item.setRecordingId("m==");
        item.setFileId(fileId);
        item.setName(fileId + ".mp4");
        item.setDestinationConnectionId(UUID.randomUUID());
        item.setDestinationBucket("bucket");
        item.setDestinationKey("archive/" + fileId + ".mp4");
        item.setSize(10);
        item.setStatus(ArchiveItem.COPIED);
        item.setUpdatedAt(CLAIMED);
        return items.save(item);
    }

    @Test
    void aWorkerClaimsOnlyTheRulesOfProvidersItIsConfiguredFor() {
        ArchiveRule zoom = rule(null);
        ArchiveRule webex = rule(null);
        grant(zoom.getSourceConnectionId(), "zoom");
        grant(webex.getSourceConnectionId(), "webex");
        for (ArchiveRule rule : List.of(zoom, webex)) {
            rule.setNextRunAt(CLAIMED.minusSeconds(60));
            rule.setClaimedAt(null);
            rules.save(rule);
        }
        TransactionTemplate transactions = new TransactionTemplate(transactionManager);

        List<ArchiveRule> zoomOnly = transactions.execute(status -> rules.claimCandidates(
                CLAIMED, CLAIMED.minusSeconds(1800), List.of("zoom"), List.of(), PageRequest.of(0, 10)));
        List<ArchiveRule> both = transactions.execute(status -> rules.claimCandidates(
                CLAIMED, CLAIMED.minusSeconds(1800), List.of("zoom", "webex"), List.of(), PageRequest.of(0, 10)));

        assertThat(zoomOnly).extracting(ArchiveRule::getId).containsExactly(zoom.getId());
        assertThat(both).extracting(ArchiveRule::getId).containsExactlyInAnyOrder(zoom.getId(), webex.getId());
    }

    @Test
    void aCompanyConnectionsRuleWaitsUntilItsProviderOffersThem() {
        ArchiveRule rule = rule(null);
        grant(rule.getSourceConnectionId(), "zoom");
        OAuthConnectionToken company =
                tokens.findById(rule.getSourceConnectionId()).orElseThrow();
        company.setGrantKind("company");
        tokens.save(company);
        rule.setNextRunAt(CLAIMED.minusSeconds(60));
        rule.setClaimedAt(null);
        rules.save(rule);

        assertThat(claimable(rule, List.of())).isFalse();
        assertThat(claimable(rule, List.of("webex"))).isFalse();
        assertThat(claimable(rule, List.of("zoom"))).isTrue();
    }

    private boolean claimable(ArchiveRule rule, List<String> companyProviders) {
        return new TransactionTemplate(transactionManager)
                        .execute(status -> rules.claimCandidates(
                                CLAIMED,
                                CLAIMED.minusSeconds(1800),
                                List.of("zoom", "webex"),
                                companyProviders,
                                PageRequest.of(0, 10)))
                        .stream()
                        .anyMatch(r -> r.getId().equals(rule.getId()));
    }

    @Test
    void renewClaimWorksOutsideATransactionAndOnlyForTheHolder() {
        ArchiveRule rule = rule("w1");
        Instant later = CLAIMED.plus(10, ChronoUnit.MINUTES);

        assertThat(rules.renewClaim(rule.getId(), "w1", later)).isEqualTo(1);
        assertThat(rules.renewClaim(rule.getId(), "w2", later.plusSeconds(60))).isZero();

        assertThat(rules.findById(rule.getId()).orElseThrow().getClaimedAt()).isEqualTo(later);
    }

    @Test
    void dueNowWorksOutsideATransaction() {
        ArchiveRule rule = rule(null);
        Instant now = CLAIMED.plus(1, ChronoUnit.HOURS);

        assertThat(rules.dueNow(List.of(rule.getSourceConnectionId()), now)).isEqualTo(1);

        assertThat(rules.findById(rule.getId()).orElseThrow().getNextRunAt()).isEqualTo(now);
    }

    @Test
    void deleteByRuleIdWorksOutsideATransactionAndLeavesOtherRulesItems() {
        ArchiveRule rule = rule(null);
        ArchiveRule other = rule(null);
        item(rule.getId(), "a");
        item(rule.getId(), "b");
        item(other.getId(), "c");

        assertThat(items.deleteByRuleId(rule.getId())).isEqualTo(2);

        assertThat(items.findAll()).extracting(ArchiveItem::getFileId).containsExactly("c");
    }

    @Test
    void deleteBySourceConnectionIdWorksOutsideATransaction() {
        ArchiveRule rule = rule(null);

        assertThat(rules.deleteBySourceConnectionId(rule.getSourceConnectionId()))
                .isEqualTo(1);

        assertThat(rules.findById(rule.getId())).isEmpty();
    }
}
