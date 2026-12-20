// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

import React from 'react';
import {Platform, Pressable, StyleSheet, Text, View} from 'react-native';

import Button from '@components/button';
import CompassIcon, {type CompassIconName} from '@components/compass_icon';
import {useTheme} from '@context/theme';
import {typography} from '@utils/typography';

import {useWeaverMessage, type WeaverMessageKey} from '../messages';

import {
    IMAGE_EDIT_COLORS,
    IMAGE_EDIT_LAYOUT,
    IMAGE_EDIT_WIDTHS,
    type DrawColor,
    type DrawTool,
    type DrawWidth,
} from './constants';

// 編集画面の操作部品（見た目だけ。状態は持たない。詳細設計 §9）。
// 並び（上から）: 上段 → 画像の面（画面本体が置く）→ 道具の段 → 色の段 → 下段。この順がフォーカス順。
// 色の段・太さ・「削除」は、出入りしても場所を常に確保する（描画面の入れ物の寸法を、開いてから閉じるまで変えないため）。

// 道具の定義（1か所）。道具を足すときは、ここと constants.ts の DrawTool・draw_adapter.tsx の MODE_OF_TOOL・文言を足す
const TOOLS: Array<{tool: DrawTool; icon: CompassIconName; label: WeaverMessageKey}> = [
    {tool: 'pen', icon: 'pencil-outline', label: 'weaver.image_edit.tool.pen'},
    {tool: 'arrow', icon: 'arrow-expand', label: 'weaver.image_edit.tool.arrow'},
    {tool: 'text', icon: 'format-letter-case', label: 'weaver.image_edit.tool.text'},
    {tool: 'rect', icon: 'checkbox-blank-outline', label: 'weaver.image_edit.tool.rect'},
    {tool: 'ellipse', icon: 'circle-outline', label: 'weaver.image_edit.tool.ellipse'},
    {tool: 'redact', icon: 'eye-off-outline', label: 'weaver.image_edit.tool.redact'},
];

const COLORS = Object.keys(IMAGE_EDIT_COLORS) as DrawColor[];
const WIDTHS = Object.keys(IMAGE_EDIT_WIDTHS) as DrawWidth[];
const WIDTH_DOT_SIZE: Record<DrawWidth, number> = {thin: 6, medium: 10, thick: 16};

const WHITE = '#FFFFFF';
const DISABLED = 'rgba(255,255,255,0.32)';
const SELECTED_BG = 'rgba(255,255,255,0.16)';
const SWATCH_EDGE = 'rgba(255,255,255,0.64)';
const TARGET = Platform.OS === 'ios' ? 44 : 48;

const styles = StyleSheet.create({
    row: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    topBar: {
        height: IMAGE_EDIT_LAYOUT.topBarHeight,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 4,
    },

    // 3つの枠（追補 §1.2）。左右は同じ幅（flex: 1）で、中央の「元に戻す」の中心が画面の中心になる
    topSide: {
        flex: 1,
    },
    topLeft: {
        alignItems: 'flex-start',
    },
    topRight: {
        alignItems: 'flex-end',
    },
    cancel: {
        minHeight: TARGET,
        paddingHorizontal: 12,
        justifyContent: 'center',
    },
    cancelText: {
        color: WHITE,
        ...typography('Body', 200, 'SemiBold'),
    },
    iconButton: {
        width: IMAGE_EDIT_LAYOUT.undoDeleteWidth,
        minHeight: 48,
        alignItems: 'center',
        justifyContent: 'center',
    },
    iconLabel: {
        ...typography('Body', 75),
    },

    // 道具のラベルは1行に固定し、入りきらないときは字を縮める（6等分で en の「Rectangle」が幅ぎりぎりになるため）
    toolLabel: {
        maxWidth: '100%',
        textAlign: 'center',
    },
    toolBar: {
        height: IMAGE_EDIT_LAYOUT.toolBarHeight,
        flexDirection: 'row',
        paddingHorizontal: 8,
    },
    tool: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 8,
    },
    toolSelected: {
        backgroundColor: SELECTED_BG,
    },
    underline: {
        position: 'absolute',
        left: 12,
        right: 12,
        bottom: 0,
        height: 2,
        backgroundColor: WHITE,
    },
    colorBar: {
        height: IMAGE_EDIT_LAYOUT.colorBarHeight,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 8,
    },
    colorTarget: {
        width: TARGET,
        height: TARGET,
        alignItems: 'center',
        justifyContent: 'center',
    },
    ring: {
        width: 36,
        height: 36,
        borderRadius: 18,
        borderWidth: 2,
        borderColor: 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
    },
    ringSelected: {
        borderColor: WHITE,
    },
    swatch: {
        width: 28,
        height: 28,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: SWATCH_EDGE,
        alignItems: 'center',
        justifyContent: 'center',
    },
    bottomBar: {
        height: IMAGE_EDIT_LAYOUT.bottomBarHeight,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 8,
    },
    widthTarget: {
        width: TARGET,
        height: TARGET,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 8,
    },
    widthDot: {
        backgroundColor: WHITE,
    },
    attachWrap: {
        marginLeft: 'auto',
    },
});

