package com.streamvessel.be.mcp.prompt;

import com.streamvessel.be.mcp.McpCompletions;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.util.KeyPrefixes;
import io.modelcontextprotocol.spec.McpSchema.CompleteRequest;
import io.modelcontextprotocol.spec.McpSchema.CompleteResult.CompleteCompletion;
import io.modelcontextprotocol.spec.McpSchema.GetPromptResult;
import io.modelcontextprotocol.spec.McpSchema.PromptMessage;
import io.modelcontextprotocol.spec.McpSchema.Role;
import io.modelcontextprotocol.spec.McpSchema.TextContent;
import java.util.List;
import org.springframework.ai.mcp.annotation.McpArg;
import org.springframework.ai.mcp.annotation.McpComplete;
import org.springframework.ai.mcp.annotation.McpPrompt;
import org.springframework.stereotype.Component;

/**
 * The prompts the server advertises, and the argument completions behind them.
 *
 * The server has always advertised a {@code prompts} and a {@code completions} capability and
 * registered neither, so a conformant client's {@code completion/complete} had nothing to dispatch
 * to. Narrowing the advertised capabilities is not the fix — {@code mcp-core} registers request
 * handlers only for capabilities that are advertised, so un-advertising one turns a routine client
 * probe into a permanently leaked connection. The capability is satisfied instead.
 *
 * Each prompt is a plan the model executes with the tools; none of them reach storage themselves.
 * The connection argument is therefore a human-readable name, not a UUID: completion hands back the
 * values a client inserts verbatim, and a list of UUIDs is a dropdown nobody can read. The model
 * resolves the name through {@code list_connections}, which keeps ids the only way a tool addresses
 * a connection.
 */
@Component
public class McpPrompts {

    private final McpCompletions completions;

    public McpPrompts(McpCompletions completions) {
        this.completions = completions;
    }

    @McpPrompt(
            name = "audit_prefix",
            title = "Audit a prefix",
            description = "Measure and describe what sits under a prefix, changing nothing.")
    public GetPromptResult auditPrefix(
            @McpArg(name = "connection", description = "Connection name from list_connections.", required = true)
                    String connection,
            @McpArg(name = "bucket", description = "Bucket name.", required = true) String bucket,
            @McpArg(
                            name = "prefix",
                            description = "Key prefix to audit, e.g. 'logs/'. Empty audits "
                                    + "the whole bucket, which only an unscoped connection can do.")
                    String prefix) {
        require("connection", connection);
        require("bucket", bucket);
        String under = prefix == null ? "" : prefix;
        return plan("Audit of %s in %s".formatted(describe(under), bucket), """
                Audit '%s' in bucket '%s' on the storage connection named '%s'. Change nothing: \
                every step below is read-only.

                1. Call list_connections and find the connection with that name. Use its id from \
                here on, and note the bucketPath it reports - anything outside that is refused, \
                and no argument will fix it. If bucketPath names a prefix and the prefix above is \
                empty or sits above it, audit bucketPath instead and say so.
                2. Call stat_prefix for the prefix to get the object count, the total bytes, and \
                the newest and largest objects.
                3. Call list_objects on the prefix without recursive to see the folders one level \
                down. It returns names only, so call stat_prefix on each and rank them by total \
                bytes yourself.
                4. If the user asked about a kind of file, call find_objects with a glob such as \
                '*.csv' rather than paging through the folders.

                Report the totals, what the biggest folders are, and the newest and largest \
                objects. Say plainly if any answer came back truncated - a truncated total is a \
                floor, not a total.""".formatted(under, bucket, connection));
    }

