import { blockListXml, parseBlobListing, parseErrorBody } from './azure-xml';

const LISTING = `<?xml version="1.0" encoding="utf-8"?>
<EnumerationResults ServiceEndpoint="https://acct.blob.core.windows.net/" ContainerName="logs">
  <Prefix>y=2026/</Prefix><Delimiter>/</Delimiter>
  <Blobs>
    <Blob><Name>y=2026/PT1H.json</Name><Properties><Last-Modified>Fri, 11 Dec 2026 14:00:00 GMT</Last-Modified>
      <Etag>0x8DC1</Etag><Content-Length>1234</Content-Length><Content-Type>application/json</Content-Type></Properties>
      <Metadata /></Blob>
    <Blob><Name Encoded="true">y=2026/a%01b</Name><Properties><Content-Length>1</Content-Length></Properties></Blob>
    <Blob><Name>y=2026/dir</Name><Properties><Content-Length>0</Content-Length></Properties>
      <Metadata><hdi_isfolder>true</hdi_isfolder></Metadata></Blob>
    <BlobPrefix><Name>y=2026/m=12/</Name></BlobPrefix>
  </Blobs>
  <NextMarker>2!abc</NextMarker>
</EnumerationResults>`;

describe('Azure XML', () => {

    it('reads a List Blobs page: blobs, virtual directories and the next marker', () => {
        const page = parseBlobListing(LISTING);
        expect(page.blobs.map(b => b.name)).toEqual(['y=2026/PT1H.json', 'y=2026/a\u0001b', 'y=2026/dir']);
        expect(page.blobs[0]).toEqual({
            name: 'y=2026/PT1H.json', size: 1234, lastModified: 'Fri, 11 Dec 2026 14:00:00 GMT', directory: false,
        });
        expect(page.blobs[2].directory).toBe(true);
        expect(page.prefixes).toEqual(['y=2026/m=12/']);
        expect(page.nextMarker).toBe('2!abc');
    });

    it('reads an error body and says nothing of one that is not Azure\'s', () => {
        expect(parseErrorBody('<?xml version="1.0"?><Error><Code>AuthenticationFailed</Code><Message>No.</Message></Error>'))
            .toEqual({ code: 'AuthenticationFailed', message: 'No.' });
        expect(parseErrorBody('<html>proxy</html>')).toEqual({});
        expect(parseErrorBody('')).toEqual({});
    });

    it('commits blocks in order', () => {
        expect(blockListXml(['YQ==', 'Yg=='])).toBe(
            '<?xml version="1.0" encoding="utf-8"?><BlockList><Latest>YQ==</Latest><Latest>Yg==</Latest></BlockList>');
    });
});
