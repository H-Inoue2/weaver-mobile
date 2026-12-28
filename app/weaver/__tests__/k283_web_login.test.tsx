// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-283 単体テスト UT-02・UT-03a〜h・UT-04（部品 WeaverWebLogin）と、UT-01 の部品側・UT-05 の分岐（上流 sso/index.tsx）。
// 設計の正: K283_詳細設計書.md §4・§6・§13／K283_テスト設計.md §2。危険領域（認証）のガードだけ。
// 作り: 消去は purgeForLogin を偽物にして手で解決する。呼ばれた時点で WebView が画面に何個あるかを控える。
//       時計は embedDeps の差し替え（手で進める）。react-native-webview と今のログインの部品は偽物。

import React from 'react';

import {Sso} from '@constants';
import Preferences from '@constants/preferences';
import {act, fireEvent, renderWithIntlAndTheme} from '@test/intl-test-helper';
import {isBetaApp} from '@utils/general';
import {logDebug, logError, logInfo, logWarning} from '@utils/log';

import {embedDeps, resetEmbedDeps} from '../embed/deps';

const {flush, deferred, makeClock, webviews} = require('./k279_embed_fakes.cjs');

const mockPurge = jest.fn();
const mockCurrentLogin = jest.fn();
const mockSsoLogin = jest.fn();

jest.mock('react-native-webview', () => require('./k279_embed_fakes.cjs').webViewModule(), {virtual: true});
jest.mock('../embed/purge', () => ({
    ...jest.requireActual('../embed/purge'),
    purgeForLogin: (...args: unknown[]) => mockPurge(...args),
}));
jest.mock('@screens/sso/sso_authentication', () => ({
    __esModule: true,
    default: (props: object) => {
        const {View} = require('react-native');
        mockCurrentLogin(props);
        return <View testID='fake-current-login'/>;
    },
}));
jest.mock('@actions/remote/session', () => ({
    nativeEntraLogin: jest.fn(),
    ssoLogin: (...args: unknown[]) => mockSsoLogin(...args),
    ssoLoginWithCodeExchange: jest.fn(),
}));
jest.mock('@screens/background', () => ({__esModule: true, default: () => null}));
jest.mock('@hooks/screen_transition_animation', () => ({useScreenTransitionAnimation: () => ({})}));
jest.mock('@screens/navigation', () => ({navigateBack: jest.fn(), navigateToScreen: jest.fn()}));

const SERVER = 'https://mm.example.com';
const TOKEN = 'secret-token-value';
const CSRF = 'secret-csrf-value';
const CODE = 'secret-login-code';
const REDIRECT = `${isBetaApp ? Sso.REDIRECT_URL_SCHEME_DEV : Sso.REDIRECT_URL_SCHEME}callback`;
const SRV = `srv=${encodeURIComponent(SERVER)}`;
const GOOD = `${REDIRECT}?MMAUTHTOKEN=${TOKEN}&MMCSRF=${CSRF}&${SRV}`;
const WITH_CODE = `${REDIRECT}?login_code=${CODE}&MMAUTHTOKEN=${TOKEN}&MMCSRF=${CSRF}&srv=${SERVER}`;

const FIXED_LOGS = [
    'K-283: login start',
    'K-283: login callback',
    'K-283: login leave',
    'K-283: login switch',
    'K-283: login error',
    'K-283: login fallback reason=purge',
    'K-283: login fallback reason=timeout',
];

const BROWSER_BUTTON = 'Log in with browser';
const ERROR_RETRY = 'mobile.oauth.try_again';
const SUCCESS = 'mobile.oauth.success.title';

type PurgeCall = {resolve: (value: unknown) => void; live: number; liveLater?: number};
let purges: PurgeCall[] = [];
let clock: ReturnType<typeof makeClock>;

const loggers = [logInfo, logWarning, logDebug, logError] as jest.Mock[];
const logs = (): string[] => loggers.flatMap((f) => f.mock.calls.map((args) => args.map(String).join(' ')));

