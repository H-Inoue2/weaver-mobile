// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 入口を聞く契機（詳細設計 §10.2。connect＝ホームの表示・サーバーの切り替え、foreground＝前面に戻った時）。
// 例外は外へ出さない。埋め込みを止めている OS では何もしない（embedSupported）。

import {useCallback, useEffect, useRef, useSyncExternalStore} from 'react';

import {logWarning} from '@utils/log';

import {embedSupported} from './deps';
import {getHomeState, loadRemembered, refresh, subscribeHome, type HomeState} from './home_store';

import type {AppStateStatus} from 'react-native';

// サーバーの状態から1つの値を読み、変わったら描き直す（R4: タブの絵とタブの画面）
export function useHomeValue<T extends string | boolean | undefined>(serverUrl: string, select: (state: HomeState) => T): T {
    const subscribe = useCallback((onChange: () => void) => subscribeHome(serverUrl, onChange), [serverUrl]);
    return useSyncExternalStore(subscribe, () => select(getHomeState(serverUrl)));
}

export function useWeaverHome(serverUrl: string, appState: AppStateStatus) {
    const previous = useRef(appState);

    useEffect(() => {
        if (embedSupported()) {
            loadRemembered().
                then(() => refresh(serverUrl, 'connect')).
                catch(() => logWarning('K-279: home failed'));
        }
    }, [serverUrl]);

    useEffect(() => {
        const before = previous.current;
        previous.current = appState;
        if (before !== 'active' && appState === 'active' && embedSupported()) {
            refresh(serverUrl, 'foreground');
        }
    }, [appState, serverUrl]);
}
