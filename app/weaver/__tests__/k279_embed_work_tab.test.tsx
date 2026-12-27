// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R4 単体テスト UT-57・UT-58（設計書 §10.4・§10.5・§11.3）: タブの札とタブの画面。
// 守るもの: 別のサーバー・前の人の件数が札に残る（NFR-11）／使えないサーバーで埋め込みを作る（FR-19）。
// 作り: どのサーバーかは useServerUrl（タブは ServerUrlProvider の中）。タブの focus は useFocusEffect・navigation の
//       focus のどちらで書かれても1回起きるようにしてある。モジュールのメモリはテストをまたぐので、サーバーは毎回変える。

import React from 'react';
import {ActivityIndicator} from 'react-native';

import {Preferences} from '@constants';
import {act, fireEvent, renderWithIntlAndTheme} from '@test/intl-test-helper';

const {B, flush, makeWorld, makeNet, install, webviews} = require('./k279_embed_fakes.cjs');

let mockServer = '';

jest.mock('react-native-webview', () => require('./k279_embed_fakes.cjs').webViewModule(), {virtual: true});
jest.mock('../in_app_browser', () => ({openInAppBrowser: jest.fn()}));
jest.mock('@context/server', () => ({
    ...jest.requireActual('@context/server'),
    useServerUrl: () => mockServer,
}));
jest.mock('expo-router', () => {
    const ReactActual = require('react');
    const navigation = {
        navigate: jest.fn(),
        goBack: jest.fn(),
        canGoBack: jest.fn(() => true),
        setOptions: jest.fn(),
        setParams: jest.fn(),
        isFocused: () => true,
        getState: jest.fn(() => ({})),
        addListener: (event: string, callback: () => void) => {
            if (event === 'focus') {
                Promise.resolve().then(callback);
            }
            return jest.fn();
        },
    };
    return {
        router: {push: jest.fn(), back: jest.fn(), navigate: jest.fn()},
        useNavigation: () => navigation,
        useFocusEffect: (effect: () => void) => ReactActual.useEffect(effect, [effect]),
        useLocalSearchParams: () => ({}),
    };
});
jest.mock('@screens/navigation', () => ({
    navigateBack: jest.fn(() => Promise.resolve()),
    navigateToScreen: jest.fn(),
    dismissBottomSheet: jest.fn(() => Promise.resolve()),
    bottomSheet: jest.fn(),
    navigateToHomeTab: jest.fn(),
}));
jest.mock('@store/navigation_store', () => ({
    NavigationStore: {
        getVisibleScreen: () => 'weaver_work',
        getScreensInStack: () => ['weaver_work'],
        isScreenInStack: () => false,
        isModalOpen: () => false,
        waitUntilScreensIsRemoved: () => Promise.resolve(),
        waitUntilScreenHasLoaded: () => Promise.resolve(),
    },
    useCurrentScreen: () => 'weaver_work',
}));
jest.mock('@queries/servers/system', () => ({
    ...jest.requireActual('@queries/servers/system'),
    getConfigValue: jest.fn(() => Promise.resolve(undefined)),
}));
jest.mock('@managers/network_manager', () => ({__esModule: true, default: {getClient: jest.fn()}}));

const UNAVAILABLE = /can't be opened in the app on this server/;
const OFFLINE = /Can't connect/;
const RETRY = 'Try again';

let world: any;
let net: any;
let serverCount = 0;

const nextServer = () => {
    serverCount += 1;
    return `https://tab${serverCount}.test`;
};

const store = () => require('../embed/home_store');

const settle = async () => {
    for (let i = 0; i < 4; i++) {
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
            await flush();
        });
    }
};

const ask = async (server: string) => {
    await act(async () => {
        store().refresh(server, 'connect');
        await flush();
    });
};

const answer = (total?: string) => ({version: 1, redmine_url: B, redmine_user_id: 7, ...(total ? {total} : {})});

