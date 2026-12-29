package com.streamvessel.be.mcp.token;

import static java.util.regex.Pattern.UNICODE_CHARACTER_CLASS;

import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.util.KeyPrefixes;
import jakarta.validation.Validator;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

/**
 * Turns the places a user asked a credential to be limited to into scope rows, for a token minted
 * on the token page and for a connection approved on the OAuth consent screen alike. Every refusal
 * is a {@link ResponseStatusException}: a 400 for a malformed place, the 404 reading the connection
 * would give for one the user does not reach.
 */
@Component
@RequiredArgsConstructor
public class TokenScopeRows {

    public static final int MAX_SCOPES = 50;

    /** Any run of whitespace and slashes, in any order. Unicode mode, or \s is ASCII only and a
     *  pasted non-breaking space or NEXT LINE would keep the slash behind it. */
    private static final Pattern LEADING_SPACES_AND_SLASHES = Pattern.compile("^[\\s/]+", UNICODE_CHARACTER_CLASS);

    private final ConnectionShareService connectionShareService;
    /** The DTO's own constraints, run here because the consent screen's places arrive as a form
     *  field that no {@code @Valid} reads. */
    private final Validator validator;

    /**
     * Validated in full before anything is looked up, then one lookup per distinct connection
     * rather than one per row: several buckets or prefixes on one connection is the ordinary shape.
     *
     * Every named connection is resolved as the caller, so a credential cannot be scoped to a
     * stranger's connection. A share counts: a scoped credential over a connection shared with you
     * is the tightest configuration there is, and refusing it here would make it unreachable.
     *
     * @return empty for none named, which means the whole account
     */
    public List<McpTokenScope> resolve(User user, List<McpTokenScopeDto> requested) {
        List<McpTokenScope> rows = normalise(requested);
        rows.stream()
                .map(McpTokenScope::getConnectionId)
                .distinct()
                // Every MCP tool works on S3 or Azure objects, so a scope naming another connector
                // describes a credential that could do nothing at all.
                .forEach(connectionId -> ConnectorGuard.requireObjectStorage(
                        connectionShareService.resolveAccess(user, connectionId).connection()));
        return rows;
    }

    /** One place, checked as {@link #resolve} checks each of several. */
    public McpTokenScope resolveOne(User user, McpTokenScopeDto requested) {
        // Not List.of, which throws on the contains(null) that normalise asks.
        return resolve(user, Collections.singletonList(requested)).getFirst();
    }

    /** The rows as they are stored, checked without looking anything up. */
    private List<McpTokenScope> normalise(List<McpTokenScopeDto> requested) {
        if (requested == null || requested.isEmpty()) {
            return List.of();
        }
        if (requested.size() > MAX_SCOPES) {
            throw badRequest("At most " + MAX_SCOPES + " places may be named");
        }
        // A null element passes @Valid, which does not cascade into one, and would NPE in toRow.
        if (requested.contains(null)) {
            throw badRequest("A scope entry is null");
        }
        requested.forEach(this::requireValid);
        List<McpTokenScope> rows = requested.stream().map(TokenScopeRows::toRow).toList();
        requireNoDuplicates(rows);
        return rows;
    }

    private void requireValid(McpTokenScopeDto dto) {
        // The first by field name, so a place breaking several constraints always gets one answer.
        validator.validate(dto).stream()
                .map(violation -> violation.getPropertyPath() + " " + violation.getMessage())
                .sorted()
                .findFirst()
                .ifPresent(reason -> {
                    throw badRequest(reason);
                });
    }

    /** A row repeated, easy from a UI that lets the same scope be added twice, violates the
     *  table's unique constraint, which would surface as a 500 rather than a refusal. */
    private static void requireNoDuplicates(List<McpTokenScope> rows) {
        Set<List<Object>> seen = new HashSet<>();
        for (McpTokenScope row : rows) {
            if (!seen.add(List.of(row.getConnectionId(), row.getBucket(), row.getKeyPrefix()))) {
                throw badRequest("The same scope is named twice");
            }
        }
    }

    /**
     * Refused where a share scope would be refused. The key prefix is normalised more tightly than
     * a share's, which keeps a leading space: here leading whitespace and slashes both go, because
     * a prefix that begins with either matches none of the keys it was typed to name.
     */
    private static McpTokenScope toRow(McpTokenScopeDto dto) {
        String bucket = dto.bucket() == null ? "" : dto.bucket().trim();
        // A blank-but-present bucket would silently mean "every bucket", which is the opposite of
        // what someone who typed spaces into the field meant.
        if (bucket.isEmpty() && dto.bucket() != null) {
            throw badRequest("Bucket is blank: omit it to name every bucket the connection reaches");
        }
        // Leading slashes and spaces stripped together, or " /team" and "/ /team" keep a slash
        // behind the first strip, match no key, and the token is silently inert.
        String rawPrefix = dto.keyPrefix() == null ? "" : dto.keyPrefix();
        String stripped = LEADING_SPACES_AND_SLASHES.matcher(rawPrefix).replaceFirst("");
        String prefix = KeyPrefixes.toFolderPrefix(stripped.strip());
        // Same reason as the blank bucket: a prefix of only slashes and spaces would silently
        // widen the token to the whole bucket.
        if (!rawPrefix.isEmpty() && prefix.isEmpty()) {
            throw badRequest("Key prefix is blank: omit it to name the whole bucket");
        }
        if (bucket.isEmpty() && !prefix.isEmpty()) {
            throw badRequest("A key prefix needs a bucket: without one it would name that folder in every "
                    + "bucket the connection reaches");
        }
        // Measured after the slash is added: @Size(max = 1024) passes a value this then grows.
        if (prefix.length() > ShareScope.MAX_KEY_PREFIX_LENGTH) {
            throw badRequest("Key prefix is too long; it may be at most "
                    + ShareScope.MAX_KEY_PREFIX_LENGTH + " characters once a trailing "
                    + "slash is added");
        }
        McpTokenScope row = new McpTokenScope();
        row.setConnectionId(dto.connectionId());
        row.setBucket(bucket);
        row.setKeyPrefix(prefix);
        return row;
    }

    private static ResponseStatusException badRequest(String reason) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }
}
