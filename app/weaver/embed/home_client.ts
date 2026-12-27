// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 入口 /plugins/com.weaver.branding/api/v1/weaver_home の呼び出し（詳細設計 §10.3）。K-274 の read_receipt/client.ts と同じ型。
// クライアントの doFetch を直接呼び、どの失敗も自分で受けて必ず値で返す。401 でもログアウトしない。

import NetworkManager from '@managers/network_manager';

import {HOME_PATH, PLUGIN_ID} from './rules';

const REQUEST_TIMEOUT = 5000;

export type HomeFetchResult = {status: 'ok'; body: unknown} | {status: 'absent'} | {status: 'unknown'};

export const fetchWeaverHome = async (serverUrl: string): Promise<HomeFetchResult> => {
    try {
        const client = NetworkManager.getClient(serverUrl);
        const body = await client.doFetch(
            `${client.getPluginRoute(PLUGIN_ID)}${HOME_PATH}`,
            {method: 'get', noRetry: true, timeoutInterval: REQUEST_TIMEOUT},
        );
        return {status: 'ok', body};
    } catch (error) {
        return {status: (error as {status_code?: number} | undefined)?.status_code === 404 ? 'absent' : 'unknown'};
    }
};
