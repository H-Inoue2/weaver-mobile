// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Image, PanResponder, Platform, Pressable, StyleSheet, Text, View} from 'react-native';
import {makeMutable} from 'react-native-reanimated';

import Button from '@components/button';
import CompassIcon, {type CompassIconName} from '@components/compass_icon';
import {useTheme} from '@context/theme';
import {typography} from '@utils/typography';

import {useWeaverMessage, type WeaverMessageKey} from '../messages';

import {
    IMAGE_EDIT_COLORS,
    IMAGE_EDIT_DIAG,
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
        justifyContent: 'space-between',
        paddingHorizontal: 4,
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
            <View style={styles.row}>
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
                        <Text style={[styles.iconLabel, {color}]}>{t(def.label)}</Text>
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

// =====================================================================================================================
// IMAGE_EDIT_DIAG（診断ビルド D1 専用。K-275「描いても出ない」の切り分け。全部まとめて外す）
// 外すとき（4か所）: ①このブロックと、上の import の IMAGE_EDIT_DIAG 関連 ②image_edit.tsx の「IMAGE_EDIT_DIAG」の分岐
// ③constants.ts の IMAGE_EDIT_DIAG ④部品パッチの「IMAGE_EDIT_DIAG」のコメントのある所（DrawPad.tsx・index.tsx。モード②で採用なら PT-6 として残す）。
// 仕組み: 数える入れ物（store）を globalThis.__IMAGE_EDIT_DIAG__ に置き、部品パッチが数える。モード③④は部品を使わない最小のペン。
// =====================================================================================================================

export type DiagMode = 1 | 2 | 3 | 4;

export type DiagStore = {
    mode: DiagMode;

    // 指の動き（UI スレッドの onUpdate）の回数。共有値（UI スレッドから足す）。③④では JS の指の動きの回数
    ui: {value: number};

    // 途中の図形の写しが JS に届いた回数／最後に届いた点の数／写しの子部品が描き直した回数／最後に届いた図形の種類
    recv: number;
    pts: number;
    draw: number;
    type: string;
};

const DIAG_MODE_LABEL: Record<DiagMode, string> = {
    1: '1 現行',
    2: '2 取付直し',
    3: '3 素・更新',
    4: '4 素・追記',
};

let diagStoreInstance: DiagStore | null = null;

function getDiagStore(): DiagStore {
    if (!diagStoreInstance) {
        let ui: {value: number};
        try {
            ui = makeMutable(0);
        } catch {
            ui = {value: 0};
        }
        diagStoreInstance = {mode: 1, ui, recv: 0, pts: 0, draw: 0, type: '-'};
    }
    return diagStoreInstance;
}

function resetDiagCounters(store: DiagStore) {
    store.ui.value = 0;
    store.recv = 0;
    store.pts = 0;
    store.draw = 0;
    store.type = '-';
}

// 画面から使う口。IMAGE_EDIT_DIAG が false なら何もしない（store は null）
export function useImageEditDiag() {
    const [mode, setMode] = useState<DiagMode>(1);
    const [store] = useState<DiagStore | null>(() => {
        if (!IMAGE_EDIT_DIAG) {
            return null;
        }
        const s = getDiagStore();

        // 部品の最初の描画より前に置く（部品は描画のときに読む）
        (globalThis as unknown as {__IMAGE_EDIT_DIAG__?: DiagStore}).__IMAGE_EDIT_DIAG__ = s;
        return s;
    });

    useEffect(() => {
        if (!store) {
            return undefined;
        }
        (globalThis as unknown as {__IMAGE_EDIT_DIAG__?: DiagStore}).__IMAGE_EDIT_DIAG__ = store;
        return () => {
            delete (globalThis as unknown as {__IMAGE_EDIT_DIAG__?: DiagStore}).__IMAGE_EDIT_DIAG__;
        };
    }, [store]);

    // モードを変える（数字は0に戻す）。部品の描画面の作り直しは、呼ぶ側（画面）が行う
    const selectMode = useCallback((next: DiagMode) => {
        if (!store) {
            return;
        }
        resetDiagCounters(store);
        store.mode = next;
        setMode(next);
    }, [store]);

    return {store, mode, selectMode};
}

const diagStyles = StyleSheet.create({
    panel: {
        position: 'absolute',
        top: 4,
        left: 4,
        maxWidth: '68%',
        pointerEvents: 'box-none',
    },
    text: {
        color: '#00FF66',
        fontSize: 12,
        backgroundColor: 'rgba(0,0,0,0.75)',
        paddingHorizontal: 4,
        paddingVertical: 2,
        pointerEvents: 'none',
    },
    buttons: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        pointerEvents: 'box-none',
    },
    button: {
        minHeight: 40,
        minWidth: 56,
        paddingHorizontal: 8,
        marginRight: 4,
        marginTop: 4,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(0,0,0,0.75)',
        borderWidth: 1,
        borderColor: '#00FF66',
        borderRadius: 6,
    },
    buttonSelected: {
        backgroundColor: '#00AA44',
    },
    buttonText: {
        color: '#FFFFFF',
        fontSize: 12,
        fontWeight: '600',
    },
    pen: {
        flex: 1,
        backgroundColor: '#000000',
    },
    penLayer: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        pointerEvents: 'none',
    },
});

