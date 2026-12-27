// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 埋め込みの上の帯（詳細設計 §2.5）。高さと色は会話の帯と同じ。

import React from 'react';
import {StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import CompassIcon, {type CompassIconName} from '@components/compass_icon';
import {DEFAULT_HEADER_HEIGHT} from '@constants/view';
import {useTheme} from '@context/theme';
import {typography} from '@utils/typography';

type Props = {
    title: string;
    center?: React.ReactNode; // あれば題の代わりに置く（タブの切り替え）
    leftIcon?: CompassIconName; // 無ければ同じ幅の空き
    leftLabel?: string;
    onLeft?: () => void;
    menuLabel?: string;
    onMenu?: () => void; // 無ければ同じ幅の空き
};

const styles = StyleSheet.create({
    row: {flexDirection: 'row', alignItems: 'center', height: DEFAULT_HEADER_HEIGHT},
    button: {width: 48, height: '100%', maxHeight: 48, alignItems: 'center', justifyContent: 'center'},
    title: {flex: 1, textAlign: 'center'},
});

export default function EmbedBar({title, center, leftIcon, leftLabel, onLeft, menuLabel, onMenu}: Props) {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const color = theme.sidebarHeaderTextColor;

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
                color={color}
            />
        </TouchableOpacity>
    ) : <View style={styles.button}/>);

    return (
        <View style={{backgroundColor: theme.sidebarBg, paddingTop: insets.top}}>
            <View style={styles.row}>
                {button(leftIcon, leftLabel, onLeft)}
                {center ?? (
                    <Text
                        accessibilityRole='header'
                        numberOfLines={1}
                        style={[typography('Heading', 300), styles.title, {color}]}
                    >
                        {title}
                    </Text>
                )}
                {button('dots-horizontal', menuLabel, onMenu)}
            </View>
        </View>
    );
}
