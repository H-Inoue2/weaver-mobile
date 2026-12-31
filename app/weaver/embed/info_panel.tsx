// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 説明の画面（詳細設計 §2.8）。埋め込みの場所に不透明で重ねる。
// K-289 v0.3: 色は embed_palette.ts の部品から読む（テーマに追従。設計書 §5.6）。

import React from 'react';
import {StyleSheet, Text, TouchableOpacity, View} from 'react-native';

import CompassIcon, {type CompassIconName} from '@components/compass_icon';

import {useEmbedPalette} from './embed_palette';

type Props = {
    icon: CompassIconName;
    title: string;
    body?: string;
    buttonLabel?: string;
    onPress?: () => void;
};

const styles = StyleSheet.create({
    container: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32},
    title: {fontSize: 15, fontWeight: 'bold', textAlign: 'center', marginTop: 12},
    body: {fontSize: 13, textAlign: 'center', marginTop: 8},
    button: {minHeight: 44, minWidth: 140, borderRadius: 4, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, marginTop: 16},
});

export default function InfoPanel({icon, title, body, buttonLabel, onPress}: Props) {
    const palette = useEmbedPalette();
    const color = {color: palette.text};

    return (
        <View style={[styles.container, {backgroundColor: palette.page}]}>
            <CompassIcon
                name={icon}
                size={34}
                color={palette.text}
            />
            <Text style={[styles.title, color]}>{title}</Text>
            {Boolean(body) && <Text style={[styles.body, color]}>{body}</Text>}
            {Boolean(buttonLabel) && (
                <TouchableOpacity
                    accessibilityRole='button'
                    onPress={onPress}
                    style={[styles.button, {backgroundColor: palette.buttonBg}]}
                >
                    <Text style={{color: palette.buttonText}}>{buttonLabel}</Text>
                </TouchableOpacity>
            )}
        </View>
    );
}
