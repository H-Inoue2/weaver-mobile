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

const {B, B2, flush, deferred, makeWorld, makeNet, install, webviews} = require('./k279_embed_fakes.cjs');

jest.mock('react-native-webview', () => require('./k279_embed_fakes.cjs').webViewModule(), {virtual: true});
// K-289: embed_bar が useNavigation・useFocusEffect を読む（時計の文字色）。共通の設定のモックには無いので、この試験で足す
jest.mock('expo-router', () => {
    const ReactActual = require('react');
    const navigation = {setOptions: jest.fn(), getParent: jest.fn(() => undefined), isFocused: () => true, addListener: jest.fn(() => jest.fn())};
    return {
        router: {push: jest.fn(), back: jest.fn(), navigate: jest.fn()},
        useNavigation: () => navigation,
        useFocusEffect: (effect: () => void) => ReactActual.useEffect(effect, [effect]),
    };
});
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
const HOP = 'https://hop.example/cdn-cgi/access/ltp/a?token=s3cret';
const HOP2 = 'https://hop2.example/cdn-cgi/access/ltp/b?token=s3cret';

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

const renderView = async (ref?: React.RefObject<any>, baseUrl = B2, initialUrl = PAGE) => {
    const EmbedView = require('../embed/embed_view').default;
    const view = renderWithIntlAndTheme(
        <EmbedView
            ref={ref}
            serverUrl={server}
            baseUrl={baseUrl}
            initialUrl={initialUrl}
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

    type Row = [string, string, boolean, {browser?: boolean; close?: boolean; deepLink?: boolean}];
    const rows: Row[] = [
        ['embed', PAGE2, true, {}],
        ['cf', CF, true, {}],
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

        const answer = await fire('onShouldStartLoadWithRequest', {url, isTopFrame: true, navigationType: 'click'});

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

// §21: 段・断りの記録は固定の語だけ（ホスト名・パス・クエリを写さない）
const expectFixedWords = (...lines: string[]) => {
    for (const line of lines) {
        expect(logged()).toContain(`K-279: nav ${line}`);
    }
    expect(logged().filter((l) => (/https:|example|cdn-cgi|s3cret/).test(l))).toEqual([]);
};

// 部品は転送のたびに判断関数を呼ぶ（§21.1）。許す・断るの答えを返す
const ask = (url: string, isTopFrame = true) => fire('onShouldStartLoadWithRequest', {url, isTopFrame, navigationType: 'other'});
const HOP_FIELDS = 'access_hop top=y scheme=https host=other path=access';
const lastPhase = () => phases[phases.length - 1];

const shownAt = async (ref?: React.RefObject<any>) => {
    const view = await renderView(ref);
    await ask(PAGE2);
    await loadStart(PAGE2);
    await loadEnd(PAGE2);
    expect(lastPhase()).toBe('shown');
    return view;
};

describe('§21 T-2 入口の確認の段を通す（GA-2・D-109）', () => {
    it('表示中に 土台→確認の画面→他ホストの段: 通して覆い、開かず、覚えず、土台の完了で外す', async () => {
        const ref = React.createRef<any>();
        await shownAt(ref);
        const first = webviews.current().id;

        await ask(PAGE2);
        expect(await ask(CF)).toBe(true);
        expect(await ask(HOP)).toBe(true);
        expect(await ask(HOP2)).toBe(true); // 段の次の段
        await loadStart(HOP);

        expect(lastPhase()).toBe('loading_first');
        expect(openInAppBrowser).not.toHaveBeenCalled();
        expect(webviews.current().id).toBe(first);
        expect(ref.current.currentUrl()).toBe(PAGE2);

        await loadEnd(PAGE2);
        expect(lastPhase()).toBe('shown');
        expectFixedWords(`pass ${HOP_FIELDS}`);
    });

    it('最初の読み込みで 土台→確認の画面→段→土台（カレンダー）: 表示まで進む', async () => {
        await renderView();

        expect(await ask(PAGE)).toBe(true);
        expect(await ask(CF)).toBe(true);
        expect(await ask(HOP)).toBe(true);
        await loadStart(HOP);
        expect(await ask(PAGE)).toBe(true);
        await loadEnd(PAGE);

        expect(lastPhase()).toBe('shown');
        expect(openInAppBrowser).not.toHaveBeenCalled();
    });

    it('確認の画面→土台の段→他ホストの段→土台: 土台の段の次も通す', async () => {
        const calendar = `${B}/calendar`;
        await renderView(undefined, B, calendar);

        expect(await ask(calendar)).toBe(true);
        expect(await ask(CF)).toBe(true);
        expect(await ask(`${B}/cdn-cgi/access/authorized?token=s3cret`)).toBe(true);
        expect(await ask(HOP)).toBe(true);
        expect(await ask(calendar)).toBe(true);

        expect(openInAppBrowser).not.toHaveBeenCalled();
    });

    it('土台の段の読み込みで「つながりません」→［もう一度］は、一度きりの URL でなく元の URL', async () => {
        const calendar = `${B}/calendar`;
        const baseHop = `${B}/cdn-cgi/access/authorized?token=s3cret`;
        const ref = React.createRef<any>();
        const view = await renderView(ref, B, calendar);

        await ask(calendar);
        await ask(CF);
        expect(await ask(baseHop)).toBe(true);
        await loadStart(baseHop);
        expect(ref.current.currentUrl()).toBe(calendar);

        await fire('onError', {nativeEvent: {url: baseHop}});
        expect(lastPhase()).toBe('offline');
        await act(async () => {
            fireEvent.press(view.getByText(RETRY));
            await flush();
        });
        await settle();

        expect(webviews.current().props.source).toEqual({uri: calendar});
        expect(ref.current.currentUrl()).toBe(calendar);
    });

    it('確認の画面の後でも、埋め込みを作り直した後の他ホストの段は通さない', async () => {
        await renderView();
        await ask(CF);
        const first = webviews.current().id;
        await fire('onContentProcessDidTerminate');
        expect(webviews.current().id).not.toBe(first);

        expect(await ask(HOP)).toBe(false);
        expect(openInAppBrowser).toHaveBeenCalledWith(HOP, expect.any(Function));
    });

    it('Redmine の画面から他ホストの段: 断って、外で開く', async () => {
        await shownAt();
        await ask(PAGE2);

        expect(await ask(HOP)).toBe(false);

        expect(openInAppBrowser).toHaveBeenCalledTimes(1);
        expect(openInAppBrowser).toHaveBeenCalledWith(HOP, expect.any(Function));
        expectFixedWords('refuse browser top=y scheme=https host=other path=access');
    });

    it('アプリから開く道（別タブ）の段は、確認の画面の直後でも埋め込みに入れず外で開く', async () => {
        await renderView();
        await ask(CF);

        await fire('onOpenWindow', {nativeEvent: {targetUrl: HOP}});

        expect(webviews.current().props.source).toEqual({uri: PAGE});
        expect(openInAppBrowser).toHaveBeenCalledTimes(1);
        expect(openInAppBrowser).toHaveBeenCalledWith(HOP, expect.any(Function));
    });
});

describe('§21 T-3 段の読み込みが完了したら、覆ったまま次を待つ（D-110）', () => {
    const completeHop = async () => {
        await shownAt();
        await ask(CF);
        await ask(HOP);
        await loadStart(HOP);
        const id = webviews.current().id;
        await loadEnd(HOP);

        expect(lastPhase()).toBe('loading_first');
        expect(openInAppBrowser).not.toHaveBeenCalled();
        expect(webviews.current().calls).not.toContain('stopLoading');
        expect(webviews.current().id).toBe(id);
    };

    it('次の読み込みが無ければ、10秒で「つながりません」', async () => {
        await completeHop();

        await advance(9900);
        expect(lastPhase()).toBe('loading_first');
        await advance(200);

        expect(lastPhase()).toBe('offline');
        expect(openInAppBrowser).not.toHaveBeenCalled();
        expectFixedWords(`wait ${HOP_FIELDS}`, `timeout ${HOP_FIELDS}`);
    });

    it('10秒の前に次の読み込みが始まれば、待ちを捨てる', async () => {
        await completeHop();

        await advance(5000);
        await ask(PAGE);
        await loadStart(PAGE);
        await advance(20000);

        expect(lastPhase()).toBe('loading_first');
        expect(webviews.live()).toHaveLength(1);
    });
});

describe('§21 T-4 覆っている間の段（D-108）', () => {
    it('段では覆いを保ち、土台の完了で照合する（ずれなら覆い直す）', async () => {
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

            await ask(CF);
            await ask(HOP);
            await loadStart(HOP);
            expect(lastPhase()).toBe('covering');
            await loadEnd(HOP);
            expect(lastPhase()).toBe('covering');
            expect(view.getByText(RELOGIN)).toBeTruthy();
            expect(world.cookies.clearAll).toHaveBeenCalledTimes(1);

            await ask(PAGE);
            await loadStart(PAGE);
            await ready(9);
            await loadEnd(PAGE);

            expect(world.cookies.clearAll).toHaveBeenCalledTimes(2);
            expect(view.getByText(RELOGIN)).toBeTruthy();
        } finally {
            await act(async () => {
                gate.resolve(undefined);
                await flush();
            });
            await settle();
        }
    });
});

describe('§21 T-5 最初の読み込みで断ったら、ぐるぐるを残さない（D-111）', () => {
    it.each([
        ['読み込み中・最上位の外', false, true, 'offline', 'browser'],
        ['表示中・最上位の外', true, true, 'shown', 'browser'],
        ['読み込み中・枠の中の拒否', false, false, 'loading_first', 'block'],
    ])('%s → %s のあと %s', async (_name, loaded, isTopFrame, phase, navClass) => {
        await renderView();
        if (loaded) {
            await loadEnd();
        }

        const answer = await ask(`${OUTSIDE}?token=s3cret`, isTopFrame);

        expect(answer).toBe(false);
        expect(lastPhase()).toBe(phase);
        expect(openInAppBrowser).toHaveBeenCalledTimes(navClass === 'browser' ? 1 : 0);
        expectFixedWords(`refuse ${navClass} top=${isTopFrame ? 'y' : 'n'} scheme=https host=other path=other`);
    });

    it('覆っている間に、古い画面の断りが届いても「つながりません」にしない', async () => {
        const gate = deferred();
        world.cookies.clearAll.mockImplementation(() => gate.promise.then(world.cookies.clear));
        await setNumber(7);
        await renderView();
        await loadEnd();
        const old = webviews.current();
        await ready(8);
        expect(lastPhase()).toBe('covering');

        await act(async () => {
            old.props.onShouldStartLoadWithRequest({url: OUTSIDE, isTopFrame: true, navigationType: 'other'});
            await flush();
        });
        await settle();
        expect(lastPhase()).toBe('covering');

        await act(async () => {
            gate.resolve(undefined);
            await flush();
        });
        await settle();
        expect(webviews.live()).toHaveLength(1);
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

    // Android は全部を数える口が無く、覚えた土台の先だけを数える（§6.3・D-79。K-284）
    it.each([
        ['消した後も土台に1件残る', () => {
            world.cookies.jar.leftoverByUrl = {[`${B2}/`]: ['a']};
            return () => {
                world.cookies.jar.leftoverByUrl = {};
                world.cookies.jar.byUrl = {};
            };
        }],
        ['数えられない（get が例外）', () => {
            const original = world.cookies.get.getMockImplementation();
            world.cookies.get.mockImplementation(async () => {
                throw new Error('get failed');
            });
            return () => world.cookies.get.mockImplementation(original);
        }],
    ])('Android: %s 時は作らない。直れば［もう一度］で作る', async (_name, arrange) => {
        world.os = 'android';
        await setNumber();
        const restore = arrange();
        await purgeNow('logout');
        const view = await renderView();

        expect(webviews.list).toHaveLength(0);
        expect(view.getByText(RELOGIN)).toBeTruthy();

        restore();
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

// K-289 T-4（v0.3）: 名乗りの出し分け（サーバーが暗い CSS を出す元）。色の値は固定しない
describe('K-289 T-4 名乗りと明暗の対応', () => {
    it('embedUserAgent は暗いときだけ WeaverTheme/dark を前に足す。パレットの暗/明はテーマで決まる', () => {
        const {embedUserAgent, USER_AGENT} = require('../embed/embed_view');
        const {getEmbedPalette} = require('../embed/embed_palette');
        const {Preferences} = require('@constants');
        expect(embedUserAgent(false)).toBe(USER_AGENT);
        expect(embedUserAgent(true)).toBe(`WeaverTheme/dark ${USER_AGENT}`);
        expect(getEmbedPalette(Preferences.THEMES.onyx).dark).toBe(true);
        expect(getEmbedPalette(Preferences.THEMES.denim).dark).toBe(false);
    });
});
