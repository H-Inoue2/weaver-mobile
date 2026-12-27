// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 診断ビルド（使い捨て。main に入れない）。設計: K279_R3R4_詳細設計書 §1。
// 確かめること: DG-1（ビルドと表示）・DG-3（ログインの保たれ方）・DG-4（作り直し）・DG-5（添付）・DG-6（キーボード）・DG-7（3つ開く）・DG-8（消去）・DG-9（行き先の区分）。
// 埋め込みの設定は §3.1 と同じ。知らせ・消去の本体は入れない（ボタンで部品の口を直接呼ぶ）。行き先の区分は数えるだけで、止めない。
// 数は端末全体の置き場に積み上げ、0 に戻さない。URL・クッキーの名前と値は、数の欄にも記録にも出さない（件数と画面の区分だけ）。

import CookieManager from '@preeternal/react-native-cookie-manager';
import {nativeApplicationVersion, nativeBuildVersion} from 'expo-application';
import React, {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {AppState, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {URL} from 'react-native-url-polyfill';
import {WebView} from 'react-native-webview';

import {storeGlobal} from '@actions/app/global';
import {Screens} from '@constants';
import {useServerUrl} from '@context/server';
import {useTheme} from '@context/theme';
import {queryGlobalValue} from '@queries/app/global';
import {navigateBack, navigateToScreen} from '@screens/navigation';
import {logWarning} from '@utils/log';

const URL_KEY = 'weaver_diag_redmine_url';
const COUNTERS_KEY = 'weaver_diag_counters';
const WEBVIEW_VERSION: string = require('react-native-webview/package.json').version;
const USER_AGENT = `WeaverMobile/${nativeApplicationVersion ?? '0'}`;
const CF_SUFFIX = '.cloudflareaccess.com';

type Slot = 'tab1' | 'tab2' | 'overlay';

// 14.0.1 の型の宣言も `class WebView<P = undefined>` のままで、型引数を書かないと属性が never になる（行1の「型=回避」）
type Web = WebView<object>;
const TYPE_NOTE = '回避';
const SLOT_NAME: Record<Slot, string> = {tab1: 'タブ1', tab2: 'タブ2', overlay: '重ね'};

// 起動をまたいで積み上げる値
const INITIAL_COUNTERS = {
    tab1: 0,
    tab2: 0,
    overlay: 0,
    remade: 0,
    remakePressed: 0,
    loadStart: 0,
    loadEnd: 0,
    loadError: 0,
    crash: 0,
    countPressed: 0,
    lastCount: '-',
    purgePressed: 0,
    lastPurge: '-',
    memoryWarning: 0,

    // 行き先の区分の数（最上位／枠）
    topEmbed: 0,
    topCf: 0,
    topApp: 0,
    topBrowser: 0,
    topBlock: 0,
    frameOk: 0,
    frameEmbed: 0,
    frameCf: 0,
    frameBlock: 0,
};
type Counters = typeof INITIAL_COUNTERS;
type NumberKey = {[K in keyof Counters]: Counters[K] extends number ? K : never}[keyof Counters];

type DiagState = {
    ready: boolean;
    base: string;
    counters: Counters;

    // 以下は、この起動の中だけの値
    opened: boolean; // タブの埋め込みを描くか。起動ごとに偽から（［開く］を押す前に［数える］を押せるようにする）
    generation: number;
    purging: boolean;
    open: number;
    firstPage: string;
    lastPage: string;
};

let state: DiagState = {
    ready: false,
    base: '',
    counters: INITIAL_COUNTERS,
    opened: false,
    generation: 0,
    purging: false,
    open: 0,
    firstPage: '-',
    lastPage: '-',
};
const listeners = new Set<() => void>();
const mountedSlots = new Set<Slot>();
let initStarted = false;
let writing: Promise<unknown> = Promise.resolve();

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};
const getSnapshot = () => state;

const update = (patch: Partial<DiagState>) => {
    state = {...state, ...patch};
    listeners.forEach((l) => l());
};

// 書き込みは順に1本ずつ（同じ鍵の作成が重ならないようにする）
const save = (key: string, value: unknown) => {
    writing = writing.then(() => storeGlobal(key, value)).catch(() => logWarning('K-279 diag: save failed'));
};

const updateCounters = (patch: (c: Counters) => Partial<Counters>) => {
    const counters = {...state.counters, ...patch(state.counters)};
    update({counters});
    save(COUNTERS_KEY, counters);
};

const bump = (key: NumberKey) => updateCounters((c) => ({[key]: c[key] + 1}));

const readGlobal = async (key: string) => {
    const records = await queryGlobalValue(key)?.fetch();
    return records?.[0]?.value;
};

// 保存してある数を読んでから埋め込みを作る（読む前に数えると、積み上げた数を上書きする）
const init = async () => {
    if (initStarted) {
        return;
    }
    initStarted = true;
    let counters = INITIAL_COUNTERS;
    let base = '';
    try {
        counters = {...INITIAL_COUNTERS, ...(await readGlobal(COUNTERS_KEY) as Partial<Counters> | undefined)};
        base = (await readGlobal(URL_KEY) as string | undefined) ?? '';
    } catch {
        logWarning('K-279 diag: load failed');
    }
    update({ready: true, counters, base});
    AppState.addEventListener('memoryWarning', () => bump('memoryWarning'));
};

const useDiag = () => {
    useEffect(() => {
        init();
    }, []);
    return useSyncExternalStore(subscribe, getSnapshot);
};

const normalizeBase = (text: string) => {
    try {
        const u = new URL(text.trim());
        if (u.protocol !== 'https:' || !u.hostname || u.username || u.password || u.search || u.hash) {
            return undefined;
        }
        return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
    } catch {
        return undefined;
    }
};

// 画面の区分だけを返す（URL は出さない）
const pageKind = (url: string, base: string) => {
    try {
        const u = new URL(url);
        const b = new URL(base);
        if (u.hostname.endsWith(CF_SUFFIX)) {
            return '入口の確認';
        }
        const loginPath = `${b.pathname.replace(/\/+$/, '')}/login`;
        return u.host === b.host && u.pathname === loginPath ? 'ログイン画面' : 'それ以外';
    } catch {
        return '不明';
    }
};

type NavKind = 'embed' | 'cf' | 'frame_ok' | 'app' | 'browser' | 'block';

// 詳細設計 §4.2 の写し（診断の中だけ）。上から順に最初に当たったもの。app と browser は最上位だけ（枠は block に数える）
const classifyNavigation = (url: string, base: string, serverUrl: string, isTop: boolean): NavKind => {
    try {
        const u = new URL(url);
        const b = new URL(base);
        const https = u.protocol === 'https:';
        const plain = https && !u.username && !u.password;
        const basePath = b.pathname.replace(/\/+$/, '');
        if (plain && u.host === b.host && (u.pathname === basePath || u.pathname.startsWith(`${basePath}/`))) {
            return 'embed';
        }
        if (plain && !u.port && u.hostname.endsWith(CF_SUFFIX) && u.hostname.length > CF_SUFFIX.length) {
            return 'cf';
        }
        if (!isTop) {
            const about = u.protocol === 'about:' && (u.pathname === 'blank' || u.pathname === 'srcdoc');
            return about || u.protocol === 'blob:' ? 'frame_ok' : 'block';
        }
        if (u.protocol === 'mattermost:' || u.protocol === 'weaver:' || (https && u.host === new URL(serverUrl).host)) {
            return 'app';
        }
        return https || u.protocol === 'http:' ? 'browser' : 'block';
    } catch {
        return 'block';
    }
};

const TOP_KEYS: Record<NavKind, NumberKey> = {embed: 'topEmbed', cf: 'topCf', frame_ok: 'topBlock', app: 'topApp', browser: 'topBrowser', block: 'topBlock'};
const FRAME_KEYS: Record<NavKind, NumberKey> = {embed: 'frameEmbed', cf: 'frameCf', frame_ok: 'frameOk', app: 'frameBlock', browser: 'frameBlock', block: 'frameBlock'};

const notePage = (slot: Slot, url: string, base: string) => {
    const kind = pageKind(url, base);
    update({
        firstPage: state.firstPage === '-' ? kind : state.firstPage,
        lastPage: `${SLOT_NAME[slot]} ${kind}`,
    });
};

const noteMount = (slot: Slot) => {
    // 「作り直し」は、この起動でもう作ったタブの埋め込みを、もう一度作ったときだけ数える
    const remade = slot !== 'overlay' && mountedSlots.has(slot);
    mountedSlots.add(slot);
    update({open: state.open + 1});
    updateCounters((c) => ({[slot]: c[slot] + 1, remade: c.remade + (remade ? 1 : 0)}));
};

const noteUnmount = () => update({open: state.open - 1});

// わざと作り直すとき（開く・作り直す・URL の打ち直し）は、「タブの作り直し」に数えない
const forgetTabMounts = () => {
    mountedSlots.delete('tab1');
    mountedSlots.delete('tab2');
};

const openEmbeds = () => {
    if (!state.opened) {
        forgetTabMounts();
        update({opened: true});
    }
};

const remakeEmbeds = () => {
    forgetTabMounts();
    bump('remakePressed');
    update({opened: true, generation: state.generation + 1});
};

const now = () => new Date().toTimeString().slice(0, 8);

const countCookies = async () => Object.keys(await CookieManager.getAll(true)).length;

const runCount = async () => {
    let result;
    try {
        result = `${await countCookies()}件`;
    } catch {
        result = 'エラー';
    }
    updateCounters((c) => ({countPressed: c.countPressed + 1, lastCount: `${result}（${now()}）`}));
};

// 埋め込みを外した後に呼ぶ（製品の消去の順 §6.2 の②〜④と同じ）
const runPurge = async () => {
    let result;
    try {
        const before = await countCookies();
        await CookieManager.clearAll(true);
        const after = await countCookies();
        result = `前${before}・後${after}・${after === 0 ? 'ok' : 'ng'}・開いている埋め込み${state.open}`;
    } catch {
        result = 'ng（エラー）';
    }
    updateCounters((c) => ({purgePressed: c.purgePressed + 1, lastPurge: `${result}（${now()}）`}));
};

const styles = StyleSheet.create({
    flex: {flex: 1},
    log: {paddingHorizontal: 8, paddingVertical: 4},
    logText: {fontSize: 11, lineHeight: 15},
    row: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 4},
    button: {borderWidth: 1, borderRadius: 4, margin: 3, paddingHorizontal: 10, minHeight: 36, justifyContent: 'center'},
    buttonText: {fontSize: 13},
    input: {flex: 1, borderWidth: 1, borderRadius: 4, margin: 3, paddingHorizontal: 8, minHeight: 36, fontSize: 13},
    web: {flex: 1, backgroundColor: '#ffffff'},
    hidden: {opacity: 0},
});

