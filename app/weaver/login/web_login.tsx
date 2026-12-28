// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-283: iPhone・Android の GitLab 互換ログインを、埋め込みと同じ置き場の WebView で行う（詳細設計 §4〜§7・§13。危険領域＝認証）。
// 守り: 空にできるまで WebView を作らない・成功以外で抜けたら消す・戻りは1回だけ受ける・合言葉とURLを記録しない。
// 状態と出来事の扱いは createController が持つ（部品の出来事は続けて来るので、React の描画を待たずに判定する）。

import {useRouter} from 'expo-router';
import qs from 'querystringify';
import React, {useEffect, useRef, useState, type RefObject} from 'react';
import {useIntl} from 'react-intl';
import {Text, TouchableOpacity, View} from 'react-native';
import {KeyboardAvoidingView} from 'react-native-keyboard-controller';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {WebView} from 'react-native-webview';
import urlParse from 'url-parse';

import Sso from '@constants/sso';
import ViewConstants from '@constants/view';
import {useDefaultHeaderHeight} from '@hooks/header';
import AuthError from '@screens/sso/components/auth_error';
import AuthRedirect from '@screens/sso/components/auth_redirect';
import AuthSuccess from '@screens/sso/components/auth_success';
import SSOAuthentication from '@screens/sso/sso_authentication';
import {isBetaApp} from '@utils/general';
import {logInfo, logWarning} from '@utils/log';
import {createSamlChallenge, type SAMLChallenge} from '@utils/saml_challenge';
import {changeOpacity, makeStyleSheetFromTheme} from '@utils/theme';
import {typography} from '@utils/typography';

import {embedDeps} from '../embed/deps';
import {ORIGIN_WHITELIST, USER_AGENT} from '../embed/embed_view';
import {purgeForLogin, registerEmbed} from '../embed/purge';
import {PURGE_LIMIT_MS} from '../embed/rules';
import {useWeaverMessage} from '../messages';

import {classifyLoginNavigation, displayHost, parseLoginCallback, type LoginCallback} from './rules';

import type {ShouldStartLoadRequest} from 'react-native-webview/lib/WebViewTypes';

// 上流の SSOAuthentication と同じ形。ログインの関数は、成功の時だけ true を返す
type Props = {
    doSSOLogin: (bearerToken: string, csrfToken: string) => unknown;
    doSSOCodeExchange: (loginCode: string, samlChallenge: {codeVerifier: string; state: string}) => unknown;
    loginError: string;
    loginUrl: string;
    serverUrl: string;
    setLoginError: (value: string) => void;
    theme: Theme;
};

// preparing=消去を待つ／web=ログイン中／waiting=結果待ちと成功／error=失敗／browser=今までの方式
type Phase = 'preparing' | 'web' | 'waiting' | 'error' | 'browser';

type Failure = 'server' | 'login';

type Snapshot = {
    phase: Phase;
    web?: {key: number; uri: string};
    failure?: Failure;
    host?: string;
    loading: boolean;
    purgeDue: boolean; // 真になった描画（WebView が外れている）の後で、出口の消去を頼む
    drops: number;
};

const INITIAL: Snapshot = {phase: 'preparing', loading: false, purgeDue: false, drops: 0};

// redirect_to に入れる値と、戻りと比べる値は同じ1つ
const REDIRECT_URL = `${isBetaApp ? Sso.REDIRECT_URL_SCHEME_DEV : Sso.REDIRECT_URL_SCHEME}callback`;

const buildLoginUrl = (loginUrl: string, challenge: SAMLChallenge) => {
    const parsedUrl = urlParse(loginUrl, true);
    const query: Record<string, string | undefined> = {
        ...parsedUrl.query,
        redirect_to: REDIRECT_URL,
        state: challenge.state,
        code_challenge: challenge.codeChallenge,
        code_challenge_method: challenge.method,
    };
    parsedUrl.set('query', qs.stringify(query));
    return parsedUrl.toString();
};

