// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-47〜UT-53（設計書 §2.2〜§2.3・§4・§5・§6・§11.3）: 埋め込みの部品と重ね画面。
// 守るもの: 許可の外の画面が埋め込みに出る／偽の知らせで閉じる・覆う／前の人の画面が見える／消しきる前に埋め込みを作る。
// 作り: react-native-webview は偽物（未導入でも動くように virtual。属性を記録し、stopLoading などを数える）。
//       部品の状態は EmbedView の onPhase と画面の文言で見る。重ね画面の振る舞い（閉じる・一言）は OverlayScreen で見る。
//       モジュールのメモリはテストをまたぐので、テストごとに別のサーバー URL を使い、残った消去の印は後で消す。

import React from 'react';

import {handleDeepLink, matchDeepLink} from '@utils/deep_link';
import {logWarning} from '@utils/log';
import {showSnackBar} from '@utils/snack_bar';
import {act, fireEvent, renderWithIntlAndTheme} from '@test/intl-test-helper';

import {openInAppBrowser} from '../in_app_browser';

const {B2, flush, deferred, makeWorld, makeNet, install, webviews} = require('./k279_embed_fakes.cjs');

jest.mock('react-native-webview', () => require('./k279_embed_fakes.cjs').webViewModule(), {virtual: true});
jest.mock('../in_app_browser', () => ({openInAppBrowser: jest.fn()}));
jest.mock('@screens/navigation', () => ({
    navigateBack: jest.fn(() => Promise.resolve()),
    navigateToScreen: jest.fn(),
    dismissBottomSheet: jest.fn(() => Promise.resolve()),
    bottomSheet: jest.fn(),
    navigateToHomeTab: jest.fn(),
}));
jest.mock('@store/navigation_store', () => ({
    NavigationStore: {
        getVisibleScreen: () => 'weaver_embed',
        getScreensInStack: () => ['channel', 'weaver_embed'],
        isScreenInStack: (screen: string) => screen === 'weaver_embed',
        isModalOpen: () => false,
        waitUntilScreensIsRemoved: () => Promise.resolve(),
        waitUntilScreenHasLoaded: () => Promise.resolve(),
    },
    useCurrentScreen: () => 'weaver_embed',
}));
jest.mock('@utils/deep_link', () => ({
    matchDeepLink: jest.fn(),
    handleDeepLink: jest.fn(() => Promise.resolve({error: false})),
    parseDeepLink: jest.fn(),
}));
jest.mock('@utils/snack_bar', () => ({showSnackBar: jest.fn()}));
jest.mock('@queries/servers/system', () => ({
    ...jest.requireActual('@queries/servers/system'),
    getConfigValue: jest.fn(() => Promise.resolve(undefined)),
}));
jest.mock('@managers/network_manager', () => ({__esModule: true, default: {getClient: jest.fn()}}));

const NAV = () => require('@screens/navigation');

const RELOGIN = /Please log in again\./;
const RETRY = 'Try again';
const PAGE = `${B2}/issues/1`;
const PAGE2 = `${B2}/issues/2`;
const CF = 'https://acme.cloudflareaccess.com/cdn-cgi/access/login/x';
const OUTSIDE = 'https://example.org/x';

let world: any;
let net: any;
let server: string;
let serverCount = 0;
let phases: string[];

const embed = () => ({
    store: require('../embed/home_store'),
    purge: require('../embed/purge'),
});

beforeEach(async () => {
    serverCount += 1;
    server = `https://mm${serverCount}.test`;
    phases = [];
    webviews.reset();
    world = makeWorld({events: webviews.events});
    net = makeNet();
    install(require('../embed/deps').embedDeps, world);
    require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
    const DatabaseManager = require('@database/manager').default;
    jest.spyOn(DatabaseManager, 'getServerDatabaseAndOperator').mockReturnValue({database: {}, operator: {}});
    DatabaseManager.serverDatabases[server] = {database: {}, operator: {}};
    jest.mocked(matchDeepLink).mockReturnValue(null);
});

