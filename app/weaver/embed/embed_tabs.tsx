// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-289: 仕事タブの上の帯のタイル（設計書 §5）。PC のホームの3つのタイルと同じ印（チップ）と形。色は embed_palette.ts の部品から読む（テーマに追従。設計書 §3・§5.2）。

import React from 'react';
import {StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import Svg, {Path, Rect} from 'react-native-svg';

import {useEmbedPalette, type EmbedChip} from './embed_palette';

export type TabItem = 'workflow' | 'calendar' | 'counseling';

type Props = {
    items: TabItem[];
    active: TabItem;
    label: (item: TabItem) => string;
    onSelect: (item: TabItem) => void;
};

// 名前は1行のまま縮めて収める（K-288 NFR-03。項目の数によらず使う。§5.4）
const NAME_TEXT = {numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.75, maxFontSizeMultiplier: 1.2};

const styles = StyleSheet.create({
    list: {flex: 1, flexDirection: 'row', alignItems: 'center'},
    tile: {
        flexGrow: 1,
        flexBasis: 'auto',
        flexShrink: 1,
        minWidth: 0,
        minHeight: 54,
        marginHorizontal: 1,
        padding: 4,
        borderWidth: 1,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
    },
    tileOther: {
        elevation: 1,
        shadowOpacity: 0.06,
        shadowOffset: {width: 0, height: 1},
        shadowRadius: 1,
    },

    // 選択の輪。枠の太さを変えず飾りの枠を重ねる（選択でタイルの大きさが動かないように）
    ring: {
        position: 'absolute',
        top: -1,
        left: -1,
        right: -1,
        bottom: -1,
        borderWidth: 2,
        borderRadius: 10,
    },
    chip: {width: 22, height: 22, borderRadius: 7, marginBottom: 3, alignItems: 'center', justifyContent: 'center'},
    name: {fontSize: 14},
    nameSelected: {fontWeight: '700'},
    nameOther: {fontWeight: '500'},
});

// PC の SVG（public/images/weaver_staff_{calendar,workflow,counseling_v4}.svg）と同じ形。絵は飾り
function TabIcon({item, chip}: {item: TabItem; chip: EmbedChip}) {
    const common = {fill: 'none', stroke: chip.stroke, strokeLinecap: 'round', strokeLinejoin: 'round'} as const;
    let shapes;
    if (item === 'calendar') {
        shapes = (
            <>
                <Rect
                    x={3.5}
                    y={4.75}
                    width={17}
                    height={15.75}
                    rx={3}
                    strokeWidth={1.9}
                />
                <Path
                    d='M3.5 9.75h17M8 3v3.5M16 3v3.5'
                    strokeWidth={1.9}
                />
                <Path
                    d='M7.75 13.75h.01M12 13.75h.01M16.25 13.75h.01M7.75 17.25h.01M12 17.25h.01'
                    strokeWidth={2.6}
                />
            </>
        );
    } else if (item === 'workflow') {
        shapes = (
            <>
                <Path
                    d='M9 4.5H7.5A2.5 2.5 0 0 0 5 7v12.5A2.5 2.5 0 0 0 7.5 22h9a2.5 2.5 0 0 0 2.5-2.5V7a2.5 2.5 0 0 0-2.5-2.5H15'
                    strokeWidth={1.9}
                />
                <Rect
                    x={9}
                    y={2.5}
                    width={6}
                    height={4}
                    rx={1.25}
                    strokeWidth={1.9}
                />
                <Path
                    d='M8.75 14.25l2.25 2.25 4.25-4.5'
                    strokeWidth={1.9}
                />
            </>
        );
    } else {
        shapes = (
            <>
                <Path
                    d='M12 20.5V11'
                    strokeWidth={1.8}
                />
                <Path
                    d='M12 13.5C12 9.8 9.3 7.3 4.5 7.3c0 4 2.7 6.2 7.5 6.2z'
                    strokeWidth={1.8}
                />
                <Path
                    d='M12 11c0-3.7 2.7-6.5 7.5-6.5 0 4.2-2.7 6.5-7.5 6.5z'
                    strokeWidth={1.8}
                />
            </>
        );
    }

    return (
        <Svg
            width={14}
            height={14}
            viewBox='0 0 24 24'
            {...common}
        >
            {shapes}
        </Svg>
    );
}

export default function EmbedTabs({items, active, label, onSelect}: Props) {
    const palette = useEmbedPalette();

    return (
        <View
            accessibilityRole='tablist'
            style={styles.list}
        >
            {items.map((item) => {
                const selected = item === active;
                const chip = palette.chips[item];
                return (
                    <TouchableOpacity
                        key={item}
                        accessibilityRole='tab'
                        accessibilityState={{selected}}
                        onPress={() => onSelect(item)}
                        style={[
                            styles.tile,
                            {borderColor: palette.line, backgroundColor: palette.surface},
                            !selected && palette.shadow !== null && styles.tileOther,
                            !selected && palette.shadow !== null && {shadowColor: palette.shadow},
                        ]}
                    >
                        <View
                            accessibilityElementsHidden={true}
                            importantForAccessibility='no-hide-descendants'
                            style={[styles.chip, {backgroundColor: chip.background}]}
                        >
                            <TabIcon
                                item={item}
                                chip={chip}
                            />
                        </View>
                        <Text
                            {...NAME_TEXT}
                            style={[styles.name, selected ? styles.nameSelected : styles.nameOther, {color: selected ? palette.text : palette.textMuted}]}
                        >
                            {label(item)}
                        </Text>
                        {selected && (
                            <View
                                pointerEvents='none'
                                style={[styles.ring, {borderColor: palette.accent}]}
                            />
                        )}
                    </TouchableOpacity>
                );
            })}
        </View>
    );
}
