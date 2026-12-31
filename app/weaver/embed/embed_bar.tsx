// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 埋め込みの上の帯（詳細設計 §2.5）。
// K-289 v0.3: 色は embed_palette.ts の部品だけが決める（設計書 §3・§5.2）。この部品は色の値を持たない。

import {useFocusEffect, useNavigation} from 'expo-router';
import React, {useCallback, useEffect} from 'react';
import {StatusBar, StyleSheet, Text, TouchableOpacity, useColorScheme, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import CompassIcon, {type CompassIconName} from '@components/compass_icon';
import {DEFAULT_HEADER_HEIGHT} from '@constants/view';
import {typography} from '@utils/typography';

import {embedDeps} from './deps';
import {useEmbedPalette} from './embed_palette';

// タイルのある帯の行の高さ（上の安全域は別。設計書 §5.1）
export const EMBED_TAB_ROW_HEIGHT = 64;

type Props = {
    title: string;
    center?: React.ReactNode; // あれば題の代わりに置く（タブの切り替え）。あるときだけ行を高くする
    leftIcon?: CompassIconName; // 無ければ同じ幅の空き
    leftLabel?: string;
    onLeft?: () => void;
    menuLabel?: string;
    onMenu?: () => void; // 無ければ同じ幅の空き
};

const styles = StyleSheet.create({
    container: {borderBottomWidth: 1},
    row: {flexDirection: 'row', alignItems: 'center', height: DEFAULT_HEADER_HEIGHT},
    rowWithTabs: {height: EMBED_TAB_ROW_HEIGHT},
    button: {width: 48, height: '100%', maxHeight: 48, alignItems: 'center', justifyContent: 'center'},
    title: {flex: 1, textAlign: 'center'},
});

export default function EmbedBar({title, center, leftIcon, leftLabel, onLeft, menuLabel, onMenu}: Props) {
    const insets = useSafeAreaInsets();
    const palette = useEmbedPalette();

    const button = (icon?: CompassIconName, label?: string, onPress?: () => void) => (icon && onPress ? (
        <TouchableOpacity
            accessibilityRole='button'
            accessibilityLabel={label}
            onPress={onPress}
            style={styles.button}
        >
            <CompassIcon
                name={icon}
                size={24}
                color={palette.text}
            />
        </TouchableOpacity>
    ) : <View style={styles.button}/>);

    return (
        <View style={[styles.container, {backgroundColor: palette.page, borderBottomColor: palette.line, paddingTop: insets.top}]}>
            <View style={[styles.row, center ? styles.rowWithTabs : undefined]}>
                {button(leftIcon, leftLabel, onLeft)}
                {center ?? (
                    <Text
                        accessibilityRole='header'
                        numberOfLines={1}
                        style={[typography('Heading', 300), styles.title, {color: palette.text}]}
                    >
                        {title}
                    </Text>
                )}
                {button('dots-horizontal', menuLabel, onMenu)}
            </View>
        </View>
    );
}

// --- 時計・電池の文字を帯の明暗に合わせる（設計書 §5.7）---

type StatusText = 'light' | 'dark';
type StatusOwner = {setOptions?: (options: {statusBarStyle?: StatusText}) => void};

// 入る。戻す関数を返す。
// iOS: React Native の StatusBar（積み重ね式）。setBarStyle も呼ぶのは、PDF の表示が積み重ねを通さずに白い字へ変えることがあるため。
//   戻すときは pop のあとに、会話の画面が本来持つ値（端末の明暗。expo-router の AutoStatusBar と同じ式）を直接当て直す
//   （setBarStyle が RN の既定値まで書き換え、積み重ねの更新は「前と同じ値なら送らない」ため、pop だけでは戻らないことがある。D-22）
// Android: 時計の文字は画面（react-native-screens）が決めるので、その画面を持つ stack の画面の設定を変える。戻すと親の値へ戻る
export const enterEmbedStatusText = (owner: StatusOwner | null | undefined, statusText: StatusText, deviceScheme?: string | null): (() => void) => {
    if (embedDeps.os() === 'android') {
        owner?.setOptions?.({statusBarStyle: statusText});
        return () => owner?.setOptions?.({statusBarStyle: undefined});
    }
    const barStyle = statusText === 'dark' ? 'dark-content' : 'light-content';
    const entry = StatusBar.pushStackEntry({barStyle});
    StatusBar.setBarStyle(barStyle);
    return () => {
        StatusBar.popStackEntry(entry);
        StatusBar.setBarStyle(deviceScheme === 'light' ? 'dark-content' : 'light-content');
    };
};

// scope 'focus'＝仕事タブ（別のタブ・別の画面へ移ると戻る。Android の相手は親の stack の (home)）／
// scope 'mount'＝重ね画面（表示から外れるまで。Android の相手は自分の navigation）
// テーマが変わって statusText が変わったときは入り直す（依存に入れる）
export function useEmbedStatusText(scope: 'focus' | 'mount') {
    const navigation = useNavigation();
    const owner = (scope === 'focus' ? navigation.getParent?.() : navigation) as unknown as StatusOwner | undefined;
    const {statusText} = useEmbedPalette();
    const deviceScheme = useColorScheme();

    useFocusEffect(useCallback(() => {
        return scope === 'focus' ? enterEmbedStatusText(owner, statusText, deviceScheme) : undefined;
    }, [scope, owner, statusText, deviceScheme]));

    useEffect(() => {
        return scope === 'mount' ? enterEmbedStatusText(owner, statusText, deviceScheme) : undefined;
    }, [scope, owner, statusText, deviceScheme]);
}
