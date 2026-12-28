package com.streamvessel.be.webhook;

import java.time.Instant;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Approves a user's address once, even when two requests approve it at the same moment (a
 * double-clicked save): the insert runs in its own transaction, so the one that loses the race on
 * {@code uq_webhook_trusted_host} reads the winner's row instead of failing its whole request.
 */
@Component
class AddressApprovals {

    private final WebhookTrustedHostRepository trustedHosts;
    private final TransactionTemplate ownTransaction;

    AddressApprovals(WebhookTrustedHostRepository trustedHosts, PlatformTransactionManager transactionManager) {
        this.trustedHosts = trustedHosts;
        this.ownTransaction = new TransactionTemplate(transactionManager);
        this.ownTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    WebhookTrustedHost approve(Long userId, String host, Instant now) {
        WebhookTrustedHost row = new WebhookTrustedHost();
        row.setUserId(userId);
        row.setHost(host);
        row.setApprovedAt(now);
        try {
            return ownTransaction.execute(status -> trustedHosts.save(row));
        } catch (DataIntegrityViolationException alreadyApproved) {
            return trustedHosts.findByUserIdAndHost(userId, host).orElseThrow(() -> alreadyApproved);
        }
    }
}