type ButtonProps = {
    label: string;
    theme: Theme;
    onPress: () => void;
};

function DiagButton({label, theme, onPress}: ButtonProps) {
    return (
        <TouchableOpacity
            accessibilityRole='button'
            onPress={onPress}
            style={[styles.button, {borderColor: theme.centerChannelColor}]}
        >
            <Text style={[styles.buttonText, {color: theme.centerChannelColor}]}>{label}</Text>
        </TouchableOpacity>
    );
}

function LogPanel({diag, theme}: {diag: DiagState; theme: Theme}) {
    const c = diag.counters;
    const lines = [
        `1 部品 ${WEBVIEW_VERSION} ／ ${Platform.OS} ${Platform.Version} ／ アプリ ${nativeApplicationVersion}（${nativeBuildVersion}） ／ 型=${TYPE_NOTE}`,
        `2 作った タブ1=${c.tab1} タブ2=${c.tab2} 重ね=${c.overlay} ／ タブの作り直し=${c.remade} ／ 作り直す=${c.remakePressed}`,
        `3 読込 始=${c.loadStart} 終=${c.loadEnd} 失敗=${c.loadError} ／ 処理落ち=${c.crash}`,
        `4 最初の画面=${diag.firstPage} ／ 直近=${diag.lastPage}`,
        `5 数える ${c.countPressed}回 ／ 直近 ${c.lastCount}`,
        `6 消す ${c.purgePressed}回 ／ 直近 ${c.lastPurge}`,
        `7 メモリ警告=${c.memoryWarning}`,
        `8 開いている埋め込み=${diag.open}`,
        `9 最上位 embed=${c.topEmbed} cf=${c.topCf} app=${c.topApp} browser=${c.topBrowser} block=${c.topBlock} ／ 枠 frame_ok=${c.frameOk} embed=${c.frameEmbed} cf=${c.frameCf} block=${c.frameBlock}`,
    ];
    return (
        <View style={styles.log}>
            {lines.map((line) => (
                <Text
                    key={line.charAt(0)}
                    allowFontScaling={false}
                    style={[styles.logText, {color: theme.centerChannelColor}]}
                >
                    {line}
                </Text>
            ))}
        </View>
    );
}

