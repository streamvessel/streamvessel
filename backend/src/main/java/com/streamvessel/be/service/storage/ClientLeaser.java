package com.streamvessel.be.service.storage;

/**
 * Leases a live {@link LeasedClient} for one call. {@code S3ClientProvider} is the only production
 * implementation, backed by a cache that can evict and close an idle client at any time — leasing
 * fresh on every call, rather than pinning one client for a gateway's whole lifetime, is what lets
 * that eviction never race a call in progress: the cache cannot close an entry while a lease on it
 * is outstanding, and a gateway that outlives an eviction simply leases a newly built client on its
 * next call instead of failing against a closed one.
 */
public interface ClientLeaser {
    LeasedClient lease();
}
