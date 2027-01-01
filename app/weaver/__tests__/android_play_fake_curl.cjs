// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-281 単体テストの偽 curl（android_play.test.ts が PATH の先頭に置いて呼ぶ。テストではないので拡張子は .cjs）。
// 通信はしない。引数・受け取ったヘッダーと本文を FAKE_CURL_DIR/calls.jsonl に1行ずつ記録し、scenario.json に従って応答する。
// curl の -H @file・--data-binary @file・-T・-K・-o・-w・-f を解釈するので、実装の書き方（引数の形）は縛らない。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const dir = process.env.FAKE_CURL_DIR;
const scenario = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
const argv = process.argv.slice(2);

const VALUE_SHORT = 'HdowXTKDFuAemCbcxrYyz';
const VALUE_LONG = new Set(['header', 'data', 'data-binary', 'data-raw', 'data-ascii', 'data-urlencode', 'json', 'output', 'write-out', 'request', 'upload-file', 'config', 'dump-header', 'url', 'form', 'user', 'user-agent', 'referer', 'max-time', 'connect-timeout', 'retry', 'retry-delay', 'retry-max-time', 'speed-time', 'speed-limit', 'expect100-timeout', 'proto', 'cacert', 'cert', 'key', 'stderr', 'limit-rate', 'keepalive-time']);
const LONG_OF_SHORT = {H: 'header', d: 'data', o: 'output', w: 'write-out', X: 'request', T: 'upload-file', K: 'config', D: 'dump-header', F: 'form'};

const req = {urls: [], headers: [], data: [], method: '', output: '', writeOut: '', dumpHeader: '', uploadFile: '', fail: false, failWithBody: false, head: false, get: false, include: false};

let stdin;
const readStdin = () => {
    if (stdin === undefined) {
        try {
            stdin = fs.readFileSync(0);
        } catch (e) {
            stdin = Buffer.alloc(0);
        }
    }
    return stdin;
};
const fileOrStdin = (p) => (p === '-' ? readStdin() : fs.readFileSync(p));

function addHeader(v) {
    if (v.startsWith('@')) {
        for (const line of fileOrStdin(v.slice(1)).toString('utf8').split('\n')) {
            if (line.trim()) {
                req.headers.push(line.replace(/\r$/, ''));
            }
        }
    } else {
        req.headers.push(v);
    }
}

function addData(kind, v) {
    if (kind === 'data-raw') {
        req.data.push(Buffer.from(v));
    } else if (kind === 'data-urlencode') {
        const at = v.indexOf('@');
        const eq = v.indexOf('=');
        if (eq >= 0 && (at < 0 || eq < at)) {
            req.data.push(Buffer.from((eq ? v.slice(0, eq) + '=' : '') + encodeURIComponent(v.slice(eq + 1))));
        } else if (at >= 0) {
            req.data.push(Buffer.from((at ? v.slice(0, at) + '=' : '') + encodeURIComponent(fileOrStdin(v.slice(at + 1)).toString('utf8'))));
        } else {
            req.data.push(Buffer.from(encodeURIComponent(v)));
        }
    } else if (v.startsWith('@')) {
        req.data.push(fileOrStdin(v.slice(1)));
    } else {
        req.data.push(Buffer.from(v));
    }
}

function option(name, value) {
    switch (name) {
    case 'header': addHeader(value); break;
    case 'data': case 'data-binary': case 'data-raw': case 'data-ascii': case 'data-urlencode': addData(name, value); break;
    case 'json': addData('data-binary', value); req.headers.push('Content-Type: application/json'); break;
    case 'output': req.output = value; break;
    case 'write-out': req.writeOut = value.startsWith('@') ? fileOrStdin(value.slice(1)).toString('utf8') : value; break;
    case 'request': req.method = value; break;
    case 'upload-file': req.uploadFile = value; break;
    case 'dump-header': req.dumpHeader = value; break;
    case 'url': req.urls.push(value); break;
    case 'config': readConfig(value); break;
    default: break;
    }
}

function readConfig(p) {
    for (const raw of fileOrStdin(p).toString('utf8').split('\n')) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) {
            continue;
        }
        const m = /^-{0,2}([A-Za-z0-9-]+)\s*(?:[=:]\s*|\s+)?(.*)$/.exec(line);
        if (!m) {
            continue;
        }
        const name = m[1].length === 1 ? LONG_OF_SHORT[m[1]] || m[1] : m[1];
        const value = m[2].startsWith('"') ? m[2].slice(1, m[2].lastIndexOf('"')).replace(/\\"/g, '"') : m[2];
        flag(name);
        option(name, value);
    }
}

function flag(name) {
    if (name === 'fail') {
        req.fail = true;
    } else if (name === 'fail-with-body') {
        req.failWithBody = true;
    } else if (name === 'head') {
        req.head = true;
    } else if (name === 'get') {
        req.get = true;
    } else if (name === 'include') {
        req.include = true;
    }
}

