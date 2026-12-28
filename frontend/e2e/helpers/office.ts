import { expect, type Frame, type Page } from '@playwright/test';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { openSandboxedFrame } from './pdf';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** The smallest Word package docx-preview opens: one paragraph of `text`, then a link out to `link`. */
export async function makeDocx(text: string, link: string): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        + '</Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + `<Relationship Id="rId1" Type="${RELATIONSHIPS}/officeDocument" Target="word/document.xml"/>`
        + '</Relationships>');
    zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + `<Relationship Id="rId9" Type="${RELATIONSHIPS}/hyperlink" Target="${link}" TargetMode="External"/>`
        + '</Relationships>');
    zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + `<w:document xmlns:w="${WORD}" xmlns:r="${RELATIONSHIPS}"><w:body>`
        + `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
        + '<w:p><w:hyperlink r:id="rId9"><w:r><w:t>Leave the document</w:t></w:r></w:hyperlink></w:p>'
        + '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>'
        + '</w:body></w:document>');
    return zip.generateAsync({ type: 'nodebuffer' });
}

/** A workbook with one sheet per entry, each given as rows of cells, with any sheet's column widths. */
export function makeWorkbook(sheets: Record<string, Array<Array<string | number>>>,
                             bookType: XLSX.BookType = 'xlsx',
                             columns: Record<string, XLSX.ColInfo[]> = {}): Buffer {
    const book = XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets)) {
        const sheet = XLSX.utils.aoa_to_sheet(rows);
        if (columns[name]) {
            sheet['!cols'] = columns[name];
        }
        XLSX.utils.book_append_sheet(book, sheet, name);
    }
    return XLSX.write(book, { type: 'buffer', bookType }) as Buffer;
}

/** Opens a row in the viewer window and returns the sandboxed frame the file is drawn in. */
export async function openOfficeFrame(page: Page, name: string): Promise<Frame> {
    return openSandboxedFrame(page, name, 'office-viewer-frame');
}

/** Closes the viewer window, so the next row can be opened from the list. */
export async function closeViewer(page: Page): Promise<void> {
    await page.getByTestId('viewer-close').click();
    await expect(page.getByTestId('viewer-shell')).toBeHidden();
}
