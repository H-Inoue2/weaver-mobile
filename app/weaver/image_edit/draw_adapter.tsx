// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

import {DrawCore, DrawProvider, useDrawHook} from '@archireport/react-native-svg-draw';
import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Keyboard, StyleSheet, View} from 'react-native';
import {runOnJS, useAnimatedReaction} from 'react-native-reanimated';

import {
    IMAGE_EDIT_COLORS,
    IMAGE_EDIT_DEFAULT_COLOR,
    IMAGE_EDIT_DEFAULT_WIDTH,
    IMAGE_EDIT_REDACT_WIDTH,
    IMAGE_EDIT_WIDTHS,
    type DrawColor,
    type DrawTool,
    type DrawWidth,
} from './constants';
import {countMarks, hasRedaction as detectRedaction, sameDrawItems} from './rules';

// 部品（@archireport/react-native-svg-draw 3.2.2）に触れる唯一のファイル（詳細設計 §4.6）。
// 部品の内部仕様はここに閉じ込める。部品の型（DrawState・DrawItem）は型定義に届かない（any になる）ので、読む欄だけを自前で宣言する。
// 部品への変更（パッチ）は patches/@archireport+react-native-svg-draw+3.2.2.patch。入口から useDrawHook を出す・撮影面の受け口・履歴の配列を直接変えない、の3点。

type ItemLike = {type: string; text?: string; strokeWidth?: number};

type DrawHookLike = {
    drawState: {doneItems: ItemLike[]; screenStates: ItemLike[][]};
    dispatchDrawStates: (action: Record<string, unknown>) => void;
    currentItem: {value: ItemLike | null};
    strokeWidth: {value: number};
    color: {value: string};
    onColorStrokeChange: () => void;
    itemIsSelected: {value: boolean};
    cancelLastAction: () => void;
    deleteSelectedItem: () => void;
    doSnapshot: () => void;
    setSnapShotRequested: (requested: boolean) => void;
};

const useDraw = useDrawHook as unknown as () => DrawHookLike;

// Weaver の道具 → 部品の drawingMode
const MODE_OF_TOOL: Record<DrawTool, string> = {
    pen: 'pen',
    arrow: 'singleHead',
    text: 'text',
    rect: 'rectangle',
    ellipse: 'ellipse',
    redact: 'pen',
};

const isEmptyText = (item: ItemLike) => item.type === 'text' && !(item.text || '').trim();

const styles = StyleSheet.create({
    fill: {
        flex: 1,
    },
});

// 開いたときに色＝赤・太さ＝普通を部品へ入れる
function Defaults({children}: {children: React.ReactNode}) {
    const {color, strokeWidth} = useDraw();
    useLayoutEffect(() => {
        color.value = IMAGE_EDIT_COLORS[IMAGE_EDIT_DEFAULT_COLOR];
        strokeWidth.value = IMAGE_EDIT_WIDTHS[IMAGE_EDIT_DEFAULT_WIDTH];
    }, [color, strokeWidth]);
    return <>{children}</>;
}

export function ImageEditDrawProvider({children}: {children: React.ReactNode}) {
    return (
        <DrawProvider>
            <Defaults>{children}</Defaults>
        </DrawProvider>
    );
}

type CanvasProps = {
    canvasKey: number;
    uri: string;
    snapshotSize: {width: number; height: number};
    quality: number;
    inputEnabled: boolean;
    onExported: (canvasKey: number, uri: string) => void;
};

// 描画面。入力を受けるかは inputEnabled で決める（道具を選んでいない間は、触れても線が入らない）。
// canvasKey が変わると描画面だけを作り直す（Provider は残るので、書き込みは残る）
export function ImageEditCanvas({canvasKey, uri, snapshotSize, quality, inputEnabled, onExported}: CanvasProps) {
    const image = useMemo(() => ({uri}), [uri]);

    // 作り直す前の描画面から遅れて届いた結果を見分けられるよう、その描画面が作られたときの canvasKey を付けて返す
    const actionWithSnapShotUri = useCallback(async (shotUri: string) => {
        onExported(canvasKey, shotUri);
    }, [canvasKey, onExported]);

    return (
        <View style={[styles.fill, {pointerEvents: inputEnabled ? 'auto' : 'none'}]}>
            <DrawCore
                key={canvasKey}
                image={image}
                backgroundColor='#000000'
                actionWithSnapShotUri={actionWithSnapShotUri}
                snapshotSize={snapshotSize}
                snapshotQuality={quality}
            />
        </View>
    );
}

