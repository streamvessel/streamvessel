import { expect, type BrowserContext, type Frame, type Page } from '@playwright/test';
import { sel } from './selectors';

/** One entry of a PDF's outline: a title that leads to a page, counted from 1. */
export interface PdfOutlineEntry {
    title: string;
    page: number;
}

/**
 * A PDF with one page per string, each showing its text in Helvetica, and an optional flat
 * outline, with a correct xref table. Enough for pdf.js to render pages, a text layer that
 * carries the text, and an outline whose entries lead to pages.
 */
export function makePdf(content: string | { pages: string[]; outline?: PdfOutlineEntry[] }): Buffer {
    const { pages, outline = [] } = typeof content === 'string' ? { pages: [content] } : content;
    const escape = (text: string) => text.replace(/[\\()]/g, c => `\\${c}`);

    // Fixed objects first, then two per page (the page and its content), then the outline.
    const FONT = 3;
    const firstPage = 4;
    const pageRef = (index: number) => firstPage + index * 2;
    const outlineRoot = firstPage + pages.length * 2;
    const entryRef = (index: number) => outlineRoot + 1 + index;

    const objects: string[] = [];
    objects[1] = `<< /Type /Catalog /Pages 2 0 R${outline.length ? ` /Outlines ${outlineRoot} 0 R /PageMode /UseOutlines` : ''} >>`;
    objects[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageRef(i)} 0 R`).join(' ')}] /Count ${pages.length} >>`;
    objects[FONT] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
    pages.forEach((text, i) => {
        const stream = `BT /F1 24 Tf 72 720 Td (${escape(text)}) Tj ET`;
        objects[pageRef(i)] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${FONT} 0 R >> >> /Contents ${pageRef(i) + 1} 0 R >>`;
        objects[pageRef(i) + 1] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
    });
    if (outline.length) {
        objects[outlineRoot] = `<< /Type /Outlines /First ${entryRef(0)} 0 R /Last ${entryRef(outline.length - 1)} 0 R /Count ${outline.length} >>`;
        outline.forEach((entry, i) => {
            const siblings = [
                i > 0 ? `/Prev ${entryRef(i - 1)} 0 R` : '',
                i < outline.length - 1 ? `/Next ${entryRef(i + 1)} 0 R` : '',
            ].join(' ');
            objects[entryRef(i)] = `<< /Title (${escape(entry.title)}) /Parent ${outlineRoot} 0 R ${siblings} /Dest [${pageRef(entry.page - 1)} 0 R /Fit] >>`;
        });
    }

    let body = '%PDF-1.4\n';
    const offsets: number[] = [];
    for (let n = 1; n < objects.length; n++) {
        offsets.push(Buffer.byteLength(body, 'latin1'));
        body += `${n} 0 obj\n${objects[n]}\nendobj\n`;
    }
    const xref = Buffer.byteLength(body, 'latin1');
    body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    body += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
    body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(body, 'latin1');
}

/** Opens a PDF row in the viewer window and returns the sandboxed frame pdf.js draws in. */
export async function openPdfFrame(page: Page, name: string): Promise<Frame> {
    return openSandboxedFrame(page, name, 'pdf-viewer-frame');
}

/** Opens `name` from the file list in a viewer that draws it in a sandboxed frame, and returns the frame. */
export async function openSandboxedFrame(page: Page, name: string, frameTestId: string): Promise<Frame> {
    await expect(page.locator(sel.feRow(name))).toBeVisible({ timeout: 15_000 });
    await page.locator(sel.feRow(name)).dispatchEvent('dblclick');
    const frameElement = page.getByTestId(frameTestId);
    await expect(frameElement).toBeVisible({ timeout: 15_000 });
    // Exactly scripts: no allow-same-origin, no allow-forms, no allow-modals.
    await expect.soft(frameElement).toHaveAttribute('sandbox', 'allow-scripts');
    // In the viewer window, with the window's own Download.
    await expect.soft(page.getByTestId('viewer-download')).toBeVisible();
    return (await (await frameElement.elementHandle())!.contentFrame())!;
}

export type FrameReach = Record<string, string> & { origin: string; parent: string; storage: string; connect: string };

/**
 * What the frame can reach: its origin, the app's document and storage, a `data:` URL, and each
 * named URL by fetch. Each reading is `reached: …` or `refused: <error name>`. The `data:` fetch
 * is the one only `connect-src 'none'` refuses: an opaque origin is allowed it otherwise, while
 * most other URLs fail it for CORS or reach alone.
 */
export function frameReach(frame: Frame, fetches: Record<string, string> = {}): Promise<FrameReach> {
    return frame.evaluate(async urls => {
        const attempt = async (probe: () => unknown) => {
            try {
                return `reached: ${String(await probe())}`;
            } catch (error) {
                return `refused: ${(error as Error).name}`;
            }
        };
        const reach: Record<string, string> & { origin: string; parent: string; storage: string; connect: string } = {
            origin: window.origin,
            parent: await attempt(() => window.parent.document.title),
            storage: await attempt(() => window.localStorage.length),
            connect: await attempt(() => fetch('data:text/plain,probe').then(r => r.status)),
        };
        for (const [name, url] of Object.entries(urls)) {
            reach[name] = await attempt(() => fetch(url, { credentials: 'include' }).then(r => r.status));
        }
        return reach;
    }, fetches);
}

/** An opaque origin that reaches neither the app nor, under connect-src 'none', any URL. */
export function expectSandboxed(reach: FrameReach, fetches: Record<string, string> = {}): void {
    expect.soft(reach.origin, 'an opaque origin').toBe('null');
    expect.soft(reach.parent).toBe('refused: SecurityError');
    expect.soft(reach.storage).toBe('refused: SecurityError');
    expect.soft(reach.connect, "connect-src 'none'").toBe('refused: TypeError');
    for (const name of Object.keys(fetches)) {
        expect.soft(reach[name], name).toBe('refused: TypeError');
    }
}

/** The server's presign route, for a context that must unroute it after the test. */
export const PRESIGN_ROUTE = /\/be\/api\/s3\/object(\?|$)/;

/**
 * The backend presigns each key at `bucket`, and the bucket answers with the file, as an
 * attachment as the backend leaves it: the viewer reads the link rather than navigating to it.
 */
export async function routePresignedPdfs(target: Page | BrowserContext, bucket: string,
                                         files: Record<string, Buffer>): Promise<void> {
    await target.route(PRESIGN_ROUTE, route => route.fulfill({
        json: { presignedLink: `${bucket}/${new URL(route.request().url()).searchParams.get('key')}?X-Amz-Signature=abc` },
    }));
    await target.route(`${bucket}/**`, route => {
        const key = new URL(route.request().url()).pathname.slice(1);
        return route.fulfill({
            body: files[key],
            headers: {
                'Access-Control-Allow-Origin': '*',
                'Content-Type': 'application/pdf',
                'Content-Disposition': `attachment; filename="${key}"`,
            },
        });
    });
}
