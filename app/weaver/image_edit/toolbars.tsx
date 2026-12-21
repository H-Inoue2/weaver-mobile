// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

import React, {useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState} from 'react';
import {Image, PanResponder, Platform, Pressable, StyleSheet, Text, View} from 'react-native';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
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
    getImageEditDiagNextOpening,
    setImageEditDiagNextOpening,
    type DrawColor,
    type DrawTool,
    type DrawWidth,
    type ImageEditDiagOpening,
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
// IMAGE_EDIT_DIAG（診断ビルド D2 専用。K-275「描いても出ない」の切り分け。全部まとめて外す）
// 外すとき（5か所）: ①このブロックと、上の import の IMAGE_EDIT_DIAG 関連（他で使わなくなる Image・PanResponder・makeMutable・
//   useImperativeHandle・useMemo・Gesture・GestureDetector も）②image_edit.tsx の「IMAGE_EDIT_DIAG」の分岐（開き方の props・上の余白・触の数え）
// ③constants.ts の IMAGE_EDIT_DIAG と、開き方（次に開く方）の変数 ④部品パッチの「IMAGE_EDIT_DIAG」のコメントのある所（DrawPad.tsx・index.tsx。
//   モード2採用なら PT-6 として残す）⑤intercept.ts の診断の分岐と、診断専用ルート2つ（app/routes/(bottom_sheet)/image_edit_diag.tsx・
//   app/routes/(authenticated)/image_edit_diag.tsx）。
// 仕組み: 数える入れ物（store。開き方×モードのマスごとの数字。アプリを終了するまで積み上げ、切替でも0に戻さない）を globalThis.__IMAGE_EDIT_DIAG__ に置く。
//   部品パッチは、UI スレッドで数えた値を、線の終わり（onFinalize）に runOnJS で JS へ渡す（JS から共有値を読まない）。
//   モード3〜5は部品を使わない最小のペン（3＝PanResponder・赤／4＝gesture-handler の JS コールバック・黄／5＝同・青で、動くたびに足す）。
// =====================================================================================================================

export type DiagMode = 1 | 2 | 3 | 4 | 5;

type Quad = [number, number, number, number];

// 開き方×モードの1マス分の数字
type DiagCell = {

    // 触: 画面側の指のイベント（開始・移動・終了・取消し）。入力の方式に依らず全モードで数える
    touch: Quad;

    // 認: 入力の方式側（始・動・終・消）。1・2＝部品の onStart・onUpdate・onEnd（成功／失敗）／3＝PanResponder の grant・move・release・terminate／4・5＝gesture-handler の onStart・onUpdate・onEnd（成功／失敗）
    auth: Quad;

    // 届: 途中の図形の写しが JS に届いた回数（1・2 だけ）／描: 描き直した回数／点: 最後の線の点の数
    recv: number;
    draw: number;
    pts: number;
};

export type DiagStore = {

    // この画面の開き方（画面が開いたときに決まる）／いまのモード
    opening: ImageEditDiagOpening;
    mode: DiagMode;

    // 部品パッチが使う: モード2で描画要素を作り直すための通し番号
    seq: number;
    cells: Record<string, DiagCell>;

    // 部品パッチが使う: UI スレッドの累計（始・動・終（成功）・終（失敗））。JS からは読まず、onFinalize の引数で受け取る
    ghS: {value: number};
    ghU: {value: number};
    ghOk: {value: number};
    ghNg: {value: number};
    ghFlush: (s: number, u: number, ok: number, ng: number) => void;
    addRecv: (pts: number) => void;
    addDraw: () => void;

    // いまの開き方×モードのマス（無ければ作る）
    cell: () => DiagCell;
    touchProps: {
        onTouchStart: () => void;
        onTouchMove: () => void;
        onTouchEnd: () => void;
        onTouchCancel: () => void;
    };
};

const DIAG_MODE_LABEL: Record<DiagMode, string> = {
    1: '1 部品・現行',
    2: '2 部品・取付直し',
    3: '3 素・PR（赤）',
    4: '4 素・GH更新（黄）',
    5: '5 素・GH追記（青）',
};

const DIAG_MODE_BUTTON: Record<DiagMode, string> = {
    1: '1 現行',
    2: '2 取付直し',
    3: '3 素PR(赤)',
    4: '4 GH更新(黄)',
    5: '5 GH追記(青)',
};

const DIAG_MODES: DiagMode[] = [1, 2, 3, 4, 5];

const NEXT_OPENING: Record<ImageEditDiagOpening, ImageEditDiagOpening> = {S: 'M', M: 'C', C: 'S'};
const OPENING_LABEL: Record<ImageEditDiagOpening, string> = {S: 'S シート', M: 'M シートなし', C: 'C 全画面'};

