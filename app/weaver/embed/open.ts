// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: リンクの振り分けと、重ね画面の開閉（詳細設計 §4.5・§4.6・§7）。
// openWeaverLink は同期で決める（待たない）。`@utils/url/links` は読まない（links.ts が本ファイルを読むため）。

import {DeviceEventEmitter} from 'react-native';

import {Screens} from '@constants';
import DatabaseManager from '@database/manager';
import {getConfigValue} from '@queries/servers/system';
import {dismissBottomSheet, navigateBack, navigateToHomeTab, navigateToScreen} from '@screens/navigation';
import {NavigationStore} from '@store/navigation_store';
import {handleDeepLink, matchDeepLink} from '@utils/deep_link';
import {logWarning} from '@utils/log';
import {tryOpenURL} from '@utils/url';

import {openInAppBrowser} from '../in_app_browser';

import {embedDeps, embedSupported} from './deps';
import {getHomeState, hasState, isUsable, refresh} from './home_store';
import {classifyNavigation, OPEN_DEBOUNCE_MS, OPENING_LIMIT_MS} from './rules';

import type {IntlShape} from 'react-intl';

export const CLOSE_EVENT = 'weaver.embed.close';

let lastOpenedAt = -Infinity;
let opening: {timer: ReturnType<typeof embedDeps.setTimeout>} | undefined;

// 重ね画面が表示された時に呼ぶ（「開いている途中」を下ろす）
export const overlayShown = () => {
    if (opening) {
        embedDeps.clearTimeout(opening.timer);
        opening = undefined;
    }
};

// 開く処理は同時に1つ（D-82）。途中の呼び出しは捨てる。
export const openEmbedOverlay = async (serverUrl: string, url: string): Promise<void> => {
    if (opening) {
        return;
    }
    opening = {timer: embedDeps.setTimeout(() => {
        opening = undefined;
    }, OPENING_LIMIT_MS)};
    try {
        // 重ね画面は同時に1枚。古いものは自分で閉じてもらい、外れてから開く
        if (NavigationStore.isScreenInStack(Screens.WEAVER_EMBED)) {
            DeviceEventEmitter.emit(CLOSE_EVENT);
            await NavigationStore.waitUntilScreensIsRemoved(Screens.WEAVER_EMBED);
        }
        navigateToScreen(Screens.WEAVER_EMBED, {serverUrl, url});
    } catch (error) {
        overlayShown();
        throw error;
    }
};

export const closeEmbedOverlay = async (): Promise<void> => {
    await dismissBottomSheet();
    if (NavigationStore.getVisibleScreen() === Screens.WEAVER_EMBED) {
        await navigateBack();
    } else {
        DeviceEventEmitter.emit(CLOSE_EVENT);
    }
};

export const openWeaverLink = (url: string, serverUrl: string, fallback: () => void): void => {
    // 今までどおりの道（アプリ内ブラウザ。開けなければ fallback）
    const browser = () => {
        try {
            openInAppBrowser(url, fallback);
        } catch {
            try {
                fallback();
            } catch {
                logWarning('K-279: fallback failed');
            }
        }
    };

    try {
        // Android は今の動きのまま（§9.3.1）。モーダルの上のリンクは、重ね画面が下に積まれて見えない（D-74）
        if (!embedSupported() || NavigationStore.isModalOpen()) {
            browser();
            return;
        }

        const {baseUrl} = getHomeState(serverUrl);
        if (baseUrl && isUsable(serverUrl) && classifyNavigation(url, {baseUrl, serverUrl, isTopFrame: true}) === 'embed') {
            const now = embedDeps.now();
            if (now - lastOpenedAt < OPEN_DEBOUNCE_MS) {
                return;
            }
            lastOpenedAt = now;
            openEmbedOverlay(serverUrl, url).catch(browser);
            return;
        }

        browser();
        if (!hasState(serverUrl)) {
            refresh(serverUrl, 'connect');
        }
    } catch {
        browser();
    }
};

// 埋め込みの中のアプリ宛のリンク（§4.5）
export const handleAppLink = async (url: string, serverUrl: string, from: 'overlay' | 'tab', intl: IntlShape): Promise<void> => {
    try {
        const database = DatabaseManager.serverDatabases[serverUrl]?.database;
        const siteURL = database ? await getConfigValue(database, 'SiteURL') : undefined;
        const match = matchDeepLink(url, serverUrl, siteURL);

        // 深いリンクでない https は、閉じずにアプリ内ブラウザで開く（閉じるとどこにも出ない。D-97）
        if (!match && (/^https:/i).test(url)) {
            openInAppBrowser(url, () => tryOpenURL(url));
            return;
        }
        if (from === 'overlay') {
            await closeEmbedOverlay();
        }
        if (match) {
            await handleDeepLink(match, intl);
        } else if (from === 'tab') {
            navigateToHomeTab();
        }
    } catch {
        logWarning('K-279: app link failed');
    }
};