afterEach(async () => {
    // 前のテストの失敗の印を次へ持ち越さない（実装前は部品が無いので何もしない）
    let purge: any;
    try {
        purge = embed().purge;
    } catch {
        return;
    }
    if (purge.isPurgePending()) {
        world.cookies.clearAll.mockImplementation(world.cookies.clear);
        await purgeNow('retry');
    }
});

// act の中では描画（と入れ物の drop を解く useEffect）が進まないので、act を分けて何回か回す
const settle = async () => {
    for (let i = 0; i < 4; i++) {
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
            await flush();
        });
    }
};

const advance = async (ms: number) => {
    await act(async () => {
        await world.clock.advance(ms);
    });
    await settle();
};

// 消去を外から呼んで終わりまで進める
const purgeNow = async (reason: string) => {
    let p: Promise<unknown> = Promise.resolve();
    await act(async () => {
        p = embed().purge.purgeAll(reason);
        await flush();
    });
    await settle();
    await act(async () => {
        await world.clock.settle(p);
    });
    await settle();
};

const fire = async (name: string, event?: unknown) => {
    let result: unknown;
    await act(async () => {
        result = webviews.current().props[name](event);
        await flush();
    });
    await settle();
    return result;
};

const loadStart = (url: string) => fire('onLoadStart', {nativeEvent: {url, loading: true, canGoBack: false}});
const loadEnd = (url = PAGE) => fire('onLoadEnd', {nativeEvent: {url, loading: false, canGoBack: false}});
const message = (data: string, url = PAGE) => fire('onMessage', {nativeEvent: {data, url}});
const ready = (userId: number, url = PAGE) => message(JSON.stringify({weaver: 1, type: 'ready', user_id: userId}), url);
const done = (kind = 'approve') => message(JSON.stringify({weaver: 1, type: 'done', kind}));

const setNumber = async (userId?: number, total?: string) => {
    net.set(server, {version: 1, redmine_url: B2, ...(userId ? {redmine_user_id: userId} : {}), ...(total ? {total} : {})});
    await act(async () => {
        embed().store.refresh(server, 'connect');
        await flush();
    });
    await settle();
};

const renderView = async () => {
    const EmbedView = require('../embed/embed_view').default;
    const view = renderWithIntlAndTheme(
        <EmbedView
            serverUrl={server}
            baseUrl={B2}
            initialUrl={PAGE}
            kind='overlay'
            onPhase={(p: string) => phases.push(p)}
        />,
    );
    await settle();
    return view;
};

const renderOverlay = async (url: string) => {
    const OverlayScreen = require('../embed/overlay_screen').default;
    const view = renderWithIntlAndTheme(
        <OverlayScreen
            serverUrl={server}
            url={url}
        />,
    );
    await settle();
    return view;
};

const logged = (): string[] => jest.mocked(logWarning).mock.calls.map((c) => c.join(' '));

