/** A minimal ustar writer for seeding: plain files with short names. */
export function makeTar(entries: { name: string; content: string }[]): Buffer {
    const blocks = entries.flatMap(({ name, content }) => {
        const data = Buffer.from(content, 'utf8');
        const header = Buffer.alloc(512);
        header.write(name, 0);
        header.write('0000644\0', 100);
        header.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
        header.write('00000000000\0', 136);
        // Eight spaces stand in for the checksum while it is summed; then the type flag, a plain file.
        header.write('        0', 148);
        header.write('ustar\x0000', 257, 'latin1');
        const sum = header.reduce((total, byte) => total + byte, 0);
        header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
        return [header, data, Buffer.alloc((512 - data.length % 512) % 512)];
    });
    return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