function createController(latest: RefObject<Props>, webRef: RefObject<WebView<object> | null>, render: (snapshot: Snapshot) => void) {
    let state = INITIAL;
    let alive = false;
    let attempt = 0; // 試みの番号。古い番号の結果は捨てる
    let liveKey: number | undefined; // 出来事を受け付ける WebView。外すと決めた時点で空にする
    let challenge: SAMLChallenge | undefined;
    let exitPurged = false;
    let timer: ReturnType<typeof embedDeps.setTimeout> | undefined;
    let dropWaiters: Array<() => void> = [];

    const props = () => latest.current!;

    const update = (patch: Partial<Snapshot>) => {
        state = {...state, ...patch};
        if (alive) {
            render(state);
        }
    };

    const clearTimer = () => {
        if (timer !== undefined) {
            embedDeps.clearTimeout(timer);
            timer = undefined;
        }
    };

    const stopLoading = () => {
        try {
            webRef.current?.stopLoading();
        } catch {
            // 外れる途中の部品には効かないことがある。残りは消去が受け持つ
        }
    };

    const flushDrops = () => {
        const waiters = dropWaiters;
        dropWaiters = [];
        waiters.forEach((resolve) => resolve());
    };

    // 成功以外で抜ける時の消去。1つの試みで1回だけ
    const exitPurge = () => {
        if (!exitPurged) {
            exitPurged = true;
            purgeForLogin(props().serverUrl).catch(() => undefined);
        }
    };

    const fail = (failure: Failure) => {
        liveKey = undefined;
        logWarning('K-283: login error');
        update({phase: 'error', web: undefined, loading: false, failure, purgeDue: true});
    };

    const fallback = (reason: 'purge' | 'timeout') => {
        clearTimer();
        logWarning(`K-283: login fallback reason=${reason}`);
        update({phase: 'browser'});
    };

    const openWeb = (key: number) => {
        challenge = createSamlChallenge();
        liveKey = key;
        logInfo('K-283: login start');
        update({phase: 'web', web: {key, uri: buildLoginUrl(props().loginUrl, challenge)}, loading: true});
    };

    const start = () => {
        attempt += 1;
        const mine = attempt;
        exitPurged = false;
        props().setLoginError('');
        update({phase: 'preparing', web: undefined, failure: undefined, host: displayHost(props().loginUrl), loading: false, purgeDue: false});

        const isPreparing = () => alive && mine === attempt && state.phase === 'preparing';
        const expire = () => {
            timer = undefined;
            if (isPreparing()) {
                fallback('timeout');
            }
        };
        const onPurged = (ok: boolean) => {
            if (!isPreparing()) {
                return;
            }
            clearTimer();
            if (ok) {
                openWeb(mine);
            } else {
                fallback('purge');
            }
        };
        timer = embedDeps.setTimeout(expire, PURGE_LIMIT_MS);
        purgeForLogin(props().serverUrl).then(({ok}) => onPurged(ok), () => onPurged(false));
    };

    // 合言葉は、ここの局所の値からログインの関数へ渡すだけ（状態にも記録にも入れない）
    const signIn = async (mine: number, callback: Exclude<LoginCallback, {kind: 'bad'}>) => {
        let ok = false;
        try {
            const {doSSOLogin, doSSOCodeExchange} = props();
            const answer = callback.kind === 'code' ?
                doSSOCodeExchange(callback.code, {codeVerifier: challenge!.codeVerifier, state: challenge!.state}) :
                doSSOLogin(callback.token, callback.csrf);
            ok = (await answer) === true;
        } catch {
            ok = false;
        }

        if (ok) {
            // ホームへは上流が移る。表示はそのまま
            return;
        }
        if (!alive) {
            // 画面はもう無いので、描画を待たずにここで消す
            logInfo('K-283: login leave');
            exitPurge();
        } else if (mine === attempt && state.phase === 'waiting') {
            fail('login');
        }
    };

    const finish = (mine: number, url: string) => {
        if (!alive || mine !== attempt || state.phase !== 'web') {
            return;
        }
        stopLoading();
        logInfo('K-283: login callback');
        update({phase: 'waiting', web: undefined, loading: false});
        const callback = parseLoginCallback(url, props().serverUrl);
        if (callback.kind === 'bad') {
            fail(callback.reason === 'server' ? 'server' : 'login');
            return;
        }
        signIn(mine, callback);
    };

    // 戻りは最初の1回だけ受ける。処理は、部品の出来事から抜けた後
    const acceptCallback = (key: number, url: string) => {
        liveKey = undefined;
        Promise.resolve().then(() => finish(key, url));
    };

    // 部品への答えは同期で返す
    const onShouldStartLoad = (key: number, request: ShouldStartLoadRequest) => {
        if (key !== liveKey) {
            return false;
        }
        const {url} = request;

        // Android は isTopFrame が来ない（最上位を聞いて来る）。iPhone は必ず付くので、無ければ最上位でない
        const isTopFrame = embedDeps.os() === 'android' ? request.isTopFrame !== false : request.isTopFrame;
        const kind = classifyLoginNavigation(url, {isTopFrame, redirectUrl: REDIRECT_URL});
        if (kind === 'callback') {
            acceptCallback(key, url);
        }
        return kind === 'pass';
    };

    // 帯のホスト名と進行の線だけに使う。URL は持たない
    const onProgress = (key: number, url: string, loading = state.loading) => {
        if (key === liveKey) {
            update({loading, host: displayHost(url) ?? state.host});
        }
    };

    // 読み込みの誤り・処理落ち
    const onBroken = (key: number) => {
        if (key === liveKey && state.phase === 'web') {
            stopLoading();
            fail('login');
        }
    };

    // Android は判断の答えが間に合わないと読み込みを始めるので、戻りが読み込みの誤りに来る。失敗した URL は最上位のもの
    const onLoadError = (key: number, url: string) => {
        if (key === liveKey && classifyLoginNavigation(url, {isTopFrame: true, redirectUrl: REDIRECT_URL}) === 'callback') {
            acceptCallback(key, url);
        } else {
            onBroken(key);
        }
    };

    // ほかの消去から呼ぶ。止めてから外し、外れた描画が済んだら解決する
    const drop = (): Promise<void> => {
        if (!alive || state.phase !== 'web') {
            return Promise.resolve();
        }
        stopLoading();
        const done = new Promise<void>((resolve) => {
            dropWaiters.push(resolve);
        });
        fail('login');
        update({drops: state.drops + 1});
        return done;
    };

    const toBrowser = () => {
        if (state.phase !== 'web' && state.phase !== 'error') {
            return;
        }
        if (state.phase === 'web') {
            stopLoading();
        }
        liveKey = undefined;
        logInfo('K-283: login switch');

        // 今までの方式は、残った誤りを自分では消さない
        props().setLoginError('');
        update({phase: 'browser', web: undefined, loading: false, purgeDue: true});
    };

    const retry = () => {
        if (state.phase === 'error') {
            start();
        }
    };

    const mount = () => {
        alive = true;
        start();
        return () => {
            alive = false;
            liveKey = undefined;
            clearTimer();
            if (state.phase === 'web') {
                stopLoading();
                logInfo('K-283: login leave');
                exitPurge();
            } else if (state.purgeDue) {
                exitPurge();
            }
            flushDrops();
        };
    };

    return {
        mount,
        drop,
        flushDrops,
        exitPurge,
        retry,
        toBrowser,
        onShouldStartLoad,
        onProgress,
        onLoadError,
        onBroken,
    };
}

