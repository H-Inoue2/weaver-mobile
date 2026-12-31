// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 埋め込みの部品（詳細設計 §2.2〜§2.4・§3・§4・§5・§6.4。危険領域）。
// 状態と出来事の扱いは createController が持つ（部品の出来事は続けて来るので、React の描画を待たずに判定する）。
// 許可の外の画面を見せない・偽の知らせを受けない・前の人の画面を見せない・消しきる前に作らない。

import {nativeApplicationVersion} from 'expo-application';
import React, {forwardRef, useEffect, useImperativeHandle, useRef, useState, type RefObject} from 'react';
import {useIntl, type IntlShape} from 'react-intl';
import {ActivityIndicator, StyleSheet, Text, View} from 'react-native';
import {KeyboardAvoidingView} from 'react-native-keyboard-controller';
import {WebView} from 'react-native-webview';

import {SNACK_BAR_TYPE} from '@constants/snack_bar';
import {logWarning} from '@utils/log';
import {showSnackBar} from '@utils/snack_bar';
import {tryOpenURL} from '@utils/url';

import {openInAppBrowser} from '../in_app_browser';
import {useWeaverMessage, getWeaverMessage} from '../messages';

import {embedDeps} from './deps';
import {useEmbedPalette} from './embed_palette';
import {getHomeState, subscribeHome} from './home_store';
import InfoPanel from './info_panel';
import {handleAppLink} from './open';
import {ensureClean, purgeAll, registerEmbed} from './purge';
import {
    classifyNavigation,
    CRASH_WINDOW_MS,
    evaluateIdentity,
    HOP_WAIT_MS,
    isAccessPath,
    isTrustedSender,
    MISMATCH_LIMIT,
    navLogLine,
    parseEmbedMessage,
    titleForPath,
    type DoneKind,
    type EmbedPhase,
    type NavAction,
    type NavAfter,
    type NavClass,
} from './rules';

import type {
    ShouldStartLoadRequest,
    WebViewErrorEvent,
    WebViewMessageEvent,
    WebViewNavigation,
    WebViewNavigationEvent,
    WebViewOpenWindowEvent,
} from 'react-native-webview/lib/WebViewTypes';

export type EmbedViewRef = {
    reload: () => void;
    goBack: () => void;
    loadUrl: (url: string) => void;
    currentUrl: () => string;
    syncTheme: () => void; // K-289 §5.8: 作った時の明暗が今のテーマと違うときだけ作り直す（前に出た時に頼まれる）
};

type Props = {
    serverUrl: string;
    baseUrl: string;
    initialUrl: string;
    kind: 'overlay' | 'tab';
    onDone?: (kind: DoneKind) => void;
    onTitle?: (title: 'workflow' | 'calendar' | 'weaver') => void;
    onCanGoBack?: (canGoBack: boolean) => void;
    onPhase?: (phase: EmbedPhase) => void;
    isShown?: () => boolean; // 隠れていても生きる埋め込み（タブ）が、今見えているか（D-102）
};

type Latest = Props & {intl: IntlShape; dark: boolean}; // dark＝いまのテーマの明暗（embed_palette）

type Web = {key: number; uri: string; dark: boolean}; // dark＝この WebView を作った時の明暗（名乗りに使う。作った時のまま変えない）

type Snapshot = {
    phase: EmbedPhase;
    web?: Web;
    loading: boolean; // 2回目以降の読み込み中（帯の下の線）
    drops: number;
};

const INITIAL: Snapshot = {phase: 'checking', loading: false, drops: 0};
export const ORIGIN_WHITELIST = ['*'];

// K-289 FR-07: 先頭の WeaverUI/1 が「新しいアプリ」の目印（サーバーが予約リンクを出し分ける）。末尾は今までと同じ
export const USER_AGENT = `WeaverUI/1 WeaverMobile/${nativeApplicationVersion ?? '0'}`;

// K-289 v0.3 §4.4: テーマが暗いときだけ、先頭に WeaverTheme/dark を付ける（サーバーが暗い CSS を出す目印）。ログインは USER_AGENT のまま（I-7）
export const embedUserAgent = (dark: boolean) => (dark ? `WeaverTheme/dark ${USER_AGENT}` : USER_AGENT);
const SLOW_MS = 1000;
const RETRY_GUARD_MS = 1000;

