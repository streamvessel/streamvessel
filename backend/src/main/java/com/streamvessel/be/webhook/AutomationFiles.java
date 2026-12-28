package com.streamvessel.be.webhook;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.service.storage.PrefixScan;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.webhook.check.FileNamePattern;
import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import java.util.Optional;

/**
 * Which files an automation watches: under its folder (at any depth only with subfolders on), named
 * to match its pattern, never a folder marker. The folder check, the delivery re-check and the test
 * all ask it.
 *
 * @param folder "" is the whole bucket
 * @param pattern null means every file
 */
public record AutomationFiles(String folder, boolean includeSubfolders, String pattern) {

    /** The largest folder a test lists; a larger one is refused, never half-read. */
    public static final int MAX_OBJECTS = 10_000;

    public static AutomationFiles of(WebhookSubscription automation) {
        return new AutomationFiles(automation.getPrefix(), automation.isRecursive(), automation.getGlob());
    }

    public boolean matches(String key) {
        if (!key.startsWith(folder) || key.endsWith("/")) {
            return false;
        }
        String rest = key.substring(folder.length());
        if (!includeSubfolders && rest.indexOf('/') >= 0) {
            return false;
        }
        return pattern == null || FileNamePattern.matches(pattern, rest.substring(rest.lastIndexOf('/') + 1));
    }

    /** @throws WebhookException {@code FolderTooLarge} over {@link #MAX_OBJECTS} objects */
    public Optional<S3ObjectBrief> newest(StorageGateway gateway, String bucket) {
        S3ObjectBrief[] newest = new S3ObjectBrief[1];
        PrefixScan.PageVisitor visitor = page -> {
            for (S3ObjectBrief object : page) {
                if (object.getLastModified() != null
                        && matches(object.getKey())
                        && (newest[0] == null || object.getLastModified().after(newest[0].getLastModified()))) {
                    newest[0] = object;
                }
            }
            return true;
        };
        PrefixScan.Result listing = includeSubfolders
                ? PrefixScan.scan(gateway, bucket, folder, MAX_OBJECTS, visitor)
                : PrefixScan.scanOneLevel(gateway, bucket, folder, MAX_OBJECTS, visitor);
        if (listing.truncated()) {
            throw new WebhookException(
                    WebhookErrorCode.FolderTooLarge,
                    "This folder holds more than " + MAX_OBJECTS + " files; pick a narrower one.");
        }
        return Optional.ofNullable(newest[0]);
    }
}