// 冷えたキャッシュでは最初の読み込み（変換）だけで 5000ms を超えるので、テストの前に済ませる
beforeAll(() => {
    require('../login/web_login');
    require('@screens/sso');
}, 60000);

beforeEach(() => {
    webviews.reset();
    purges = [];
    mockPurge.mockReset();
    mockPurge.mockImplementation(() => {
        const d = deferred();
        const call: PurgeCall = {resolve: d.resolve, live: webviews.live().length};
        purges.push(call);

        // 画面ごと外れる時は親の後始末が子より先に走るので、同じ描画の反映が済んだ後の数も控える
        queueMicrotask(() => {
            call.liveLater = webviews.live().length;
        });
        return d.promise;
    });
    mockCurrentLogin.mockClear();
    mockSsoLogin.mockReset();
    loggers.forEach((f) => f.mockClear());

    clock = makeClock();
    resetEmbedDeps();
    Object.assign(embedDeps, {
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        os: () => 'ios',
    });
});

const tick = () => act(async () => {
    await flush();
});

const finishPurge = async (index: number, ok = true) => {
    await act(async () => {
        purges[index].resolve({ok, before: 0, after: ok ? 0 : 1});
        await flush();
    });
};

const advance = (ms: number) => act(async () => {
    await clock.advance(ms);
});

const baseProps = () => ({
    doSSOLogin: jest.fn(),
    doSSOCodeExchange: jest.fn(),
    loginError: '',
    loginUrl: `${SERVER}/oauth/gitlab/mobile_login`,
    serverUrl: SERVER,
    setLoginError: jest.fn(),
    theme: Preferences.THEMES.denim,
});

const renderLogin = async () => {
    const WeaverWebLogin = require('../login/web_login').default ?? require('../login/web_login').WeaverWebLogin;
    const props = baseProps();
    const screen = renderWithIntlAndTheme(<WeaverWebLogin {...props}/>);
    await tick();
    return {props, screen};
};

// 消去が済んで、WebView が出ている状態
const startLogin = async () => {
    const view = await renderLogin();
    await finishPurge(0);
    expect(webviews.live()).toHaveLength(1);
    return view;
};

const send = async (url: string, {isTopFrame = true, times = 1} = {}) => {
    const handler = webviews.current().props.onShouldStartLoadWithRequest;
    const answers: boolean[] = [];
    await act(async () => {
        for (let i = 0; i < times; i++) {
            answers.push(handler({url, isTopFrame}));
        }
        await flush();
    });
    return answers;
};

const webViewEvent = async (name: string) => {
    const handler = webviews.current().props[name];
    await act(async () => {
        handler({nativeEvent: {url: SERVER, code: -1, description: 'x', domain: 'x'}});
        await flush();
    });
};

describe('UT-01（部品側）戻りを受ける枠と、判断関数に届く範囲', () => {
    it('originWhitelist は * だけで、枠の中の戻りは受けない', async () => {
        const {props} = await startLogin();
        expect(webviews.current().props.originWhitelist).toEqual(['*']);
        expect(await send(GOOD, {isTopFrame: false})).toEqual([false]);
        expect(props.doSSOLogin).not.toHaveBeenCalled();
        expect(webviews.live()).toHaveLength(1);
    });
});

describe('UT-01（部品側）最上位の欄が無い時の扱いは OS で分ける（A-1）', () => {
    // Android の判断関数には isTopFrame の欄が来ないので、send() を使わずに直接呼ぶ
    it.each([
        ['k Android・欄なしは最上位として戻りを受ける', 'android', {url: GOOD}, [[TOKEN, CSRF]], 0],
        ['l Android・枠の中は受けない', 'android', {url: GOOD, isTopFrame: false}, [], 1],
        ['m iPhone・欄なしは受けない', 'ios', {url: GOOD}, [], 1],
    ])('%s', async (_name, os, request, calls, left) => {
        embedDeps.os = () => os as 'ios' | 'android';
        const {props} = await startLogin();
        props.doSSOLogin.mockResolvedValue(true);
        const handler = webviews.current().props.onShouldStartLoadWithRequest;
        let answer: boolean | undefined;
        await act(async () => {
            answer = handler(request);
            await flush();
        });
        expect(answer).toBe(false);
        expect(props.doSSOLogin.mock.calls).toEqual(calls);
        expect(webviews.live()).toHaveLength(left);
    });
});