const emptyCell = (): DiagCell => ({touch: [0, 0, 0, 0], auth: [0, 0, 0, 0], recv: 0, draw: 0, pts: 0});

function newCounter(): {value: number} {
    try {
        return makeMutable(0);
    } catch {
        return {value: 0};
    }
}

let diagStoreInstance: DiagStore | null = null;

function getDiagStore(): DiagStore {
    if (!diagStoreInstance) {
        const last: Quad = [0, 0, 0, 0];
        const store: DiagStore = {
            opening: 'S',
            mode: 1,
            seq: 0,
            cells: {},
            ghS: newCounter(),
            ghU: newCounter(),
            ghOk: newCounter(),
            ghNg: newCounter(),

            // 累計の差を、いまのマスの「認」へ足す（部品が JS へ渡した値。切替の前後で0に戻さない）
            ghFlush: (s, u, ok, ng) => {
                const c = store.cell();
                c.auth[0] += s - last[0];
                c.auth[1] += u - last[1];
                c.auth[2] += ok - last[2];
                c.auth[3] += ng - last[3];
                last[0] = s;
                last[1] = u;
                last[2] = ok;
                last[3] = ng;
            },
            addRecv: (pts) => {
                store.seq += 1;
                const c = store.cell();
                c.recv += 1;
                c.pts = pts;
            },
            addDraw: () => {
                store.cell().draw += 1;
            },
            cell: () => {
                const key = `${store.opening}${store.mode}`;
                if (!store.cells[key]) {
                    store.cells[key] = emptyCell();
                }
                return store.cells[key];
            },
            touchProps: {
                onTouchStart: () => {
                    store.cell().touch[0] += 1;
                },
                onTouchMove: () => {
                    store.cell().touch[1] += 1;
                },
                onTouchEnd: () => {
                    store.cell().touch[2] += 1;
                },
                onTouchCancel: () => {
                    store.cell().touch[3] += 1;
                },
            },
        };
        diagStoreInstance = store;
    }
    return diagStoreInstance;
}

// 画面から使う口。IMAGE_EDIT_DIAG が false なら何もしない（store は null）。開いたときのモードは 1（数字は残す）
export function useImageEditDiag(opening: ImageEditDiagOpening) {
    const [mode, setMode] = useState<DiagMode>(1);
    const [store] = useState<DiagStore | null>(() => {
        if (!IMAGE_EDIT_DIAG) {
            return null;
        }
        const s = getDiagStore();
        s.opening = opening;
        s.mode = 1;
        s.cell();

        // 部品の最初の描画より前に置く（部品は描画のときに読む）
        (globalThis as unknown as {__IMAGE_EDIT_DIAG__?: DiagStore}).__IMAGE_EDIT_DIAG__ = s;
        return s;
    });

    // モードを変える（数字は0に戻さない）。部品↔素の間の描画面の作り直しは、呼ぶ側（画面）が行う
    const selectMode = useCallback((next: DiagMode) => {
        if (!store) {
            return;
        }
        store.mode = next;
        store.cell();
        setMode(next);
    }, [store]);

    return {store, mode, opening, selectMode};
}

const diagStyles = StyleSheet.create({
    overlay: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        pointerEvents: 'box-none',
    },
    textWrap: {
        position: 'absolute',
        top: 4,
        left: 4,
        right: 4,
        pointerEvents: 'none',
    },
    text: {
        color: '#00FF66',
        fontSize: 10,
        fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
        backgroundColor: 'rgba(0,0,0,0.7)',
        paddingHorizontal: 4,
        paddingVertical: 2,
    },
    buttons: {
        position: 'absolute',
        bottom: 4,
        left: 4,
        right: 4,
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
    inputLayer: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
    },
});

// 1マス分の行。例: S1 触1/212/1/0 認1/205/1/0 届205 描206 点205（触・認は 始/動/終/消 の順。届は 1・2 だけ）
function formatDiagRow(key: string, c: DiagCell, withRecv: boolean) {
    return `${key} 触${c.touch.join('/')} 認${c.auth.join('/')}${withRecv ? ` 届${c.recv}` : ''} 描${c.draw} 点${c.pts}`;
}

