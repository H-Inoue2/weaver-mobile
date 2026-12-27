// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R1 単体テスト T-3〜T-6（設計書 §5.1・§2.3 R-1〜R-8）: openInAppBrowser(url, fallback)。
// 守るもの: 落とし先の呼び忘れ・二重呼び／成功でも外で開く／連打で2枚開く／iPhone で通知・URL によるアプリ呼び出し後も画面が残る／閉じた後も購読が残る／Android で無い口を呼ぶ。
// 作り: expo-web-browser・react-native-notifications は jest.doMock（毎回 resetModules で状態＝最後の呼び出し時刻を戻す）。Linking.addEventListener は spyOn。
// 時計は fake timers の setSystemTime（Date.now を差し替え）。口は同期で戻るので、Promise の後始末だけ flush する。

const URL_IN = 'https://redmine.example.test/issues/1?q=秘密のクエリ';
const T0 = 1800000000000;

type Handler = (...a: unknown[]) => void;

const flush = async () => {
    for (let i = 0; i < 5; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
};

type World = {
    open: (url: string, fallback: () => void) => void;
    openBrowserAsync: jest.Mock;
    dismissBrowser: jest.Mock;
    registerOpened: jest.Mock;
    addUrl: jest.Mock;
    notifHandlers: Handler[];
    urlHandlers: Handler[];
    removes: jest.Mock[];
    logged: () => string;
};

function world(os: 'ios' | 'android', browser: Record<string, unknown> | 'noop'): World {
    jest.resetModules();
    // Date だけを偽にする（全タイマーを偽にすると async のテスト本体が進まず時間切れになる）
    jest.useFakeTimers({doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'hrtime', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback']});
    jest.setSystemTime(T0);

    const openBrowserAsync = jest.fn();
    const dismissBrowser = jest.fn();
    const mod = browser === 'noop' ? {} : {openBrowserAsync, dismissBrowser, ...browser};
    jest.doMock('expo-web-browser', () => mod);

    const notifHandlers: Handler[] = [];
    const removes: jest.Mock[] = [];
    const registerOpened = jest.fn((h: Handler) => {
        notifHandlers.push(h);
        const remove = jest.fn();
        removes.push(remove);
        return {remove};
    });
    jest.doMock('react-native-notifications', () => ({
        Notifications: {events: () => ({registerNotificationOpened: registerOpened})},
    }));

    const logMock = {logWarning: jest.fn(), logDebug: jest.fn(), logError: jest.fn(), logInfo: jest.fn()};
    jest.doMock('@utils/log', () => logMock);
    const consoleSpies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((k) => jest.spyOn(console, k).mockImplementation(() => undefined));

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const RN = require('react-native');
    Object.defineProperty(RN.Platform, 'OS', {configurable: true, get: () => os});
    const urlHandlers: Handler[] = [];
    const addUrl = jest.fn((ev: string, h: Handler) => {
        if (ev === 'url') {
            urlHandlers.push(h);
        }
        const remove = jest.fn();
        removes.push(remove);
        return {remove};
    });
    jest.spyOn(RN.Linking, 'addEventListener').mockImplementation(addUrl);

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const {openInAppBrowser} = require('../in_app_browser');

    return {
        open: openInAppBrowser,
        openBrowserAsync,
        dismissBrowser,
        registerOpened,
        addUrl,
        notifHandlers,
        urlHandlers,
        removes,
        logged: () => JSON.stringify([
            ...Object.values(logMock).flatMap((f) => f.mock.calls),
            ...consoleSpies.flatMap((s) => s.mock.calls),
        ]),
    };
}

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.dontMock('expo-web-browser');
    jest.dontMock('react-native-notifications');
    jest.dontMock('@utils/log');
});

describe('K-279 T-3 落とし先（fallback）の呼び方（R-1〜R-4・R-8）', () => {
    type Row = {name: string; browser: Record<string, unknown> | 'noop'; setup?: (w: World) => void; fallback: number};
    const rows: Row[] = [
        {name: '口（openBrowserAsync）が無い → 1回', browser: 'noop', fallback: 1},
        {name: 'Promise 失敗 → 1回（ログに URL を出さない）', browser: {}, setup: (w) => w.openBrowserAsync.mockRejectedValue(new Error(`boom ${URL_IN}`)), fallback: 1},
        {name: '成功 opened → 0回', browser: {}, setup: (w) => w.openBrowserAsync.mockResolvedValue({type: 'opened'}), fallback: 0},
        {name: '成功 locked → 0回', browser: {}, setup: (w) => w.openBrowserAsync.mockResolvedValue({type: 'locked'}), fallback: 0},
    ];

    it.each(rows)('$name', async ({browser, setup, fallback}) => {
        const w = world('android', browser);
        setup?.(w);
        const fb = jest.fn();

        w.open(URL_IN, fb);
        await flush();

        expect(fb).toHaveBeenCalledTimes(fallback);
        if (browser !== 'noop') {
            expect(w.openBrowserAsync).toHaveBeenCalledTimes(1);
            expect(w.openBrowserAsync).toHaveBeenCalledWith(URL_IN, expect.objectContaining({createTask: false}));
        }
        const logged = w.logged();
        expect(logged).not.toContain('issues/1');
        expect(logged).not.toContain('秘密のクエリ');
    });
});

describe('K-279 T-4 連打の捨て方（R-5）', () => {
    it.each([
        {gap: 999, calls: 1},
        {gap: 1000, calls: 2},
    ])('直前から $gap ms 後の呼び出し → 部品の呼び出しは合計 $calls 回', async ({gap, calls}) => {
        const w = world('android', {});
        w.openBrowserAsync.mockResolvedValue({type: 'opened'});
        const fb = jest.fn();

        w.open(URL_IN, fb);
        jest.setSystemTime(T0 + gap);
        w.open(URL_IN, fb);
        await flush();

        expect(w.openBrowserAsync).toHaveBeenCalledTimes(calls);
        expect(fb).not.toHaveBeenCalled();
    });
});

describe('K-279 T-5 iPhone: 表示中にアプリが呼ばれたら閉じる（R-6）', () => {
    type Row = {name: string; fire: (w: World) => void; setup?: (w: World) => void};
    const rows: Row[] = [
        {name: '通知を開いた → dismissBrowser 1回', fire: (w) => w.notifHandlers[0]()},
        {name: 'URL が届いた → dismissBrowser 1回', fire: (w) => w.urlHandlers[0]({url: 'weaver://x'})},
        {
            name: 'dismissBrowser が例外でも外へ出ない',
            setup: (w) => w.dismissBrowser.mockImplementation(() => {
                throw new Error('not open');
            }),
            fire: (w) => w.notifHandlers[0](),
        },
    ];

    it.each(rows)('$name', async ({fire, setup}) => {
        const w = world('ios', {});
        let finish: (v: unknown) => void = () => undefined;
        w.openBrowserAsync.mockReturnValue(new Promise((r) => {
            finish = r;
        }));
        setup?.(w);

        w.open(URL_IN, jest.fn());
        expect(w.registerOpened).toHaveBeenCalledTimes(1);
        expect(w.addUrl.mock.calls.filter((c) => c[0] === 'url')).toHaveLength(1);

        expect(() => fire(w)).not.toThrow();
        expect(w.dismissBrowser).toHaveBeenCalledTimes(1);

        // 閉じた後（Promise 終了後）は購読を外し、同じ出来事が来ても閉じない
        finish({type: 'dismiss'});
        await flush();
        w.removes.forEach((r) => expect(r).toHaveBeenCalledTimes(1));
        w.dismissBrowser.mockClear();
        try {
            w.notifHandlers[0]?.();
            w.urlHandlers[0]?.({url: 'weaver://x'});
        } catch {
            // 握られていなくても、ここで見るのは dismissBrowser が呼ばれないことだけ
        }
        expect(w.dismissBrowser).not.toHaveBeenCalled();
    });
});

describe('K-279 T-6 Android: 無い口を呼ばない（R-7）', () => {
    it('購読 0 件・dismissBrowser 0 回', async () => {
        const w = world('android', {});
        w.openBrowserAsync.mockReturnValue(new Promise(() => undefined));

        w.open(URL_IN, jest.fn());
        await flush();

        expect(w.registerOpened).not.toHaveBeenCalled();
        expect(w.addUrl).not.toHaveBeenCalled();
        expect(w.dismissBrowser).not.toHaveBeenCalled();
    });
});
