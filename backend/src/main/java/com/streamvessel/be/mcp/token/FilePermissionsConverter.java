package com.streamvessel.be.mcp.token;

import jakarta.persistence.AttributeConverter;
import jakarta.persistence.Converter;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * {@code mcp_access_token.scope}: the permission names, comma-separated, in declaration order
 * ({@code LIST,OPEN,WRITE}). A name this code does not know fails the read rather than being
 * dropped, since dropping one would quietly shrink or reshape a token.
 */
@Converter
public class FilePermissionsConverter implements AttributeConverter<FilePermissions, String> {

    @Override
    public String convertToDatabaseColumn(FilePermissions permissions) {
        if (permissions == null) {
            return null;
        }
        // FilePermissions keeps an EnumSet, so this is declaration order.
        return permissions.granted().stream().map(FilePermission::name).collect(Collectors.joining(","));
    }

    @Override
    public FilePermissions convertToEntityAttribute(String column) {
        if (column == null) {
            return null;
        }
        Set<FilePermission> granted = EnumSet.noneOf(FilePermission.class);
        Arrays.stream(column.split(","))
                .map(String::strip)
                .filter(name -> !name.isEmpty())
                .map(FilePermission::valueOf)
                .forEach(granted::add);
        return new FilePermissions(granted);
    }
}