type DiagWebViewProps = {
    slot: Slot;
    base: string;
    path: string;
    webRef: React.RefObject<Web | null>;
};

// 埋め込み1つ。設定は詳細設計 §3.1（差は source だけ）
function DiagWebView({slot, base, path, webRef}: DiagWebViewProps) {
    const [uri, setUri] = useState(`${base}${path}`);
    const serverUrl = useServerUrl();

    useEffect(() => {
        noteMount(slot);
        return noteUnmount;
    }, [slot]);

    const onOpenWindow = useCallback((event: {nativeEvent: {targetUrl: string}}) => {
        const {targetUrl} = event.nativeEvent;
        if (targetUrl === uri) {
            webRef.current?.reload();
        } else {
            setUri(targetUrl);
        }
    }, [uri, webRef]);

    // 数えるだけで、止めない。別タブの操作（onOpenWindow）の行き先も、差し替えた後の読み込みでここを通る
    const onShouldStartLoad = useCallback((request: {url: string; isTopFrame?: boolean}) => {
        const isTop = request.isTopFrame !== false;
        const kind = classifyNavigation(request.url, base, serverUrl, isTop);
        bump((isTop ? TOP_KEYS : FRAME_KEYS)[kind]);
        return true;
    }, [base, serverUrl]);

    return (
        <WebView<object>
            ref={webRef}
            source={{uri}}
            originWhitelist={['*']}
            onShouldStartLoadWithRequest={onShouldStartLoad}
            onOpenWindow={onOpenWindow}
            setSupportMultipleWindows={true}
            applicationNameForUserAgent={USER_AGENT}
            allowsBackForwardNavigationGestures={true}
            onLoadStart={() => bump('loadStart')}
            onLoad={(event) => {
                bump('loadEnd');
                notePage(slot, event.nativeEvent.url, base);
            }}
            onError={() => bump('loadError')}
            onContentProcessDidTerminate={() => {
                bump('crash');
                webRef.current?.reload();
            }}
            onRenderProcessGone={() => bump('crash')}
            style={styles.web}
        />
    );
}

