// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-54（設計書 §4.6・§7.1・§11.3）: リンクの振り分け openWeaverLink。
// 守るもの: 別のサーバーの土台で埋め込みを開く／状態が無いのに待たせる／重ね画面が2枚になる／どこにも開かない。
// 作り: アプリ内ブラウザ・画面の積み方は偽物。時計はファイルで1つを使い、テストの初めに 10 秒進める（間引きと「開いている途中」を持ち越さない）。
//       状態はサーバー URL をテストごとに変えて分ける。

import {DeviceEventEmitter} from 'react-native';

import {navigateToScreen} from '@screens/navigation';
import {NavigationStore} from '@store/navigation_store';

import {openInAppBrowser} from '../in_app_browser';

const {B, B2, flush, deferred, makeClock, makeWorld, makeNet, install} = require('./k279_embed_fakes.cjs');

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
        isModalOpen: jest.fn(),
        getScreensInStack: jest.fn(),
        isScreenInStack: jest.fn(),
        getVisibleScreen: jest.fn(),
        waitUntilScreensIsRemoved: jest.fn(),
        waitUntilScreenHasLoaded: jest.fn(),
    },
}));
jest.mock('@managers/network_manager', () => ({__esModule: true, default: {getClient: jest.fn()}}));

const clock = makeClock();
let net: any;
let count = 0;
let stack: string[] = [];

const nextServer = () => {
    count += 1;
    return `https://mm${count}.test`;
};

beforeEach(async () => {
    net = makeNet();
    stack = ['channel'];
    install(require('../embed/deps').embedDeps, makeWorld({clock}));
    require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
    jest.mocked(NavigationStore.isModalOpen).mockReturnValue(false);
    jest.mocked(NavigationStore.getScreensInStack).mockImplementation(() => stack as never);
    jest.mocked(NavigationStore.isScreenInStack).mockImplementation((s: string) => stack.includes(s));
    jest.mocked(NavigationStore.getVisibleScreen).mockImplementation(() => stack[stack.length - 1] as never);
    jest.mocked(NavigationStore.waitUntilScreensIsRemoved).mockImplementation(() => Promise.resolve());
    jest.mocked(NavigationStore.waitUntilScreenHasLoaded).mockImplementation(() => new Promise(() => undefined));
    jest.mocked(navigateToScreen).mockImplementation(() => undefined);
    jest.mocked(openInAppBrowser).mockImplementation(() => undefined);
    await clock.advance(10000);
});

const usable = async (server: string, base: string) => {
    net.set(server, {version: 1, redmine_url: base});
    require('../embed/home_store').refresh(server, 'connect');
    await flush();
};

const open = (url: string, server: string, fallback = jest.fn()) => {
    require('../embed/open').openWeaverLink(url, server, fallback);
    return fallback;
};

const expectOverlay = (server: string, url: string) => {
    expect(navigateToScreen).toHaveBeenCalledTimes(1);
    expect(navigateToScreen).toHaveBeenCalledWith('weaver_embed', {serverUrl: server, url});
    expect(openInAppBrowser).not.toHaveBeenCalled();
};

const expectBrowser = (url: string) => {
    expect(openInAppBrowser).toHaveBeenCalledTimes(1);
    expect(openInAppBrowser).toHaveBeenCalledWith(url, expect.any(Function));
    expect(navigateToScreen).not.toHaveBeenCalled();
};

