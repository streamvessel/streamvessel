import { formatXml, xmlErrorLine, xmlParseError } from './xml-format';

describe('formatXml', () => {
    const formatted = (source: string, indent?: string): string => {
        const result = formatXml(source, indent);
        if ('error' in result) {
            throw new Error(result.error);
            return '';
        }
        return result.text;
    };

    it('puts one element per line, indented by depth', () => {
        expect(formatted('<?xml version="1.0"?><a><b><c/></b><d x="1"></d></a>', '  ')).toBe('<?xml version="1.0"?>\n' +
            '<a>\n' +
            '  <b>\n' +
            '    <c/>\n' +
            '  </b>\n' +
            '  <d x="1"></d>\n' +
            '</a>\n');
    });

    it('reindents a file already broken over lines', () => {
        expect(formatted('<a>\n\t\t<b>1</b>\n   <b>2</b>\n</a>')).toBe('<a>\n    <b>1</b>\n    <b>2</b>\n</a>\n');
    });

    it('keeps an element holding text on one line exactly as written', () => {
        expect(formatted('<p><t>  two  spaces </t><m>Hello <b>world</b>!</m></p>')).toBe('<p>\n    <t>  two  spaces </t>\n    <m>Hello <b>world</b>!</m>\n</p>\n');
    });

    it('keeps CDATA, comments, a DOCTYPE and xml:space="preserve" content as written', () => {
        const source = '<!DOCTYPE a [<!ENTITY e "x>y">]><a><!-- a <b> comment --><c><![CDATA[ <raw> ]]></c>'
            + '<pre xml:space="preserve"><i>1</i>\n  <i>2</i></pre></a>';
        expect(formatted(source)).toBe('<!DOCTYPE a [<!ENTITY e "x>y">]>\n' +
            '<a>\n' +
            '    <!-- a <b> comment -->\n' +
            '    <c><![CDATA[ <raw> ]]></c>\n' +
            '    <pre xml:space="preserve"><i>1</i>\n  <i>2</i></pre>\n' +
            '</a>\n');
    });

    it('reads a > inside an attribute value as part of the tag', () => {
        expect(formatted('<a><b when="x > 1" note=\'y>\'/></a>')).toBe('<a>\n    <b when="x > 1" note=\'y>\'/>\n</a>\n');
    });

    it('keeps whitespace inside an element with no child elements', () => {
        expect(formatted('<a><v> </v><w>\n</w></a>')).toBe('<a>\n    <v> </v>\n    <w>\n</w>\n</a>\n');
    });

    it('keeps a no-break space beside child elements: only XML whitespace goes', () => {
        expect(formatted('<a>\u00a0<b/></a>')).toBe('<a>\u00a0<b/></a>\n');
    });

    it('reads a DOCTYPE whose internal subset quotes a ]', () => {
        expect(formatted('<!DOCTYPE a [<!ENTITY e "x]y">]><a><b/></a>')).toBe('<!DOCTYPE a [<!ENTITY e "x]y">]>\n<a>\n    <b/>\n</a>\n');
    });

    it('takes an element named parsererror for an element', () => {
        expect(xmlParseError('<log><parsererror>x</parsererror></log>')).toBeNull();
    });

    it('refuses XML that is not well-formed, saying why', () => {
        const result = formatXml('<a><b></a>');
        expect('error' in result).toBe(true);
        expect(xmlParseError('<a><b></a>')).toMatch(/^error on line 1 at column \d+: \S/);
        expect(xmlParseError('<a/>')).toBeNull();
    });

    it('reads the line a parser error names', () => {
        expect(xmlErrorLine(xmlParseError('<a>\n<b>\n</a>'))).toBe(3);
        expect(xmlErrorLine('XML Parsing Error: mismatched tag\nLine Number 7, Column 3:')).toBe(7);
        expect(xmlErrorLine('it could not be parsed')).toBeUndefined();
    });

    it('leaves an empty file empty', () => {
        expect(formatted('')).toBe('');
    });
});
