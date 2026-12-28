import { bucketSize, builderSql, createViewSql, defaultColumns, renameClashes, EMPTY_FILTER, exampleQueries, exampleQuery, fieldLabel, alterTypeSql, fieldSql, ident, isNested, toJsonSql, viewColumns, levelCountsSql, levelEchoSql, pageSql, levelExpression, literal, messageColumn, LogFilter, reconcileType, timeExpression, topValuesSql, userQuerySql, whereSql, } from './log-sql';

// What these build is checked against a real DuckDB by the e2e suite; here, the shape and escaping.
describe('log-sql', () => {

    const filter = (patch: Partial<LogFilter>): LogFilter => ({ ...EMPTY_FILTER, ...patch });

    describe('quoting', () => {
        it('doubles the quote that would end the token', () => {
            expect(ident('a"b')).toBe('"a""b"');
            expect(literal("it's")).toBe("'it''s'");
        });
    });

    describe('whereSql', () => {
        it('keeps everything for an empty filter', () => {
            expect(whereSql('json', EMPTY_FILTER, [])).toBe('TRUE');
        });

        it('searches the line of a text log and every value of a JSON one, lower-cased', () => {
            expect(whereSql('text', filter({ text: ' Boom ' }), [])).toBe("contains(lower(_line), 'boom')");
            expect(whereSql('json', filter({ text: 'x' }), [])).toContain('*COLUMNS(* EXCLUDE (_row, _file))');
        });

        // Cloudflare's header maps hold "host" and "accept" as keys on every row: the search reads
        // the values of a nested field, and its keys only as far as a value repeats them.
        it('searches a nested field by its values, not its keys', () => {
            const sql = whereSql('json', filter({ text: 'Accept' }), [
                { name: 'RequestHeaders', type: 'STRUCT(accept JSON, "user-agent" JSON)' }, { name: 'Status', type: 'BIGINT' },
                { name: 'Cookie"s', type: 'MAP(VARCHAR, JSON)' },
            ]);

            expect(sql).toBe('(contains(lower(concat_ws(chr(31), *COLUMNS(* EXCLUDE (_row, _file, "RequestHeaders", "Cookie""s")))), \'accept\')'
                + ` OR (contains(lower(to_json("RequestHeaders")::VARCHAR), 'accept')`
                + ` AND contains(lower(regexp_replace(to_json("RequestHeaders")::VARCHAR, '"(?:[^"\\\\]|\\\\.)*":', '', 'g')), 'accept'))`
                + ` OR (contains(lower(to_json("Cookie""s")::VARCHAR), 'accept')`
                + ` AND contains(lower(regexp_replace(to_json("Cookie""s")::VARCHAR, '"(?:[^"\\\\]|\\\\.)*":', '', 'g')), 'accept')))`);
        });

        // The JSON text escapes a value's quotes and backslashes, so the needle is escaped to match.
        it('escapes the text the way JSON does for a nested field, and quotes it for SQL', () => {
            const sql = whereSql('json', filter({ text: `it's "C:\\x"` }), [{ name: 'h', type: 'JSON' }]);

            expect(sql).toContain(`contains(lower(concat_ws(chr(31), *COLUMNS(* EXCLUDE (_row, _file, "h")))), 'it''s "c:\\x"')`);
            expect(sql).toContain(`contains(lower(to_json("h")::VARCHAR), 'it''s \\"c:\\\\x\\"')`);
        });

        it('reads a text log\'s line however its columns are typed', () => {
            expect(whereSql('text', filter({ text: 'x' }), [{ name: 'h', type: 'JSON' }])).toBe("contains(lower(_line), 'x')");
        });

        it('escapes field names and values that come out of the logs', () => {
            const sql = whereSql('json', filter({ fields: [{ column: 'a"b', op: 'eq', value: "x' OR 1=1 --" }] }), []);

            expect(sql).toBe(`"a""b"::VARCHAR = 'x'' OR 1=1 --'`);
        });

        // SQL's NULL <> 'x' is NULL, which would hide the rows without the field at all.
        it('keeps rows without the field when excluding a value', () => {
            expect(whereSql('json', filter({ fields: [{ column: 'c', op: 'neq', value: 'us' }] }), []))
                .toBe(`("c"::VARCHAR IS NULL OR "c"::VARCHAR <> 'us')`);
        });

        it('matches a null value with IS NULL', () => {
            expect(whereSql('json', filter({ fields: [{ column: 'c', op: 'eq', value: null }] }), [])).toBe('"c" IS NULL');
            expect(whereSql('json', filter({ fields: [{ column: 'c', op: 'neq', value: null }] }), [])).toBe('"c" IS NOT NULL');
        });

        it('ANDs levels, the time range and the typed condition', () => {
            const sql = whereSql('json', filter({ levels: ['error', 'warn'], from: 1000, to: 2000, where: 'a > 1' }), []);

            expect(sql).toBe("_level IN ('error', 'warn') AND _ts >= TIMESTAMP '1970-01-01 00:00:01.000'"
                + " AND _ts < TIMESTAMP '1970-01-01 00:00:02.000' AND (\na > 1\n)");
        });

        // The row shows its time formatted; compared as plain text it would match nothing.
        it('compares a time picked from a row in the format it was shown', () => {
            expect(whereSql('json', filter({ fields: [{ column: '_ts', op: 'eq', value: '2026-10-19 12:00:00.000' }] }), []))
                .toBe("strftime(_ts, '%Y-%m-%d %H:%M:%S.%g') = '2026-10-19 12:00:00.000'");
        });
    });

    describe('fieldSql', () => {
        it('compares numbers as numbers, whatever the column holds', () => {
            expect(fieldSql({ column: 'EdgeResponseStatus', op: 'gte', value: '500' }))
                .toBe('try_cast("EdgeResponseStatus" AS DOUBLE) >= 500');
        });

        // A value that is not a number must not reach the statement unquoted.
        it('compares anything else as quoted text', () => {
            expect(fieldSql({ column: 'a', op: 'lt', value: '1; DROP TABLE logs' }))
                .toBe(`"a"::VARCHAR < '1; DROP TABLE logs'`);
            expect(fieldSql({ column: '_ts', op: 'gt', value: '2026-10-19 12:00' }))
                .toBe(`_ts > try_cast('2026-10-19 12:00' AS TIMESTAMP)`);
        });

        it('matches includes case-insensitively and keeps rows without the field when negated', () => {
            expect(fieldSql({ column: 'path', op: 'contains', value: 'API' })).toBe(`contains(lower("path"::VARCHAR), 'api')`);
            expect(fieldSql({ column: 'path', op: 'not_contains', value: 'x' }))
                .toBe(`("path"::VARCHAR IS NULL OR NOT contains(lower("path"::VARCHAR), 'x'))`);
        });

        it('tests for the field itself with exists', () => {
            expect(fieldSql({ column: 'a', op: 'exists', value: null })).toBe('"a" IS NOT NULL');
            expect(fieldSql({ column: 'a', op: 'not_exists', value: null })).toBe('"a" IS NULL');
        });

        // A pointer escapes ~ and /, which a JSONPath could not quote reliably.
        it('reads inside JSON with an escaped pointer', () => {
            expect(fieldSql({ column: 'Event', path: ['a/b', 'c~d'], op: 'eq', value: "it's" }))
                .toBe(`json_extract_string(to_json("Event"), '/a~1b/c~0d') = 'it''s'`);
            expect(fieldSql({ column: 'Event', path: [], op: 'exists', value: null }))
                .toBe(`json_extract_string(to_json("Event"), '$') IS NOT NULL`);
        });

        it('labels a condition as the chips show it', () => {
            expect(fieldLabel({ column: 'Event', path: ['Request', 'Method'], op: 'neq', value: 'GET' }))
                .toBe('Event.Request.Method does not equal GET');
            expect(fieldLabel({ column: 'RayID', op: 'exists', value: null })).toBe('RayID exists');
        });
    });

    // Cloudflare's header maps load as MAP(VARCHAR, JSON), whose own text is not JSON the tree can open.
    describe('pageSql', () => {
        it('turns nested columns into JSON, under the names the view gives them', () => {
            const sql = pageSql('json', EMPTY_FILTER, true, 100, 0, viewColumns([
                { name: 'RequestHeaders', type: 'MAP(VARCHAR, JSON)' }, { name: 'Status', type: 'BIGINT' },
                { name: '_LEVEL', type: 'JSON' },
            ]));

            expect(sql).toContain('to_json("RequestHeaders") AS "RequestHeaders"');
            expect(sql).toContain('to_json("_LEVEL_field") AS "_LEVEL_field")');
            expect(sql).not.toContain('"Status"');
        });

        it('knows the nested types', () => {
            expect(['JSON', 'MAP(VARCHAR, JSON)', 'STRUCT(a INTEGER)', 'VARCHAR[]', 'INTEGER[3]'].every(isNested)).toBe(true);
            expect(['VARCHAR', 'BIGINT', 'TIMESTAMP'].some(isNested)).toBe(false);
        });
    });

    describe('JSON numbers and far-off times', () => {
        // DuckDB writes the double 1.0 back as '1.0', where the browser shows the 1 the tree picks.
        it('compares a number picked inside JSON as a number', () => {
            expect(fieldSql({ column: 'o', path: ['f'], op: 'eq', value: '1' }))
                .toBe(`try_cast(json_extract_string(to_json("o"), '/f') AS DOUBLE) = 1`);
            expect(fieldSql({ column: 'o', path: ['f'], op: 'neq', value: '1' }))
                .toBe(`(json_extract_string(to_json("o"), '/f') IS NULL OR NOT coalesce(`
                + `try_cast(json_extract_string(to_json("o"), '/f') AS DOUBLE) = 1, FALSE))`);
            expect(fieldSql({ column: 'o', path: ['s'], op: 'eq', value: 'x' })).toBe(`json_extract_string(to_json("o"), '/s') = 'x'`);
        });

        // As doubles, ...000123 and ...000124 are one number, and the filter would keep both.
        it('compares an integer too big for a double exactly', () => {
            expect(fieldSql({ column: 'o', path: ['t'], op: 'eq', value: '1792411502000000123' }))
                .toBe(`try_cast(json_extract_string(to_json("o"), '/t') AS HUGEINT) = 1792411502000000123`);
            expect(fieldSql({ column: 'EdgeStartTimestamp', op: 'gte', value: '-01792411502000000123' }))
                .toBe('try_cast("EdgeStartTimestamp" AS HUGEINT) >= -1792411502000000123');
        });

        // An ISO string past year 9999 is not a TIMESTAMP literal DuckDB reads.
        it('writes a time outside four-digit years as microseconds', () => {
            const farOff = Date.parse('+017814-01-01T00:00:00Z');
            expect(whereSql('json', filter({ from: farOff }), [])).toBe(`_ts >= make_timestamp(${farOff * 1000})`);
        });
    });

    // A log's own `_ts` is `_ts_field` in the view, which every list and query reads.
    it('names the table\'s columns as the view renames them', () => {
        expect(viewColumns([{ name: '_TS', type: 'VARCHAR' }, { name: '_ts_field', type: 'BIGINT' }, { name: 'a', type: 'JSON' }]))
            .toEqual([{ name: '_TS_field_1', type: 'VARCHAR' }, { name: '_ts_field', type: 'BIGINT' }, { name: 'a', type: 'JSON' }]);
    });

    describe('builderSql', () => {
        it('writes the builder\'s query as a person would, one condition per line', () => {
            const sql = builderSql('json', filter({ fields: [{ column: 'EdgeResponseStatus', op: 'gte', value: '500' }], levels: ['error'] }), [], ['ClientRequestPath', 'order'], true, 100);

            expect(sql).toBe('SELECT _ts, _level, "ClientRequestPath", "order"\nFROM log\n'
                + "WHERE _level IN ('error')\n  AND try_cast(\"EdgeResponseStatus\" AS DOUBLE) >= 500\n"
                + 'ORDER BY _ts DESC\nLIMIT 100');
        });

        it('leaves out WHERE when nothing filters', () => {
            expect(builderSql('text', EMPTY_FILTER, [], ['_file', '_line'], false, 10))
                .toBe('SELECT _ts, _level, _file, _line\nFROM log\nORDER BY _ts ASC\nLIMIT 10');
        });
    });

    // Every level keeps its count while one is picked, so the others can still be added.
    it('counts levels without the level filter', () => {
        expect(levelCountsSql('json', filter({ levels: ['error'], text: 'x' }), []))
            .not.toContain('_level IN');
    });

    it('offers the Cloudflare examples only for the fields present', () => {
        const labels = (columns: string[]) => exampleQueries('json', columns.map(name => ({ name, type: 'VARCHAR' })))
            .map(q => q.label);

        expect(labels(['ClientCountry'])).toContain('Requests by country');
        expect(labels(['msg'])).not.toContain('Requests by country');
        expect(labels([])).toContain('Rows by level');
    });

    describe('topValuesSql', () => {
        // Its values feed the + and − buttons, which compare in the format shown.
        it('groups the time as it is shown', () => {
            expect(topValuesSql('json', EMPTY_FILTER, [], '_ts')).toContain("SELECT strftime(_ts, '%Y-%m-%d %H:%M:%S.%g') AS value");
        });

        // A field that is an object in some batches and a string in others: `"x"` would match no condition.
        it('groups a JSON field by its strings without their quotes', () => {
            expect(topValuesSql('json', EMPTY_FILTER, [{ name: 'error', type: 'JSON' }], 'error'))
                .toContain(`SELECT json_extract_string("error", '$') AS value`);
            expect(topValuesSql('json', EMPTY_FILTER, [{ name: 'msg', type: 'VARCHAR' }], 'msg')).toContain('SELECT "msg"::VARCHAR AS value');
        });
    });

    describe('timeExpression', () => {
        it('reads Cloudflare\'s EdgeStartTimestamp by magnitude when it is a number', () => {
            const sql = timeExpression('json', [{ name: 'ClientIP', type: 'VARCHAR' }, { name: 'EdgeStartTimestamp', type: 'BIGINT' }]);

            expect(sql).toContain('"EdgeStartTimestamp"::DOUBLE');
            expect(sql).toContain('1e17');
            // One value too big for a BIGINT must not fail every query.
            expect(sql).toContain('try_cast(');
        });

        it('converts text through TIMESTAMPTZ, so an offset becomes UTC', () => {
            expect(timeExpression('json', [{ name: 'time', type: 'VARCHAR' }]))
                .toBe(`try_cast(replace("time"::VARCHAR, ',', '.') AS TIMESTAMPTZ)::TIMESTAMP`);
        });

        // A time that is a string in some batches and an object in another: ::VARCHAR keeps the quotes.
        it('reads a JSON column\'s string without its quotes', () => {
            expect(timeExpression('json', [{ name: 'time', type: 'JSON' }]))
                .toBe(`try_cast(replace(json_extract_string("time", '$'), ',', '.') AS TIMESTAMPTZ)::TIMESTAMP`);
        });

        it('reads the asctime Python logging writes', () => {
            expect(timeExpression('json', [{ name: 'message', type: 'VARCHAR' }, { name: 'asctime', type: 'VARCHAR' }]))
                .toContain('"asctime"');
        });

        it('takes a timestamp column as it is, matching the name case-insensitively', () => {
            expect(timeExpression('json', [{ name: 'TIMESTAMP', type: 'TIMESTAMP WITH TIME ZONE' }]))
                .toBe('"TIMESTAMP"::TIMESTAMP');
        });

        it('is NULL for a log with no time field', () => {
            expect(timeExpression('json', [{ name: 'a', type: 'VARCHAR' }])).toBe('NULL::TIMESTAMP');
        });
    });

    describe('messageColumn', () => {
        it('finds the printed line of a JSON log, never an object or a number', () => {
            expect(messageColumn([{ name: 'msg', type: 'STRUCT(a VARCHAR)' }, { name: 'Message', type: 'VARCHAR' }])?.name).toBe('Message');
            expect(messageColumn([{ name: 'log', type: 'BIGINT' }])).toBeUndefined();
            expect(messageColumn([{ name: 'EdgeResponseStatus', type: 'BIGINT' }])).toBeUndefined();
        });
    });

    describe('levelExpression', () => {
        it('prefers a level field to the HTTP status', () => {
            const sql = levelExpression('json', [{ name: 'status', type: 'BIGINT' }, { name: 'severity', type: 'VARCHAR' }]);

            expect(sql.indexOf('"severity"')).toBeLessThan(sql.indexOf('"status"'));
        });

        it('falls back to the status a request log carries', () => {
            expect(levelExpression('json', [{ name: 'EdgeResponseStatus', type: 'BIGINT' }])).toContain('>= 500');
        });

        // App Platform forwards Spring's console lines with no level field: the level is in the line.
        it('reads a level from the header of a message when the log has no level field', () => {
            const sql = levelExpression('json', [{ name: 'timestamp', type: 'VARCHAR' }, { name: 'message', type: 'VARCHAR' }]);

            expect(sql).toContain('left("message"::VARCHAR, 80)');
            // Java logging's FINE, Postgres's LOG: every word the level lookup knows.
            expect(sql).toContain('|FINE|');
            expect(sql).toContain('|LOG|');
        });

        it('prefers a level field to the HTTP status, and the status to the message header', () => {
            const sql = levelExpression('json', [{ name: 'status', type: 'BIGINT' }, { name: 'message', type: 'VARCHAR' },
                { name: 'level', type: 'VARCHAR' }]);

            expect(sql.indexOf('"level"')).toBeLessThan(sql.indexOf('"status"'));
            expect(sql.indexOf('"status"')).toBeLessThan(sql.indexOf('"message"'));
        });

        it('is NULL for a log with neither', () => {
            expect(levelExpression('json', [{ name: 'a', type: 'VARCHAR' }])).toBe('NULL::VARCHAR');
        });

        // Datadog's archived events name their level `status`: `error`, `warn`, `info`, and `ok` for a success.
        it('reads a status that holds a level word, and still a status code', () => {
            const sql = levelExpression('json', [{ name: 'status', type: 'VARCHAR' }]);

            expect(sql).toContain(`'ok': 'info'`);
            expect(sql).toContain('lower("status"::VARCHAR)');
            expect(sql.indexOf('>= 500')).toBeLessThan(sql.indexOf(`'ok': 'info'`));
            // `ok` is a status word only: a message header's `OK` is no level.
            expect(levelExpression('json', [{ name: 'message', type: 'VARCHAR' }])).not.toContain(`'ok'`);
            expect(levelExpression('json', [{ name: 'status', type: 'BIGINT' }])).not.toContain('lower(');
        });

        // `"error"` is no level: a JSON column's string reads without its quotes.
        it('reads a JSON level or status without its quotes', () => {
            expect(levelExpression('json', [{ name: 'level', type: 'JSON' }])).toContain(`lower(json_extract_string("level", '$'))`);
            expect(levelExpression('json', [{ name: 'status', type: 'JSON' }])).toContain(`try_cast(json_extract_string("status", '$') AS INTEGER)`);
            expect(levelExpression('json', [{ name: 'status', type: 'BIGINT' }])).toContain('try_cast("status" AS INTEGER)');
        });
    });

    describe('createViewSql', () => {
        it('renames a log field that would shadow a derived column', () => {
            const sql = createViewSql('json', [{ name: '_ts', type: 'VARCHAR' }, { name: 'a', type: 'VARCHAR' }]);

            expect(sql).toContain('SELECT * RENAME ("_ts" AS "_ts_field"),');
        });

        it('matches the clash case-insensitively, as DuckDB matches names', () => {
            expect(createViewSql('json', [{ name: '_TS', type: 'VARCHAR' }])).toContain('RENAME ("_TS" AS "_TS_field")');
        });

        it('numbers the new name when the log already uses it', () => {
            expect(renameClashes([{ name: '_file', type: 'VARCHAR' }, { name: '_FILE_field', type: 'VARCHAR' }], ['_file']))
                .toBe(' RENAME ("_file" AS "_file_field_1")');
        });

        it('selects every field as it is otherwise', () => {
            expect(createViewSql('json', [{ name: 'a', type: 'VARCHAR' }])).toContain('SELECT *, ');
        });
    });

    describe('bucketSize', () => {
        it('picks the smallest round bucket that fits the bars', () => {
            expect(bucketSize(60_000)).toBe(1000);
            expect(bucketSize(24 * 3600_000)).toBe(30 * 60_000);
        });

        it('stops at the largest bucket', () => {
            expect(bucketSize(1e15)).toBe(30 * 24 * 3600_000);
        });
    });

    describe('userQuerySql', () => {
        it('caps the rows and drops a trailing semicolon', () => {
            expect(userQuerySql('select 1;  ', 10)).toBe('SELECT COLUMNS(*)::VARCHAR FROM (\nselect 1\n) LIMIT 10');
        });

        it('keeps a trailing comment from swallowing the closing parenthesis', () => {
            expect(userQuerySql('select 1 -- why', 10)).toContain('-- why\n)');
        });
    });

    describe('alterTypeSql', () => {
        it('widens into JSON through to_json, so the strings already loaded become JSON strings', () => {
            expect(alterTypeSql('a"b', 'JSON')).toBe(`ALTER TABLE logs ALTER "a""b" SET DATA TYPE JSON USING to_json("a""b")`);
            expect(alterTypeSql('n', 'DOUBLE')).toBe('ALTER TABLE logs ALTER "n" SET DATA TYPE DOUBLE');
        });
    });

    describe('toJsonSql', () => {
        it('turns the named columns of a batch to JSON, and leaves a batch with none as it is', () => {
            expect(toJsonSql('SELECT 1', [])).toBe('SELECT 1');
            expect(toJsonSql('SELECT x', ['a"b', 'c']))
                .toBe(`SELECT * REPLACE (to_json("a""b") AS "a""b", to_json("c") AS "c") FROM (SELECT x)`);
        });
    });

    describe('reconcileType', () => {
        // A header map with other keys than the last batch's, which as text would not unfold.
        it('widens objects with other keys to JSON, not text', () => {
            expect(reconcileType('STRUCT("x-batch" JSON, "x-only-0" JSON)', 'STRUCT("x-batch" JSON, "x-only-5" JSON)')).toBe('JSON');
            expect(reconcileType('JSON', 'MAP(VARCHAR, JSON)')).toBeUndefined();
        });

        // A field that is an object in one batch and a string or number in another, as DuckDB itself
        // types it within one batch: as text the objects would be STRUCT notation, not JSON.
        it('widens an object against text or a number to JSON, either way round', () => {
            expect(reconcileType('STRUCT(a JSON)', 'VARCHAR')).toBe('JSON');
            expect(reconcileType('VARCHAR', 'STRUCT(a JSON)')).toBe('JSON');
            expect(reconcileType('VARCHAR', 'MAP(VARCHAR, JSON)')).toBe('JSON');
            expect(reconcileType('BIGINT', 'JSON[]')).toBe('JSON');
            expect(reconcileType('JSON', 'VARCHAR')).toBeUndefined();
            expect(reconcileType('JSON', 'BIGINT')).toBeUndefined();
        });

        it('leaves a column that takes the values as they are', () => {
            expect(reconcileType('BIGINT', 'BIGINT')).toBeUndefined();
            expect(reconcileType('VARCHAR', 'BIGINT')).toBeUndefined();
            expect(reconcileType('BIGINT', 'INTEGER')).toBeUndefined();
            expect(reconcileType('BIGINT', 'NULL')).toBeUndefined();
        });

        it('widens numbers, and falls back to text for anything else', () => {
            expect(reconcileType('INTEGER', 'BIGINT')).toBe('BIGINT');
            expect(reconcileType('BIGINT', 'DOUBLE')).toBe('DOUBLE');
            expect(reconcileType('BIGINT', 'VARCHAR')).toBe('VARCHAR');
            expect(reconcileType('BOOLEAN', 'BIGINT')).toBe('VARCHAR');
        });

        // Values past the signed 64-bit range fail an insert into BIGINT.
        it('widens to HUGEINT when either side is HUGEINT or UBIGINT', () => {
            expect(reconcileType('BIGINT', 'UBIGINT')).toBe('HUGEINT');
            expect(reconcileType('BIGINT', 'HUGEINT')).toBe('HUGEINT');
            expect(reconcileType('UBIGINT', 'INTEGER')).toBe('HUGEINT');
            expect(reconcileType('HUGEINT', 'UBIGINT')).toBeUndefined();
        });

        it('types a column that held only nulls by the batch', () => {
            expect(reconcileType('NULL', 'BIGINT')).toBe('BIGINT');
        });
    });

    describe('defaultColumns', () => {
        it('shows the line of a text log', () => {
            expect(defaultColumns('text', [{ name: '_line', type: 'VARCHAR' }])).toEqual(['_line']);
        });

        it('puts the familiar Cloudflare fields first and hides derived ones', () => {
            const columns = ['ZoneName', 'EdgeResponseStatus', '_file', 'ClientRequestMethod'].map(name => ({ name, type: 'VARCHAR' }));

            expect(defaultColumns('json', columns)).toEqual(['ClientRequestMethod', 'EdgeResponseStatus', 'ZoneName']);
        });

        // The time has a column of its own, and a header map is a wall of text on one line.
        it('leaves out the time field and nested ones', () => {
            const columns = [{ name: 'EdgeStartTimestamp', type: 'BIGINT' }, { name: 'RequestHeaders', type: 'MAP(VARCHAR, JSON)' },
                { name: 'ZoneName', type: 'VARCHAR' }];

            expect(defaultColumns('json', columns)).toEqual(['ZoneName']);
        });
    });

    describe('exampleQuery', () => {
        it('asks a request log for its failing paths', () => {
            const columns = ['EdgeResponseStatus', 'ClientRequestPath'].map(name => ({ name, type: 'VARCHAR' }));

            expect(exampleQuery('json', columns)).toContain('EdgeResponseStatus >= 500');
        });

        it('counts levels otherwise', () => {
            expect(exampleQuery('text', [])).toContain('_level');
        });
    });

    describe('levelEchoSql', () => {
        const columns = [{ name: 'level', type: 'VARCHAR' }, { name: 'status', type: 'BIGINT' }, { name: 'msg', type: 'VARCHAR' }];

        it('asks of each shown level source whether it only repeats the level', () => {
            const echo = levelEchoSql('json', columns, ['msg', 'status', 'level']);

            expect(echo.columns).toEqual(['level', 'status']);
            expect(echo.sql).toBe('SELECT count("level") > 0 AND bool_and(lower("level"::VARCHAR) IS NOT DISTINCT FROM _level) AS e0, '
                + 'count("status") > 0 AND bool_and(lower("status"::VARCHAR) IS NOT DISTINCT FROM _level) AS e1 FROM (SELECT * FROM log LIMIT 10000)');
        });

        it('asks nothing where no level source is shown, or of a text log', () => {
            expect(levelEchoSql('json', columns, ['msg'])).toBeUndefined();
            expect(levelEchoSql('text', columns, ['level'])).toBeUndefined();
        });
    });
});
