/* Shared, DOM-independent JSON operations. */
(function (root) {
    'use strict';
    const own = (object, key) => object !== null && object !== undefined && Object.prototype.hasOwnProperty.call(object, key);
    const define = (object, key, value) => Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });

    function appendPath(path, key) {
        if (typeof key === 'number') return `${path}[${key}]`;
        return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
    }

    function parsePath(path) {
        if (!path.startsWith('root')) throw new Error('Ungültiger Pfad');
        const parts = [];
        let i = 4;
        while (i < path.length) {
            if (path[i] === '.') {
                const start = ++i;
                while (i < path.length && !'.['.includes(path[i])) i++;
                if (i === start) throw new Error('Leeres Pfadsegment');
                parts.push(path.slice(start, i));
            } else if (path[i] === '[') {
                i++;
                if (path[i] === '"') {
                    const start = i++;
                    let escaped = false;
                    while (i < path.length) {
                        const ch = path[i++];
                        if (escaped) escaped = false;
                        else if (ch === '\\') escaped = true;
                        else if (ch === '"') break;
                    }
                    parts.push(JSON.parse(path.slice(start, i)));
                } else {
                    const match = /^\d+/.exec(path.slice(i));
                    if (!match) throw new Error('Ungültiger Arrayindex');
                    const index = Number(match[0]);
                    if (!Number.isSafeInteger(index)) throw new Error('Ungültiger Arrayindex');
                    parts.push(index);
                    i += match[0].length;
                }
                if (path[i++] !== ']') throw new Error('Ungültiger Pfadabschluss');
            } else throw new Error('Ungültiger Pfad');
        }
        return parts;
    }
    const pathFromParts = parts => parts.reduce(appendPath, 'root');
    const parentPath = path => pathFromParts(parsePath(path).slice(0, -1));
    function getAtPath(data, path) {
        for (const part of parsePath(path)) {
            if (!own(data, part)) return undefined;
            data = data[part];
        }
        return data;
    }

    // Compare decimal values without converting the input significand to floating point.
    function decimalParts(token) {
        const [mantissa, exponent = '0'] = token.toLowerCase().split('e');
        const [whole, fraction = ''] = mantissa.replace(/^-/, '').split('.');
        const digits = (whole + fraction).replace(/^0+/, '');
        if (!digits) return '0';
        const significant = digits.replace(/0+$/, '');
        const power = Number(exponent) - fraction.length + digits.length - significant.length;
        return significant + 'e' + power;
    }

    function checkedNumber(token) {
        const number = Number(token);
        if (!Number.isFinite(number) || Object.is(number, -0) ||
                decimalParts(token) !== decimalParts(String(number))) {
            throw new Error('Zahl kann nicht verlustfrei gespeichert werden: ' + token.slice(0, 80));
        }
        return number;
    }

    function checkNumbers(text) {
        // Scanning quoted strings in pieces avoids regex backtracking on large string values.
        const tokens = /"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
        const stringBoundary = /["\\]/g;
        let match;
        while ((match = tokens.exec(text))) {
            if (match[0] === '"') {
                stringBoundary.lastIndex = tokens.lastIndex;
                let boundary;
                while ((boundary = stringBoundary.exec(text)) && boundary[0] === '\\') {
                    stringBoundary.lastIndex++;
                }
                if (!boundary) return; // JSON.parse reports the unterminated string.
                tokens.lastIndex = stringBoundary.lastIndex;
            } else if (!/^(?:0|-?[1-9]\d{0,14})$/.test(match[0])) {
                checkedNumber(match[0]);
            }
        }
    }

    function parseValue(text) {
        checkNumbers(text);
        return JSON.parse(text);
    }

    // Parse every input byte. Never salvage valid objects from malformed JSON.
    function parseDocument(input) {
        const text = String(input).replace(/^\uFEFF/, '').trim();
        if (!text) throw new Error('Die JSON-Datei ist leer');
        checkNumbers(text);
        let data, concatenated = false;
        try { data = JSON.parse(text); }
        catch (originalError) {
            const values = [];
            let i = 0;
            while (i < text.length) {
                while (/\s/.test(text[i] || '') && i < text.length) i++;
                if (i === text.length) break;
                const start = i;
                if (text[i] === '{' || text[i] === '[') {
                    const stack = [];
                    let inString = false, escaped = false;
                    do {
                        const ch = text[i++];
                        if (inString) {
                            if (escaped) escaped = false;
                            else if (ch === '\\') escaped = true;
                            else if (ch === '"') inString = false;
                        } else if (ch === '"') inString = true;
                        else if (ch === '{' || ch === '[') stack.push(ch);
                        else if (ch === '}' || ch === ']') {
                            if (stack.pop() !== (ch === '}' ? '{' : '[')) throw originalError;
                        }
                    } while (stack.length && i < text.length);
                    if (stack.length || inString) throw originalError;
                } else {
                    const match = /^(?:"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?=\s|$)/.exec(text.slice(i));
                    if (!match) throw originalError;
                    i += match[0].length;
                }
                values.push(JSON.parse(text.slice(start, i)));
            }
            if (values.length < 2) throw originalError;
            data = values;
            concatenated = true;
        }
        const sample = text.slice(0, 32768);
        const indents = [...sample.matchAll(/\n([ \t]+)\S/g)].map(match => match[1]);
        let indent = '';
        if (indents.some(value => value.includes('\t'))) indent = '\t';
        else if (indents.length) {
            const gcd = (a, b) => b ? gcd(b, a % b) : a;
            indent = ' '.repeat(Math.min(10, indents.reduce((n, value) => gcd(n, value.length), 0)));
        }
        return { data, wasConcatenated: concatenated, indent, crlf: sample.includes('\r\n') };
    }

    // JSON Lines / NDJSON: one JSON value per non-empty line. Errors report the 1-based line number.
    function parseNdjson(input) {
        const lines = String(input).replace(/^\uFEFF/, '').split(/\r?\n/);
        const values = [];
        for (let n = 0; n < lines.length; n++) {
            const line = lines[n].trim();
            if (!line) continue;
            try { checkNumbers(line); values.push(JSON.parse(line)); }
            catch (error) { throw new Error(`Ungültige JSON-Zeile ${n + 1}: ${error.message}`); }
        }
        if (!values.length) throw new Error('Die JSONL-Datei enthält keine Datensätze');
        return values;
    }

    // JSON Lines: an array root becomes one line per element; any other value becomes one line.
    function jsonToJsonl(data) {
        if (data === undefined) throw new Error('Keine Daten zum Exportieren');
        if (Array.isArray(data) && !data.length) throw new Error('Keine Datensätze / No records');
        const items = Array.isArray(data) ? data : [data];
        return items.map(item => JSON.stringify(item)).join('\n') + '\n';
    }

    // Inverse of jsonToJsonl: JSON Lines to a pretty-printed JSON array.
    function jsonlToJson(input, indent = '  ') {
        return JSON.stringify(parseNdjson(input), null, indent);
    }

    // Validate the complete operation before touching the document.
    function bulkEdit(data, op, from, to, valueText, preview = false) {
        if (!from) throw new Error('Bitte Key-Name eingeben');
        let replacement, expected;
        if (op === 'renameKey' && !to) throw new Error('Bitte neuen Key-Namen eingeben');
        if (op === 'replaceValue' || op === 'addKey') replacement = parseValue(valueText || 'null');
        if (op === 'replaceValue') expected = parseValue(to);
        const objects = [], stack = [data];
        while (stack.length) {
            const item = stack.pop();
            if (item === null || typeof item !== 'object') continue;
            if (!Array.isArray(item)) objects.push(item);
            for (const key of Object.keys(item)) stack.push(item[key]);
        }
        if (op === 'renameKey') {
            if (from === to) return 0;
            if (objects.some(item => own(item, from) && own(item, to))) throw new Error(`Der Ziel-Key "${to}" existiert bereits. Keine Änderungen vorgenommen.`);
        }
        let count = 0;
        for (const item of objects) {
            if (op === 'addKey' && !own(item, from)) {
                if (!preview) define(item, from, JSON.parse(JSON.stringify(replacement)));
                count++;
            } else if (own(item, from)) {
                if (op === 'renameKey') { if (!preview) { define(item, to, item[from]); delete item[from]; } count++; }
                else if (op === 'deleteKey') { if (!preview) delete item[from]; count++; }
                else if (op === 'replaceValue' && JSON.stringify(item[from]) === JSON.stringify(expected)) {
                    if (!preview) define(item, from, JSON.parse(JSON.stringify(replacement)));
                count++;
                }
            }
        }
        return count;
    }

    let keyCache = new WeakMap();
    function sortedKeys(value) {
        let keys = keyCache.get(value);
        if (!keys) { keys = Object.keys(value).sort(); if (keys.length > 1000) keyCache.set(value, keys); }
        return keys;
    }
    // Generated Flatten paths retain traversal order and avoid a multi-million-key sort.
    function seedKeys(value, keys) { keyCache.set(value, keys); }
    function invalidateKeys() { keyCache = new WeakMap(); }

    function parseFile(text, name) {
        return /\.(ndjson|jsonl)$/i.test(name)
            ? {data: parseNdjson(text), wasConcatenated: false, indent: '', crlf: text.includes('\r\n')}
            : parseDocument(text);
    }
    function jsonPatch(before, after) {
        const ops = [];
        const child = (path, key) => path + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1');
        function diff(a, b, path) {
            if (a === b) return;
            if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) {
                ops.push({op:'replace', path, value:b});
                return;
            }
            // Remove array tails from the end so remaining indices stay stable.
            for (const key of Object.keys(a).reverse()) {
                if (!own(b, key)) ops.push({op:'remove', path:child(path,key)});
            }
            for (const key of Object.keys(b)) {
                const next = child(path,key);
                if (!own(a,key)) ops.push({op:'add',path:next,value:b[key]});
                else diff(a[key],b[key],next);
            }
        }
        diff(before, after, '');
        return ops;
    }
    const api = { jsonPatch, parseFile, parseValue, seedKeys, sortedKeys, invalidateKeys, own, define, appendPath, parsePath, pathFromParts, parentPath, getAtPath, parseDocument, parseNdjson, jsonToJsonl, jsonlToJson, bulkEdit };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.JsonCore = api;
})(globalThis);