describe('UT-47 部品の設定と、判断関数の配線（GA-1・D-51）', () => {
    it('設定: 外れた URL を部品に任せない・クッキーを写さない・スクリプトを差し込まない・処理落ちを受ける', async () => {
        await renderView();
        const props = webviews.current().props;

        expect(props.source).toEqual({uri: PAGE});
        expect(props.originWhitelist).toEqual(['*']);
        expect(props.setSupportMultipleWindows).toBe(true);
        expect(props.sharedCookiesEnabled).toBeUndefined();
        expect(props.injectedJavaScript).toBeUndefined();
        expect(props.onRenderProcessGone).toEqual(expect.any(Function));
        expect(props.onContentProcessDidTerminate).toEqual(expect.any(Function));
    });

    type Row = [string, string, boolean, {browser?: boolean; close?: boolean; deepLink?: boolean; nav?: string}];
    const rows: Row[] = [
        ['embed', PAGE2, true, {}],
        ['cf（転送で着く）', CF, true, {nav: 'other'}],
        ['UT-63（D-98）: 土台の画面で押した cf のリンク', CF, false, {browser: true}],
        ['UT-62（D-97）: サーバーと同じ origin の、深いリンクでない https', 'PLAIN', false, {browser: true}],
        ['browser', OUTSIDE, false, {browser: true}],
        ['app（一致）', 'APP_LINK', false, {close: true, deepLink: true}],
        ['素の mattermost://', 'mattermost://', false, {close: true}],
        ['block', 'intent:x', false, {}],
    ];

    it.each(rows)('読み込みの判断: %s', async (_name, raw, allowed, then) => {
        const inServer: Record<string, string> = {APP_LINK: `${server}/team/pl/abc`, PLAIN: `${server}/help/about`};
        const url = inServer[raw] ?? raw;
        const match = {type: 'permalink', url};
        if (then.deepLink) {
            jest.mocked(matchDeepLink).mockReturnValue(match as never);
        }
        await renderView();

        const answer = await fire('onShouldStartLoadWithRequest', {url, isTopFrame: true, navigationType: then.nav ?? 'click'});

        expect(answer).toBe(allowed);
        if (then.browser) {
            expect(openInAppBrowser).toHaveBeenCalledWith(url, expect.any(Function));
        } else {
            expect(openInAppBrowser).not.toHaveBeenCalled();
        }
        expect(NAV().navigateBack).toHaveBeenCalledTimes(then.close ? 1 : 0);
        if (then.deepLink) {
            expect(handleDeepLink).toHaveBeenCalledWith(match, expect.anything());
            expect(NAV().navigateBack.mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(handleDeepLink).mock.invocationCallOrder[0]);
        } else {
            expect(handleDeepLink).not.toHaveBeenCalled();
        }
    });

    it('UT-63（D-98）: 確認の画面の中で押した cf のリンクは、埋め込みのまま進む', async () => {
        await renderView();
        await loadStart(CF);
        await loadEnd(CF);

        const answer = await fire('onShouldStartLoadWithRequest', {url: `${CF}2`, isTopFrame: true, navigationType: 'click'});

        expect(answer).toBe(true);
        expect(openInAppBrowser).not.toHaveBeenCalled();
    });

    const openWindow = (targetUrl: string) => fire('onOpenWindow', {nativeEvent: {targetUrl}});

    it('別タブ: 許可の内は同じ埋め込みで開く。同じ URL は再読み込み', async () => {
        await renderView();
        await openWindow(PAGE);
        expect(webviews.current().calls).toContain('reload');

        await openWindow(PAGE2);
        expect(webviews.current().props.source).toEqual({uri: PAGE2});
        expect(openInAppBrowser).not.toHaveBeenCalled();
    });

    it.each([
        ['外', OUTSIDE, 1],
        ['javascript:', 'javascript:alert(1)', 0],
    ])('別タブ: %s は埋め込みで開かない', async (_name, url, browserCalls) => {
        await renderView();
        await openWindow(url as string);

        expect(webviews.current().props.source).toEqual({uri: PAGE});
        expect(openInAppBrowser).toHaveBeenCalledTimes(browserCalls as number);
    });
});

