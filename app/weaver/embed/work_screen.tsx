// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R4: 下のタブの画面（詳細設計 §2.5・§3.4・§3.6・§10.4）。
// 使えるサーバーでは帯と埋め込み（ワークフロー・カレンダー・カウンセリング〔K-288〕。2つ目以降は最初に選んだ時に作る）。使えないときは説明だけ。

import {useFocusEffect} from 'expo-router';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, StyleSheet, Text, TouchableOpacity, View} from 'react-native';

import {Screens} from '@constants';
import {useServerUrl} from '@context/server';
import {useTheme} from '@context/theme';
import useAndroidHardwareBackHandler from '@hooks/android_back_handler';
import {navigateToHomeTab} from '@screens/navigation';
import {changeOpacity} from '@utils/theme';
import {tryOpenURL} from '@utils/url';

import {openInAppBrowser} from '../in_app_browser';
import {useWeaverMessage} from '../messages';

import EmbedBar from './embed_bar';
import {showEmbedMenu} from './embed_menu';
import EmbedView, {type EmbedViewRef} from './embed_view';
import {useHomeValue} from './home_hook';
import {clearStaleEntry, getHomeState, isUsable, markStaleEntry, refresh} from './home_store';
import InfoPanel from './info_panel';
import {CALENDAR_PATH, COUNSELING_PATH, isWorkflowEntry, WORKFLOW_PATH} from './rules';

type Item = 'workflow' | 'calendar' | 'counseling';

const PATHS: Record<Item, string> = {workflow: WORKFLOW_PATH, calendar: CALENDAR_PATH, counseling: COUNSELING_PATH};

const styles = StyleSheet.create({
    flex: {flex: 1},
    center: {flex: 1, alignItems: 'center', justifyContent: 'center'},
    hidden: {opacity: 0},
    segments: {flex: 1, flexDirection: 'row', justifyContent: 'center', height: '100%'},
    segment: {minHeight: 44, paddingHorizontal: 10, justifyContent: 'center', borderBottomWidth: 3},
    segmentCompact: {flexShrink: 1, paddingHorizontal: 6},
    selected: {fontWeight: 'bold'},
});

// 3つのときだけ: 左右のボタンに重ならないよう、1行のまま縮めて収める（K-288 NFR-03）
const COMPACT_TEXT = {numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.75, maxFontSizeMultiplier: 1.2};

// 両方とも使える・両方とも使えない（権限は Redmine の画面が判断する。D-56）ときは2つ、片方だけならその1つ。
// カウンセリングは使えるときだけ末尾に足す（K-288）
const itemsFor = (workflow: boolean, calendar: boolean, counseling: boolean): Item[] => {
    let items: Item[] = workflow ? ['workflow'] : ['calendar'];
    if (workflow === calendar) {
        items = ['workflow', 'calendar'];
    }
    return counseling ? [...items, 'counseling'] : items;
};