describe('UT-02 空にできるまで WebView を作らない（G-2）', () => {
    it('a: 消去が終わる前は WebView なし。0個で終われば1つ', async () => {
        await renderLogin();
        expect(mockPurge).toHaveBeenCalledTimes(1);
        expect(webviews.list).toHaveLength(0);
        await finishPurge(0);
        expect(webviews.live()).toHaveLength(1);
    });

    it('b: 空にできなければ今の部品。WebView は作らない', async () => {
        const {screen, props} = await renderLogin();
        await finishPurge(0, false);
        expect(screen.getByTestId('fake-current-login')).toBeTruthy();
        expect(mockCurrentLogin.mock.calls[0][0]).toMatchObject({serverUrl: props.serverUrl, loginUrl: props.loginUrl});
        expect(webviews.list).toHaveLength(0);
        expect(logs()).toContain('K-283: login fallback reason=purge');
    });

    it('c・d: 4999ms は準備中のまま。5000ms で今の部品に移り、後から消去が済んでも WebView は作らない', async () => {
        const {screen} = await renderLogin();
        await advance(4999);
        expect(screen.queryByTestId('fake-current-login')).toBeNull();
        expect(webviews.list).toHaveLength(0);

        await advance(1);
        expect(screen.getByTestId('fake-current-login')).toBeTruthy();
        expect(logs()).toContain('K-283: login fallback reason=timeout');

        await finishPurge(0);
        expect(webviews.list).toHaveLength(0);
        expect(screen.getByTestId('fake-current-login')).toBeTruthy();
    });

    it('e: 失敗の表示の［もう一度］は、消去がもう1回終わった後にだけ WebView を作る', async () => {
        const {screen} = await startLogin();
        await webViewEvent('onError');
        const before = mockPurge.mock.calls.length;

        await act(async () => {
            fireEvent.press(screen.getByTestId(ERROR_RETRY));
            await flush();
        });
        expect(mockPurge).toHaveBeenCalledTimes(before + 1);
        expect(webviews.live()).toHaveLength(0);
        await finishPurge(before);
        expect(webviews.live()).toHaveLength(1);
    });
});

