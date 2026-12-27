// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3（アプリ内の埋め込み）の単体テスト（k279_embed_*.test.ts(x)）の共有部品。
// jest は __tests__ 内の .ts/.tsx をすべてテストとして拾うので .cjs にしている（.cjs は変換されないので、素の CommonJS で書く）。
// 設計の正: K279_R3R4_詳細設計書.md §11.3（差し替え口 embedDeps の欄）・K279_R3R4_単体テスト設計.md。
// 時計は手で進める（jest の偽タイマーは使わない）。クッキーの値は読むと例外を投げる（NFR-01: 数だけを数える）。

const PURGE_KEY = 'weaver_embed_purge';
const URLS_KEY = 'weaver_embed_redmine_urls';
const B = 'https://redmine.test';
const B2 = 'https://x.test/redmine';

const flush = async (times = 10) => {
    for (let i = 0; i < times; i++) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => setImmediate(resolve));
    }
};

const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return {promise, resolve, reject};
};

const makeClock = (start = 1000000) => {
    let now = start;
    let seq = 0;
    const timers = new Map();

    const advance = async (ms) => {
        const target = now + ms;
        await flush();
        for (;;) {
            let id;
            let next;
            for (const [key, timer] of timers) {
                if (timer.at <= target && (!next || timer.at < next.at)) {
                    id = key;
                    next = timer;
                }
            }
            if (!next) {
                break;
            }
            timers.delete(id);
            now = next.at;
            next.fn();
            // eslint-disable-next-line no-await-in-loop
            await flush();
        }
        now = target;
        await flush();
    };

    return {
        now: () => now,
        setTimeout: (fn, ms = 0) => {
            seq += 1;
            timers.set(seq, {at: now + ms, fn});
            return seq;
        },
        clearTimeout: (id) => {
            timers.delete(id);
        },
        pending: () => timers.size,
        advance,

        // promise が解決するまで 100ms ずつ進める（上限 limit ms）。解決しなければ例外（テストを時間切れで落とさない）
        settle: async (promise, limit = 8000) => {
            let done = false;
            let value;
            let error;
            let failed = false;
            Promise.resolve(promise).then((v) => {
                done = true;
                value = v;
            }, (e) => {
                done = true;
                failed = true;
                error = e;
            });
            await flush();
            for (let passed = 0; !done && passed < limit; passed += 100) {
                // eslint-disable-next-line no-await-in-loop
                await advance(100);
            }
            if (!done) {
                throw new Error(`promise did not settle within ${limit}ms of the fake clock`);
            }
            if (failed) {
                throw error;
            }
            return value;
        },
    };
};

// 名前だけがあるクッキー。値を読むと例外を投げる。
const cookieObject = (names) => {
    const o = {};
    for (const name of names) {
        Object.defineProperty(o, name, {
            enumerable: true,
            get: () => {
                throw new Error('cookie value must not be read');
            },
        });
    }
    return o;
};

// jar.all = iPhone の getAll、jar.byUrl = Android の get(url)。leftover は clearAll の後に残すもの。
const makeCookies = (events) => {
    const jar = {all: [], byUrl: {}, leftover: [], leftoverByUrl: {}};
    const clear = async () => {
        events.push('clear');
        jar.all = jar.leftover;
        jar.byUrl = jar.leftoverByUrl;
        return true;
    };
    return {
        jar,
        clear,
        getAll: jest.fn(async () => {
            events.push('count');
            return cookieObject(jar.all);
        }),
        get: jest.fn(async (url) => {
            events.push('count');
            return cookieObject(jar.byUrl[url] || []);
        }),
        clearAll: jest.fn(clear),
    };
};

const copy = (v) => (v === undefined || v === null ? v : JSON.parse(JSON.stringify(v)));

// アプリの Global 表の代わり（embedDeps.storeGlobal / readGlobal）
const makeGlobal = (events, initial = {}) => {
    const map = new Map(Object.entries(copy(initial)));
    const write = async (key, value) => {
        events.push(`store:${key}`);
        map.set(key, copy(value));
        return {};
    };
    const read = async (key) => copy(map.get(key));
    return {map, write, read, store: jest.fn(write), load: jest.fn(read)};
};

