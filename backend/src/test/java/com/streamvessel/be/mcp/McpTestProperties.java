package com.streamvessel.be.mcp;

import com.streamvessel.be.mcp.McpProperties.CopyPrefix;
import com.streamvessel.be.mcp.McpProperties.DeletePrefix;
import com.streamvessel.be.mcp.McpProperties.Link;
import com.streamvessel.be.mcp.McpProperties.Listing;
import com.streamvessel.be.mcp.McpProperties.Multipart;
import com.streamvessel.be.mcp.McpProperties.Rate;
import com.streamvessel.be.mcp.McpProperties.Read;
import com.streamvessel.be.mcp.McpProperties.Scan;
import com.streamvessel.be.mcp.McpProperties.Session;
import com.streamvessel.be.mcp.McpProperties.Write;
import java.time.Duration;

/**
 * The shipped {@code app.mcp.*} defaults for unit tests, plus one override each for the caps a test
 * has to move to keep its fixtures small. Spelled once so adding a property does not mean editing
 * every tool test.
 */
public final class McpTestProperties {

    public static McpProperties defaults() {
        return new McpProperties(
                new Read(65_536),
                new Write(262_144),
                new Listing(100, 500),
                new Scan(10_000),
                new DeletePrefix(10_000),
                new CopyPrefix(500),
                new Link(15, 60),
                new Multipart(20, 50, 50),
                new Session(8, Duration.ofMinutes(10), Duration.ofMinutes(10)),
                new Rate(120, 30, 4, Duration.ofMinutes(10)),
                "https://mcp.streamvessel.test");
    }

    public static McpProperties readMaxBytes(int maxBytes) {
        McpProperties d = defaults();
        return new McpProperties(
                new Read(maxBytes),
                d.write(),
                d.list(),
                d.scan(),
                d.deletePrefix(),
                d.copyPrefix(),
                d.link(),
                d.multipart(),
                d.session(),
                d.rate(),
                d.publicUrl());
    }

    public static McpProperties writeMaxBytes(int maxBytes) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                new Write(maxBytes),
                d.list(),
                d.scan(),
                d.deletePrefix(),
                d.copyPrefix(),
                d.link(),
                d.multipart(),
                d.session(),
                d.rate(),
                d.publicUrl());
    }

    public static McpProperties deletePrefixMaxObjects(int maxObjects) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                d.write(),
                d.list(),
                d.scan(),
                new DeletePrefix(maxObjects),
                d.copyPrefix(),
                d.link(),
                d.multipart(),
                d.session(),
                d.rate(),
                d.publicUrl());
    }

    /** A scan ceiling small enough for a test to reach with a handful of keys. */
    public static McpProperties scanMaxKeys(int maxKeys) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                d.write(),
                d.list(),
                new Scan(maxKeys),
                d.deletePrefix(),
                d.copyPrefix(),
                d.link(),
                d.multipart(),
                d.session(),
                d.rate(),
                d.publicUrl());
    }

    /** The ceiling on entries one answer carries, which find_objects clamps its limit against. */
    public static McpProperties listMaxKeys(int maxKeys) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                d.write(),
                new Listing(d.list().defaultMaxKeys(), maxKeys),
                d.scan(),
                d.deletePrefix(),
                d.copyPrefix(),
                d.link(),
                d.multipart(),
                d.session(),
                d.rate(),
                d.publicUrl());
    }

    /** A copy ceiling small enough for a test to reach with a handful of objects. */
    public static McpProperties copyPrefixMaxObjects(int maxObjects) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                d.write(),
                d.list(),
                d.scan(),
                d.deletePrefix(),
                new CopyPrefix(maxObjects),
                d.link(),
                d.multipart(),
                d.session(),
                d.rate(),
                d.publicUrl());
    }

    /** A part-batch ceiling small enough for a test to reach with a handful of part numbers. */
    public static McpProperties multipartMaxPartsPerCall(int maxPartsPerCall) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                d.write(),
                d.list(),
                d.scan(),
                d.deletePrefix(),
                d.copyPrefix(),
                d.link(),
                new Multipart(
                        maxPartsPerCall,
                        d.multipart().maxUploadsListed(),
                        d.multipart().maxAbortsPerCall()),
                d.session(),
                d.rate(),
                d.publicUrl());
    }

    public static McpProperties multipartMaxUploadsListed(int maxUploadsListed) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                d.write(),
                d.list(),
                d.scan(),
                d.deletePrefix(),
                d.copyPrefix(),
                d.link(),
                new Multipart(
                        d.multipart().maxPartsPerCall(),
                        maxUploadsListed,
                        d.multipart().maxAbortsPerCall()),
                d.session(),
                d.rate(),
                d.publicUrl());
    }

    /** A batch ceiling small enough for a test to reach with a handful of entries. */
    public static McpProperties multipartMaxAbortsPerCall(int maxAbortsPerCall) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                d.write(),
                d.list(),
                d.scan(),
                d.deletePrefix(),
                d.copyPrefix(),
                d.link(),
                new Multipart(d.multipart().maxPartsPerCall(), d.multipart().maxUploadsListed(), maxAbortsPerCall),
                d.session(),
                d.rate(),
                d.publicUrl());
    }

    /** A rate ceiling small enough for a test to reach in a handful of calls. */
    public static McpProperties rate(int perMinute, int burst, int maxInFlight, Duration idleTtl) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                d.write(),
                d.list(),
                d.scan(),
                d.deletePrefix(),
                d.copyPrefix(),
                d.link(),
                d.multipart(),
                d.session(),
                new Rate(perMinute, burst, maxInFlight, idleTtl),
                d.publicUrl());
    }

    /** The dedicated MCP host's URL, blank for none. */
    public static McpProperties publicUrl(String publicUrl) {
        McpProperties d = defaults();
        return new McpProperties(
                d.read(),
                d.write(),
                d.list(),
                d.scan(),
                d.deletePrefix(),
                d.copyPrefix(),
                d.link(),
                d.multipart(),
                d.session(),
                d.rate(),
                publicUrl);
    }

    private McpTestProperties() {}
}