export default function WorkScreen() {
    const serverUrl = useServerUrl();
    const theme = useTheme();
    const t = useWeaverMessage();
    const phase = useHomeValue(serverUrl, (state) => state.phase);
    const baseUrl = useHomeValue(serverUrl, (state) => state.baseUrl);
    const workflow = useHomeValue(serverUrl, (state) => state.workflow);
    const calendar = useHomeValue(serverUrl, (state) => state.calendar);
    const counseling = useHomeValue(serverUrl, (state) => state.counseling);
    const requesting = useHomeValue(serverUrl, (state) => state.requesting);
    const usable = useHomeValue(serverUrl, () => isUsable(serverUrl));

    const [chosen, setChosen] = useState<Item>();
    const [visited, setVisited] = useState<Item[]>([]);
    const [back, setBack] = useState<Partial<Record<Item, boolean>>>({});
    const items = itemsFor(workflow, calendar, counseling);
    const compact = items.length === 3;
    const active = chosen && items.includes(chosen) ? chosen : items[0];

    // 出来事（focus・戻る・メニュー）からは、その時の値を読む
    const views = useRef<Partial<Record<Item, EmbedViewRef | null>>>({});
    const current = useRef({active, back});
    current.current = {active, back};
    const activeView = () => views.current[current.current.active];
    const focused = useRef(false);

    // 完了の後は、入口の画面を開いているときだけ読み直す（入力の途中の画面を消さない）
    const reloadStaleEntry = useCallback(() => {
        const view = views.current[current.current.active];
        const state = getHomeState(serverUrl);
        if (state.staleEntry && state.baseUrl && view && isWorkflowEntry(view.currentUrl(), state.baseUrl)) {
            view.reload();
            clearStaleEntry(serverUrl);
        }
    }, [serverUrl]);

    useFocusEffect(useCallback(() => {
        focused.current = true;
        refresh(serverUrl, 'tab_focus');
        reloadStaleEntry();
        return () => {
            focused.current = false;
        };
    }, [serverUrl, reloadStaleEntry]));

    // 切り替えて見えた項目も、古ければ取り直す（D-104）
    useEffect(() => {
        reloadStaleEntry();
    }, [active, reloadStaleEntry]);

    const onHardwareBack = useCallback(() => {
        if (current.current.back[current.current.active]) {
            views.current[current.current.active]?.goBack();
        } else {
            navigateToHomeTab();
        }
    }, []);
    useAndroidHardwareBackHandler(Screens.WEAVER_WORK, onHardwareBack);

    const onDone = useCallback(() => {
        refresh(serverUrl, 'done');
        markStaleEntry(serverUrl);
    }, [serverUrl]);

    const onMenu = () => {
        showEmbedMenu({
            reloadLabel: t('weaver.embed.reload'),
            browserLabel: t('weaver.embed.open_in_browser'),
            onReload: () => activeView()?.reload(),
            onOpenInBrowser: () => {
                const url = activeView()?.currentUrl();
                if (url) {
                    openInAppBrowser(url, () => tryOpenURL(url));
                }
            },
        });
    };

    const select = (item: Item) => {
        if (item === active) {
            // もう一度押すと、その項目の最初の画面へ
            views.current[item]?.loadUrl(`${baseUrl}${PATHS[item]}`);
            return;
        }
        setVisited((before) => [...new Set([...before, active, item])]);
        setChosen(item);
    };

    const color = theme.sidebarHeaderTextColor;
    const segments = (
        <View
            accessibilityRole='tablist'
            style={styles.segments}
        >
            {items.map((item) => {
                const selected = item === active;
                return (
                    <TouchableOpacity
                        key={item}
                        accessibilityRole='tab'
                        accessibilityState={{selected}}
                        onPress={() => select(item)}
                        style={[styles.segment, compact && styles.segmentCompact, {borderBottomColor: selected ? color : 'transparent'}]}
                    >
                        <Text
                            {...(compact ? COMPACT_TEXT : undefined)}
                            style={[{color: selected ? color : changeOpacity(color, 0.64)}, selected && styles.selected]}
                        >
                            {t(`weaver.embed.title.${item}`)}
                        </Text>
                    </TouchableOpacity>
                );
            })}
        </View>
    );

    let content;
    if (phase === 'absent' || phase === 'unavailable') {
        content = (
            <InfoPanel
                icon='information-outline'
                title={t('weaver.embed.unavailable')}
            />
        );
    } else if (!usable) {
        content = requesting ? (
            <View style={[styles.center, {backgroundColor: theme.centerChannelBg}]}>
                <ActivityIndicator color={theme.buttonBg}/>
            </View>
        ) : (
            <InfoPanel
                icon='alert-circle-outline'
                title={t('weaver.embed.offline.title')}
                body={t('weaver.embed.offline.body')}
                buttonLabel={t('weaver.embed.retry')}
                onPress={() => refresh(serverUrl, 'connect')}
            />
        );
    }

    const bar = content ? (
        <EmbedBar title={t('weaver.embed.title.workflow')}/>
    ) : (
        <EmbedBar
            title={t(`weaver.embed.title.${active}`)}
            center={items.length > 1 ? segments : undefined}
            leftIcon={back[active] ? 'chevron-left' : undefined}
            leftLabel={t('weaver.embed.back')}
            onLeft={() => activeView()?.goBack()}
            menuLabel={t('weaver.embed.menu')}
            onMenu={onMenu}
        />
    );

    return (
        <View style={[styles.flex, {backgroundColor: theme.centerChannelBg}]}>
            {bar}
            {content ?? (
                <View style={styles.flex}>
                    {items.filter((item) => item === active || visited.includes(item)).map((item) => {
                        const hidden = item !== active;
                        return (
                            <View
                                key={`${serverUrl} ${baseUrl} ${item}`}
                                pointerEvents={hidden ? 'none' : 'auto'}
                                accessibilityElementsHidden={hidden}
                                importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
                                style={[StyleSheet.absoluteFill, hidden && styles.hidden]}
                            >
                                <EmbedView
                                    ref={(view) => {
                                        views.current[item] = view;
                                    }}
                                    serverUrl={serverUrl}
                                    baseUrl={baseUrl!}
                                    initialUrl={`${baseUrl}${PATHS[item]}`}
                                    kind='tab'
                                    isShown={() => focused.current && current.current.active === item}
                                    onDone={onDone}
                                    onCanGoBack={(value) => {
                                        setBack((before) => (before[item] === value ? before : {...before, [item]: value}));
                                    }}
                                />
                            </View>
                        );
                    })}
                </View>
            )}
        </View>
    );
}