const makeWorld = ({os = 'ios', tablet = false, global: initial = {}, events = [], clock = makeClock()} = {}) => ({
    events,
    clock,
    os,
    tablet,
    cookies: makeCookies(events),
    store: makeGlobal(events, initial),
});

// embedDeps の欄（§11.3）を差し替える
const install = (embedDeps, world) => {
    Object.assign(embedDeps, {
        now: world.clock.now,
        setTimeout: world.clock.setTimeout,
        clearTimeout: world.clock.clearTimeout,
        cookies: {getAll: world.cookies.getAll, get: world.cookies.get, clearAll: world.cookies.clearAll},
        storeGlobal: world.store.store,
        readGlobal: world.store.load,
        os: () => world.os,
        isTablet: () => world.tablet,
    });
};

// 口（weaver_home）の偽物。NetworkManager.getClient の実装として渡す。
// set(server, body) / fail(server, status) / deferOnce(server) → {resolve(body), reject(error)}
const makeNet = () => {
    const answers = new Map();
    const queued = new Map();
    const doFetch = jest.fn((url) => {
        const server = String(url).split('/plugins/')[0];
        const next = queued.get(server);
        if (next && next.length) {
            return next.shift().promise;
        }
        const answer = answers.get(server);
        if (!answer) {
            return Promise.reject(new Error('offline'));
        }
        if (answer.error) {
            return Promise.reject(answer.error);
        }
        return Promise.resolve(copy(answer.body));
    });
    const getPost = jest.fn();
    return {
        doFetch,
        getPost,
        getClient: (server) => ({
            getPluginRoute: (id) => `${server}/plugins/${id}`,
            doFetch,
            getPost,
        }),
        set: (server, body) => answers.set(server, {body}),
        fail: (server, status) => answers.set(server, {error: Object.assign(new Error('request failed'), status ? {status_code: status} : {})}),
        deferOnce: (server) => {
            const d = deferred();
            queued.set(server, [...(queued.get(server) || []), d]);
            return d;
        },
    };
};

// react-native-webview の偽物。属性を記録し、stopLoading・reload・goBack を数える。
const webviews = {list: [], events: [], seq: 0};
webviews.reset = () => {
    webviews.list.length = 0;
    webviews.events.length = 0;
};
webviews.live = () => webviews.list.filter((w) => w.mounted);
webviews.current = () => {
    const live = webviews.live();
    if (!live.length) {
        throw new Error('no mounted WebView');
    }
    return live[live.length - 1];
};

const webViewModule = () => {
    const React = require('react');
    const {View} = require('react-native');
    const FakeWebView = React.forwardRef((props, ref) => {
        const entry = React.useRef(null);
        if (!entry.current) {
            webviews.seq += 1;
            entry.current = {id: webviews.seq, mounted: false, calls: [], props};
        }
        entry.current.props = props;
        React.useImperativeHandle(ref, () => {
            const record = (name) => () => {
                entry.current.calls.push(name);
                webviews.events.push(name);
            };
            return {
                stopLoading: record('stopLoading'),
                reload: record('reload'),
                goBack: record('goBack'),
                injectJavaScript: record('injectJavaScript'),
            };
        }, []);
        React.useEffect(() => {
            const me = entry.current;
            me.mounted = true;
            webviews.list.push(me);
            return () => {
                me.mounted = false;
                webviews.events.push('unmount');
            };
        }, []);
        return React.createElement(View, {testID: 'fake-webview'});
    });
    return {__esModule: true, default: FakeWebView, WebView: FakeWebView};
};

module.exports = {
    B,
    B2,
    PURGE_KEY,
    URLS_KEY,
    flush,
    deferred,
    makeClock,
    makeWorld,
    makeNet,
    install,
    cookieObject,
    webviews,
    webViewModule,
};
