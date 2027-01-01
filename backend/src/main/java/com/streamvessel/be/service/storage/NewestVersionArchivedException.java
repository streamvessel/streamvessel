package com.streamvessel.be.service.storage;

/** A deleted file whose newest version is in an archive tier, which the storage cannot copy back. */
public class NewestVersionArchivedException extends RuntimeException {

    public NewestVersionArchivedException(String key) {
        super("The newest version of " + key + " is in the Archive tier, so it cannot be brought back yet.");
    }
}