const getStyleSheet = makeStyleSheetFromTheme((theme: Theme) => ({
    flex: {
        flex: 1,
    },
    container: {
        flex: 1,
        backgroundColor: theme.centerChannelBg,
    },
    status: {
        flex: 1,
        paddingHorizontal: 24,
    },
    bar: {
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 44,
        paddingHorizontal: 16,
        borderBottomWidth: 1,
        borderBottomColor: changeOpacity(theme.centerChannelColor, 0.12),
    },
    host: {
        flex: 1,
        marginRight: 12,
        color: changeOpacity(theme.centerChannelColor, 0.72),
        ...typography('Body', 100, 'Regular'),
    },
    button: {
        minHeight: 44,
        justifyContent: 'center',
    },
    buttonText: {
        color: theme.linkColor,
        ...typography('Body', 100, 'SemiBold'),
    },
    web: {
        flex: 1,
        backgroundColor: '#ffffff',
    },
    line: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        height: 3,
        backgroundColor: theme.buttonBg,
    },
}));

const WeaverWebLogin = (componentProps: Props) => {
    const {loginError, theme} = componentProps;
    const intl = useIntl();
    const t = useWeaverMessage();
    const router = useRouter();
    const headerHeight = useDefaultHeaderHeight();
    const insets = useSafeAreaInsets();
    const styles = getStyleSheet(theme);
    const latest = useRef<Props>(componentProps);
    latest.current = componentProps;
    const webRef = useRef<WebView<object>>(null);
    const [snapshot, setSnapshot] = useState<Snapshot>(INITIAL);
    const [controller] = useState(() => createController(latest, webRef, setSnapshot));
    const {phase, web, failure, host, loading, purgeDue, drops} = snapshot;
    const webKey = web?.key;

    useEffect(() => controller.mount(), [controller]);

    // WebView が描画にある間だけ、ほかの消去に外してもらえるようにする
    useEffect(() => {
        if (webKey === undefined) {
            return undefined;
        }
        return registerEmbed({drop: controller.drop});
    }, [controller, webKey]);

    // WebView を外した描画の後で、出口の消去を頼む
    useEffect(() => {
        if (purgeDue) {
            controller.exitPurge();
        }
    }, [controller, purgeDue]);

    useEffect(() => {
        controller.flushDrops();
    }, [controller, drops]);

    if (phase === 'browser') {
        return <SSOAuthentication {...componentProps}/>;
    }

    if (phase === 'preparing' || phase === 'waiting') {
        return (
            <View style={styles.status}>
                {phase === 'preparing' ? <AuthRedirect theme={theme}/> : <AuthSuccess theme={theme}/>}
            </View>
        );
    }

    const failureMessage = failure === 'server' ?
        intl.formatMessage({
            id: 'mobile.oauth.server_mismatch',
            defaultMessage: 'Login failed: Unable to complete authentication with this server. Please try again.',
        }) :
        intl.formatMessage({
            id: 'mobile.oauth.failed_to_login',
            defaultMessage: 'Your login attempt failed. Please try again.',
        });

    // ヘッダーは画面に重なる。出る条件は上流の useNavigationHeader と同じ。上の安全域は親が持つ。
    // Android の見出しはタブレットでも同じ高さ（小さい値を使うと、帯が見出しの下に入って押せなくなる）
    const isAndroid = embedDeps.os() === 'android';
    const headerSpace = isAndroid ? ViewConstants.DEFAULT_HEADER_HEIGHT : headerHeight - insets.top;
    const paddingTop = router.canGoBack() ? headerSpace : 0;

    const webView = web && (
        <WebView<object>
            key={web.key}
            ref={webRef}
            source={{uri: web.uri}}
            originWhitelist={ORIGIN_WHITELIST}
            onShouldStartLoadWithRequest={(request) => controller.onShouldStartLoad(web.key, request)}
            applicationNameForUserAgent={USER_AGENT}
            onLoadStart={(event) => controller.onProgress(web.key, event.nativeEvent.url, true)}
            onLoadEnd={(event) => controller.onProgress(web.key, event.nativeEvent.url, false)}
            onNavigationStateChange={(navigation) => controller.onProgress(web.key, navigation.url)}
            onError={(event) => controller.onLoadError(web.key, event.nativeEvent.url)}
            onContentProcessDidTerminate={() => controller.onBroken(web.key)}
            onRenderProcessGone={() => controller.onBroken(web.key)}
            style={styles.web}
        />
    );

    return (
        <View style={[styles.container, {paddingTop}]}>
            <View style={styles.bar}>
                <Text
                    numberOfLines={1}
                    ellipsizeMode='head'
                    style={styles.host}
                >
                    {host}
                </Text>
                <TouchableOpacity
                    accessibilityRole='button'
                    onPress={controller.toBrowser}
                    style={styles.button}
                >
                    <Text style={styles.buttonText}>{t('weaver.login.browser')}</Text>
                </TouchableOpacity>
            </View>
            {webView ? (
                <View style={styles.flex}>
                    {/* Android はキーボードで画面が縮まない（edge-to-edge）。埋め込みと同じ部品で縮める */}
                    {isAndroid ? (
                        <KeyboardAvoidingView
                            behavior='padding'
                            automaticOffset={true}
                            style={styles.flex}
                        >
                            {webView}
                        </KeyboardAvoidingView>
                    ) : webView}
                    {loading && <View style={styles.line}/>}
                </View>
            ) : (
                <View style={styles.status}>
                    <AuthError
                        error={loginError || failureMessage}
                        retry={controller.retry}
                        theme={theme}
                    />
                </View>
            )}
        </View>
    );
};

export default WeaverWebLogin;
