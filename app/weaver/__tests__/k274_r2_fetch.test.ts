// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2 単体テスト K274-R2-UT-01: fetchReadCounts（N-3 app/weaver/read_receipt/client.ts）。
// 守るもの: 強制ログアウトを呼ばない（S-6・FR-07・I-1）・4xx は「やめる」・5xx/通信失敗は「あとで」・投げない・再試行を下の層に任せない（I-9）。
// 設計: K274_R2_単体テスト設計.md §2 UT-R2-01、K274_R2_詳細設計書.md §3.3・§4.3 の表。期待は表の値（実装から写していない）。
// 4xx は 400（下の境界＝D-10 の害）と 401（ログアウトの害が別にある）、5xx は 500（上の境界）を代表にする（403・404・429・503 は同じ分岐なので置かない）。

import {forceLogoutIfNecessary, logout} from '@actions/remote/session';
import NetworkManager from '@managers/network_manager';

import {fetchReadCounts} from '../read_receipt/client';
import {READ_REQUEST_TIMEOUT} from '../read_receipt/rules';

const {postId} = require('./k274_fakes.cjs');

jest.mock('@managers/network_manager', () => ({__esModule: true, default: {getClient: jest.fn()}}));
jest.mock('@actions/remote/session', () => ({forceLogoutIfNecessary: jest.fn(), logout: jest.fn()}));

const SERVER = 'https://weaver.example.test';
const CH = 'channelid000000000000000a';
const A = postId(1);
const SECRET = 'SECRET-ERROR-TEXT';

const withStatus = (status?: number) => Object.assign(new Error(`${SECRET} ${A}`), status === undefined ? {} : {status_code: status});

type Script = {resolves: unknown} | {rejects: Error} | {noClient: true};

describe('K274-R2-UT-01 fetchReadCounts', () => {
    const doFetch = jest.fn();

    const run = async (script: Script) => {
        const getClient = NetworkManager.getClient as jest.Mock;
        if ('noClient' in script) {
            getClient.mockImplementation(() => {
                throw new Error(`${SECRET} no client`);
            });
        } else {
            getClient.mockImplementation(() => ({doFetch, getPluginRoute: (id: string) => `/plugins/${id}`}));
            doFetch.mockImplementation(() => ('resolves' in script ? Promise.resolve(script.resolves) : Promise.reject(script.rejects)));
        }
        return fetchReadCounts(SERVER, CH, [A]);
    };

    it.each<[string, Script, unknown]>([
        ['①-1 200・counts', {resolves: {counts: {[A]: 1}}}, {kind: 'counts', counts: {[A]: 1}}],
        ['①-2 200・unsupported', {resolves: {unsupported: true}}, {kind: 'unsupported'}],
        ['②-1 状態 400（4xx の下の境界）', {rejects: withStatus(400)}, {kind: 'stop'}],
        ['②-2 状態 401（強制ログアウトの害が別にある）', {rejects: withStatus(401)}, {kind: 'stop'}],
        ['③ 状態 500（5xx の上の境界）', {rejects: withStatus(500)}, {kind: 'later'}],
        ['④ 状態コードなしの失敗（通信失敗）', {rejects: withStatus()}, {kind: 'later'}],
        ['⑤-1 200・本文 {}', {resolves: {}}, {kind: 'later'}],
        ['⑤-2 200・counts が配列', {resolves: {counts: []}}, {kind: 'later'}],
        ['⑤-3 200・counts が null', {resolves: {counts: null}}, {kind: 'later'}],
        ['⑥ getClient が投げる（クライアント無し＝V-9）', {noClient: true}, {kind: 'later'}],
    ])('K274-R2-UT-01 %s → 結果は表どおり・強制ログアウトを呼ばない・投げない・例外の文面を載せない', async (_name, script, expected) => {
        const result = await run(script);

        expect(result).toEqual(expected);
        expect(forceLogoutIfNecessary).not.toHaveBeenCalled();
        expect(logout).not.toHaveBeenCalled();
        expect(JSON.stringify(result)).not.toContain(SECRET);
    });

    it('K274-R2-UT-01 ①-1 doFetch に渡した引数: URL・method post・本文の2キー・noRetry・timeoutInterval（I-9・§4.3）', async () => {
        await run({resolves: {counts: {[A]: 1}}});

        expect(doFetch).toHaveBeenCalledTimes(1);
        const [url, options] = doFetch.mock.calls[0];
        expect(url).toBe('/plugins/com.weaver.branding/api/v1/read_counts');
        expect(options.method).toBe('post');
        expect(Object.keys(options.body).sort()).toEqual(['channel_id', 'post_ids']);
        expect(options.body.channel_id).toBe(CH);
        expect(options.body.post_ids).toEqual([A]);
        expect(options.noRetry).toBe(true);
        expect(options.timeoutInterval).toBe(READ_REQUEST_TIMEOUT);
    });
});