// Android で、知らせに付く URL の形をその起動で1回だけ記録する（DG-2）
let formLogged = false;

const logMessageForm = (url: string | undefined) => {
    if (formLogged) {
        return;
    }
    formLogged = true;
    let form = 'none';
    if (url) {
        form = (/^[a-z]+:\/\/[^/]+\/?$/i).test(url) ? 'origin' : 'full';
    }
    logWarning(`K-279: message form=${form}`);
};

// 中身が見えない状態。この間は「戻れる」を下げる（D-103）
const hidesPage = (phase: EmbedPhase) => phase === 'checking' || phase === 'offline' || phase === 'covering' || phase === 'blocked';

const within = (times: number[], now: number) => [...times.filter((t) => now - t < CRASH_WINDOW_MS), now];

function createController(latest: RefObject<Latest>, webRef: RefObject<WebView<object> | null>, render: (snapshot: Snapshot) => void) {
    let state = INITIAL;
    let alive = false;
    let epoch = 0; // 進めると、待っている「消し終わったら作る」が無効になる
    let keys = 0;
    let coverKey: number | undefined; // 覆ったまま作り直した埋め込み（この読み込みの完了で覆いを外す）
    let lastUrl = latest.current!.initialUrl; // 最後の許可の内（embed）の URL。作り直しに使う
    let pageUrl = lastUrl;
    let pageUserId: number | undefined;
    let serverUserId: number | undefined;
    let guardAt: number[] = [];
    let mismatchAt: number[] = [];
    let crashAt: number | undefined;
    let retriedAt = -Infinity;
    let after: NavAfter = 'other'; // 直前に許した最上位の区分（§21.2）
    const hopUrls = new Set<string>(); // いま続いている段のうち、判断関数が許した URL
    let hopTimer: ReturnType<typeof embedDeps.setTimeout> | undefined;
    let dropWaiters: Array<() => void> = [];
    const rejected = new Set<string>();

    const props = () => latest.current!;

    const update = (patch: Partial<Snapshot>) => {
        state = {...state, ...patch};
        if (alive) {
            render(state);
        }
    };

    const noteCanGoBack = (value: boolean) => props().onCanGoBack?.(value && !hidesPage(state.phase));

    // 見えていない埋め込みは、ほかの画面の上に何も出さない（D-102）
    const isShown = () => props().isShown?.() !== false;

    const setPhase = (phase: EmbedPhase) => {
        if (state.phase !== phase) {
            update({phase});
            if (hidesPage(phase)) {
                noteCanGoBack(false);
            }
            props().onPhase?.(phase);
        }
    };

    const clearHopWait = () => {
        if (hopTimer !== undefined) {
            embedDeps.clearTimeout(hopTimer);
            hopTimer = undefined;
        }
    };

    const removeWeb = () => {
        clearHopWait();
        update({web: undefined, loading: false});
    };

    const createWeb = (uri: string) => {
        clearHopWait();
        after = 'other';
        hopUrls.clear();
        pageUserId = undefined;
        pageUrl = uri;
        noteCanGoBack(false);
        keys += 1;
        if (state.phase === 'covering') {
            coverKey = keys;
        }
        update({web: {key: keys, uri, dark: props().dark}, loading: false});
    };

    const goOffline = () => {
        epoch += 1;
        removeWeb();
        setPhase('offline');
    };

    // 作り直す。覆っている間は覆いを残す
    const recreate = () => {
        if (state.phase !== 'covering') {
            setPhase('loading_first');
        }
        createWeb(lastUrl);
    };

    // 前に出た時に頼まれる。作った時の明暗が今と違うときだけ作り直す。web が無い（確認中・使えない・つながらない）ときは何もしない
    // （次に作る時に新しい名乗りになる）。見ている途中には呼ばれない（入力を失わない。NFR-08・I-6）
    const syncTheme = () => {
        if (state.web && state.web.dark !== props().dark) {
            recreate();
        }
    };

    // 消し終わった（または確かめが済んだ）後の続き
    const resume = (mine: number, ok: boolean) => {
        if (!alive || mine !== epoch) {
            return;
        }
        if (ok) {
            recreate();
        } else {
            removeWeb();
            setPhase('blocked');
        }
    };

    const begin = () => {
        epoch += 1;
        const mine = epoch;
        removeWeb();
        setPhase('checking');
        ensureClean().then((ok) => resume(mine, ok));
    };

    const stopLoading = () => {
        try {
            webRef.current?.stopLoading();
        } catch {
            logWarning('K-279: stop failed');
        }
    };

    const flushDrops = () => {
        const waiters = dropWaiters;
        dropWaiters = [];
        waiters.forEach((resolve) => resolve());
    };

    // 消去から呼ぶ。止めてから外し、外れた描画が済んだら解決する（§3.3）
    const drop = (): Promise<void> => {
        stopLoading();
        if (state.phase === 'offline') {
            return Promise.resolve();
        }
        clearHopWait();
        epoch += 1;
        const mine = epoch;
        if (state.phase !== 'covering' && state.phase !== 'blocked') {
            setPhase('checking');
        }
        const done = new Promise<void>((resolve) => {
            dropWaiters.push(resolve);
        });
        update({web: undefined, loading: false, drops: state.drops + 1});
        ensureClean().then((ok) => resume(mine, ok));
        return done;
    };

    // 本人のずれ: 中身を見せず、消して作り直す（§6.4）
    const cover = () => {
        coverKey = undefined;
        setPhase('covering');
        const now = embedDeps.now();
        mismatchAt = within(mismatchAt, now);
        if (mismatchAt.length >= MISMATCH_LIMIT) {
            logWarning('K-279: mismatch loop');
            epoch += 1;
            removeWeb();
            setPhase('blocked');
            return;
        }
        const mine = epoch;

        // 普通は drop が続きを受け持つ。走っている消去に間に合わなかった時だけ、ここで続ける
        purgeAll('mismatch').then(({ok}) => resume(mine, ok));
    };

    const judge = () => {
        const result = evaluateIdentity({
            phase: state.phase,
            pageUserId,
            serverUserId: getHomeState(props().serverUrl).serverUserId,
        });
        if (result === 'mismatch') {
            cover();
        }
    };

    // 段の続きかどうかを渡さなければ、段の形は外（browser）になる
    const classify = (url: string, isTopFrame: boolean, previous: NavAfter = 'other') => {
        const {baseUrl, serverUrl} = props();
        return classifyNavigation(url, {baseUrl, serverUrl, isTopFrame, after: previous});
    };

    // 同じ行は、知らせの捨てた記録と同じく1回だけ
    const noted = new Set<string>();
    const noteNav = (action: NavAction, navClass: NavClass, url: string, isTopFrame = true) => {
        const {baseUrl, serverUrl} = props();
        const line = navLogLine(action, navClass, url, {baseUrl, serverUrl, isTopFrame});
        if (!noted.has(line)) {
            noted.add(line);
            logWarning(line);
        }
    };

    // 許した最上位を覚える（部品は転送のたびに判断関数を呼ぶ）
    const noteAllowed = (navClass: NavClass, url: string) => {
        if (navClass === 'cf') {
            after = 'cf';
        } else {
            after = navClass === 'access_hop' || isAccessPath(url) ? 'hop' : 'other';
        }
        if (after !== 'hop') {
            hopUrls.clear();
        }
        if (navClass === 'access_hop') {
            hopUrls.add(url);
            noteNav('pass', navClass, url);
        }
    };

    // 埋め込みで開かない行き先の扱い
    const dispatch = (navClass: NavClass, url: string) => {
        if (!isShown()) {
            return;
        }
        if (navClass === 'browser') {
            openInAppBrowser(url, () => tryOpenURL(url));
        } else if (navClass === 'app') {
            const {serverUrl, kind, intl} = props();
            handleAppLink(url, serverUrl, kind, intl);
        }
    };

    // 2段目（§4.3）: 判断を聞かずに始まった許可の外の読み込みは、止めて隠して作り直す
    const guard = (navClass: NavClass, url: string) => {
        stopLoading();
        guardAt = within(guardAt, embedDeps.now()).slice(-MISMATCH_LIMIT);
        dispatch(navClass, url);
        if (guardAt.length >= MISMATCH_LIMIT) {
            logWarning('K-279: nav guard loop');
            goOffline();
            return;
        }
        logWarning('K-279: nav second guard');
        recreate();
    };

    const isStale = (key: number) => state.web?.key !== key;

    // いまの画面の最初の読み込み（覆ったまま作り直した読み込みを含む）の完了を待っている
    const isAwaiting = (key: number) =>
        !isStale(key) && (state.phase === 'loading_first' || (state.phase === 'covering' && coverKey === key));

    // 段で読み込みが終わった: 中身を見せずに次の読み込みを待ち、来なければ「つながりません」（D-110）
    const waitAfterHop = (key: number, navClass: NavClass, url: string) => {
        noteNav('wait', navClass, url);
        const expire = () => {
            hopTimer = undefined;
            if (isAwaiting(key)) {
                noteNav('timeout', navClass, url);
                goOffline();
            }
        };
        hopTimer = embedDeps.setTimeout(expire, HOP_WAIT_MS);
    };

    const reject = (reason: string) => {
        if (!rejected.has(reason)) {
            rejected.add(reason);
            logWarning(`K-279: message rejected ${reason}`);
        }
    };

    const onLoadStart = (key: number, event: WebViewNavigationEvent) => {
        if (isStale(key)) {
            return;
        }
        clearHopWait();
        const {url, canGoBack} = event.nativeEvent;
        noteCanGoBack(canGoBack);

        // 段: 通る間は中身を見せない。作り直しや［ブラウザで開く］に使う URL には覚えない
        if (hopUrls.has(url)) {
            if (state.phase === 'shown') {
                setPhase('loading_first');
            }
            return;
        }
        const navClass = classify(url, true);
        if (navClass !== 'embed' && navClass !== 'cf') {
            guard(navClass, url);
            return;
        }
        // 土台のホストの段も覚えない（§21.2）
        const baseHop = navClass === 'embed' && isAccessPath(url);
        if (!baseHop) {
            if (navClass === 'embed') {
                lastUrl = url;
            }
            pageUrl = url;
        }
        // Android の onLoadStart は、ページ内の移動（history の書き換え）でも来て、完了が来ないことがある（loading は false）
        if (state.phase === 'shown' && event.nativeEvent.loading !== false) {
            update({loading: true});
        }
    };

    const onLoadEnd = (key: number, event: WebViewNavigationEvent | WebViewErrorEvent) => {
        if (isStale(key)) {
            return;
        }
        clearHopWait();
        const {url, canGoBack} = event.nativeEvent;

        // 見せるのも覆いを外すのも、完了の URL が embed・cf の時だけ（D-108）
        const navClass = classify(url, true, 'hop');
        if (navClass !== 'embed' && navClass !== 'cf') {
            if (isAwaiting(key)) {
                waitAfterHop(key, navClass, url);
            }
            noteCanGoBack(canGoBack);
            return;
        }
        const uncovered = state.phase === 'covering' && coverKey === key;
        if (state.phase === 'loading_first' || uncovered) {
            setPhase('shown');
        }
        if (state.phase === 'shown') {
            update({loading: false});
            props().onTitle?.(titleForPath(url, props().baseUrl));
        }
        noteCanGoBack(canGoBack); // 覆いを外した後に伝える
        if (uncovered) {
            judge(); // 覆っている間に覚えた番号を照合する（D-96）
        }
    };

    const onError = (key: number) => {
        if (!isStale(key)) {
            goOffline();
        }
    };

    const onNavigationStateChange = (key: number, navigation: WebViewNavigation) => {
        if (!isStale(key)) {
            noteCanGoBack(navigation.canGoBack);
        }
    };

    // 処理落ち（§2.4）: 続けて2回目は「つながらない」
    const onProcessGone = (key: number) => {
        if (isStale(key)) {
            return;
        }
        const now = embedDeps.now();
        const again = crashAt !== undefined && now - crashAt < CRASH_WINDOW_MS;
        crashAt = now;
        logWarning('K-279: webview gone');
        if (again) {
            goOffline();
            return;
        }
        recreate();
        if (isShown()) {
            showSnackBar({
                barType: SNACK_BAR_TYPE.PLUGIN_TOAST,
                customMessage: getWeaverMessage(props().intl.locale, 'weaver.embed.reloaded'),
            });
        }
    };

    const onMessage = (key: number, event: WebViewMessageEvent) => {
        if (isStale(key)) {
            return;
        }
        const {data, url} = event.nativeEvent;
        const os = embedDeps.os();
        if (os === 'android') {
            logMessageForm(url);
        }
        if (!isTrustedSender(url, props().baseUrl, os)) {
            reject('bad_sender');
            return;
        }
        const message = parseEmbedMessage(data);
        if (!message.ok) {
            reject(message.reason);
            return;
        }
        if (message.type === 'ready') {
            if (state.phase === 'loading_first' || state.phase === 'shown') {
                pageUserId = message.userId;
                judge();
            } else if (state.phase === 'covering' && coverKey === key) {
                pageUserId = message.userId;
            }
        } else if (state.phase === 'shown') {
            props().onDone?.(message.kind);
        }
    };

    const onShouldStartLoad = (key: number, request: ShouldStartLoadRequest) => {
        // Android は最上位だけを聞いて来る（isTopFrame が無いことがある）
        const isTopFrame = request.isTopFrame !== false;
        const navClass = classify(request.url, isTopFrame, after);
        if (navClass === 'embed' || navClass === 'cf' || navClass === 'frame_ok' || navClass === 'access_hop') {
            if (isTopFrame && !isStale(key)) {
                noteAllowed(navClass, request.url);
            }
            return true;
        }
        noteNav('refuse', navClass, request.url, isTopFrame);

        // 部品への答えを先に返してから、外へ開く
        Promise.resolve().then(() => {
            dispatch(navClass, request.url);

            // 断った読み込みは完了が来ないので、最初の読み込みのままにしない（D-111）
            if (isTopFrame && isAwaiting(key)) {
                goOffline();
            }
        });
        return false;
    };

    const reload = () => {
        if (state.web) {
            webRef.current?.reload();
        } else if (state.phase === 'offline') {
            begin();
        }
    };

    const loadUrl = (url: string) => {
        const navClass = classify(url, true);
        if (navClass !== 'embed' && navClass !== 'cf') {
            dispatch(navClass, url);
            return;
        }
        if (!state.web) {
            return;
        }
        if (url === pageUrl) {
            webRef.current?.reload();
        } else if (url === state.web.uri) {
            // 部品は同じ source を読み直さないので作り直す
            createWeb(url);
        } else {
            pageUrl = url;
            update({web: {key: state.web.key, uri: url, dark: state.web.dark}});
        }
    };

    const onOpenWindow = (event: WebViewOpenWindowEvent) => loadUrl(event.nativeEvent.targetUrl);

    // ［もう一度］。押した後しばらくは2回目を受けない
    const retry = () => {
        const now = embedDeps.now();
        if (now - retriedAt < RETRY_GUARD_MS) {
            return;
        }
        retriedAt = now;
        if (state.phase === 'offline') {
            begin();
            return;
        }
        const mine = epoch;

        // 消去をやり直す。普通は drop が続きを受け持つ
        purgeAll('retry').then(({ok}) => resume(mine, ok));
    };

    const mount = () => {
        alive = true;
        noteCanGoBack(false); // 作り直した部品に、前の「戻れる」を残さない
        const {serverUrl} = props();
        const unregister = registerEmbed({drop});
        serverUserId = getHomeState(serverUrl).serverUserId;
        const unsubscribe = subscribeHome(serverUrl, (home) => {
            if (home.serverUserId !== serverUserId) {
                serverUserId = home.serverUserId;
                judge();
            }
        });
        begin();
        return () => {
            alive = false;
            epoch += 1;
            clearHopWait();
            unsubscribe();
            unregister();
            flushDrops();
        };
    };

    return {
        mount,
        flushDrops,
        reload,
        loadUrl,
        goBack: () => webRef.current?.goBack(),
        currentUrl: () => pageUrl,
        syncTheme,
        retry,
        onLoadStart,
        onLoadEnd,
        onError,
        onNavigationStateChange,
        onProcessGone,
        onMessage,
        onShouldStartLoad,
        onOpenWindow,
    };
}

