package com.streamvessel.be.security.outbound;

import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.util.Arrays;

/**
 * Whether an address is on the public internet, for a request to a URL someone else chose. Anything
 * a guard cannot reason about is not public: an address this deployment, its cloud or its network
 * could answer on must never be reachable through such a request.
 *
 * Refused: unspecified, loopback, link-local (which holds the cloud metadata service at
 * 169.254.169.254), private and shared-NAT ranges, multicast, broadcast, documentation and
 * benchmarking ranges, and IPv6 unique-local and site-local. An IPv6 address that embeds an IPv4 one
 * (mapped, compatible, NAT64, 6to4) is judged by the IPv4 address inside it, and Teredo, which
 * tunnels to one that cannot be read off reliably, is refused outright with the rest of 2001::/23.
 * Global unicast is not taken as public wholesale: its special-use blocks (documentation,
 * benchmarking, SRv6) are refused too, as the CIMD draft requires.
 */
public final class PublicAddresses {

    private PublicAddresses() {}

    /** True when a host resolved to at least one address and every one of them is public. */
    public static boolean allPublic(InetAddress[] addresses) {
        return addresses.length > 0 && Arrays.stream(addresses).allMatch(PublicAddresses::isPublic);
    }

    public static boolean isPublic(InetAddress address) {
        if (address instanceof Inet4Address v4) {
            return isPublicV4(v4.getAddress());
        }
        if (address instanceof Inet6Address v6) {
            return isPublicV6(v6.getAddress());
        }
        return false;
    }

    private static boolean isPublicV4(byte[] a) {
        int b0 = a[0] & 0xff;
        int b1 = a[1] & 0xff;
        int b2 = a[2] & 0xff;
        return !(b0 == 0 // "this network", including the unspecified 0.0.0.0
                || b0 == 10
                || b0 == 127
                || (b0 == 100 && b1 >= 64 && b1 <= 127) // shared address space (carrier NAT)
                || (b0 == 169 && b1 == 254) // link-local, and the cloud metadata service
                || (b0 == 172 && b1 >= 16 && b1 <= 31)
                || (b0 == 192 && b1 == 0 && b2 == 0) // IETF protocol assignments
                || (b0 == 192 && b1 == 0 && b2 == 2) // TEST-NET-1
                || (b0 == 192 && b1 == 88 && b2 == 99) // 6to4 relay anycast
                || (b0 == 192 && b1 == 168)
                || (b0 == 198 && (b1 == 18 || b1 == 19)) // benchmarking
                || (b0 == 198 && b1 == 51 && b2 == 100) // TEST-NET-2
                || (b0 == 203 && b1 == 0 && b2 == 113) // TEST-NET-3
                || b0 >= 224); // multicast, reserved and broadcast
    }

    private static boolean isPublicV6(byte[] a) {
        int b0 = a[0] & 0xff;
        int b1 = a[1] & 0xff;
        if (allZero(a, 0, 10)) {
            // ::ffff:a.b.c.d (mapped) and ::a.b.c.d (compatible); also :: and ::1, whose
            // embedded addresses 0.0.0.0 and 0.0.0.1 are refused as "this network".
            boolean mapped = (a[10] & 0xff) == 0xff && (a[11] & 0xff) == 0xff;
            boolean compatible = a[10] == 0 && a[11] == 0;
            return (mapped || compatible) && isPublicV4(Arrays.copyOfRange(a, 12, 16));
        }
        if (b0 == 0x00 && b1 == 0x64 && (a[2] & 0xff) == 0xff && (a[3] & 0xff) == 0x9b) {
            // 64:ff9b::/96 is NAT64 to the embedded address; 64:ff9b:1::/48 is for local use.
            return allZero(a, 4, 12) && isPublicV4(Arrays.copyOfRange(a, 12, 16));
        }
        if (b0 == 0x20 && b1 == 0x02) {
            // 6to4: the IPv4 address of the relay that answers sits in bytes 2..5.
            return isPublicV4(Arrays.copyOfRange(a, 2, 6));
        }
        if (b0 == 0x20 && b1 == 0x01 && (a[2] & 0xfe) == 0) {
            return false; // 2001::/23, IETF protocol assignments: Teredo, benchmarking, ORCHID
        }
        if (b0 == 0x20 && b1 == 0x01 && (a[2] & 0xff) == 0x0d && (a[3] & 0xff) == 0xb8) {
            return false; // documentation
        }
        if (b0 == 0x3f && b1 == 0xff && (a[2] & 0xf0) == 0) {
            return false; // 3fff::/20, documentation
        }
        if (b0 == 0x5f && b1 == 0x00) {
            return false; // 5f00::/16, SRv6 segment identifiers
        }
        if (b0 == 0x01 && b1 == 0x00 && allZero(a, 2, 8)) {
            return false; // discard-only
        }
        // Global unicast is 2000::/3; everything outside it (unique-local fc00::/7, link-local
        // fe80::/10, site-local fec0::/10, multicast ff00::/8, unassigned space) is refused.
        return (b0 & 0xe0) == 0x20;
    }

    private static boolean allZero(byte[] a, int from, int to) {
        for (int i = from; i < to; i++) {
            if (a[i] != 0) {
                return false;
            }
        }
        return true;
    }
}