type TopBarProps = {
    canUndo: boolean;
    hasSelection: boolean;
    cancelDisabled: boolean;
    onCancel: () => void;
    onUndo: () => void;
    onDelete: () => void;
};

export function TopBar({canUndo, hasSelection, cancelDisabled, onCancel, onUndo, onDelete}: TopBarProps) {
    const t = useWeaverMessage();
    return (
        <View style={styles.topBar}>
            <View style={[styles.topSide, styles.topLeft]}>
                <Pressable
                    testID='image_edit.cancel'
                    accessibilityRole='button'
                    accessibilityLabel={t('weaver.image_edit.cancel')}
                    accessibilityState={{disabled: cancelDisabled}}
                    disabled={cancelDisabled}
                    onPress={onCancel}
                    style={styles.cancel}
                >
                    <Text style={[styles.cancelText, cancelDisabled && {color: DISABLED}]}>{t('weaver.image_edit.cancel')}</Text>
                </Pressable>
            </View>
            <Pressable
                testID='image_edit.undo'
                accessibilityRole='button'
                accessibilityLabel={t('weaver.image_edit.undo')}
                accessibilityState={{disabled: !canUndo}}
                disabled={!canUndo}
                onPress={onUndo}
                style={styles.iconButton}
            >
                <CompassIcon
                    name='refresh'
                    size={24}
                    color={canUndo ? WHITE : DISABLED}
                />
                <Text style={[styles.iconLabel, {color: canUndo ? WHITE : DISABLED}]}>{t('weaver.image_edit.undo')}</Text>
            </Pressable>

            {/* 「削除」の枠は常に確保する（出入りで「元に戻す」の位置が動かない） */}
            <View style={[styles.topSide, styles.topRight]}>
                <View style={styles.iconButton}>
                    {hasSelection && (
                        <Pressable
                            testID='image_edit.delete'
                            accessibilityRole='button'
                            accessibilityLabel={t('weaver.image_edit.delete')}
                            onPress={onDelete}
                            style={styles.iconButton}
                        >
                            <CompassIcon
                                name='trash-can-outline'
                                size={24}
                                color={WHITE}
                            />
                            <Text style={[styles.iconLabel, {color: WHITE}]}>{t('weaver.image_edit.delete')}</Text>
                        </Pressable>
                    )}
                </View>
            </View>
        </View>
    );
}

type ToolBarProps = {
    tool: DrawTool | null;
    disabled: boolean;
    onSelect: (tool: DrawTool) => void;
};