// 画面から部品を操作する口。ImageEditDrawProvider の内側で使う
export function useImageEditDraw() {
    const {
        drawState,
        dispatchDrawStates,
        currentItem,
        strokeWidth,
        color,
        onColorStrokeChange,
        itemIsSelected,
        cancelLastAction,
        deleteSelectedItem,
        doSnapshot,
        setSnapShotRequested,
    } = useDraw();

    // 編集中（選択中）の図形があるか。図形そのものを毎フレーム JS へ送らないよう、真偽だけを前回と違うときに写す
    const [hasCurrent, setHasCurrent] = useState(false);
    useAnimatedReaction(
        () => Boolean(currentItem.value),
        (now, prev) => {
            if (now !== prev) {
                runOnJS(setHasCurrent)(now);
            }
        },
        [currentItem],
    );

    // 押した瞬間の値を読むために、最新の履歴を ref にも持つ
    const stateRef = useRef(drawState);
    stateRef.current = drawState;

    // 文字の履歴の補い（詳細設計 §11.3）: 確定済みの図形が増えたとき、最後の履歴と中身が違えば履歴を1つ積む。
    // 部品は、押して置いた文字・入力後の文字を履歴に積まないため、補わないと「元に戻す」が文字ごと・中身だけ消える
    const doneCount = useRef(0);
    useEffect(() => {
        const done = drawState.doneItems;
        const grew = done.length > doneCount.current;
        doneCount.current = done.length;
        if (!grew) {
            return;
        }
        const last = drawState.screenStates[drawState.screenStates.length - 1] || [];

        // 部品は図形を UI→JS で別々に複製して運ぶため、参照は一致しない。中身（構造）で比べる
        if (!sameDrawItems(last, done)) {
            dispatchDrawStates({type: 'ADD_SCREEN_STATE', currentItem: null});
        }
    }, [drawState.doneItems, drawState.screenStates, dispatchDrawStates]);

    // 編集中の図形があれば確定する（部品の doSnapshot の前半と同じ）
    const commitCurrent = useCallback(() => {
        const item = currentItem.value;
        if (item) {
            dispatchDrawStates({type: 'ADD_DONE_ITEM', item});
            currentItem.value = null;
        }
        itemIsSelected.value = false;
    }, [dispatchDrawStates, currentItem, itemIsSelected]);

    // 道具の切替（追補 §2.3 R-1・R-2）。順序は「①編集中の図形を確定 → ②その後で色・太さを入れる」。
    // 先に色・太さを入れると、部品は編集中の図形の色・太さを書き換える（直前の矢印が黒・24 に、黒塗りが赤・4 に化ける）。
    // ①は、部品の drawingMode が変わる切替なら部品が行う（アダプターは確定しない）。変わらない切替（ペン⇄黒塗り）はここで確定する。
    // ②は、道具が変わった後の effect で入れる（部品の effect は子なので、同じ描画の中で先に走る）
    const modeRef = useRef('pen'); // 部品の drawingMode（初期値は pen）
    const toolRef = useRef<DrawTool | null>(null);
    const [activeTool, setActiveTool] = useState<DrawTool | null>(null);
    const lastColor = useRef<string>(IMAGE_EDIT_COLORS[IMAGE_EDIT_DEFAULT_COLOR]); // 最後に選ばれた色・太さ（黒塗りから戻す値）
    const lastWidth = useRef<number>(IMAGE_EDIT_WIDTHS[IMAGE_EDIT_DEFAULT_WIDTH]);
    const redactApplied = useRef(false);

    const setTool = useCallback((tool: DrawTool | null) => {
        toolRef.current = tool;
        if (tool) {
            const mode = MODE_OF_TOOL[tool];
            if (mode === modeRef.current) {
                commitCurrent();
            }
            modeRef.current = mode;
            dispatchDrawStates({type: 'SET_DRAWING_MODE', drawingMode: mode});
        } else {
            // 解除
            commitCurrent();
            Keyboard.dismiss();
        }
        setActiveTool(tool);
    }, [dispatchDrawStates, commitCurrent]);

    useEffect(() => {
        if (activeTool === 'redact') {
            color.value = IMAGE_EDIT_COLORS.black;
            strokeWidth.value = IMAGE_EDIT_REDACT_WIDTH;
            redactApplied.current = true;
        } else if (redactApplied.current) {
            color.value = lastColor.current;
            strokeWidth.value = lastWidth.current;
            redactApplied.current = false;
        }
    }, [activeTool, color, strokeWidth]);

    // 黒塗りの間の見張り（追補 §2.3 R-6・§2.3.1）。黒塗りを選んでいる間に、帯以外の図形を押して選ぶと、部品は共有の色・太さをその図形の値へ書き換える。
    // 放っておくと次の帯が細い色線になり、hasRedaction が偽になる（J-A が空振りする）。黒・24 以外になったら、①選ばれた図形を解除と同じ処理で確定 → ②黒・24 を入れ直す。
    // 順序は R-1 と同じ（先に入れ直すと、選ばれた図形が黒・24 に化ける）。値は、反応が届いた時点の最新を読む（色と太さが別々に書かれても、揃った後の値で判定する）。
    // 入れ直しの書き込みでもう一度反応が来るが、そのときは黒・24 なので何もしない（ループしない）。黒・24 の帯を押したときも値が変わらず、何も起きない
    const guardRedact = useCallback(() => {
        if (toolRef.current !== 'redact' || !redactApplied.current) {
            return;
        }
        if (color.value === IMAGE_EDIT_COLORS.black && strokeWidth.value === IMAGE_EDIT_REDACT_WIDTH) {
            return;
        }
        commitCurrent();
        Keyboard.dismiss();
        color.value = IMAGE_EDIT_COLORS.black;
        strokeWidth.value = IMAGE_EDIT_REDACT_WIDTH;
    }, [color, strokeWidth, commitCurrent]);

    useAnimatedReaction(
        () => `${color.value}|${strokeWidth.value}`,
        (now, prev) => {
            if (now !== prev) {
                runOnJS(guardRedact)();
            }
        },
        [color, strokeWidth, guardRedact],
    );

    // 黒塗りの間は黒・24 を崩さない（R-3。画面も段を出さないが、処理でも弾く）。値は覚えておく
    const setColor = useCallback((c: DrawColor) => {
        lastColor.current = IMAGE_EDIT_COLORS[c];
        if (toolRef.current === 'redact') {
            return;
        }
        color.value = IMAGE_EDIT_COLORS[c];
        onColorStrokeChange();
    }, [color, onColorStrokeChange]);

    const setWidth = useCallback((w: DrawWidth) => {
        lastWidth.current = IMAGE_EDIT_WIDTHS[w];
        if (toolRef.current === 'redact') {
            return;
        }
        strokeWidth.value = IMAGE_EDIT_WIDTHS[w];
        onColorStrokeChange();
    }, [strokeWidth, onColorStrokeChange]);

    const getMarksCount = useCallback(() => {
        return countMarks(stateRef.current.doneItems, currentItem.value);
    }, [currentItem]);

    // 黒塗りがあるか（J-A。画面は「添付」を押した時点で1回読む）
    const hasRedaction = useCallback(() => {
        return detectRedaction(stateRef.current.doneItems, currentItem.value);
    }, [currentItem]);

    // キーボードを閉じ、編集中の図形を確定し、空の文字を取り除いてから、撮影を要求する（数えない書き込みを画像に焼き込まない）
    const requestExport = useCallback(() => {
        Keyboard.dismiss();

        const current = currentItem.value;
        if (current && isEmptyText(current)) {
            currentItem.value = null;
            itemIsSelected.value = false;
        }

        const done = stateRef.current.doneItems;
        for (let i = done.length - 1; i >= 0; i--) {
            if (isEmptyText(done[i])) {
                dispatchDrawStates({type: 'DELETE_DONE_ITEM', indice: i});
            }
        }

        doSnapshot();
    }, [currentItem, itemIsSelected, dispatchDrawStates, doSnapshot]);

    // 部品に残った撮影の要求を消す。消さないと、作り直した新しい描画面が自動で撮り始める
    const cancelExport = useCallback(() => {
        setSnapShotRequested(false);
    }, [setSnapShotRequested]);

    return {
        canUndo: drawState.screenStates.length > 1 || hasCurrent,
        hasSelection: hasCurrent,
        getMarksCount,
        hasRedaction,
        setTool,
        setColor,
        setWidth,
        undo: cancelLastAction,
        deleteSelected: deleteSelectedItem,
        requestExport,
        cancelExport,
    };
}