    @McpPrompt(
            name = "safe_cleanup",
            title = "Delete a prefix, safely",
            description =
                    "Show the user what a prefix holds and get their confirmation before " + "deleting any of it.")
    public GetPromptResult safeCleanup(
            @McpArg(name = "connection", description = "Connection name from list_connections.", required = true)
                    String connection,
            @McpArg(name = "bucket", description = "Bucket name.", required = true) String bucket,
            @McpArg(name = "prefix", description = "Key prefix to delete. Must end in '/'.", required = true)
                    String prefix) {
        require("connection", connection);
        require("bucket", bucket);
        // Not merely required: blank would title the plan "Cleanup of the whole bucket", and the
        // body would tell the model to delete everything under ''.
        require("prefix", prefix);
        String bare = KeyPrefixes.stripTrailingSlash(prefix);
        return plan("Cleanup of '%s' in %s".formatted(prefix, bucket), """
                The user wants to delete everything under '%s' in bucket '%s' on the storage \
                connection named '%s'. Treat it as permanent and work in this order; do not skip a \
                step.

                1. Call list_connections and find the connection with that name; use its id. \
                Call get_bucket_versioning first; on a versioned bucket deleted objects can be \
                restored with undelete_objects. Tell the user which it is, or that the storage does \
                not tell if it answers NOT_REPORTED.
                2. Check the prefix ends in '/'. '%s' and '%s/' are different prefixes: without \
                the slash the delete would also match siblings like '%s-archive/...'. If it does \
                not end in '/', ask the user which they meant instead of guessing.
                3. Call stat_prefix on the prefix. Show the user the object count, the total \
                bytes, and the newest object - if the newest is recent, say so.
                4. Call list_objects on the prefix so the user can see actual keys, not just a \
                number.
                5. ASK THE USER TO CONFIRM, quoting the count and the total size. Wait for an \
                answer. Do not call delete_prefix before they have answered.
                6. Only then call delete_prefix. Report what it says it deleted, and relay its \
                note verbatim - a truncated run leaves objects behind, and refused keys still \
                exist.

                If the user wants only some of the objects, use find_objects to pick them and \
                delete_objects with the exact keys. That is narrower than a prefix delete, since \
                nothing else goes with them, but it is just as permanent.

                Both deletes need a FULL-scope token. If one is refused for scope, say so and \
                stop - a different bucket or key will be refused the same way.""".formatted(
                        prefix, bucket, connection, bare, bare, bare));
    }

    @McpPrompt(
            name = "summarise_bucket",
            title = "Summarise a bucket",
            description = "Describe what a bucket contains and how its storage is spread, " + "changing nothing.")
    public GetPromptResult summariseBucket(
            @McpArg(name = "connection", description = "Connection name from list_connections.", required = true)
                    String connection,
            @McpArg(name = "bucket", description = "Bucket name.", required = true) String bucket) {
        require("connection", connection);
        require("bucket", bucket);
        return plan("Summary of %s".formatted(bucket), """
                Summarise bucket '%s' on the storage connection named '%s'. Change nothing.

                1. Call list_connections and find the connection with that name; use its id, and \
                note the bucketPath it reports.
                2. Call stat_prefix for the bucket's object count and size. Use an empty prefix \
                only if bucketPath names no prefix: a scoped or shared connection refuses a flat \
                walk above what it was granted rather than narrowing it, so start from the prefix \
                in bucketPath instead. If it comes back truncated, say so - the totals are a floor.
                3. Call list_objects at that same starting point without recursive to get the \
                folders one level down.
                4. Call stat_prefix on each folder, and rank them by total bytes.

                Report: the overall size and object count, the folders that hold most of it, the \
                newest object, and the largest one. Keep it to a short summary the user can read \
                at a glance rather than a listing.""".formatted(bucket, connection));
    }

    @McpComplete(prompt = "audit_prefix")
    public CompleteCompletion completeAuditPrefix(CompleteRequest request) {
        return complete(request);
    }

    @McpComplete(prompt = "safe_cleanup")
    public CompleteCompletion completeSafeCleanup(CompleteRequest request) {
        return complete(request);
    }

    @McpComplete(prompt = "summarise_bucket")
    public CompleteCompletion completeSummariseBucket(CompleteRequest request) {
        return complete(request);
    }

    /**
     * The one completer behind every prompt: {@code @McpComplete} binds a method to a prompt rather
     * than to an argument, so the argument's own name is what selects the answer. Both arguments
     * these prompts complete are the shared ones, so there is nothing here but the delegation —
     * {@code prefix} is declared and reaches this method on every keystroke, and answering it from
     * the shared default is what keeps a structurally empty result from spending a real allowance.
     */
    private CompleteCompletion complete(CompleteRequest request) {
        return completions.standard(request);
    }

    /**
     * A USER message, not the ASSISTANT one a bare {@code String} return would produce: a prompt is
     * what the person is asking for, and a client that renders it as something the model already
     * said will not act on it.
     */
    private static GetPromptResult plan(String description, String text) {
        return new GetPromptResult(description, List.of(new PromptMessage(Role.USER, new TextContent(text))));
    }

    /**
     * {@code @McpArg(required = true)} is advertised to the client and enforced by nobody: Spring
     * AI passes null for an argument the request omitted, and {@code mcp-core} validates only the
     * prompt's name. Without this the destructive prompt renders "delete everything under 'null'".
     */
    private static void require(String argument, String value) {
        if (value == null || value.isBlank()) {
            throw new McpToolException("This prompt needs a %s.".formatted(argument));
        }
    }

    private static String describe(String prefix) {
        return prefix.isEmpty() ? "the whole bucket" : "'" + prefix + "'";
    }
}
