// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-46（FR-13・§6.5）: ログアウトの1か所（terminateSession）が、最初に埋め込みの消去を待つ。
// 守るもの: ログアウト・サーバー削除の後に、前の人のログインが埋め込みに残る。
// 作り: 消去は偽物。上流の部品の差し替えは app/actions/local/session/index.test.ts と同じ。

import {terminateSession} from '@actions/local/session';
import DatabaseManager from '@database/manager';
import {removeServerCredentials} from '@init/credentials';
import {getExpiredSession} from '@queries/servers/system';
import {clearCookiesForServer} from '@utils/security';

const {deferred, flush} = require('./k279_embed_fakes.cjs');

jest.mock('../embed/purge', () => ({purgeEmbedsForLogout: jest.fn()}));
jest.mock('@react-native-community/netinfo');
jest.mock('expo-image', () => ({Image: {clearDiskCache: jest.fn()}}));
jest.mock('@actions/app/global');
jest.mock('@database/manager', () => ({
    getServerDatabaseAndOperator: jest.fn(),
    getActiveServerDatabase: jest.fn(),
    destroyServerDatabase: jest.fn(),
    deleteServerDatabase: jest.fn(),
    serverDatabases: {},
}));
jest.mock('@i18n', () => ({resetMomentLocale: jest.fn()}));
jest.mock('@init/credentials');
jest.mock('@init/push_notifications', () => ({
    removeServerNotifications: jest.fn(),
    cancelScheduleNotification: jest.fn(),
}));
jest.mock('@managers/network_manager', () => ({invalidateClient: jest.fn()}));
jest.mock('@managers/websocket_manager', () => ({invalidateClient: jest.fn()}));
jest.mock('@queries/app/global');
jest.mock('@queries/servers/system');
jest.mock('@queries/servers/user');
jest.mock('@utils/file');
jest.mock('@utils/security');

describe('UT-46 terminateSession（FR-13）', () => {
    it('埋め込みの消去を1回呼び、済むまで後の処理へ進まない', async () => {
        const {purgeEmbedsForLogout} = require('../embed/purge');
        const gate = deferred();
        purgeEmbedsForLogout.mockReturnValue(gate.promise);
        jest.mocked(DatabaseManager.getServerDatabaseAndOperator).mockReturnValue({database: {}, operator: {handleSystem: jest.fn()}} as never);
        jest.mocked(getExpiredSession).mockResolvedValue(undefined);

        const p = terminateSession('https://example.com', true);
        await flush();
        expect(purgeEmbedsForLogout).toHaveBeenCalledTimes(1);
        expect(purgeEmbedsForLogout).toHaveBeenCalledWith('https://example.com', true);
        expect(removeServerCredentials).not.toHaveBeenCalled();
        expect(clearCookiesForServer).not.toHaveBeenCalled();

        gate.resolve(undefined);
        await p;
        expect(removeServerCredentials).toHaveBeenCalled();
        expect(clearCookiesForServer).toHaveBeenCalled();
    });
});