// 画面の隅の数字（0.5秒ごとに読む）と、モードのボタン
export function DiagPanel({store, mode, onSelect}: {store: DiagStore; mode: DiagMode; onSelect: (mode: DiagMode) => void}) {
    const [text, setText] = useState('');
    const textRef = useRef('');

    useEffect(() => {
        const read = () => {
            let ui = -1;
            try {
                ui = store.ui.value;
            } catch {
                // 読めなければ -1 のまま表示する
            }
            const next = `ui ${ui}  recv ${store.recv}  pts ${store.pts}  draw ${store.draw}  (${store.type})`;
            if (next !== textRef.current) {
                textRef.current = next;
                setText(next);
            }
        };
        read();
        const id = setInterval(read, 500);
        return () => clearInterval(id);
    }, [store]);

    return (
        <View style={diagStyles.panel}>
            <Text style={diagStyles.text}>
                {`モード ${DIAG_MODE_LABEL[mode]}\n${text}`}
            </Text>
            <View style={diagStyles.buttons}>
                {([1, 2, 3, 4] as DiagMode[]).map((m) => (
                    <Pressable
                        key={m}
                        testID={`image_edit.diag_mode_${m}`}
                        accessibilityRole='button'
                        onPress={() => onSelect(m)}
                        style={[diagStyles.button, m === mode && diagStyles.buttonSelected]}
                    >
                        <Text style={diagStyles.buttonText}>{DIAG_MODE_LABEL[m]}</Text>
                    </Pressable>
                ))}
            </View>
        </View>
    );
}

type RawPoint = {x: number; y: number};

const rawPathData = (points: RawPoint[]) => {
    // 点が1つでも点として見えるよう、同じ位置への線を足す
    const list = points.length === 1 ? [points[0], points[0]] : points;
    return list.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
};

// モード3・4: 部品・Reanimated・gesture-handler を使わない最小のペン（赤・太さ4の1色。書き出し・添付には繋がない）。
// 3 = 同じ要素の属性（d）を更新し続ける。4 = 動くたびに小さな線を新しい要素として足し、既にある要素は更新しない。
export function DiagRawPen({uri, variant, inputEnabled, store}: {uri: string; variant: 3 | 4; inputEnabled: boolean; store: DiagStore}) {
    // モード3・4のときだけ読む（jest では読み込まない）
    // eslint-disable-next-line @typescript-eslint/no-require-imports, global-require
    const svgModule = require('react-native-svg');
    const Svg = svgModule.default;
    const Path = svgModule.Path;

    const [done, setDone] = useState<string[]>([]);
    const [current, setCurrent] = useState('');
    const [segments, setSegments] = useState<Array<{id: number; d: string}>>([]);
    const pointsRef = useRef<RawPoint[]>([]);
    const idRef = useRef(0);
    const enabledRef = useRef(inputEnabled);
    enabledRef.current = inputEnabled;
    const variantRef = useRef(variant);
    variantRef.current = variant;

    function addPoint(x: number, y: number) {
        const prev = pointsRef.current[pointsRef.current.length - 1];
        pointsRef.current = pointsRef.current.concat({x, y});
        store.ui.value += 1;
        store.recv += 1;
        store.pts = pointsRef.current.length;
        store.type = `raw${variantRef.current}`;
        if (variantRef.current === 3) {
            setCurrent(rawPathData(pointsRef.current));
        } else {
            idRef.current += 1;
            const id = idRef.current;
            const d = rawPathData(prev ? [prev, {x, y}] : [{x, y}]);
            setSegments((list) => list.concat({id, d}));
        }
    }

    function endStroke() {
        if (variantRef.current === 3 && pointsRef.current.length > 0) {
            const d = rawPathData(pointsRef.current);
            setDone((list) => list.concat(d));
            setCurrent('');
        }
        pointsRef.current = [];
    }

    const responder = useRef(PanResponder.create({
        onStartShouldSetPanResponder: () => enabledRef.current,
        onMoveShouldSetPanResponder: () => enabledRef.current,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
            pointsRef.current = [];
            addPoint(e.nativeEvent.locationX, e.nativeEvent.locationY);
        },
        onPanResponderMove: (e) => {
            addPoint(e.nativeEvent.locationX, e.nativeEvent.locationY);
        },
        onPanResponderRelease: () => endStroke(),
        onPanResponderTerminate: () => endStroke(),
    })).current;

    store.draw += 1;

    const pathProps = {fill: 'none', stroke: '#FF0000', strokeWidth: 4, strokeLinecap: 'round', strokeLinejoin: 'round'};
    return (
        <View
            style={diagStyles.pen}
            testID='image_edit.diag_raw_pen'
            {...responder.panHandlers}
        >
            <View style={diagStyles.penLayer}>
                <Image
                    source={{uri}}
                    resizeMode='contain'
                    style={diagStyles.penLayer}
                />
                <Svg style={diagStyles.penLayer}>
                    {done.map((d, i) => (
                        <Path
                            key={`done${i}`}
                            d={d}
                            {...pathProps}
                        />
                    ))}
                    {variant === 3 && (
                        <Path
                            d={current}
                            {...pathProps}
                        />
                    )}
                    {variant === 4 && segments.map((s) => (
                        <Path
                            key={`seg${s.id}`}
                            d={s.d}
                            {...pathProps}
                        />
                    ))}
                </Svg>
            </View>
        </View>
    );
}