export function ToolBar({tool, disabled, onSelect}: ToolBarProps) {
    const t = useWeaverMessage();
    return (
        <View style={styles.toolBar}>
            {TOOLS.map((def) => {
                const selected = tool === def.tool;
                const color = disabled ? DISABLED : WHITE;
                return (
                    <Pressable
                        key={def.tool}
                        testID={`image_edit.tool.${def.tool}`}
                        accessibilityRole='button'
                        accessibilityLabel={t(def.label)}
                        accessibilityState={{disabled, selected}}
                        disabled={disabled}
                        onPress={() => onSelect(def.tool)}
                        style={[styles.tool, selected && styles.toolSelected]}
                    >
                        <CompassIcon
                            name={def.icon}
                            size={24}
                            color={color}
                        />
                        <Text
                            numberOfLines={1}
                            adjustsFontSizeToFit={true}
                            minimumFontScale={0.7}
                            style={[styles.iconLabel, styles.toolLabel, {color}]}
                        >
                            {t(def.label)}
                        </Text>
                        {selected && <View style={styles.underline}/>}
                    </Pressable>
                );
            })}
        </View>
    );
}

type ColorBarProps = {
    visible: boolean;
    color: DrawColor;
    onSelect: (color: DrawColor) => void;
};

// 色の段の高さは常に確保する。中身は道具を選んでいる間だけ
export function ColorBar({visible, color, onSelect}: ColorBarProps) {
    const t = useWeaverMessage();
    return (
        <View style={styles.colorBar}>
            {visible && COLORS.map((c) => {
                const selected = c === color;

                // 白・黄の上のチェックは黒、ほかは白
                const checkColor = c === 'white' || c === 'yellow' ? '#000000' : WHITE;
                return (
                    <Pressable
                        key={c}
                        testID={`image_edit.color.${c}`}
                        accessibilityRole='button'
                        accessibilityLabel={t(`weaver.image_edit.color.${c}` as WeaverMessageKey)}
                        accessibilityState={{selected}}
                        onPress={() => onSelect(c)}
                        style={styles.colorTarget}
                    >
                        <View style={[styles.ring, selected && styles.ringSelected]}>
                            <View style={[styles.swatch, {backgroundColor: IMAGE_EDIT_COLORS[c]}]}>
                                {selected && (
                                    <CompassIcon
                                        name='check'
                                        size={16}
                                        color={checkColor}
                                    />
                                )}
                            </View>
                        </View>
                    </Pressable>
                );
            })}
        </View>
    );
}

type BottomBarProps = {
    showWidths: boolean;
    width: DrawWidth;
    onSelectWidth: (width: DrawWidth) => void;
    attachDisabled: boolean;
    attachLoading: boolean;
    onAttach: () => void;
};

// 下段の高さは常に確保する。太さは道具を選んでいる間だけ、［添付］は右端に常に出す
export function BottomBar({showWidths, width, onSelectWidth, attachDisabled, attachLoading, onAttach}: BottomBarProps) {
    const t = useWeaverMessage();
    const theme = useTheme();
    return (
        <View style={styles.bottomBar}>
            <View style={styles.row}>
                {showWidths && WIDTHS.map((w) => {
                    const selected = w === width;
                    const size = WIDTH_DOT_SIZE[w];
                    return (
                        <Pressable
                            key={w}
                            testID={`image_edit.width.${w}`}
                            accessibilityRole='button'
                            accessibilityLabel={t(`weaver.image_edit.width.${w}` as WeaverMessageKey)}
                            accessibilityState={{selected}}
                            onPress={() => onSelectWidth(w)}
                            style={[styles.widthTarget, selected && styles.toolSelected]}
                        >
                            <View style={[styles.widthDot, {width: size, height: size, borderRadius: size / 2}]}/>
                            {selected && <View style={styles.underline}/>}
                        </Pressable>
                    );
                })}
            </View>
            <View style={styles.attachWrap}>
                <Button
                    theme={theme}
                    text={t('weaver.image_edit.attach')}
                    size='lg'
                    emphasis='primary'
                    testID='image_edit.attach'
                    disabled={attachDisabled}
                    showLoader={attachLoading}
                    onPress={onAttach}
                />
            </View>
        </View>
    );
}
