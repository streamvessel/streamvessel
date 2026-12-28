package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.mcp.audit.AuditLogEntry;
import com.streamvessel.be.mcp.audit.AuditLogWriter;
import com.streamvessel.be.mcp.audit.AuditOutcome;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.UserService;
import java.time.Clock;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.annotation.Profile;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

/**
 * The redirect URIs each user trusts for their own MCP OAuth sign-ins, beyond the server-wide
 * allowlist (docs/design-notes/mcp-oauth.md, Trusted redirect URIs).
 *
 * Only the user's own web session adds one, which is what keeps a link someone else sends from
 * using it. Adding one is emailed and recorded in the activity log, so a user talked into it has
 * a signal afterwards. Removing one revokes every grant approved through it, and every code
 * issued through it and not yet exchanged.
 */
@Slf4j
@Component
@Profile("server")
@RequiredArgsConstructor
class TrustedRedirectUris {

    /** Enough for the clients one person runs; a list nobody can read through is no check. */
    static final int MAX_PER_USER = 10;

    static final String AUDIT_ADDED = "trusted_redirect_uri_added";
    static final String AUDIT_REMOVED = "trusted_redirect_uri_removed";
    /** {@code audit_log.target}'s length. */
    private static final int AUDIT_TARGET_LENGTH = 1300;

    private final McpTrustedRedirectUriRepository rows;
    private final McpOAuthAuthorizationRepository authorizations;
    private final McpTokenService tokens;
    private final UserService users;
    private final UserRepository userRows;
    private final AuditLogWriter audit;
    private final TrustedRedirectUriMailer mailer;
    private final TransactionTemplate transactions;
    private final Clock clock;

    /** Whether the signed-in principal trusts the URI; false for an anonymous one. */
    boolean trusts(Authentication signedIn, String uri) {
        return find(signedIn, uri).isPresent();
    }

    /** The principal's row for the URI, which also says since when. */
    Optional<McpTrustedRedirectUri> find(Authentication signedIn, String uri) {
        if (!RedirectUriPolicy.trustable(uri)) {
            return Optional.empty();
        }
        return Optional.ofNullable(users.findSignedIn(signedIn))
                .flatMap(user -> rows.findByUserIdAndUri(user.getId(), uri));
    }

    List<McpTrustedRedirectUri> list(Long userId) {
        return rows.findAllByUserIdOrderByCreatedAtAsc(userId);
    }

    /**
     * Adds a URI, or answers the row already holding it. 400 for one a user cannot trust; 409 past
     * {@link #MAX_PER_USER}. The caller refuses one on the allowlist. Not transactional: a second
     * request racing this one with the same URI fails the insert, and is answered the row it lost to.
     */
    McpTrustedRedirectUri add(User user, String uri) {
        if (!RedirectUriPolicy.trustable(uri)) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Enter the app's full https callback address, with a plain host and no #fragment or"
                            + " user name, in at most " + RedirectUriPolicy.MAX_TRUSTED_URI_LENGTH + " characters.");
        }
        Optional<McpTrustedRedirectUri> existing = rows.findByUserIdAndUri(user.getId(), uri);
        if (existing.isPresent()) {
            return existing.get();
        }
        if (rows.countByUserId(user.getId()) >= MAX_PER_USER) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT, "You can trust at most " + MAX_PER_USER + " app addresses. Remove one first.");
        }
        McpTrustedRedirectUri row = new McpTrustedRedirectUri();
        row.setUserId(user.getId());
        row.setUri(uri);
        row.setCreatedAt(clock.instant());
        try {
            row = rows.saveAndFlush(row);
        } catch (DataIntegrityViolationException e) {
            return rows.findByUserIdAndUri(user.getId(), uri).orElseThrow(() -> e);
        }
        record(user.getId(), AUDIT_ADDED, uri);
        if (user.getEmail() != null) {
            // No email to send to; the activity log entry above still records it.
            mailer.added(user.getEmail(), uri, row.getCreatedAt());
        }
        return row;
    }

    /**
     * Removes a URI, drops the codes issued through it and not yet exchanged, and revokes the grants
     * approved through it. False when the id is not one of the user's, which the controller answers
     * 404.
     *
     * The row is deleted and committed first, so no new consent through the URI passes; then the
     * codes and grants go in one transaction, codes first, so an exchange racing the delete fails its
     * version-checked save and the grant lookup that follows sees every grant there will be. If that
     * transaction fails, the row is put back and the failure rethrown: the user is where they
     * started and can remove it again, rather than holding live grants through a URI no longer on
     * their list, which a retry could not find.
     */
    boolean remove(Long userId, UUID id) {
        var found = rows.findByIdAndUserId(id, userId);
        if (found.isEmpty()) {
            return false;
        }
        McpTrustedRedirectUri row = found.get();
        String uri = row.getUri();
        rows.delete(row);
        try {
            transactions.executeWithoutResult(status -> {
                authorizations.deleteUnexchangedByUserAndRedirect(userId, uri);
                for (UUID grantId : authorizations.findGrantIdsByUserAndRedirect(userId, uri)) {
                    tokens.revoke(userId, grantId);
                }
            });
        } catch (RuntimeException e) {
            restore(row, e);
            throw e;
        }
        record(userId, AUDIT_REMOVED, uri);
        return true;
    }

    /** A fresh row with the same URI and date: the list shows it as it was, and removing it works again. */
    private void restore(McpTrustedRedirectUri removed, RuntimeException cause) {
        McpTrustedRedirectUri row = new McpTrustedRedirectUri();
        row.setUserId(removed.getUserId());
        row.setUri(removed.getUri());
        row.setCreatedAt(removed.getCreatedAt());
        try {
            rows.saveAndFlush(row);
        } catch (RuntimeException e) {
            cause.addSuppressed(e);
            log.error(
                    "Trusted redirect URI removed but its grants not revoked, and it could not be restored "
                            + "(userId={}); revoke them from the MCP page",
                    removed.getUserId(),
                    e);
        }
    }

    /** As a tool call's row is, only while the user keeps the log on, and never failing the change. */
    private void record(Long userId, String action, String uri) {
        try {
            if (!userRows.findAuditLogEnabledById(userId).orElse(true)) {
                return;
            }
            AuditLogEntry entry = new AuditLogEntry();
            entry.setUserId(userId);
            entry.setAction(action);
            entry.setTarget(uri.length() <= AUDIT_TARGET_LENGTH ? uri : uri.substring(0, AUDIT_TARGET_LENGTH));
            entry.setOutcome(AuditOutcome.OK);
            audit.write(entry);
        } catch (RuntimeException e) {
            log.warn("Trusted redirect URI change could not be audited (userId={}, action={})", userId, action, e);
        }
    }
}
