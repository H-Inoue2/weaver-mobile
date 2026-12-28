// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-59（K-284 で改訂。それまでは「Android は今の動きのまま」＝設計書 §9.3.1・D-93）:
// Android でも、リンク・通知・ログアウトの消去・口の聞き直し・タブが iPhone と同じに働く（§4.6・§6.2・§6.3・§8・§10.2）。
// 守るもの: Android でログアウトしても前の人のログインが残る。
// 作り: 1つの表。os を android にして呼ぶ。消し残し・数えられない時に埋め込みを作らないことは
//       k279_embed_purge.test.ts（UT-44）と k279_embed_overlay.test.tsx（UT-50）で見る。

import {renderHook} from '@testing-library/react-native';
import React from 'react';

import {Preferences, Screens} from '@constants';
import DatabaseManager from '@database/manager';
import {navigateToScreen} from '@screens/navigation';
import {renderWithIntlAndTheme} from '@test/intl-test-helper';

import {openInAppBrowser} from '../in_app_browser';

const {B, B2, PURGE_KEY, URLS_KEY, flush, makeClock, makeWorld, makeNet, install} = require('./k279_embed_fakes.cjs');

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
        isModalOpen: jest.fn(() => false),
        getScreensInStack: jest.fn(() => []),
        isScreenInStack: jest.fn(() => false),
        getVisibleScreen: jest.fn(),
        waitUntilScreensIsRemoved: jest.fn(() => Promise.resolve()),
        waitUntilScreenHasLoaded: jest.fn(() => Promise.resolve()),
    },
}));
jest.mock('@managers/network_manager', () => ({__esModule: true, default: {getClient: jest.fn()}}));

// ⑤ はタブの帯（TabBar）を描く。上流のタブの絵は中身を見ないので空にする
jest.mock('@screens/home/tab_bar/account', () => () => null);
jest.mock('@screens/home/tab_bar/home', () => () => null);
jest.mock('@screens/home/tab_bar/mentions', () => () => null);
jest.mock('@screens/home/tab_bar/saved_messages', () => () => null);
jest.mock('@screens/home/tab_bar/search', () => () => null);

const S = 'https://mm.test';
const S2 = 'https://mm2.test';
const payload = {post_id: 'post1', channel_id: 'channelid0000000000000000a'} as never;

jest.mock('@context/server', () => ({
    ...jest.requireActual('@context/server'),
    useServerUrl: () => 'https://mm.test',
}));

const world = makeWorld({os: 'android', global: {[URLS_KEY]: {[S]: B2}}, clock: makeClock()});
const net = makeNet();

type Row = [string, () => Promise<void>];

// 独自の TabBar は index 以外を全部描くので、タブの有無は TabBar の描画で見る。
const tabBar = () => {
    const names = ['channel_list', 'search', 'mentions', 'saved_messages', 'account', 'index', 'weaver_work'];
    const routes = names.map((name) => ({key: name, name}));
    const descriptors = Object.fromEntries(names.map((name) => [name, {options: {tabBarButtonTestID: `tab_bar.${name}.tab`}}]));
    const TabBar = require('@screens/home/tab_bar').default;
    return renderWithIntlAndTheme(React.createElement(TabBar, {
        state: {index: 0, routes, history: [{key: 'channel_list'}]},
        descriptors,
        navigation: {navigate: jest.fn(), emit: jest.fn(() => ({defaultPrevented: false}))},
        theme: Preferences.THEMES.denim,
    }));
};

const connect = async (baseUrl: string) => {
    net.set(S, {version: 1, redmine_url: baseUrl});
    require('../embed/home_store').refresh(S, 'connect');
    await flush();
};

const rows: Row[] = [
    ['① openWeaverLink: 使えるサーバーは重ね画面。状態の無いサーバーはアプリ内ブラウザで開いて、口を聞く', async () => {
        await connect(B);
        net.doFetch.mockClear();
        const fallback = jest.fn();
        const {openWeaverLink, overlayShown} = require('../embed/open');

        openWeaverLink(`${B}/issues/1`, S, fallback);
        await flush();

        expect(navigateToScreen).toHaveBeenCalledWith(Screens.WEAVER_EMBED, {serverUrl: S, url: `${B}/issues/1`});
        expect(openInAppBrowser).not.toHaveBeenCalled();
        overlayShown();

        openWeaverLink(`${B}/issues/1`, S2, fallback);
        await flush();

        expect(openInAppBrowser).toHaveBeenCalledTimes(1);
        expect(openInAppBrowser).toHaveBeenCalledWith(`${B}/issues/1`, fallback);
        expect(net.doFetch).toHaveBeenCalledTimes(1);
        expect(fallback).not.toHaveBeenCalled();
    }],
    ['② 通知・起動: 会話を調べに進む', async () => {
        const db = jest.spyOn(DatabaseManager, 'getServerDatabaseAndOperator');
        const notification = require('../embed/notification');

        await expect(world.clock.settle(notification.openApprovalAfterNotification(S, payload, {}))).resolves.toBeUndefined();
        await expect(world.clock.settle(notification.openApprovalAfterLaunch(S, payload, undefined))).resolves.toBeUndefined();

        expect(db).toHaveBeenCalledTimes(2);
        expect(db).toHaveBeenCalledWith(S);
        db.mockRestore();
    }],
    ['③ purgeEmbedsForLogout: 印を書き、引数なしで全部消し、土台と origin を数えて、0 件なら印を下ろす', async () => {
        await connect(B2);
        world.cookies.jar.byUrl = {[`${B2}/`]: ['a']};
        const purge = require('../embed/purge');

        await expect(world.clock.settle(purge.purgeEmbedsForLogout(S, true))).resolves.toBeUndefined();

        expect(world.cookies.clearAll).toHaveBeenCalledTimes(1);
        expect(world.cookies.clearAll.mock.calls[0][0]).toBeUndefined();
        expect(world.cookies.get).toHaveBeenCalledWith(`${B2}/`);
        expect(world.cookies.get).toHaveBeenCalledWith('https://x.test/');
        expect(world.cookies.getAll).not.toHaveBeenCalled();
        expect(world.store.store).toHaveBeenCalledWith(PURGE_KEY, expect.objectContaining({v: 1}));
        expect(world.store.map.get(PURGE_KEY)).toBeNull();
    }],
    ['④ useWeaverHome: 表示と前面に戻った時に口を聞く', async () => {
        net.set(S, {version: 1, redmine_url: B});
        net.doFetch.mockClear();
        const {useWeaverHome} = require('../embed/home_hook');

        // 前の行の要求から間を空ける（表示と前面復帰の両方で聞く状態にする）
        await world.clock.advance(60000);
        const {rerender} = renderHook(
            ({state}: {state: 'active' | 'background'}) => useWeaverHome(S, state),
            {initialProps: {state: 'active' as 'active' | 'background'}},
        );
        await flush();
        await world.clock.advance(60000);
        rerender({state: 'background'});
        rerender({state: 'active'});
        await flush();

        expect(net.doFetch).toHaveBeenCalledTimes(2);
    }],
    ['⑤ タブの帯: Weaver のタブがある', async () => {
        const view = tabBar();

        expect(view.queryByTestId('tab_bar.account.tab')).not.toBeNull();
        expect(view.queryByTestId('tab_bar.weaver_work.tab')).not.toBeNull();
    }],
];

describe('UT-59 Android でも埋め込みが働く（K-284）', () => {
    it.each(rows)('%s', async (_name, run) => {
        jest.clearAllMocks();
        install(require('../embed/deps').embedDeps, world);
        require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
        await run();
    });
});
