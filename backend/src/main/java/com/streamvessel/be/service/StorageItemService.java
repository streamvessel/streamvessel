package com.streamvessel.be.service;

import com.streamvessel.be.service.model.StorageItem;
import com.streamvessel.be.service.storage.FileOperationDeniedException;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/**
 * Describes the one item a key names without listing its folder: a HEAD, and only when no object
 * answers, a one-key listing of {@code <key>/} to tell a folder from nothing. A key ending in a
 * slash names a folder and goes straight to the listing. A client follows a
 * link to a file this way, and a folder of a million objects costs it the same two requests as one
 * of ten.
 */
@Service
public class StorageItemService {

    private static final int NOT_FOUND = 404;
    private static final int FORBIDDEN = 403;

    public StorageItem describe(StorageGateway gw, String bucket, String key) {
        if (bucket == null || bucket.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "bucket is required");
        }
        // One slash only: "a//" is a prefix of its own, not "a/".
        String bare = key == null ? "" : key.endsWith("/") ? key.substring(0, key.length() - 1) : key;
        if (bare.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "key is required");
        }
        RuntimeException headDenied = null;
        // A trailing slash names the folder, so an object written at the bare key is not asked for.
        if (!key.endsWith("/")) {
            try {
                ObjectMeta meta = gw.getObjectMetadata(bucket, bare);
                return StorageItem.object(meta, gw.permissionAt(bucket, bare));
            } catch (StorageException e) {
                if (e.getStatusCode() == FORBIDDEN) {
                    // A policy that grants ListBucket only under a prefix makes S3 answer a HEAD on a
                    // missing key, or on a folder written without its slash, with 403. The probe below
                    // still finds a folder; nothing there and an unreadable object look the same, so
                    // anything else keeps the provider's refusal.
                    headDenied = e;
                } else if (e.getStatusCode() != NOT_FOUND) {
                    throw e;
                }
            } catch (ScopeDeniedException e) {
                // Above a share recipient's grant nothing may be read, but a folder leading toward
                // it is still listed, as browse-only; the probe below answers for it or refuses.
                headDenied = e;
            }
        }
        String folder = bare + "/";
        // The delimiter is what lets that folder answer: the scoped gateway lists it as the paths
        // toward the grant, where a recursive listing is refused.
        ObjectPage page;
        try {
            page = gw.listPage(bucket, folder, "/", 1, null);
        } catch (FileOperationDeniedException e) {
            // A caller who may open but not list: the HEAD's 404 is the whole answer it may have.
            if (headDenied == null && !key.endsWith("/")) {
                return StorageItem.missing(gw.permissionAt(bucket, bare));
            }
            throw headDenied != null ? headDenied : e;
        } catch (ScopeDeniedException e) {
            throw headDenied != null ? headDenied : e;
        }
        boolean holdsAnything =
                !page.objects().isEmpty() || !page.commonPrefixes().isEmpty();
        if (holdsAnything) {
            return StorageItem.folder(gw.permissionAt(bucket, folder));
        }
        if (headDenied instanceof StorageException refused) {
            throw refused;
        }
        return StorageItem.missing(gw.permissionAt(bucket, bare));
    }
}