beforeEach(async () => {
    webviews.reset();
    world = makeWorld({events: webviews.events});
    net = makeNet();
    install(require('../embed/deps').embedDeps, world);
    require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
    const DatabaseManager = require('@database/manager').default;
    jest.spyOn(DatabaseManager, 'getServerDatabaseAndOperator').mockReturnValue({database: {}, operator: {}});
    await store().loadRemembered();
});

describe('UT-57 タブの札は、今のサーバーの、今の人の件数だけ（FR-16・17・NFR-11）', () => {
    it('20+ → 別のサーバー（未回答）は札なし → 2 → 忘れたら札なし', async () => {
        const WorkTabIcon = require('../embed/work_tab_icon').default;
        const theme = Preferences.THEMES.denim;
        const a = nextServer();
        const b = nextServer();
        net.set(a, answer('20+'));
        net.set(b, answer('2'));

        mockServer = a;
        await ask(a);
        const screen = renderWithIntlAndTheme(
            <WorkTabIcon
                isFocused={false}
                theme={theme}
            />,
        );
        await settle();
        expect(screen.queryByText('20+')).not.toBeNull();

        mockServer = b;
        screen.rerender(
            <WorkTabIcon
                isFocused={true}
                theme={theme}
            />,
        );
        await settle();
        expect(screen.queryByText('20+')).toBeNull();
        expect(screen.queryByText('2')).toBeNull();

        await ask(b);
        await settle();
        expect(screen.queryByText('2')).not.toBeNull();

        await act(async () => {
            store().forgetServerMemory(b);
            await flush();
        });
        expect(screen.queryByText('2')).toBeNull();
    });
});

describe('UT-58 使えない・分からないサーバーでは、タブの画面は埋め込みを作らない（FR-19・§10.4）', () => {
    const render = async () => {
        const WorkScreen = require('../embed/work_screen').default;
        const screen = renderWithIntlAndTheme(<WorkScreen/>);
        await settle();
        return screen;
    };

    it.each([
        ['absent（覚えた場所があった後の 404）', async (server: string) => {
            net.set(server, answer());
            await ask(server);
            net.fail(server, 404);
            await ask(server);
        }],
        ['unavailable（200 だが redmine_url が無い）', async (server: string) => {
            net.set(server, {version: 1});
            await ask(server);
        }],
    ])('%s: 「使えない」でボタンなし', async (_name, prepare) => {
        mockServer = nextServer();
        await prepare(mockServer);
        const screen = await render();

        expect(screen.queryByText(UNAVAILABLE)).not.toBeNull();
        expect(screen.queryByText(RETRY)).toBeNull();
        expect(webviews.live()).toHaveLength(0);
    });

    it('unknown・場所なし・要求中: 進行の印だけ', async () => {
        mockServer = nextServer();
        net.deferOnce(mockServer);
        await ask(mockServer);
        const screen = await render();

        expect(screen.UNSAFE_queryByType(ActivityIndicator)).not.toBeNull();
        expect(screen.queryByText(OFFLINE)).toBeNull();
        expect(screen.queryByText(UNAVAILABLE)).toBeNull();
        expect(webviews.live()).toHaveLength(0);
    });

    it('unknown・場所なし・要求済み: 「つながりません」→［もう一度］が通ればワークフローを開く', async () => {
        mockServer = nextServer();
        net.fail(mockServer);
        await ask(mockServer);
        const screen = await render();

        expect(screen.queryByText(OFFLINE)).not.toBeNull();
        expect(screen.queryByText(UNAVAILABLE)).toBeNull();
        expect(webviews.live()).toHaveLength(0);

        net.set(mockServer, answer());
        fireEvent.press(screen.getByText(RETRY));
        await settle();

        expect(webviews.live()).toHaveLength(1);
        expect(webviews.current().props.source.uri).toBe(`${B}/weaver_workflow`);
    });
});
