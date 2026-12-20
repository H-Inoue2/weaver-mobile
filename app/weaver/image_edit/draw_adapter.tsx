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
    IMAGE_EDIT_WIDTHS,
    type DrawColor,
    type DrawTool,
    type DrawWidth,
} from './constants';
import {countMarks} from './rules';

// 部品（@archireport/react-native-svg-draw 3.2.2）に触れる唯一のファイル（詳細設計 §4.6）。
// 部品の内部仕様はここに閉じ込める。部品の型（DrawState・DrawItem）は型定義に届かない（any になる）ので、読む欄だけを自前で宣言する。
// 部品への変更（パッチ）は patches/@archireport+react-native-svg-draw+3.2.2.patch。入口から useDrawHook を出す・撮影面の受け口・履歴の配列を直接変えない、の3点。

type ItemLike = {type: string; text?: string};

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
        const same = last.length === done.length && last.every((item, i) => item === done[i]);
        if (!same) {
            dispatchDrawStates({type: 'ADD_SCREEN_STATE', currentItem: null});
        }
    }, [drawState.doneItems, drawState.screenStates, dispatchDrawStates]);

    const setTool = useCallback((tool: DrawTool | null) => {
        if (tool) {
            dispatchDrawStates({type: 'SET_DRAWING_MODE', drawingMode: MODE_OF_TOOL[tool]});
            return;
        }

        // 解除: 編集中の図形があれば確定する（部品の doSnapshot の前半と同じ）
        const item = currentItem.value;
        if (item) {
            dispatchDrawStates({type: 'ADD_DONE_ITEM', item});
            currentItem.value = null;
        }
        itemIsSelected.value = false;
        Keyboard.dismiss();
    }, [dispatchDrawStates, currentItem, itemIsSelected]);

    const setColor = useCallback((c: DrawColor) => {
        color.value = IMAGE_EDIT_COLORS[c];
        onColorStrokeChange();
    }, [color, onColorStrokeChange]);

    const setWidth = useCallback((w: DrawWidth) => {
        strokeWidth.value = IMAGE_EDIT_WIDTHS[w];
        onColorStrokeChange();
    }, [strokeWidth, onColorStrokeChange]);

    const getMarksCount = useCallback(() => {
        return countMarks(stateRef.current.doneItems, currentItem.value);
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
        setTool,
        setColor,
        setWidth,
        undo: cancelLastAction,
        deleteSelected: deleteSelectedItem,
        requestExport,
        cancelExport,
    };
}