for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
        const name = a.slice(2);
        if (VALUE_LONG.has(name)) {
            option(name, argv[++i] || '');
        } else {
            flag(name);
        }
    } else if (a.startsWith('-') && a.length > 1) {
        for (let j = 1; j < a.length; j++) {
            const c = a[j];
            if (VALUE_SHORT.includes(c)) {
                const value = j + 1 < a.length ? a.slice(j + 1) : argv[++i] || '';
                option(LONG_OF_SHORT[c] || c, value);
                break;
            }
            flag({f: 'fail', I: 'head', G: 'get', i: 'include'}[c] || c);
        }
    } else {
        req.urls.push(a);
    }
}

let url = req.urls.find((u) => /^https?:\/\//.test(u)) || '';
if (!url) {
    process.stderr.write('fake curl: no url\n');
    process.exit(2);
}
let body = req.uploadFile ? fileOrStdin(req.uploadFile) : Buffer.concat(req.data.flatMap((d, i) => (i ? [Buffer.from('&'), d] : [d])));
if (req.get && body.length) {
    url += (url.includes('?') ? '&' : '?') + body.toString('utf8');
    body = Buffer.alloc(0);
}
const method = req.method || (req.head ? 'HEAD' : req.uploadFile ? 'PUT' : body.length && !req.get ? 'POST' : 'GET');

function routeOf() {
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname);
    if (url.startsWith(scenario.idTokenUrl)) {
        return 'idtoken';
    }
    if (u.hostname === 'api.github.com' && /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/[^/]+$/.test(p)) {
        return 'run';
    }
    if (u.hostname === 'sts.googleapis.com' && p === '/v1/token') {
        return 'sts';
    }
    if (u.hostname === 'iamcredentials.googleapis.com' && p.endsWith(':generateAccessToken')) {
        return 'sa';
    }
    if (!u.hostname.endsWith('googleapis.com')) {
        return 'unknown';
    }
    const app = '/androidpublisher/v3/applications/' + scenario.packageName + '/edits';
    if (p.startsWith('/upload' + app + '/') && p.endsWith('/bundles') && method === 'POST') {
        return 'upload';
    }
    // K-292: edit を開かない読み取り（製品版・内部テストのリリースの一覧。審査の状態を含む）と、edit 内の1トラックの取得
    const tr = '/androidpublisher/v3/applications/' + scenario.packageName + '/tracks/';
    const rel = p.startsWith(tr) && method === 'GET' && /^([a-z]+)\/releases$/.exec(p.slice(tr.length));
    if (rel) {
        return 'rel.' + rel[1];
    }
    if (!p.startsWith(app)) {
        return 'unknown';
    }
    const rest = p.slice(app.length);
    if (rest === '' && method === 'POST') {
        return 'insert';
    }
    if (/^\/[^/]+:commit$/.test(rest) && method === 'POST') {
        return 'commit';
    }
    if (/^\/[^/]+\/tracks$/.test(rest) && method === 'GET') {
        return 'tracks.list';
    }
    if (/^\/[^/]+\/tracks\/[^/]+$/.test(rest) && method === 'GET') {
        return 'tracks.get';
    }
    if (/^\/[^/]+\/tracks\/[^/]+$/.test(rest) && (method === 'PUT' || method === 'PATCH')) {
        return 'tracks.update';
    }
    if (/^\/[^/]+$/.test(rest) && method === 'DELETE') {
        return 'delete';
    }
    return 'unknown';
}

const route = routeOf();
const bodySha256 = crypto.createHash('sha256').update(body).digest('hex');
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({route, method, url, argv, headers: req.headers, body: route === 'upload' ? '' : body.toString('utf8'), bodySha256}) + '\n');

const response = scenario.responses[route] || {status: 404, body: {error: {message: 'fake curl: unknown route'}}};
const status = response.status;
const payload = response.body === null || response.body === undefined ? '' : JSON.stringify(response.body).replace('__UPLOADED_SHA256__', bodySha256);
const reply = req.head ? '' : payload;
const headerText = `HTTP/2 ${status}\r\ncontent-type: application/json\r\n\r\n`;
const failed = status >= 400 && (req.fail || req.failWithBody);

if (req.dumpHeader) {
    if (req.dumpHeader === '-') {
        process.stdout.write(headerText);
    } else {
        fs.writeFileSync(req.dumpHeader, headerText);
    }
}
if (!(failed && !req.failWithBody)) {
    const out = (req.include ? headerText : '') + reply;
    if (req.output && req.output !== '-') {
        fs.writeFileSync(req.output, out);
    } else {
        process.stdout.write(out);
    }
}
if (req.writeOut) {
    process.stdout.write(req.writeOut.
        replace(/%\{(http_code|response_code)\}/g, String(status)).
        replace(/%\{url_effective\}/g, url).
        replace(/\\n/g, '\n'));
}
if (failed) {
    process.stderr.write(`curl: (22) The requested URL returned error: ${status}\n`);
    process.exitCode = 22;
}
