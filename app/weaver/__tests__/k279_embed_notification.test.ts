// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-55・UT-56（設計書 §8.2・§11.3）: 通知から稟議を重ね画面で開く。
// 守るもの: 人の DM のリンクを勝手に開く／別のサーバーの土台で開く／2枚開く／例外で通知の処理が止まる。
// 作り: 重ね画面を開く口（open.ts）と DB の読み取りは偽物。時計はファイルで1つ（同じ投稿の 10 秒の判定は投稿 ID を変えて分ける）。

import {Screens} from '@constants';
import DatabaseManager from '@database/manager';
import {getChannelById} from '@queries/servers/channel';
import {getPostById} from '@queries/servers/post';
import {getCurrentChannelId} from '@queries/servers/system';
import {getUserById} from '@queries/servers/user';
import {NavigationStore} from '@store/navigation_store';
import {logInfo, logWarning} from '@utils/log';

const {B, B2, flush, makeClock, makeWorld, makeNet, install} = require('./k279_embed_fakes.cjs');

jest.mock('../embed/open', () => ({
    openEmbedOverlay: jest.fn(() => Promise.resolve()),
    openWeaverLink: jest.fn(),
    closeEmbedOverlay: jest.fn(() => Promise.resolve()),
    handleAppLink: jest.fn(() => Promise.resolve()),
}));
jest.mock('@queries/servers/channel', () => ({...jest.requireActual('@queries/servers/channel'), getChannelById: jest.fn()}));
jest.mock('@queries/servers/post', () => ({...jest.requireActual('@queries/servers/post'), getPostById: jest.fn()}));
jest.mock('@queries/servers/user', () => ({...jest.requireActual('@queries/servers/user'), getUserById: jest.fn()}));
jest.mock('@queries/servers/system', () => ({...jest.requireActual('@queries/servers/system'), getCurrentChannelId: jest.fn()}));
jest.mock('@store/navigation_store', () => ({NavigationStore: {getVisibleScreen: jest.fn()}}));
jest.mock('@managers/network_manager', () => ({__esModule: true, default: {getClient: jest.fn()}}));

const CHANNEL_ID = 'channelid0000000000000000a';
const APPROVAL = `${B2}/issues/12`;

const clock = makeClock();
let world: any;
let net: any;
let visible: string;
let count = 0;

const nextId = () => {
    count += 1;
    return String(count);
};
const nextServer = () => `https://mm${nextId()}.test`;

beforeEach(() => {
    world = makeWorld({clock});
    net = makeNet();
    visible = Screens.CHANNEL;
    install(require('../embed/deps').embedDeps, world);
    require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
    jest.spyOn(DatabaseManager, 'getServerDatabaseAndOperator').mockReturnValue({database: {}, operator: {}} as never);
    jest.mocked(NavigationStore.getVisibleScreen).mockImplementation(() => visible as never);
    jest.mocked(getCurrentChannelId).mockResolvedValue(CHANNEL_ID);
    jest.mocked(getChannelById).mockResolvedValue({id: CHANNEL_ID, type: 'D'} as never);
    jest.mocked(getPostById).mockResolvedValue({userId: 'botuser', message: `承認をお願いします ${APPROVAL}`} as never);
    jest.mocked(getUserById).mockResolvedValue({id: 'botuser', isBot: true} as never);
});

const usable = async (server: string, base = B2) => {
    DatabaseManager.serverDatabases[server] = {database: {}, operator: {}} as never;
    net.set(server, {version: 1, redmine_url: base});
    require('../embed/home_store').refresh(server, 'connect');
    await flush();
};

const payload = () => ({post_id: `post${nextId()}`, channel_id: CHANNEL_ID}) as never;
const overlay = () => jest.mocked(require('../embed/open').openEmbedOverlay as jest.Mock);
const notify = (server: string, data = payload(), result: {error?: unknown} = {}): Promise<void> =>
    require('../embed/notification').openApprovalAfterNotification(server, data, result);
const run = (p: Promise<void>) => clock.settle(p, 15000);

const post = (message: string) => jest.mocked(getPostById).mockResolvedValue({userId: 'botuser', message} as never);

