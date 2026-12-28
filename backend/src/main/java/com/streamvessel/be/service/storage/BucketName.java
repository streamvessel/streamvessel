package com.streamvessel.be.service.storage;

import java.util.regex.Pattern;

/**
 * S3's rule for a bucket name: 3 to 63 lowercase letters, digits, dots and hyphens, starting and
 * ending with a letter or digit, with no two dots in a row and not shaped like an IPv4 address.
 * Checked before any storage call, so a name the provider would refuse never costs a request.
 */
public final class BucketName {

    private static final Pattern NAME = Pattern.compile("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$");
    private static final Pattern IPV4 = Pattern.compile("^\\d{1,3}(\\.\\d{1,3}){3}$");

    private BucketName() {}

    public static boolean isValid(String name) {
        return name != null
                && NAME.matcher(name).matches()
                && !name.contains("..")
                && !IPV4.matcher(name).matches();
    }
}
