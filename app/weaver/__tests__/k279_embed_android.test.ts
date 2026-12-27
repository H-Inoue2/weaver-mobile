// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-59（設計書 §9.3.1・§16.1-7・D-93）: Android は今の動きのまま。
// 守るもの: 確かめていない Android で埋め込みが動く／Android の全部のクッキーを消す。
// 作り: 1つの表。各行は「iPhone なら先へ進む」前提をそろえてから、os を android にして呼ぶ。

import {renderHook} from '@testing-library/react-native';

import DatabaseManager from '@database/manager';
import {navigateToScreen} from '@screens/navigation';
import {NavigationStore} from '@store/navigation_store';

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

const S = 'https://mm.test';
const S2 = 'https://mm2.test';
const payload = {post_id: 'post1', channel_id: 'channelid0000000000000000a'} as never;

const world = makeWorld({os: 'android', global: {[URLS_KEY]: {[S]: B2}}, clock: makeClock()});
const net = makeNet();

type Row = [string, () => Promise<void>];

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
];

describe('UT-59 Android は今の動きのまま（§9.3.1）', () => {
    it.each(rows)('%s', async (_name, run) => {
        jest.clearAllMocks();
        install(require('../embed/deps').embedDeps, world);
        require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
        await run();
    });
});
