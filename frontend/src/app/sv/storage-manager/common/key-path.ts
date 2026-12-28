export function getFileNameFromPath(path: string): string {
    // Check if the path is not empty
    if (!path) {
        throw new Error("Path cannot be empty");
    }

    const fileNameWithExtension = path.split("/").pop() || "";


    if (!fileNameWithExtension) {
        throw new Error("Invalid path format");
    }

    return fileNameWithExtension;
}

export function removePrefixFromFilepath(fullPath: string, prefix: string): string {
    return fullPath.startsWith(prefix)
        ? (prefix.split("/").pop() || "") + fullPath.slice(prefix.length)
        : fullPath;
}

export function getFileExtension(filename: string): string {
    const extensionIndex = filename.lastIndexOf('.');
    if (extensionIndex === -1 || extensionIndex === filename.length - 1) {
        return '';
    }
    return filename.substring(extensionIndex + 1);
}

export function getFirstSegmentOfPath(path): string {
    const pathSegments = path.split('/');
    if (pathSegments.length > 1) {
        return pathSegments[0];
    }
    return '';
}

export function addTrailingSlashIfStringIsNotEmpty(str: string): string {
    if (!str) {
        return str
    }
    if (str.endsWith('/')) {
        return str;
    }
    return str + '/';
}
