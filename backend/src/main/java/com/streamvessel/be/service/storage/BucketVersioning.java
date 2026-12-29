package com.streamvessel.be.service.storage;

/** A bucket's versioning as the API reports it. Suspended and never on both read as off in the web app. */
public enum BucketVersioning {
    ON,
    SUSPENDED,
    NEVER_ON,
    /** The provider answered 501 to the versioning call. Only the service reports this. */
    NOT_SUPPORTED,
    /** The storage may keep versions but will not say whether it does: Azure sets it on the account. */
    NOT_REPORTED
}