describe('UT-48 2段目: 判断を聞かずに始まった読み込み（GA-2・D-49・D-73・D-86）', () => {
    it('止めて、隠して、最後の許可の内の URL で作り直す（外や cf の URL では作り直さない）', async () => {
        await renderView();
        await loadStart(PAGE2);
        await loadEnd(PAGE2);
        await loadStart(CF);
        const first = webviews.current();

        await act(async () => {
            first.props.onLoadStart({nativeEvent: {url: OUTSIDE, loading: true, canGoBack: true}});
            await flush();
        });
        await settle();

        expect(first.calls).toContain('stopLoading');
        expect(first.calls).not.toContain('goBack');
        expect(openInAppBrowser).toHaveBeenCalledWith(OUTSIDE, expect.any(Function));
        expect(webviews.live()).toHaveLength(1);
        expect(webviews.current().id).not.toBe(first.id);
        expect(webviews.current().props.source).toEqual({uri: PAGE2});
        expect(phases[phases.length - 1]).toBe('loading_first');
        expect(logged()).toContain('K-279: nav second guard');
    });

    it('最初の読み込みが外でも、入れ物に渡した URL で作り直す', async () => {
        await renderView();
        const first = webviews.current();
        await loadStart(OUTSIDE);

        expect(webviews.current().id).not.toBe(first.id);
        expect(webviews.current().props.source).toEqual({uri: PAGE});
    });

    it.each([
        ['60秒以内の3回目は作り直さない', [0, 1000, 1000], true],
        ['60秒を超えていれば作り直す', [0, 30000, 31000], false],
    ])('%s', async (_name, waits, stopped) => {
        await renderView();
        for (const wait of waits as number[]) {
            // eslint-disable-next-line no-await-in-loop
            await advance(wait);
            // eslint-disable-next-line no-await-in-loop
            await loadStart(OUTSIDE);
        }

        expect(webviews.live()).toHaveLength(stopped ? 0 : 1);
        expect(phases[phases.length - 1]).toBe(stopped ? 'offline' : 'loading_first');
        expect(logged().includes('K-279: nav guard loop')).toBe(stopped);
    });
});

describe('UT-49 重ね画面は引数を信用しない（GA-1）', () => {
    it('許可の外の URL では WebView を作らず、閉じて、アプリ内ブラウザで開く', async () => {
        const url = 'https://evil.test/issues/1';
        await setNumber(7);
        await renderOverlay(url);

        expect(webviews.list).toHaveLength(0);
        expect(NAV().navigateBack).toHaveBeenCalledTimes(1);
        expect(openInAppBrowser).toHaveBeenCalledWith(url, expect.any(Function));
    });
});

describe('UT-50 消し終わるまで作らない・捨てる順（GA-6・D-83）', () => {
    it('消去が走っている間は WebView を作らない', async () => {
        const gate = deferred();
        world.cookies.clearAll.mockImplementation(() => gate.promise.then(world.cookies.clear));
        const {purge} = embed();
        let purging: Promise<unknown> = Promise.resolve();
        await act(async () => {
            purging = purge.purgeAll('logout');
            await flush();
        });
        await renderView();
        expect(webviews.list).toHaveLength(0);

        await act(async () => {
            gate.resolve(undefined);
            await world.clock.settle(purging);
        });
        await settle();
        expect(webviews.live()).toHaveLength(1);
    });

    it('消せない時は作らない。［もう一度］で消せたら作る', async () => {
        world.cookies.clearAll.mockImplementation(async () => {
            throw new Error('clear failed');
        });
        await purgeNow('logout');
        const view = await renderView();

        expect(webviews.list).toHaveLength(0);
        expect(view.getByText(RELOGIN)).toBeTruthy();

        world.cookies.clearAll.mockImplementation(world.cookies.clear);
        await act(async () => {
            fireEvent.press(view.getByText(RETRY));
            await flush();
        });
        await settle();
        await advance(1100);
        expect(webviews.live()).toHaveLength(1);
        expect(view.queryByText(RELOGIN)).toBeNull();
    });

    it('表示中の消去は、読み込みを止める → WebView を外す → 消す の順', async () => {
        await renderView();
        webviews.events.length = 0;

        await purgeNow('logout');

        const order = webviews.events.filter((e: string) => e === 'stopLoading' || e === 'unmount' || e === 'clear');
        expect(order.slice(0, 3)).toEqual(['stopLoading', 'unmount', 'clear']);
    });
});