describe('UT-03 成功以外は消す（G-3）', () => {
    // ログイン前の1回の後に、ちょうど1回だけ増える
    const expectOneExitPurge = () => {
        expect(mockPurge).toHaveBeenCalledTimes(2);
        expect(webviews.live()).toHaveLength(0);
    };

    it('a: ログイン中に画面が外れる', async () => {
        const {screen} = await startLogin();
        await act(async () => {
            screen.unmount();
            await flush();
        });
        expect(mockPurge).toHaveBeenCalledTimes(2);
        expect(purges[1].liveLater).toBe(0);
    });

    it('b: ［ブラウザでログイン］は消して、今の部品', async () => {
        const {screen} = await startLogin();
        await act(async () => {
            fireEvent.press(screen.getByText(BROWSER_BUTTON));
            await flush();
        });
        expectOneExitPurge();
        expect(purges[1].live).toBe(0);
        expect(screen.getByTestId('fake-current-login')).toBeTruthy();
    });

    it.each([
        ['c: 読み込みの誤り', 'onError'],
        ['d: 処理落ち', 'onContentProcessDidTerminate'],
    ])('%s は消して、失敗の表示', async (_name, event) => {
        const {screen} = await startLogin();
        await webViewEvent(event);
        expectOneExitPurge();
        expect(purges[1].live).toBe(0);
        expect(screen.getByTestId(ERROR_RETRY)).toBeTruthy();
    });

    it('d: Android の処理落ち（onRenderProcessGone）も消して、失敗の表示', async () => {
        embedDeps.os = () => 'android';
        const {screen} = await startLogin();
        await webViewEvent('onRenderProcessGone');
        expectOneExitPurge();
        expect(mockPurge.mock.calls).toEqual([[SERVER], [SERVER]]);
        expect(purges[1].live).toBe(0);
        expect(screen.getByTestId(ERROR_RETRY)).toBeTruthy();
    });

    // 戻りの後、ログインの関数の結果を手で返す
    const startWaiting = async () => {
        const view = await startLogin();
        const login = deferred();
        view.props.doSSOLogin.mockReturnValue(login.promise);
        await send(GOOD);
        expect(view.props.doSSOLogin).toHaveBeenCalledTimes(1);
        const answer = async (value: boolean) => {
            await act(async () => {
                login.resolve(value);
                await flush();
            });
        };
        return {...view, answer};
    };

    it('e: 関数が偽なら消して、失敗の表示', async () => {
        const {screen, answer} = await startWaiting();
        await answer(false);
        expectOneExitPurge();
        expect(purges[1].live).toBe(0);
        expect(screen.getByTestId(ERROR_RETRY)).toBeTruthy();
    });

    it('f: 関数が真なら、その後に画面が外れても消さない', async () => {
        const {screen, answer} = await startWaiting();
        await answer(true);
        await act(async () => {
            screen.unmount();
            await flush();
        });
        expect(mockPurge).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['g: 後で真なら消さない', true, 1],
        ['h: 後で偽なら、その後に消す', false, 2],
    ])('結果待ちで画面が外れる。%s', async (_name, result, total) => {
        const {screen, answer} = await startWaiting();
        await act(async () => {
            screen.unmount();
            await flush();
        });
        expect(mockPurge).toHaveBeenCalledTimes(1);
        await answer(result);
        expect(mockPurge).toHaveBeenCalledTimes(total);
    });
});

describe('UT-04 戻りの中身（G-4）と、記録に合言葉を残さないこと（NFR-02）', () => {
    const onlyFixedLogs = () => {
        expect(logs()).not.toHaveLength(0);
        expect(logs().filter((line) => !FIXED_LOGS.includes(line))).toEqual([]);
    };

    it('a: 正しい形はログインを1回呼び、成功の表示', async () => {
        const {props, screen} = await startLogin();
        props.doSSOLogin.mockResolvedValue(true);
        expect(await send(GOOD)).toEqual([false]);
        expect(props.doSSOLogin.mock.calls).toEqual([[TOKEN, CSRF]]);
        expect(props.doSSOCodeExchange).not.toHaveBeenCalled();
        expect(screen.getByTestId(SUCCESS)).toBeTruthy();
        expect(webviews.live()).toHaveLength(0);
        onlyFixedLogs();
    });

    it('b: login_code があれば、送った state の合言葉で交換を1回呼ぶ', async () => {
        const {props, screen} = await startLogin();
        const {uri} = webviews.current().props.source;
        props.doSSOCodeExchange.mockResolvedValue(true);
        await send(WITH_CODE);
        expect(props.doSSOLogin).not.toHaveBeenCalled();
        expect(props.doSSOCodeExchange.mock.calls).toEqual([[CODE, {codeVerifier: expect.any(String), state: expect.any(String)}]]);
        expect(uri).toContain(`state=${encodeURIComponent(props.doSSOCodeExchange.mock.calls[0][1].state)}`);
        expect(screen.getByTestId(SUCCESS)).toBeTruthy();
    });

    it.each([
        ['c: srv 無し', `${REDIRECT}?MMAUTHTOKEN=${TOKEN}&MMCSRF=${CSRF}`],
        ['d: srv が別のサーバー', `${REDIRECT}?MMAUTHTOKEN=${TOKEN}&MMCSRF=${CSRF}&srv=https%3A%2F%2Fother.example.com`],
        ['e: MMCSRF 無し', `${REDIRECT}?MMAUTHTOKEN=${TOKEN}&${SRV}`],
    ])('%s はログインを呼ばず、消して失敗の表示', async (_name, url) => {
        const {props, screen} = await startLogin();
        await send(url);
        expect(props.doSSOLogin).not.toHaveBeenCalled();
        expect(props.doSSOCodeExchange).not.toHaveBeenCalled();
        expect(screen.getByTestId(ERROR_RETRY)).toBeTruthy();
        expect(mockPurge).toHaveBeenCalledTimes(2);
        onlyFixedLogs();
    });

    it('f: 正しい形が2回続けて届いても、呼ぶのは計1回', async () => {
        const {props} = await startLogin();
        props.doSSOLogin.mockResolvedValue(true);
        expect(await send(GOOD, {times: 2})).toEqual([false, false]);
        expect(props.doSSOLogin).toHaveBeenCalledTimes(1);
    });

    it('g: Android で戻りが読み込みの誤りに来ても受け、遅れて届く判断と合わせて呼ぶのは計1回', async () => {
        embedDeps.os = () => 'android';
        const {props} = await startLogin();
        props.doSSOLogin.mockResolvedValue(true);
        const {onError, onShouldStartLoadWithRequest} = webviews.current().props;
        await act(async () => {
            onError({nativeEvent: {url: GOOD, code: -10, description: 'net::ERR_UNKNOWN_URL_SCHEME', domain: 'x'}});
            await flush();
            onShouldStartLoadWithRequest({url: GOOD});
            await flush();
        });
        expect(props.doSSOLogin.mock.calls).toEqual([[TOKEN, CSRF]]);
        onlyFixedLogs();
    });
});

