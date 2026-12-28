import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CsvTableComponent } from './csv-table.component';

describe('CsvTableComponent', () => {
    let fixture: ComponentFixture<CsvTableComponent>;

    function draw(text: string | undefined, format: 'csv' | 'tsv' = 'csv'): HTMLElement {
        TestBed.configureTestingModule({ declarations: [CsvTableComponent] });
        fixture = TestBed.createComponent(CsvTableComponent);
        fixture.componentRef.setInput('text', text);
        fixture.componentRef.setInput('format', format);
        fixture.detectChanges();
        return fixture.nativeElement;
    }

    const cells = (el: HTMLElement, selector: string) =>
        Array.from(el.querySelectorAll(selector)).map(cell => cell.textContent.trim());

    it('draws the first row as the header and numbers the rows as the file does', () => {
        const el = draw('name,qty\npear,3\nfig\n');
        expect(cells(el, 'thead th')).toEqual(['', 'name', 'qty']);
        expect(cells(el, 'tbody tr:first-child td')).toEqual(['2', 'pear', '3']);
        // A short row is padded to the widest.
        expect(cells(el, 'tbody tr:last-child td')).toEqual(['3', 'fig', '']);
        expect(el.querySelector('[data-testid="csv-table-truncated"]')).toBeNull();
    });

    it('reads a TSV by tabs', () => {
        expect(cells(draw('a\tb', 'tsv'), 'thead th')).toEqual(['', 'a', 'b']);
    });

    it('shows markup in a cell as text', () => {
        const el = draw('<img src=x onerror=alert(1)>');
        expect(el.querySelector('img')).toBeNull();
        expect(cells(el, 'thead th')[1]).toBe('<img src=x onerror=alert(1)>');
    });

    it('says when only part of the file is drawn', () => {
        const el = draw(Array.from({ length: 2001 }, (_, i) => String(i)).join('\n'));
        expect(el.querySelector('[data-testid="csv-table-truncated"]')).not.toBeNull();
        expect(el.querySelectorAll('tbody tr').length).toBe(1999);
    });

    it('draws nothing before the text arrives', () => {
        expect(draw(undefined).querySelector('table')).toBeNull();
    });

    it('draws nothing for an empty file', () => {
        expect(draw('').querySelector('table')).toBeNull();
    });
});