describe('UT-51 受け口の配線（GA-3・GA-4・FR-14・NFR-03）', () => {
    const open = async () => {
        await setNumber(7, '2');
        const view = await renderOverlay(PAGE);
        return view;
    };
    const nothingHappened = (view: any, requests: number) => {
        expect(view.queryByText(RELOGIN)).toBeNull();
        expect(world.cookies.clearAll).not.toHaveBeenCalled();
        expect(NAV().navigateBack).not.toHaveBeenCalled();
        expect(showSnackBar).not.toHaveBeenCalled();
        expect(net.doFetch).toHaveBeenCalledTimes(requests);
    };

    it('他のホストからの ready は捨てる', async () => {
        const view = await open();
        await loadEnd();
        const requests = net.doFetch.mock.calls.length;

        await ready(8, 'https://evil.test/p');

        nothingHappened(view, requests);
    });

    it('形の違う知らせは捨てる。記録は記号を1回だけで、本文と URL を含まない', async () => {
        const view = await open();
        await loadEnd();
        const requests = net.doFetch.mock.calls.length;

        await message('{"weaver":1,"type":"x"}');
        await message('{"weaver":1,"type":"x"}');

        nothingHappened(view, requests);
        expect(logged().filter((l) => l === 'K-279: message rejected bad_type')).toHaveLength(1);
        expect(logged().filter((l) => l.includes('https') || l.includes('"weaver"'))).toEqual([]);
    });

    it('最初の読み込みが済む前の done は受けない', async () => {
        const view = await open();
        const requests = net.doFetch.mock.calls.length;

        await done();
        await advance(1500);

        nothingHappened(view, requests);
    });

    it('覆っている間の done は受けない', async () => {
        const view = await open();
        await loadEnd();
        await ready(8);
        expect(view.getByText(RELOGIN)).toBeTruthy();
        const requests = net.doFetch.mock.calls.length;

        await done();
        await advance(1500);

        expect(NAV().navigateBack).not.toHaveBeenCalled();
        expect(showSnackBar).not.toHaveBeenCalled();
        expect(net.doFetch).toHaveBeenCalledTimes(requests);
    });

    it('表示中の done が2回来ても、閉じる1回・一言1回', async () => {
        await open();
        await loadEnd();

        await done();
        await done();
        await advance(1500);

        expect(NAV().navigateBack).toHaveBeenCalledTimes(1);
        expect(showSnackBar).toHaveBeenCalledTimes(1);
    });
});

describe('UT-52 本人の照合の到着順（GA-5・FR-14・§5.3）', () => {
    const rows: Array<[string, () => Promise<unknown>, string | undefined]> = [
        ['A1 ready(7) → 番号7', async () => {
            await ready(7);
            await setNumber(7);
        }, undefined],
        ['A2 ready(7) → 番号8', async () => {
            await ready(7);
            await setNumber(8);
        }, PAGE],
        ['A3 番号7 → ready(8)', async () => {
            await setNumber(7);
            await ready(8);
        }, PAGE],
        ['A4 番号が来ない', async () => {
            await ready(7);
        }, undefined],
        ['A5 番号7 → 欄なし → ready(8)', async () => {
            await setNumber(7);
            await setNumber();
            await ready(8);
        }, undefined],
        ['A6 ready(7) → 別のページの読み込み開始 → 番号8（開始で消さない）', async () => {
            await ready(7);
            await loadStart(PAGE2);
            await setNumber(8);
        }, PAGE2],
    ];

    it.each(rows)('%s', async (_name, steps, recreatedAt) => {
        const gate = deferred();
        world.cookies.clearAll.mockImplementation(() => gate.promise.then(world.cookies.clear));
        await setNumber();
        const view = await renderView();
        await loadStart(PAGE);
        await loadEnd();
        const first = webviews.current();

        await steps();

        if (!recreatedAt) {
            expect(view.queryByText(RELOGIN)).toBeNull();
            expect(world.cookies.clearAll).not.toHaveBeenCalled();
            expect(webviews.current().id).toBe(first.id);
            return;
        }

        // 覆う: 消している間は埋め込みが無く、ボタンも無い
        expect(view.getByText(RELOGIN)).toBeTruthy();
        expect(view.queryByText(RETRY)).toBeNull();
        expect(webviews.live()).toHaveLength(0);

        await act(async () => {
            gate.resolve(undefined);
            await flush();
        });
        await settle();

        expect(world.cookies.clearAll).toHaveBeenCalledTimes(1);
        expect(webviews.live()).toHaveLength(1);
        expect(webviews.current().id).not.toBe(first.id);
        expect(webviews.current().props.source).toEqual({uri: recreatedAt});
        expect(view.getByText(RELOGIN)).toBeTruthy();

        await loadStart(`${B2}/login`);
        await loadEnd(`${B2}/login`);
        expect(view.queryByText(RELOGIN)).toBeNull();
        expect(phases[phases.length - 1]).toBe('shown');
    });

    it('消せなければ、覆ったまま［もう一度］を出す（埋め込みは作らない）', async () => {
        world.cookies.clearAll.mockImplementation(async () => {
            throw new Error('clear failed');
        });
        await setNumber(7);
        const view = await renderView();
        await loadEnd();

        await ready(8);
        await settle();

        expect(webviews.live()).toHaveLength(0);
        expect(view.getByText(RELOGIN)).toBeTruthy();
        expect(view.getByText(RETRY)).toBeTruthy();
        expect(phases[phases.length - 1]).toBe('blocked');
    });
});

