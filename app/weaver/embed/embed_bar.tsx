// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 埋め込みの上の帯（詳細設計 §2.5）。
// K-289: 色は会話のテーマを見ず、いつも明るい色に固定する（設計書 §5.2）。帯・覆い・案内の色はここから読む。

import {useFocusEffect, useNavigation} from 'expo-router';
import React, {useCallback, useEffect} from 'react';
import {StatusBar, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import CompassIcon, {type CompassIconName} from '@components/compass_icon';
import {DEFAULT_HEADER_HEIGHT} from '@constants/view';
import {typography} from '@utils/typography';

import {embedDeps} from './deps';

// 固定の色（設計書 §5.2・§5.6。文字のコントラストは §8）
export const EMBED_COLORS = {
    page: '#f3f5f8',
    line: '#dfe5ee',
    navy: '#16304f',
    ink: '#1f2937',
    mute: '#4b5563',
    blue: '#1d4f91',
    white: '#ffffff',
} as const;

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
    container: {backgroundColor: EMBED_COLORS.page, borderBottomWidth: 1, borderBottomColor: EMBED_COLORS.line},
    row: {flexDirection: 'row', alignItems: 'center', height: DEFAULT_HEADER_HEIGHT},
    rowWithTabs: {height: EMBED_TAB_ROW_HEIGHT},
    button: {width: 48, height: '100%', maxHeight: 48, alignItems: 'center', justifyContent: 'center'},
    title: {flex: 1, textAlign: 'center', color: EMBED_COLORS.navy},
});

export default function EmbedBar({title, center, leftIcon, leftLabel, onLeft, menuLabel, onMenu}: Props) {
    const insets = useSafeAreaInsets();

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
                color={EMBED_COLORS.navy}
            />
        </TouchableOpacity>
    ) : <View style={styles.button}/>);

    return (
        <View style={[styles.container, {paddingTop: insets.top}]}>
            <View style={[styles.row, center ? styles.rowWithTabs : undefined]}>
                {button(leftIcon, leftLabel, onLeft)}
                {center ?? (
                    <Text
                        accessibilityRole='header'
                        numberOfLines={1}
                        style={[typography('Heading', 300), styles.title]}
                    >
                        {title}
                    </Text>
                )}
                {button('dots-horizontal', menuLabel, onMenu)}
            </View>
        </View>
    );
}

// --- 時計・電池の文字を濃い色にする（設計書 §5.7）---

type StatusOwner = {setOptions?: (options: {statusBarStyle?: 'dark'}) => void};

// 入る。戻す関数を返す。
// iOS: React Native の StatusBar（積み重ね式）。setBarStyle も呼ぶのは、PDF の表示が積み重ねを通さずに白い字へ変えることがあるため
// Android: 時計の文字は画面（react-native-screens）が決めるので、その画面を持つ stack の画面の設定を変える。戻すと親の値へ戻る
export const enterDarkStatusText = (owner?: StatusOwner | null): (() => void) => {
    if (embedDeps.os() === 'android') {
        owner?.setOptions?.({statusBarStyle: 'dark'});
        return () => owner?.setOptions?.({statusBarStyle: undefined});
    }
    const entry = StatusBar.pushStackEntry({barStyle: 'dark-content'});
    StatusBar.setBarStyle('dark-content');
    return () => StatusBar.popStackEntry(entry);
};

// scope 'focus'＝仕事タブ（別のタブ・別の画面へ移ると戻る。Android の相手は親の stack の (home)）／
// scope 'mount'＝重ね画面（表示から外れるまで。Android の相手は自分の navigation）
export function useDarkStatusText(scope: 'focus' | 'mount') {
    const navigation = useNavigation();
    const owner = (scope === 'focus' ? navigation.getParent?.() : navigation) as unknown as StatusOwner | undefined;

    useFocusEffect(useCallback(() => {
        return scope === 'focus' ? enterDarkStatusText(owner) : undefined;
    }, [scope, owner]));

    useEffect(() => {
        return scope === 'mount' ? enterDarkStatusText(owner) : undefined;
    }, [scope, owner]);
}