const styles = StyleSheet.create({
    flex: {flex: 1},
    web: {flex: 1},
    cover: {...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center'},
    slow: {marginTop: 8},
    line: {position: 'absolute', top: 0, left: 0, right: 0, height: 3},
});

const EmbedView = forwardRef<EmbedViewRef, Props>((componentProps, ref) => {
    const intl = useIntl();
    const t = useWeaverMessage();
    const palette = useEmbedPalette();
    const latest = useRef<Latest>({...componentProps, intl, dark: palette.dark});
    latest.current = {...componentProps, intl, dark: palette.dark};
    const webRef = useRef<WebView<object>>(null);
    const [snapshot, setSnapshot] = useState<Snapshot>(INITIAL);
    const [controller] = useState(() => createController(latest, webRef, setSnapshot));
    const [slow, setSlow] = useState(false);
    const {phase, web, loading, drops} = snapshot;

    useEffect(() => controller.mount(), [controller]);

    // 埋め込みを外した描画が済んだことを、消去へ知らせる
    useEffect(() => {
        controller.flushDrops();
    }, [controller, drops]);

    useEffect(() => {
        setSlow(false);
        if (phase !== 'loading_first') {
            return undefined;
        }
        const showSlow = () => setSlow(true);
        const timer = embedDeps.setTimeout(showSlow, SLOW_MS);
        return () => embedDeps.clearTimeout(timer);
    }, [phase]);

    useImperativeHandle(ref, () => ({
        reload: controller.reload,
        goBack: controller.goBack,
        loadUrl: controller.loadUrl,
        currentUrl: controller.currentUrl,
        syncTheme: controller.syncTheme,
    }), [controller]);

    const webView = web && (
        <WebView<object>
            key={web.key}
            ref={webRef}
            source={{uri: web.uri}}
            originWhitelist={ORIGIN_WHITELIST}
            onShouldStartLoadWithRequest={(request) => controller.onShouldStartLoad(web.key, request)}
            onOpenWindow={controller.onOpenWindow}
            setSupportMultipleWindows={true}
            applicationNameForUserAgent={embedUserAgent(web.dark)}
            allowsBackForwardNavigationGestures={true}
            onMessage={(event) => controller.onMessage(web.key, event)}
            onLoadStart={(event) => controller.onLoadStart(web.key, event)}
            onLoadEnd={(event) => controller.onLoadEnd(web.key, event)}
            onNavigationStateChange={(navigation) => controller.onNavigationStateChange(web.key, navigation)}
            onError={() => controller.onError(web.key)}
            onContentProcessDidTerminate={() => controller.onProcessGone(web.key)}
            onRenderProcessGone={() => controller.onProcessGone(web.key)}
            style={[styles.web, {backgroundColor: palette.page}]}
        />
    );

    return (
        <View style={styles.flex}>
            {/* Android はキーボードで画面が縮まない（edge-to-edge）。ほかの入力の画面と同じ部品で縮める（DG-6） */}
            {webView && embedDeps.os() === 'android' ? (
                <KeyboardAvoidingView
                    behavior='padding'
                    automaticOffset={true}
                    style={styles.flex}
                >
                    {webView}
                </KeyboardAvoidingView>
            ) : webView}
            {phase === 'shown' && loading && <View style={[styles.line, {backgroundColor: palette.accent}]}/>}
            {phase === 'checking' && (
                <View style={[styles.cover, {backgroundColor: palette.page}]}>
                    <ActivityIndicator color={palette.accent}/>
                </View>
            )}
            {phase === 'loading_first' && (
                <View style={[styles.cover, {backgroundColor: palette.page}]}>
                    <ActivityIndicator color={palette.accent}/>
                    {slow && <Text style={[styles.slow, {color: palette.textMuted}]}>{t('weaver.embed.loading')}</Text>}
                </View>
            )}
            {phase === 'offline' && (
                <View style={StyleSheet.absoluteFill}>
                    <InfoPanel
                        icon='alert-circle-outline'
                        title={t('weaver.embed.offline.title')}
                        body={t('weaver.embed.offline.body')}
                        buttonLabel={t('weaver.embed.retry')}
                        onPress={controller.retry}
                    />
                </View>
            )}
            {(phase === 'covering' || phase === 'blocked') && (
                <View style={StyleSheet.absoluteFill}>
                    <InfoPanel
                        icon='lock-outline'
                        title={t('weaver.embed.relogin')}
                        buttonLabel={phase === 'blocked' ? t('weaver.embed.retry') : undefined}
                        onPress={controller.retry}
                    />
                </View>
            )}
        </View>
    );
});

EmbedView.displayName = 'EmbedView';

export default EmbedView;
