// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 埋め込みが外へ頼る部品の差し替え口（K279_R3R4_詳細設計書 §11.3）。テストはここの欄だけを差し替える。
// 埋め込みは iPhone・Android の両方で使う（K-284。それまでは iPhone だけ＝§9.3.1・D-93）。止めるかの判定は embedSupported の1か所。

import CookieManager from '@preeternal/react-native-cookie-manager';
import {Platform} from 'react-native';

import {storeGlobal} from '@actions/app/global';
import {queryGlobalValue} from '@queries/app/global';
import {isTablet} from '@utils/helpers';

import type {OS} from './rules';

type Timer = ReturnType<typeof setTimeout>;

type EmbedDeps = {
    now: () => number;
    setTimeout: (callback: () => void, ms: number) => Timer;
    clearTimeout: (timer: Timer) => void;
    cookies: {
        getAll: (useWebKit: boolean) => Promise<Record<string, unknown>>;
        get: (url: string) => Promise<Record<string, unknown>>;
        clearAll: (useWebKit?: boolean) => Promise<boolean>;
    };
    storeGlobal: (key: string, value: unknown) => Promise<unknown>;
    readGlobal: (key: string) => Promise<unknown>;
    os: () => OS;
    isTablet: () => boolean;
};

const defaults = (): EmbedDeps => ({
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (timer) => clearTimeout(timer),
    cookies: {
        getAll: (useWebKit) => CookieManager.getAll(useWebKit),
        get: (url) => CookieManager.get(url),

        // Android の clearAll は引数を持たない（全部を消す）
        clearAll: (useWebKit) => (useWebKit === undefined ? CookieManager.clearAll() : CookieManager.clearAll(useWebKit)),
    },

    // 書き込みの失敗は例外にそろえる（storeGlobal は同期の失敗だけ {error} で返す。D-58）
    storeGlobal: async (key, value) => {
        const result = await storeGlobal(key, value);
        if (result && typeof result === 'object' && 'error' in result) {
            throw result.error;
        }
        return result;
    },

    // 読めないときは拒否する（「値が無い」と区別する。D-79）
    readGlobal: async (key) => {
        const query = queryGlobalValue(key);
        if (!query) {
            throw new Error('global is not available');
        }
        const records = await query.fetch();
        return records?.[0]?.value;
    },
    os: () => (Platform.OS === 'android' ? 'android' : 'ios'),
    isTablet: () => isTablet(),
});

export const embedDeps: EmbedDeps = defaults();

export const resetEmbedDeps = () => {
    Object.assign(embedDeps, defaults());
};

// 片方の OS で止めるときは、ここで embedDeps.os() を見る（呼び手は変えなくてよい）
export const embedSupported = () => true;