describe('UT-54 openWeaverLink（FR-03・08・NFR-05・11・§4.6）', () => {
    it('使える＋土台の内 → 重ね画面', async () => {
        const a = nextServer();
        await usable(a, B);

        const fallback = open(`${B}/issues/1`, a);
        await flush();

        expectOverlay(a, `${B}/issues/1`);
        expect(fallback).not.toHaveBeenCalled();
    });

    it('選んでいないサーバー B の投稿のリンク → B で重ね画面', async () => {
        const a = nextServer();
        const b = nextServer();
        await usable(a, B);
        await usable(b, B2);

        open(`${B2}/issues/2`, b);
        await flush();

        expectOverlay(b, `${B2}/issues/2`);
    });

    it('B の投稿にある A の場所のリンク → アプリ内ブラウザ', async () => {
        const a = nextServer();
        const b = nextServer();
        await usable(a, B);
        await usable(b, B2);

        open(`${B}/issues/1`, b);

        expectBrowser(`${B}/issues/1`);
    });

    it('状態がまだ無い → その場で（同期で）アプリ内ブラウザ。裏で口を1回聞く', async () => {
        const a = nextServer();
        net.set(a, {version: 1, redmine_url: B});

        open(`${B}/issues/1`, a);
        expectBrowser(`${B}/issues/1`);
        await flush();

        expect(net.doFetch).toHaveBeenCalledTimes(1);
        expect(net.doFetch.mock.calls[0][0].startsWith(`${a}/plugins/`)).toBe(true);
    });

    it.each([
        ['404（使えない）', async (a: string) => {
            net.fail(a, 404);
            require('../embed/home_store').refresh(a, 'connect');
            await flush();
        }, `${B}/issues/1`],
        ['モーダルが開いている', async (a: string) => {
            await usable(a, B);
            jest.mocked(NavigationStore.isModalOpen).mockReturnValue(true);
        }, `${B}/issues/1`],
        ['土台の外', async (a: string) => {
            await usable(a, B);
        }, 'https://example.org/a'],
    ])('%s → アプリ内ブラウザ', async (_name, arrange, url) => {
        const a = nextServer();
        await (arrange as (s: string) => Promise<void>)(a);

        open(url as string, a);

        expectBrowser(url as string);
    });

    it('重ね画面を開く処理が例外 → アプリ内ブラウザ', async () => {
        const a = nextServer();
        await usable(a, B);
        jest.mocked(navigateToScreen).mockImplementation(() => {
            throw new Error('navigation failed');
        });

        const fallback = open(`${B}/issues/1`, a);
        await flush();

        expect(openInAppBrowser).toHaveBeenCalledWith(`${B}/issues/1`, expect.any(Function));
        expect(fallback).not.toHaveBeenCalled();
    });

    it('アプリ内ブラウザも例外 → fallback', async () => {
        const a = nextServer();
        jest.mocked(openInAppBrowser).mockImplementation(() => {
            throw new Error('browser failed');
        });

        const fallback = open('https://example.org/a', a);
        await flush();

        expect(fallback).toHaveBeenCalledTimes(1);
    });

    it('重ね画面の道: 0.3秒後の同じリンクと、開いている途中の別のリンクは捨てる。3000ms 後は受ける', async () => {
        const a = nextServer();
        await usable(a, B);

        open(`${B}/issues/1`, a);
        await clock.advance(300);
        open(`${B}/issues/1`, a);
        await flush();
        expect(navigateToScreen).toHaveBeenCalledTimes(1);

        await clock.advance(1200);
        open(`${B}/issues/2`, a);
        await flush();
        expect(navigateToScreen).toHaveBeenCalledTimes(1);

        await clock.advance(1600);
        open(`${B}/issues/2`, a);
        await flush();
        expect(navigateToScreen).toHaveBeenCalledTimes(2);
        expect(openInAppBrowser).not.toHaveBeenCalled();
    });

    it('重ね画面が既にある → 閉じる合図を出し、外れてから開く', async () => {
        const a = nextServer();
        await usable(a, B);
        stack = ['channel', 'weaver_embed'];
        const removed = deferred();
        jest.mocked(NavigationStore.waitUntilScreensIsRemoved).mockImplementation(() => removed.promise);
        const closing = jest.fn();
        const sub = DeviceEventEmitter.addListener('weaver.embed.close', closing);

        open(`${B}/issues/1`, a);
        await flush();
        expect(closing).toHaveBeenCalledTimes(1);
        expect(navigateToScreen).not.toHaveBeenCalled();

        stack = ['channel'];
        removed.resolve(undefined);
        await flush();
        expectOverlay(a, `${B}/issues/1`);
        sub.remove();
    });

    it('アプリ内ブラウザの道は、重ね画面の間引きに掛からない', async () => {
        const a = nextServer();
        await usable(a, B);

        open('https://example.org/a', a);
        await clock.advance(100);
        open('https://example.org/a', a);
        expect(openInAppBrowser).toHaveBeenCalledTimes(2);

        open(`${B}/issues/1`, a);
        await flush();
        open('https://example.org/b', a);
        expect(openInAppBrowser).toHaveBeenCalledTimes(3);
        expect(navigateToScreen).toHaveBeenCalledTimes(1);
    });
});
