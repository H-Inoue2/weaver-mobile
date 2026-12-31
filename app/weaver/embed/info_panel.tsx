// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 説明の画面（詳細設計 §2.8）。埋め込みの場所に不透明で重ねる。
// K-289: 色は会話のテーマを見ず、いつも明るい色に固定する（設計書 §5.6）。

import React from 'react';
import {StyleSheet, Text, TouchableOpacity, View} from 'react-native';

import CompassIcon, {type CompassIconName} from '@components/compass_icon';

import {EMBED_COLORS} from './embed_bar';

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
    const color = {color: EMBED_COLORS.ink};

    return (
        <View style={[styles.container, {backgroundColor: EMBED_COLORS.page}]}>
            <CompassIcon
                name={icon}
                size={34}
                color={EMBED_COLORS.ink}
            />
            <Text style={[styles.title, color]}>{title}</Text>
            {Boolean(body) && <Text style={[styles.body, color]}>{body}</Text>}
            {Boolean(buttonLabel) && (
                <TouchableOpacity
                    accessibilityRole='button'
                    onPress={onPress}
                    style={[styles.button, {backgroundColor: EMBED_COLORS.blue}]}
                >
                    <Text style={{color: EMBED_COLORS.white}}>{buttonLabel}</Text>
                </TouchableOpacity>
            )}
        </View>
    );
}