function formatDiag(store: DiagStore, showAll: boolean) {
    const head = Platform.OS === 'ios' ? `D2 開き方 ${OPENING_LABEL[store.opening]}（次: ${getImageEditDiagNextOpening()}）` : 'D2 開き方 S シート';
    const lines = [head, `モード ${DIAG_MODE_LABEL[store.mode]}`, '触・認 は 始/動/終/消 の順'];
    const openings: ImageEditDiagOpening[] = showAll ? ['S', 'M', 'C'] : [store.opening];
    for (const o of openings) {
        for (const m of DIAG_MODES) {
            const c = store.cells[`${o}${m}`];
            if (c || !showAll) {
                lines.push(formatDiagRow(`${o}${m}`, c || emptyCell(), m <= 2));
            }
        }
    }
    return lines.join('\n');
}

// 画面の上の数字（0.5秒ごとに読む。指を離した後の写真に写る）と、下のボタン（モード・次の開き方・全結果）
export function DiagPanel({store, mode, onSelect}: {store: DiagStore; mode: DiagMode; onSelect: (mode: DiagMode) => void}) {
    const [text, setText] = useState('');
    const [showAll, setShowAll] = useState(false);
    const textRef = useRef('');

    useEffect(() => {
        const read = () => {
            const next = formatDiag(store, showAll);
            if (next !== textRef.current) {
                textRef.current = next;
                setText(next);
            }
        };
        read();
        const id = setInterval(read, 500);
        return () => clearInterval(id);
    }, [store, showAll]);

    return (
        <View style={diagStyles.overlay}>
            <View style={diagStyles.textWrap}>
                <Text style={diagStyles.text}>{text}</Text>
            </View>
            <View style={diagStyles.buttons}>
                {DIAG_MODES.map((m) => (
                    <Pressable
                        key={m}
                        testID={`image_edit.diag_mode_${m}`}
                        accessibilityRole='button'
                        onPress={() => onSelect(m)}
                        style={[diagStyles.button, m === mode && diagStyles.buttonSelected]}
                    >
                        <Text style={diagStyles.buttonText}>{DIAG_MODE_BUTTON[m]}</Text>
                    </Pressable>
                ))}
                {Platform.OS === 'ios' && (
                    <Pressable
                        testID='image_edit.diag_next_opening'
                        accessibilityRole='button'
                        onPress={() => setImageEditDiagNextOpening(NEXT_OPENING[getImageEditDiagNextOpening()])}
                        style={diagStyles.button}
                    >
                        <Text style={diagStyles.buttonText}>{'次の開き方'}</Text>
                    </Pressable>
                )}
                <Pressable
                    testID='image_edit.diag_show_all'
                    accessibilityRole='button'
                    onPress={() => setShowAll((v) => !v)}
                    style={[diagStyles.button, showAll && diagStyles.buttonSelected]}
                >
                    <Text style={diagStyles.buttonText}>{'全結果'}</Text>
                </Pressable>
            </View>
        </View>
    );
}

type RawPoint = {x: number; y: number};
type RawLine = {id: number; d: string};

// 点が1つでも点として見えるよう、同じ位置への線を足す
const rawPathData = (points: RawPoint[]) => {
    const list = points.length === 1 ? [points[0], points[0]] : points;
    return list.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
};

// 描く層の口。入力の層が呼ぶ。返す数は、いまの線の点の数
type RawLayerApi = {
    begin: (x: number, y: number) => number;
    add: (x: number, y: number) => number;
    end: () => void;
};
type RawLayerRef = {current: RawLayerApi | null};

const LAYER_COLOR = {3: '#FF0000', 4: '#FFD400', 5: '#0A84FF'} as const;

