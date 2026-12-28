package com.streamvessel.be.service.storage;

/**
 * Removing a delete marker that is not the key's newest entry: the file was written again since, so
 * removing it would bring back nothing and could only rewrite history. Undelete reports such a file
 * as not deleted.
 */
public class DeleteMarkerNotLatestException extends RuntimeException {

    public DeleteMarkerNotLatestException(String key) {
        super("The file " + key + " is not deleted now, so there is no deletion to undo.");
    }
}