export function K279DiagTabScreen() {
    const theme = useTheme();
    const diag = useDiag();
    const [hasSecond, setHasSecond] = useState(false);
    const [selected, setSelected] = useState<'tab1' | 'tab2'>('tab1');
    const [editing, setEditing] = useState(false);
    const [text, setText] = useState('');
    const tab1Ref = useRef<Web>(null);
    const tab2Ref = useRef<Web>(null);
    const {base, ready} = diag;

    const saveUrl = () => {
        const next = normalizeBase(text);
        if (next) {
            forgetTabMounts();
            update({base: next});
            save(URL_KEY, next);
            setEditing(false);
        }
    };

    // 全部の埋め込みの読み込みを止めて外し、描き終わった後（下の useEffect）に消す
    const purge = () => {
        if (state.purging) {
            return;
        }
        for (const ref of [tab1Ref, tab2Ref]) {
            try {
                ref.current?.stopLoading();
            } catch {
                logWarning('K-279 diag: stopLoading failed');
            }
        }
        update({opened: false, purging: true});
    };

    // 重ね画面は全面を覆うので、ここ（タブ）の［消す］を押すときは開いていない
    useEffect(() => {
        if (diag.purging) {
            runPurge().finally(() => update({purging: false}));
        }
    }, [diag.purging]);

    const showSecond = () => {
        setHasSecond(true);
        setSelected('tab2');
    };

    const slots = [
        {slot: 'tab1' as const, path: '/weaver_workflow', webRef: tab1Ref},
        ...(hasSecond ? [{slot: 'tab2' as const, path: '/calendar', webRef: tab2Ref}] : []),
    ];

    return (
        <SafeAreaView
            edges={['top', 'left', 'right']}
            style={[styles.flex, {backgroundColor: theme.centerChannelBg}]}
        >
            <LogPanel
                diag={diag}
                theme={theme}
            />
            {ready && (editing || !base) && (
                <View style={styles.row}>
                    <TextInput
                        value={text}
                        onChangeText={setText}
                        placeholder='Redmine の土台の URL（https://…）'
                        placeholderTextColor={theme.centerChannelColor}
                        autoCapitalize='none'
                        autoCorrect={false}
                        keyboardType='url'
                        style={[styles.input, {color: theme.centerChannelColor, borderColor: theme.centerChannelColor}]}
                    />
                    <DiagButton
                        label='保存'
                        theme={theme}
                        onPress={saveUrl}
                    />
                </View>
            )}
            {Boolean(base) && (
                <View style={styles.row}>
                    <DiagButton
                        label='開く'
                        theme={theme}
                        onPress={openEmbeds}
                    />
                    <DiagButton
                        label='数える'
                        theme={theme}
                        onPress={runCount}
                    />
                    <DiagButton
                        label='消す'
                        theme={theme}
                        onPress={purge}
                    />
                    <DiagButton
                        label='重ね画面'
                        theme={theme}
                        onPress={() => navigateToScreen(Screens.WEAVER_EMBED)}
                    />
                    {hasSecond ? (
                        <DiagButton
                            label={selected === 'tab1' ? 'タブ2へ' : 'タブ1へ'}
                            theme={theme}
                            onPress={() => setSelected(selected === 'tab1' ? 'tab2' : 'tab1')}
                        />
                    ) : (
                        <DiagButton
                            label='2つ目'
                            theme={theme}
                            onPress={showSecond}
                        />
                    )}
                    <DiagButton
                        label='作り直す'
                        theme={theme}
                        onPress={remakeEmbeds}
                    />
                    <DiagButton
                        label='URL'
                        theme={theme}
                        onPress={() => {
                            setText(base);
                            setEditing(!editing);
                        }}
                    />
                </View>
            )}
            <View style={styles.flex}>
                {diag.opened && Boolean(base) && slots.map(({slot, path, webRef}) => (
                    <View
                        key={`${slot}:${base}:${diag.generation}`}
                        style={[StyleSheet.absoluteFill, slot !== selected && styles.hidden]}
                        pointerEvents={slot === selected ? 'auto' : 'none'}
                        accessibilityElementsHidden={slot !== selected}
                        importantForAccessibility={slot === selected ? 'auto' : 'no-hide-descendants'}
                    >
                        <DiagWebView
                            slot={slot}
                            base={base}
                            path={path}
                            webRef={webRef}
                        />
                    </View>
                ))}
            </View>
        </SafeAreaView>
    );
}

export function K279DiagOverlayScreen() {
    const theme = useTheme();
    const diag = useDiag();
    const webRef = useRef<Web>(null);

    return (
        <SafeAreaView style={[styles.flex, {backgroundColor: theme.centerChannelBg}]}>
            <View style={styles.row}>
                <DiagButton
                    label='閉じる'
                    theme={theme}
                    onPress={navigateBack}
                />
            </View>
            <LogPanel
                diag={diag}
                theme={theme}
            />
            {Boolean(diag.base) && (
                <DiagWebView
                    slot='overlay'
                    base={diag.base}
                    path='/weaver_workflow'
                    webRef={webRef}
                />
            )}
        </SafeAreaView>
    );
}
