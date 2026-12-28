package com.streamvessel.be.service.storage;

/**
 * Whether a bucket's lifecycle removes old versions: the fewest days after which an enabled rule
 * removes a replaced version, or null when no rule does. A rule limited to a folder counts too, since
 * a file there may be removed.
 */
public record NoncurrentVersionExpiry(Integer days) {

    public static final NoncurrentVersionExpiry NEVER = new NoncurrentVersionExpiry(null);

    public boolean expires() {
        return days != null;
    }
}
