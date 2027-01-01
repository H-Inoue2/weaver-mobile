// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-292 単体テストの偽 curl（ios_submit.test.ts が PATH の先頭に置いて呼ぶ。テストではないので拡張子は .cjs）。
// 通信はしない。引数・ヘッダー・本文を FAKE_CURL_DIR/calls.jsonl に1行ずつ記録し、scenario.json に従って応答する。
// 知らない呼び先・想定外のメソッドは route='unknown' で記録して 404 を返す（黙って成功させない。テスト側で0件を確かめる）。
// App Store Connect への呼び出しは、Authorization の JWT を本物の検証（ES256・kid・iss・aud・寿命）にかけ、通らなければ 401 を返す。
// URL に [ ] { } があるのに --globoff（-g）が無い呼び出しは、本物の curl と同じく展開エラー（rc=3）にする（route='globerror'）。
// 応答の本文の中の文字列 __JWT__ は受け取った JWT、__ID__ は URL の最後の区切りの値に置き換える。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const dir = process.env.FAKE_CURL_DIR;
const scenario = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
const argv = process.argv.slice(2);

const VALUE_SHORT = 'HdowXTKDFuAemCbcxrYyz';
const VALUE_LONG = new Set(['header', 'data', 'data-binary', 'data-raw', 'data-ascii', 'data-urlencode', 'json', 'output', 'write-out', 'request', 'upload-file', 'config', 'dump-header', 'url', 'form', 'user', 'user-agent', 'referer', 'max-time', 'connect-timeout', 'retry', 'retry-delay', 'retry-max-time', 'speed-time', 'speed-limit', 'expect100-timeout', 'proto', 'cacert', 'cert', 'key', 'stderr', 'limit-rate', 'keepalive-time']);
const LONG_OF_SHORT = {H: 'header', d: 'data', o: 'output', w: 'write-out', X: 'request', T: 'upload-file', K: 'config', D: 'dump-header', F: 'form'};