describe('UT-61 覆っている間に、作り直した画面の ready が来る（GA-5・D-96）', () => {
    it.each([
        ['別の番号 → 覆いを外した直後に照合して、もう一度覆う', 9, true],
        ['サーバーと同じ番号 → 覆いを外して使える', 7, false],
    ])('%s', async (_name, userId, again) => {
        // 1回目の消去はすぐ済み、2回目があれば止めておく（覆っている状態を見る）
        const gate = deferred();
        world.cookies.clearAll.
            mockImplementationOnce(world.cookies.clear).
            mockImplementation(() => gate.promise.then(world.cookies.clear));
        try {
            await setNumber(7);
            const view = await renderView();
            await loadEnd();
            await ready(8);
            expect(view.getByText(RELOGIN)).toBeTruthy();
            expect(webviews.live()).toHaveLength(1);
            const rebuilt = webviews.current().id;

            await ready(userId as number);
            await loadEnd();

            expect(world.cookies.clearAll).toHaveBeenCalledTimes(again ? 2 : 1);
            expect(webviews.live().map((w: {id: number}) => w.id)).toEqual(again ? [] : [rebuilt]);
            expect(Boolean(view.queryByText(RELOGIN))).toBe(again);
        } finally {
            await act(async () => {
                gate.resolve(undefined);
                await flush();
            });
            await settle();
        }
    });
});

describe('UT-53 ずれの繰り返し（GA-6・§6.4）', () => {
    it.each([
        ['0・20・40秒: 3回目は消さない', [0, 20000, 20000], 2, true],
        ['0・20・61秒: 3回とも消す', [0, 20000, 41000], 3, false],
    ])('%s', async (_name, waits, purges, stopped) => {
        await setNumber(7);
        const view = await renderView();
        for (const wait of waits as number[]) {
            // eslint-disable-next-line no-await-in-loop
            await advance(wait);
            // eslint-disable-next-line no-await-in-loop
            await loadEnd();
            // eslint-disable-next-line no-await-in-loop
            await ready(8);
        }

        expect(world.cookies.clearAll).toHaveBeenCalledTimes(purges as number);
        expect(webviews.live()).toHaveLength(stopped ? 0 : 1);
        expect(logged().includes('K-279: mismatch loop')).toBe(stopped);
        if (stopped) {
            expect(view.getByText(RETRY)).toBeTruthy();
        }
    });
});