describe('UT-55 開くのはボットの DM の稟議のリンクだけ（GA-7）', () => {
    it('ボットの DM → 開く', async () => {
        const server = nextServer();
        await usable(server);

        await run(notify(server));

        expect(overlay()).toHaveBeenCalledTimes(1);
        expect(overlay()).toHaveBeenCalledWith(server, APPROVAL);
    });

    it('本文の1つ目が形違い → 2つ目を開く（末尾の 。 は外す）', async () => {
        const server = nextServer();
        await usable(server);
        post(`参考 ${B2}/projects/x と ${APPROVAL}。`);

        await run(notify(server));

        expect(overlay()).toHaveBeenCalledWith(server, APPROVAL);
    });

    it('DB に投稿が無い → 開かない（サーバーへ取り直さない）', async () => {
        const server = nextServer();
        await usable(server);
        jest.mocked(getPostById).mockResolvedValue(undefined);

        await run(notify(server));

        expect(overlay()).not.toHaveBeenCalled();
        expect(net.getPost).not.toHaveBeenCalled();
        const logs = [...jest.mocked(logInfo).mock.calls, ...jest.mocked(logWarning).mock.calls].map((c) => c.join(' '));
        expect(logs).toContain('K-279: notify post missing');
    });

    const rows: Array<[string, () => {error?: unknown}]> = [
        ['人の DM', () => {
            jest.mocked(getUserById).mockResolvedValue({id: 'u', isBot: false} as never);
            return {};
        }],
        ['投稿者が DB に無い', () => {
            jest.mocked(getUserById).mockResolvedValue(undefined);
            return {};
        }],
        ['チャンネル', () => {
            jest.mocked(getChannelById).mockResolvedValue({id: CHANNEL_ID, type: 'O'} as never);
            return {};
        }],
        ['他のホストのリンクだけ', () => {
            post('https://other.test/redmine/issues/12');
            return {};
        }],
        ['本体の結果が error', () => ({error: 'failed'})],
        ['DB の読み取りが例外', () => {
            jest.mocked(getChannelById).mockRejectedValue(new Error('db'));
            return {};
        }],
    ];

    it.each(rows)('%s → 開かない（例外を出さない）', async (_name, arrange) => {
        const server = nextServer();
        await usable(server);
        const result = arrange();

        await expect(run(notify(server, payload(), result))).resolves.toBeUndefined();

        expect(overlay()).not.toHaveBeenCalled();
    });
});

describe('UT-56 会話が出てから1回だけ開く（FR-08・§8.2・D-76）', () => {
    it('電話: 会話が画面に出るまで開かない', async () => {
        const server = nextServer();
        await usable(server);
        visible = Screens.CHANNEL_LIST;

        const p = notify(server);
        await clock.advance(1000);
        expect(overlay()).not.toHaveBeenCalled();

        visible = Screens.CHANNEL;
        await run(p);
        expect(overlay()).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['タブレットの CHANNEL_LIST', true, Screens.CHANNEL_LIST],
        ['スレッドの画面', false, Screens.THREAD],
    ])('%s → 開く', async (_name, tablet, screen) => {
        const server = nextServer();
        await usable(server);
        world.tablet = tablet as boolean;
        visible = screen as string;

        await run(notify(server));

        expect(overlay()).toHaveBeenCalledTimes(1);
    });

    it('10秒を過ぎたら開かない', async () => {
        const server = nextServer();
        await usable(server);
        visible = Screens.CHANNEL_LIST;

        const p = notify(server);
        await run(p);
        await clock.advance(1000);
        visible = Screens.CHANNEL;
        await clock.advance(5000);

        expect(overlay()).not.toHaveBeenCalled();
    });

    it('同じ投稿は 10 秒以内なら1回だけ', async () => {
        const server = nextServer();
        await usable(server);
        const data = payload();

        await run(notify(server, data));
        await clock.advance(2000);
        await run(notify(server, data));
        expect(overlay()).toHaveBeenCalledTimes(1);

        await clock.advance(9000);
        await run(notify(server, data));
        expect(overlay()).toHaveBeenCalledTimes(2);
    });

    it('UT-60（D-95）: 投稿が DB に無い1回目は「扱った」にしない → 有りになってから2経路が同時に来ても1回だけ開く', async () => {
        const server = nextServer();
        await usable(server);
        const data = payload();
        const {openApprovalAfterLaunch} = require('../embed/notification');
        jest.mocked(getPostById).mockResolvedValue(undefined);
        await run(notify(server, data));

        post(APPROVAL);
        visible = Screens.CHANNEL_LIST;
        const both = Promise.all([notify(server, data), openApprovalAfterLaunch(server, data, undefined)]);
        await clock.advance(500);
        visible = Screens.CHANNEL;
        await clock.settle(both, 15000);

        expect(overlay()).toHaveBeenCalledTimes(1);
        expect(overlay()).toHaveBeenCalledWith(server, APPROVAL);
    });

    it('通知のサーバー B（選択中は A）→ B の土台で判定して B で開く', async () => {
        const a = nextServer();
        const b = nextServer();
        await usable(a, B);
        await usable(b, B2);
        post(`${B}/issues/1 ${APPROVAL}`);

        await run(notify(b));

        expect(overlay()).toHaveBeenCalledTimes(1);
        expect(overlay()).toHaveBeenCalledWith(b, APPROVAL);
    });

    it('状態が後から届く（終了からの起動）→ 10秒内なら開く', async () => {
        const server = nextServer();
        DatabaseManager.serverDatabases[server] = {database: {}, operator: {}} as never;

        const p = notify(server);
        await clock.advance(500);
        const answer = net.deferOnce(server);
        require('../embed/home_store').refresh(server, 'connect');
        await clock.advance(2000);
        expect(overlay()).not.toHaveBeenCalled();

        answer.resolve({version: 1, redmine_url: B2});
        await run(p);
        expect(overlay()).toHaveBeenCalledWith(server, APPROVAL);
    });

    it.each([
        ['戻り値が無い', () => undefined],
        ['本体の結果が error（起動の経路では見ない）', () => Promise.resolve({error: 'failed'})],
    ])('終了からの起動: %s → 例外なく開く', async (_name, pending) => {
        const server = nextServer();
        await usable(server);
        const {openApprovalAfterLaunch} = require('../embed/notification');

        await expect(run(openApprovalAfterLaunch(server, payload(), (pending as () => unknown)()))).resolves.toBeUndefined();

        expect(overlay()).toHaveBeenCalledTimes(1);
    });
});
