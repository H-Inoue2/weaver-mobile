// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-59（設計書 §9.3.1・§16.1-7・D-93）: Android は今の動きのまま。
// 守るもの: 確かめていない Android で埋め込みが動く／Android の全部のクッキーを消す。
// 作り: 1つの表。各行は「iPhone なら先へ進む」前提をそろえてから、os を android にして呼ぶ。

import {renderHook} from '@testing-library/react-native';
import React from 'react';

import {Preferences} from '@constants';
import DatabaseManager from '@database/manager';
import {navigateToScreen} from '@screens/navigation';
import {NavigationStore} from '@store/navigation_store';
import {renderWithIntlAndTheme} from '@test/intl-test-helper';

import {openInAppBrowser} from '../in_app_browser';

const {B, B2, URLS_KEY, flush, makeClock, makeWorld, makeNet, install} = require('./k279_embed_fakes.cjs');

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

// expo-router は、(home) にルートのファイルがあれば Tabs.Screen を書かなくても state.routes に足す（末尾）。
// 独自の TabBar は index 以外を全部描くので、Android でタブが無いことは TabBar の描画で見る。
const tabBar = (os: 'ios' | 'android') => {
    world.os = os;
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

const rows: Row[] = [
    ['① openWeaverLink: アプリ内ブラウザだけ（同じ url・fallback）', async () => {
        // S は「使える」状態（iPhone なら重ね画面）、S2 は状態なし（iPhone なら口を聞く）
        net.set(S, {version: 1, redmine_url: B});
        require('../embed/home_store').refresh(S, 'connect');
        await flush();
        net.doFetch.mockClear();
        const fallback = jest.fn();

        for (const server of [S, S2]) {
            jest.mocked(openInAppBrowser).mockClear();
            require('../embed/open').openWeaverLink(`${B}/issues/1`, server, fallback);

            expect(openInAppBrowser).toHaveBeenCalledTimes(1);
            expect(openInAppBrowser).toHaveBeenCalledWith(`${B}/issues/1`, fallback);
        }
        await flush();

        expect(fallback).not.toHaveBeenCalled();
        expect(net.doFetch).not.toHaveBeenCalled();
        expect(navigateToScreen).not.toHaveBeenCalled();
    }],
    ['② 通知・起動: DB とナビゲーションに触れずに解決する', async () => {
        const db = jest.spyOn(DatabaseManager, 'getServerDatabaseAndOperator');
        const notification = require('../embed/notification');

        await expect(world.clock.settle(notification.openApprovalAfterNotification(S, payload, {}))).resolves.toBeUndefined();
        await expect(world.clock.settle(notification.openApprovalAfterLaunch(S, payload, undefined))).resolves.toBeUndefined();

        expect(db).not.toHaveBeenCalled();
        expect(NavigationStore.getVisibleScreen).not.toHaveBeenCalled();
        expect(navigateToScreen).not.toHaveBeenCalled();
        db.mockRestore();
    }],
    ['③ purgeEmbedsForLogout: 印・消す・数える のどれもしない', async () => {
        world.cookies.jar.all = ['a'];
        world.cookies.jar.byUrl = {[`${B2}/`]: ['a']};
        const purge = require('../embed/purge');

        await expect(world.clock.settle(purge.purgeEmbedsForLogout(S, true))).resolves.toBeUndefined();

        expect(world.store.store).not.toHaveBeenCalled();
        expect(world.cookies.clearAll).not.toHaveBeenCalled();
        expect(world.cookies.get).not.toHaveBeenCalled();
        expect(world.cookies.getAll).not.toHaveBeenCalled();
    }],
    ['④ useWeaverHome: 表示でも前面に戻っても、口を呼ばない', async () => {
        net.set(S, {version: 1, redmine_url: B});
        net.doFetch.mockClear();
        const {useWeaverHome} = require('../embed/home_hook');

        // 前の行の要求から間を空ける（iPhone なら表示と前面復帰の両方で聞く状態にする）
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

        expect(net.doFetch).not.toHaveBeenCalled();
    }],
    ['⑤ タブの帯: Weaver のタブは iPhone にあって Android に無い', async () => {
        const ios = tabBar('ios');
        expect(ios.queryByTestId('tab_bar.weaver_work.tab')).not.toBeNull();
        ios.unmount();

        const android = tabBar('android');
        expect(android.queryByTestId('tab_bar.account.tab')).not.toBeNull();
        expect(android.queryByTestId('tab_bar.weaver_work.tab')).toBeNull();
    }],
];

describe('UT-59 Android は今の動きのまま（§9.3.1）', () => {
    it.each(rows)('%s', async (_name, run) => {
        jest.clearAllMocks();
        world.os = 'android';
        install(require('../embed/deps').embedDeps, world);
        require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
        await run();
    });
});