describe('UT-05 上流の画面の分岐と、成否の受け渡し', () => {
    const renderSso = async (externalBrowser = 'false') => {
        const SsoScreen = require('@screens/sso').default;
        const screen = renderWithIntlAndTheme(
            <SsoScreen
                config={{MobileExternalBrowser: externalBrowser, DiagnosticId: 'diag'}}
                license={{}}
                launchType='normal'
                serverDisplayName='Weaver'
                serverUrl={SERVER}
                ssoType={Sso.GITLAB}
                theme={Preferences.THEMES.denim}
            />,
        );
        await tick();
        return screen;
    };

    it('b: Android も WebView のログインになる', async () => {
        embedDeps.os = () => 'android';
        await renderSso();
        expect(mockCurrentLogin).not.toHaveBeenCalled();
        expect(mockPurge.mock.calls).toEqual([[SERVER]]);
        await finishPurge(0);
        expect(webviews.live()).toHaveLength(1);
    });

    it('d（今の部品の代表）: 外部ブラウザ指定は今の部品に同じ props が渡り、消去を呼ばない', async () => {
        embedDeps.os = () => 'android';
        const screen = await renderSso('true');
        expect(screen.getByTestId('fake-current-login')).toBeTruthy();
        expect(Object.keys(mockCurrentLogin.mock.calls[0][0]).sort()).toEqual(
            ['doSSOCodeExchange', 'doSSOLogin', 'loginError', 'loginUrl', 'serverUrl', 'setLoginError', 'theme'],
        );
        expect(mockPurge).not.toHaveBeenCalled();
    });

    // UT-03 e・f は、上流の関数が成否を返すことが前提
    it.each([
        ['ログインに失敗したら消す', {error: 'failed', failed: true}, 2],
        ['ログインできたら消さない', {failed: false}, 1],
    ])('%s', async (_name, result, total) => {
        mockSsoLogin.mockResolvedValue(result);
        const screen = await renderSso();
        await finishPurge(0);
        await send(GOOD);
        expect(mockSsoLogin).toHaveBeenCalledTimes(1);
        await act(async () => {
            screen.unmount();
            await flush();
        });
        expect(mockPurge).toHaveBeenCalledTimes(total);
    });
});
