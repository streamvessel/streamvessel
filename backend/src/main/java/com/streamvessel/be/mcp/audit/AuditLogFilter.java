package com.streamvessel.be.mcp.audit;

import jakarta.persistence.criteria.Predicate;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * Which rows of one account's log a reader asked for. Every field narrows; an empty set means "any".
 * The account itself is not a field: {@link #toSpecification} takes the user id and adds it first, so
 * no caller can leave it out.
 *
 * @param from          inclusive
 * @param to            exclusive; null for no end
 * @param withoutToken  also match rows no token wrote (a trusted redirect URI added on the web)
 * @param search        case-insensitive text looked for in the object key and the target
 */
public record AuditLogFilter(
        Instant from,
        Instant to,
        Set<String> actions,
        Set<AuditOutcome> outcomes,
        Set<UUID> tokenIds,
        boolean withoutToken,
        Set<UUID> connectionIds,
        String bucket,
        String search) {

    /** The range read when the request names neither end. */
    private static final Duration DEFAULT_RANGE = Duration.ofDays(30);

    /** Names the rows no token wrote, in the {@code tokenId} parameter. */
    private static final String WITHOUT_TOKEN = "none";

    static final int MAX_VALUES = 50;
    static final Instant LAST_STORABLE = Instant.parse("9999-12-31T00:00:00Z");
    static final int MAX_SEARCH = 200;
    private static final int MAX_ACTION = 64;

    /** Builds a filter from request parameters, refusing what cannot be a real question with 400. */
    public static AuditLogFilter of(
            Instant from,
            Instant to,
            List<String> actions,
            List<String> outcomes,
            List<String> tokenIds,
            List<String> connectionIds,
            String bucket,
            String search,
            Instant now) {
        if (to != null && !isStorable(to)) {
            throw badRequest("from or to is outside the years 1970 to 9999");
        }
        if (from == null) {
            from = (to == null ? now : to).minus(DEFAULT_RANGE);
        }
        if (!isStorable(from)) {
            throw badRequest("from or to is outside the years 1970 to 9999");
        }
        if (to != null && from.isAfter(to)) {
            throw badRequest("from is after to");
        }
        Set<String> actionSet = new LinkedHashSet<>();
        for (String action : capped(actions, "action")) {
            if (action.isBlank() || action.length() > MAX_ACTION) {
                throw badRequest("action is blank or too long");
            }
            actionSet.add(action);
        }
        Set<AuditOutcome> outcomeSet = new LinkedHashSet<>();
        for (String outcome : capped(outcomes, "outcome")) {
            try {
                outcomeSet.add(AuditOutcome.valueOf(outcome.toUpperCase(Locale.ROOT)));
            } catch (IllegalArgumentException unknown) {
                throw badRequest("outcome is not one of OK, ERROR, REFUSED");
            }
        }
        Set<UUID> tokenSet = new LinkedHashSet<>();
        boolean withoutToken = false;
        for (String tokenId : capped(tokenIds, "tokenId")) {
            if (WITHOUT_TOKEN.equals(tokenId)) {
                withoutToken = true;
            } else {
                tokenSet.add(uuid(tokenId, "tokenId"));
            }
        }
        Set<UUID> connectionSet = new LinkedHashSet<>();
        for (String connectionId : capped(connectionIds, "connectionId")) {
            connectionSet.add(uuid(connectionId, "connectionId"));
        }
        String trimmedSearch = blankToNull(search);
        if (trimmedSearch != null && trimmedSearch.length() > MAX_SEARCH) {
            throw badRequest("q is longer than " + MAX_SEARCH + " characters");
        }
        return new AuditLogFilter(
                from,
                to,
                Set.copyOf(actionSet),
                Set.copyOf(outcomeSet),
                Set.copyOf(tokenSet),
                withoutToken,
                Set.copyOf(connectionSet),
                blankToNull(bucket),
                trimmedSearch);
    }

    /** The rows of {@code userId}'s log this filter matches. */
    public Specification<AuditLogEntry> toSpecification(Long userId) {
        return (root, query, builder) -> {
            List<Predicate> predicates = new ArrayList<>();
            predicates.add(builder.equal(root.get("userId"), userId));
            if (from != null) {
                predicates.add(builder.greaterThanOrEqualTo(root.get("createdAt"), from));
            }
            if (to != null) {
                predicates.add(builder.lessThan(root.get("createdAt"), to));
            }
            if (!actions.isEmpty()) {
                predicates.add(root.get("action").in(actions));
            }
            if (!outcomes.isEmpty()) {
                predicates.add(root.get("outcome").in(outcomes));
            }
            if (!tokenIds.isEmpty() || withoutToken) {
                List<Predicate> tokens = new ArrayList<>();
                if (!tokenIds.isEmpty()) {
                    tokens.add(root.get("tokenId").in(tokenIds));
                }
                if (withoutToken) {
                    tokens.add(builder.isNull(root.get("tokenId")));
                }
                predicates.add(builder.or(tokens.toArray(Predicate[]::new)));
            }
            if (!connectionIds.isEmpty()) {
                predicates.add(root.get("connectionId").in(connectionIds));
            }
            if (bucket != null) {
                predicates.add(builder.equal(root.get("bucket"), bucket));
            }
            if (search != null) {
                String pattern = "%" + escapeLike(search.toLowerCase(Locale.ROOT)) + "%";
                predicates.add(builder.or(
                        builder.like(builder.lower(root.get("objectKey")), pattern, '\\'),
                        builder.like(builder.lower(root.get("target")), pattern, '\\')));
            }
            return builder.and(predicates.toArray(Predicate[]::new));
        };
    }

    static String escapeLike(String text) {
        return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }

    private static List<String> capped(List<String> values, String name) {
        if (values == null) {
            return List.of();
        }
        List<String> present = values.stream()
                .filter(value -> value != null && !value.isBlank())
                .toList();
        if (present.size() > MAX_VALUES) {
            throw badRequest("more than " + MAX_VALUES + " values for " + name);
        }
        return present;
    }

    private static UUID uuid(String value, String name) {
        try {
            return UUID.fromString(value);
        } catch (IllegalArgumentException malformed) {
            throw badRequest(name + " is not an id");
        }
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    /** The database refuses some instants Java accepts; a time outside these years is a 400, not a 500. */
    static boolean isStorable(Instant instant) {
        return !instant.isBefore(Instant.EPOCH) && instant.isBefore(LAST_STORABLE);
    }

    private static ResponseStatusException badRequest(String reason) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }
}
