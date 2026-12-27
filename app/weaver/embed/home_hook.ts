// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 入口を聞く契機（詳細設計 §10.2。connect＝ホームの表示・サーバーの切り替え、foreground＝前面に戻った時）。
// 例外は外へ出さない。Android では何もしない（§9.3.1）。

import {useEffect, useRef} from 'react';

import {logWarning} from '@utils/log';

import {embedSupported} from './deps';
import {loadRemembered, refresh} from './home_store';

import type {AppStateStatus} from 'react-native';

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
