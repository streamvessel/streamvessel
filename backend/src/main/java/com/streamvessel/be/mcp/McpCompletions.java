package com.streamvessel.be.mcp;

import com.streamvessel.be.mcp.dto.McpConnection;
import com.streamvessel.be.mcp.tool.McpConnectionTools;
import com.streamvessel.be.util.BucketPath;
import io.modelcontextprotocol.spec.McpSchema.CompleteRequest;
import io.modelcontextprotocol.spec.McpSchema.CompleteResult.CompleteCompletion;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Stream;
import org.springframework.stereotype.Component;

/**
 * The values every completion on this server may offer, and the budget they run under.
 *
 * One component because there is one rule to keep: a completion must not be a way to learn that a
 * connection exists which the token was not given, or {@code list_connections} stops being the whole
 * answer to what it reaches. Everything here goes through that tool rather than a repository, so the
 * rule holds by construction — and holds the same way for prompts and for resource templates, which
 * is what a second copy would eventually get wrong.
 */
@Component
public class McpCompletions {

    /** Values one answer carries. Past this the answer reports {@code hasMore}. */
    public static final int MAX_VALUES = 100;

    private static final CompleteCompletion NOTHING = new CompleteCompletion(List.of(), 0, false);

    private final McpConnectionTools connectionTools;
    private final McpCallContext callContext;
    /**
     * One budget per token across every completion surface — prompts and resource templates alike —
     * and deliberately not the bean every tool call shares. A typeahead firing per keystroke would
     * otherwise spend a destructive call's allowance, and with it the one "first refusal" slot
     * {@code McpToolCallRecorder} uses to decide a refusal is worth an audit row: a refused delete
     * would go unrecorded because someone was typing.
     */
    private final McpRateLimiter budget;

    public McpCompletions(McpConnectionTools connectionTools, McpCallContext callContext, McpProperties properties) {
        this.connectionTools = connectionTools;
        this.callContext = callContext;
        this.budget = new McpRateLimiter(properties);
    }

    /** Every connection this token reaches, owned and shared. The single source. */
    public Stream<McpConnection> reachable() {
        return connectionTools.listConnections().stream();
    }

    /**
     * Every connection answering to an id or a name, in one pass. Callers branch on the size rather
     * than asking twice: a second listing is a second set of database reads, and two snapshots can
     * disagree — a connection deleted between them turns "more than one is named X" into "no
     * connection called X", which is the one answer that does not tell the caller what to do.
     */
    public List<McpConnection> named(String nameOrId) {
        if (nameOrId == null || nameOrId.isBlank()) {
            return List.of();
        }
        return reachable()
                .filter(connection ->
                        nameOrId.equals(connection.id().toString()) || nameOrId.equalsIgnoreCase(connection.name()))
                .toList();
    }

    /**
     * The one connection a caller named, or empty when none or several answer. Names are neither
     * unique nor mandatory, so an ambiguous one resolves to nothing rather than to a guess —
     * addressing the wrong account's bucket is worse than being asked to use the id.
     */
    public Optional<McpConnection> resolve(String nameOrId) {
        List<McpConnection> matches = named(nameOrId);
        return matches.size() == 1 ? Optional.of(matches.getFirst()) : Optional.empty();
    }

    /**
     * The two arguments every completion surface here shares. Kept in one place because the values
     * are the same and the authorization rule behind them is the same; a surface adds only the
     * arguments that are its own.
     *
     * The {@code bucket} case offers every name match rather than only an unambiguous one: a
     * completion that lists one connection's buckets under a shared name costs nothing, where a
     * resource read that resolved the same name would be addressing the wrong account.
     */
    public CompleteCompletion standard(CompleteRequest request) {
        String typed = request.argument().value();
        return switch (request.argument().name()) {
            case "connection" -> budgeted(() -> matching(reachable().map(McpConnection::name), typed));
            case "bucket" ->
                budgeted(() -> matching(bucketsOf(named(argument(request, "connection")).stream()), typed));
            default -> NOTHING;
        };
    }

    /** An argument the client has already filled in, or null. */
    public static String argument(CompleteRequest request, String name) {
        return request.context() == null || request.context().arguments() == null
                ? null
                : request.context().arguments().get(name);
    }

    /**
     * Values a caller has already narrowed — sorted, capped, and honest about being capped. Unlike
     * {@link #matching} it applies no prefix filter of its own: a listing the provider filtered is
     * already narrowed, and filtering the re-encoded form against raw typed text can only drop
     * matches it should have kept.
     */
    public CompleteCompletion page(Stream<String> values) {
        List<String> all = values.filter(value -> value != null && !value.isBlank())
                .distinct()
                .sorted()
                .toList();
        boolean more = all.size() > MAX_VALUES;
        return new CompleteCompletion(more ? List.copyOf(all.subList(0, MAX_VALUES)) : all, all.size(), more);
    }

    /**
     * The buckets a connection is known to reach without asking the provider. A scoped connection
     * and a share both report their single {@code bucket/prefix/} in the listing, so this costs
     * nothing beyond the listing already fetched.
     *
     * An unscoped connection completes to nothing on purpose: naming its buckets means a live
     * {@code ListBuckets} against the user's provider, and a completion runs per keystroke.
     * {@code list_buckets} answers that on demand, once.
     */
    public Stream<String> bucketsOf(Stream<McpConnection> connections) {
        return connections
                .map(McpConnection::bucketPath)
                .filter(path -> path != null && !path.isBlank())
                .map(BucketPath::parse)
                .filter(BucketPath::isScoped)
                .map(BucketPath::bucket);
    }

    /**
     * Case-insensitive prefix match, which is what a person typing into the box expects. A list
     * longer than the ceiling reports {@code hasMore} rather than presenting its first page as the
     * whole answer — a bare {@code List} return has the framework label a truncated list complete.
     */
    public CompleteCompletion matching(Stream<String> values, String typed) {
        String lower = typed == null ? "" : typed.toLowerCase(Locale.ROOT);
        return page(values.filter(
                value -> value != null && value.toLowerCase(Locale.ROOT).startsWith(lower)));
    }

    /**
     * Runs a completion that reads, or answers nothing when this token is over its ceiling. Only
     * completions that actually read should go through here: an argument with nothing to offer
     * answers before the budget is touched, or a keystroke in a box this server cannot help with
     * spends a real allowance on a structurally empty result.
     */
    public CompleteCompletion budgeted(Supplier<CompleteCompletion> read) {
        UUID tokenId = callContext.tokenId();
        if (tokenId == null || !budget.tryAcquire(tokenId).granted()) {
            return nothing();
        }
        try {
            return read.get();
        } finally {
            budget.release(tokenId);
        }
    }

    public static CompleteCompletion nothing() {
        return NOTHING;
    }
}