const req = {urls: [], headers: [], data: [], method: '', output: '', writeOut: '', dumpHeader: '', uploadFile: '', fail: false, failWithBody: false, head: false, get: false, include: false, globoff: false};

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
    } else if (name === 'globoff' || name === 'g') {
        req.globoff = true;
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
            flag({f: 'fail', I: 'head', G: 'get', i: 'include', g: 'globoff'}[c] || c);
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

// ---- Authorization の検証（App Store Connect の JWT） ----
function bearer() {
    const line = req.headers.find((l) => /^authorization:\s*bearer\s+/i.test(l));
    return line ? line.replace(/^authorization:\s*bearer\s+/i, '').trim() : '';
}

function verifyJwt(token) {
    if (!token) {
        return {ok: false, reason: 'Authorization: Bearer が無い'};
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
        return {ok: false, reason: 'JWT が3つの部分でない'};
    }
    let header;
    let claims;
    try {
        header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
        claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch (e) {
        return {ok: false, reason: 'JWT の本体が JSON でない'};
    }
    const now = Math.floor(Date.now() / 1000);
    const checks = [
        [header.alg === 'ES256', `alg=${header.alg}`],
        [header.kid === scenario.keyId, `kid=${header.kid}`],
        [claims.iss === scenario.issuer, `iss=${claims.iss}`],
        [claims.aud === 'appstoreconnect-v1', `aud=${claims.aud}`],
        [typeof claims.exp === 'number' && claims.exp > now, `exp=${claims.exp}`],
        [typeof claims.exp === 'number' && claims.exp - (typeof claims.iat === 'number' ? claims.iat : now) <= 1200, `寿命 exp=${claims.exp} iat=${claims.iat}`],
    ];
    const bad = checks.filter((c) => !c[0]).map((c) => c[1]);
    if (bad.length) {
        return {ok: false, reason: bad.join(' ')};
    }
    let signed = false;
    try {
        signed = crypto.verify('sha256', Buffer.from(parts[0] + '.' + parts[1]), {key: scenario.publicKey, dsaEncoding: 'ieee-p1363'}, Buffer.from(parts[2], 'base64url'));
    } catch (e) {
        signed = false;
    }
    return signed ? {ok: true, reason: ''} : {ok: false, reason: '署名が合わない（ES256 の r||s 形式でない、または別の鍵）'};
}

// ---- 経路 ----
const u = new URL(url);
const p = decodeURIComponent(u.pathname);

function routeOf() {
    if (/[[\]{}]/.test(url) && !req.globoff) {
        return 'globerror';
    }
    if (u.hostname === 'api.github.com' && method === 'GET') {
        const base = '/repos/' + scenario.repo + '/actions/runs/';
        if (p.startsWith(base)) {
            const rest = p.slice(base.length);
            if (/^[0-9]+$/.test(rest)) {
                return 'run';
            }
            if (/^[0-9]+\/jobs$/.test(rest)) {
                return 'jobs';
            }
        }
        return 'unknown';
    }
    if (u.hostname !== 'api.appstoreconnect.apple.com' || !p.startsWith('/v1/')) {
        return 'unknown';
    }
    const r = p.slice('/v1'.length);
    const key = method + ' ' + r;
    const table = [
        [/^GET \/builds$/, 'builds'],
        [new RegExp('^GET /apps/' + scenario.appId + '/appStoreVersions$'), 'versions'],
        [/^GET \/reviewSubmissions$/, 'submissions'],
        [/^POST \/appStoreVersions$/, 'version.create'],
        [/^PATCH \/appStoreVersions\/[^/]+$/, 'version.update'],
        [/^GET \/appStoreVersions\/[^/]+\/appStoreVersionLocalizations$/, 'loc.list'],
        [/^PATCH \/appStoreVersionLocalizations\/[^/]+$/, 'loc.update'],
        [/^GET \/appStoreVersions\/[^/]+\/appStoreReviewDetail$/, 'reviewdetail'],
        [/^POST \/reviewSubmissions$/, 'sub.create'],
        [/^POST \/reviewSubmissionItems$/, 'item.create'],
        [/^PATCH \/reviewSubmissions\/[^/]+$/, 'sub.submit'],
    ];
    const hit = table.find((t) => t[0].test(key));
    return hit ? hit[1] : 'unknown';
}

const route = routeOf();
const isApple = u.hostname === 'api.appstoreconnect.apple.com';
const token = isApple ? bearer() : '';
const auth = isApple && route !== 'unknown' && route !== 'globerror' ? verifyJwt(token) : null;

const callsFile = path.join(dir, 'calls.jsonl');
const before = fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.route === route).length;
fs.appendFileSync(callsFile, JSON.stringify({route, method, url, host: u.hostname, argv, headers: req.headers, body: body.toString('utf8'), auth}) + '\n');

if (route === 'globerror') {
    process.stderr.write('curl: (3) URL using bad/illegal format or missing URL\n');
    process.exit(3);
}

let response = scenario.responses[route];
if (Array.isArray(response)) {
    response = response[Math.min(before, response.length - 1)];
}

// 検索条件（filter[...]）を、本物の API と同じように反映する
function filtered(b) {
    if (!b || !Array.isArray(b.data)) {
        return b;
    }
    const q = u.searchParams;
    let data = b.data;
    if (q.has('filter[app]') && q.get('filter[app]') !== scenario.appId) {
        data = [];
    }
    if (route === 'builds' && q.has('filter[version]')) {
        data = data.filter((d) => d.attributes.version === q.get('filter[version]'));
    }
    if (route === 'submissions' && q.has('filter[state]')) {
        const states = q.get('filter[state]').split(',');
        data = data.filter((d) => states.includes(d.attributes.state));
    }
    if ((route === 'submissions' || route === 'versions') && q.has('filter[platform]')) {
        const platforms = q.get('filter[platform]').split(',');
        data = data.filter((d) => platforms.includes(d.attributes.platform));
    }
    return {...b, data};
}

let status;
let payload;
if (route === 'unknown') {
    status = 404;
    payload = JSON.stringify({errors: [{status: '404', code: 'NOT_FOUND', detail: 'fake curl: unknown route'}]});
} else if (auth && !auth.ok) {
    status = 401;
    payload = JSON.stringify({errors: [{status: '401', code: 'NOT_AUTHORIZED', detail: 'fake curl: ' + auth.reason}]});
} else if (!response) {
    status = 404;
    payload = JSON.stringify({errors: [{status: '404', code: 'NOT_FOUND', detail: 'fake curl: no scenario for ' + route}]});
} else {
    status = response.status;
    payload = response.body === null || response.body === undefined ? '' : JSON.stringify(filtered(response.body)).split('__JWT__').join(token).split('__ID__').join(p.split('/').pop());
}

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