// 描く層（Svg）。モードごとに別の Svg にして重ね、3〜5の間の切替では消さない（ある色の要素の取り付けが、ほかの色の Svg を描き直させない）。
// 3・4 = 線の始まりに要素を1つ取り付け、以後は同じ要素の属性（d）を更新する。5 = 動くたびに小さな線を新しい要素として足し、既にある要素は更新しない。
// 指を離しても・取り消されても、要素を作り直さない・移さない（既にある要素の更新が画面に出るかを、写真で読めるようにする）
function DiagRawLayer({variant, ref}: {variant: 3 | 4 | 5; ref?: React.Ref<RawLayerApi>}) {
    // 素のペンのときだけ読む（jest では読み込まない）
    const svgModule = require('react-native-svg');
    const Svg = svgModule.default;
    const Path = svgModule.Path;
    const store = getDiagStore();

    const [lines, setLines] = useState<RawLine[]>([]);
    const pointsRef = useRef<RawPoint[]>([]);
    const idRef = useRef(0);

    useImperativeHandle(ref, () => {
        const begin = (x: number, y: number) => {
            pointsRef.current = [{x, y}];
            idRef.current += 1;
            const id = idRef.current;
            const d = rawPathData(pointsRef.current);
            setLines((list) => list.concat({id, d}));
            return 1;
        };
        const add = (x: number, y: number) => {
            if (pointsRef.current.length === 0) {
                return begin(x, y);
            }
            const prev = pointsRef.current[pointsRef.current.length - 1];
            pointsRef.current = pointsRef.current.concat({x, y});
            if (variant === 5) {
                idRef.current += 1;
                const id = idRef.current;
                const d = rawPathData([prev, {x, y}]);
                setLines((list) => list.concat({id, d}));
            } else {
                const id = idRef.current;
                const d = rawPathData(pointsRef.current);
                setLines((list) => list.map((l) => (l.id === id ? {id, d} : l)));
            }
            return pointsRef.current.length;
        };
        const end = () => {
            pointsRef.current = [];
        };
        return {begin, add, end};
    }, [variant]);

    store.addDraw();

    return (
        <Svg style={diagStyles.penLayer}>
            {lines.map((l) => (
                <Path
                    key={l.id}
                    d={l.d}
                    fill='none'
                    stroke={LAYER_COLOR[variant]}
                    strokeWidth={4}
                    strokeLinecap='round'
                    strokeLinejoin='round'
                />
            ))}
        </Svg>
    );
}

// モード3の入力: PanResponder（比較の対象。シートの中では取り消される見込み）
function DiagPrInput({layer, store}: {layer: RawLayerRef; store: DiagStore}) {
    const responder = useRef(PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
            const c = store.cell();
            c.auth[0] += 1;
            c.pts = layer.current?.begin(e.nativeEvent.locationX, e.nativeEvent.locationY) ?? c.pts;
        },
        onPanResponderMove: (e) => {
            const c = store.cell();
            c.auth[1] += 1;
            c.pts = layer.current?.add(e.nativeEvent.locationX, e.nativeEvent.locationY) ?? c.pts;
        },
        onPanResponderRelease: () => {
            store.cell().auth[2] += 1;
            layer.current?.end();
        },
        onPanResponderTerminate: () => {
            store.cell().auth[3] += 1;
            layer.current?.end();
        },
    })).current;

    return (
        <View
            style={diagStyles.inputLayer}
            testID='image_edit.diag_pr_input'
            {...responder.panHandlers}
        />
    );
}

// モード4・5の入力: gesture-handler の Pan。JS 側のコールバック（runOnJS(true)。Reanimated の共有値は使わない）。設定は部品と同じ既定
function DiagGhInput({layer, store}: {layer: RawLayerRef; store: DiagStore}) {
    const gesture = useMemo(() => Gesture.Pan().
        runOnJS(true).
        onStart((e) => {
            const c = store.cell();
            c.auth[0] += 1;
            c.pts = layer.current?.begin(e.x, e.y) ?? c.pts;
        }).
        onUpdate((e) => {
            const c = store.cell();
            c.auth[1] += 1;
            c.pts = layer.current?.add(e.x, e.y) ?? c.pts;
        }).
        onEnd((_e, success) => {
            store.cell().auth[success ? 2 : 3] += 1;
            layer.current?.end();
        }), [layer, store]);

    return (
        <GestureDetector gesture={gesture}>
            <View
                collapsable={false}
                style={diagStyles.inputLayer}
                testID='image_edit.diag_gh_input'
            />
        </GestureDetector>
    );
}

// モード3〜5の描画面（赤・黄・青の3層＋入力の層1つ。書き出し・添付には繋がない）
export function DiagRawSurface({uri, mode, inputEnabled, store}: {uri: string; mode: 3 | 4 | 5; inputEnabled: boolean; store: DiagStore}) {
    const layer3 = useRef<RawLayerApi | null>(null);
    const layer4 = useRef<RawLayerApi | null>(null);
    const layer5 = useRef<RawLayerApi | null>(null);

    return (
        <View
            style={diagStyles.pen}
            testID='image_edit.diag_raw_pen'
        >
            <Image
                source={{uri}}
                resizeMode='contain'
                style={diagStyles.penLayer}
            />
            <DiagRawLayer
                ref={layer3}
                variant={3}
            />
            <DiagRawLayer
                ref={layer4}
                variant={4}
            />
            <DiagRawLayer
                ref={layer5}
                variant={5}
            />
            {inputEnabled && mode === 3 && (
                <DiagPrInput
                    layer={layer3}
                    store={store}
                />
            )}
            {inputEnabled && mode !== 3 && (
                <DiagGhInput
                    layer={mode === 4 ? layer4 : layer5}
                    store={store}
                />
            )}
        </View>
    );
}
