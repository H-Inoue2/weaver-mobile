// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

import React, {createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState} from 'react';
import {Image, Keyboard, StyleSheet, Text, TextInput, View, type LayoutChangeEvent} from 'react-native';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import Svg, {Path, Text as SvgText} from 'react-native-svg';
import {captureRef} from 'react-native-view-shot';

import {useWeaverMessage} from '../messages';

import {
    IMAGE_EDIT_COLORS,
    IMAGE_EDIT_EXPORT_SETTLE_FRAMES,
    IMAGE_EDIT_HIT_SLOP,
    IMAGE_EDIT_WIDTHS,
    type DrawColor,
    type DrawTool,
    type DrawWidth,
} from './constants';
import {
    DRAW_GESTURE_IDLE,
    TEXT_BASELINE_RATIO,
    TEXT_CENTER_RATIO,
    TEXT_HEIGHT_RATIO,
    drawReducer,
    fitStage,
    initialDrawModel,
    marksInput,
    shapeBounds,
    shapePath,
    stepGesture,
    textFontSize,
    toBase,
    translateShape,
    type DrawAction,
    type DrawGestureEvent,
    type DrawGestureState,
    type DrawModel,
    type Point,
    type Shape,
    type Size,
    type Stage,
    type TextEditing,
} from './draw_model';
import {countMarks} from './rules';

// 自前の描画のアダプター（詳細設計 §4.6・§7）。指の入力・描画・文字の入力欄・書き出しに触れる唯一のファイル。
// 判断（何が起きたら状態がどう変わるか）は持たない。reducer・指の入力の状態機械は draw_model.ts（純関数）に置き、ここは出来事を渡して、返った action を出すだけ。
// 外向きの口（ImageEditDrawProvider・ImageEditCanvas・useImageEditDraw）は部品を使っていた版から変えない（不変条件 I-1）。
// 描画・入力に Reanimated は使わない（I-3）。なぞる入力は gesture-handler の JS 側のコールバックだけで受ける（I-2）。

const WHITE = '#FFFFFF';
const BLACK = '#000000';

// 選択の枠（画面上の pt）。黒（不透明度 0.5）の実線の上へ白の破線
const SELECT_MARGIN = 6;
const SELECT_BLACK_WIDTH = 3;
const SELECT_WHITE_WIDTH = 1.5;
const SELECT_DASH_ON = 6;
const SELECT_DASH_OFF = 4;

// 入力中の印（文字の高さの縦線。白 2pt＋黒の縁 4pt）
const CARET_WHITE_WIDTH = 2;
const CARET_BLACK_WIDTH = 4;

const styles = StyleSheet.create({
    root: {
        flex: 1,
        overflow: 'hidden',
        backgroundColor: BLACK,
    },
    fill: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
    },
    noTouch: {
        pointerEvents: 'none',
    },
    cover: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: BLACK,
        pointerEvents: 'none',
    },
    surface: {
        position: 'absolute',
        top: 0,
        left: 0,
        backgroundColor: WHITE,
    },
    stageBox: {
        position: 'absolute',
        backgroundColor: WHITE,
    },
    svgLayer: {
        position: 'absolute',
        top: 0,
        left: 0,
        pointerEvents: 'none',
    },
    hintWrap: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 12,
        alignItems: 'center',
        pointerEvents: 'none',
    },
    hintBox: {
        backgroundColor: 'rgba(0,0,0,0.6)',
        borderRadius: 8,
        paddingVertical: 8,
        paddingHorizontal: 12,
    },
    hintText: {
        color: WHITE,
        fontSize: 14,
    },
    textInput: {
        position: 'absolute',
        top: 8,
        left: 12,
        right: 12,
        height: 44,
        paddingHorizontal: 12,
        borderRadius: 8,
        backgroundColor: WHITE,
        color: BLACK,
        fontSize: 17,
    },
});

// ---------------------------------------------------------------- 状態（Provider）。reducer 1つが、図形・選択・控え・道具・色・太さ・base を持つ（I-4）

type ExportRequest = {gen: number} | null;

type ImageEditDrawApi = {
    canUndo: boolean;
    hasSelection: boolean;
    getMarksCount: () => number;
    setTool: (tool: DrawTool | null) => void;
    setColor: (color: DrawColor) => void;
    setWidth: (width: DrawWidth) => void;
    undo: () => void;
    deleteSelected: () => void;
    requestExport: () => void;
    cancelExport: () => void;
};

// 描画面の内側だけが読む Context（なぞる間は毎フレーム変わる）。口の Context とは分ける（I-10）
type CanvasContextValue = {
    model: DrawModel;
    dispatch: React.Dispatch<DrawAction>;
    request: ExportRequest;
    modelRef: React.RefObject<DrawModel>;
    genRef: React.RefObject<number>;
    liveTextRef: React.RefObject<string>;
    commitText: () => void;
    commitEditing: (editing: TextEditing) => void;
    finishRequest: (gen: number) => void;
};

const DrawApiContext = createContext<ImageEditDrawApi | null>(null);
const CanvasContext = createContext<CanvasContextValue | null>(null);

export function ImageEditDrawProvider({children}: {children: React.ReactNode}) {
    const [model, dispatch] = useReducer(drawReducer, undefined, initialDrawModel);
    const modelRef = useRef(model);
    modelRef.current = model;

    // 入力中の文字（非制御の入力欄から ref にだけ控える）。入力ごとに、始めの文字へ戻す
    const liveTextRef = useRef('');
    useLayoutEffect(() => {
        liveTextRef.current = model.editing ? model.editing.initial : '';
    }, [model.editing]);

    // 書き出しの世代番号（要求・取り消しのたびに +1）と、いまの要求
    const genRef = useRef(0);
    const pendingRef = useRef(false);
    const [request, setRequest] = useState<ExportRequest>(null);

    // 文字の確定: editing があれば TEXT_COMMIT を出すだけ。同じ入力に対して複数回呼ばれても、reducer が2回目を無視する
    const commitText = useCallback(() => {
        if (modelRef.current.editing) {
            dispatch({type: 'TEXT_COMMIT', text: liveTextRef.current});
        }
    }, []);

    // 入力欄の blur・完了から。別の入力に替わった後の遅れた呼び出しで、新しい入力を確定しない
    const commitEditing = useCallback((editing: TextEditing) => {
        if (modelRef.current.editing === editing) {
            dispatch({type: 'TEXT_COMMIT', text: liveTextRef.current});
        }
    }, []);

    const finishRequest = useCallback((gen: number) => {
        if (genRef.current === gen) {
            pendingRef.current = false;
            setRequest(null);
        }
    }, []);

    const canUndo = model.history.length > 0 || model.editing != null;
    const hasSelection = model.selectedId != null;

    // 口の値は、canUndo・hasSelection が変わったときだけ作り直す。関数は dispatch と ref しか使わない（I-10）
    const api = useMemo<ImageEditDrawApi>(() => ({
        canUndo,
        hasSelection,
        getMarksCount: () => {
            const {doneItems, currentItem} = marksInput(modelRef.current, liveTextRef.current);
            return countMarks(doneItems, currentItem);
        },
        setTool: (tool) => {
            commitText();
            if (tool === null) {
                Keyboard.dismiss();
            }
            dispatch({type: 'SET_TOOL', tool});
        },
        setColor: (color) => dispatch({type: 'SET_COLOR', color}),
        setWidth: (width) => dispatch({type: 'SET_WIDTH', width}),
        undo: () => dispatch({type: 'UNDO'}),
        deleteSelected: () => dispatch({type: 'DELETE_SELECTED'}),
        requestExport: () => {
            if (pendingRef.current) {
                return;
            }

            // 確定 → なぞっている途中ならそこまでを確定 → 選択を外す、を同じ呼び出しの中で続けて出す（確定済みの図形がそろった書き出し専用の面が取り付く）
            commitText();
            dispatch({type: 'PAN_END'});
            dispatch({type: 'DESELECT'});
            Keyboard.dismiss();
            genRef.current += 1;
            pendingRef.current = true;
            setRequest({gen: genRef.current});
        },
        cancelExport: () => {
            genRef.current += 1;
            pendingRef.current = false;
            setRequest(null);
        },
    }), [canUndo, hasSelection, commitText]);

    const canvasValue = useMemo<CanvasContextValue>(() => ({
        model,
        dispatch,
        request,
        modelRef,
        genRef,
        liveTextRef,
        commitText,
        commitEditing,
        finishRequest,
    }), [model, request, commitText, commitEditing, finishRequest]);

    return (
        <DrawApiContext.Provider value={api}>
            <CanvasContext.Provider value={canvasValue}>
                {children}
            </CanvasContext.Provider>
        </DrawApiContext.Provider>
    );
}

// 画面から描画を操作する口。ImageEditDrawProvider の内側で使う
export function useImageEditDraw(): ImageEditDrawApi {
    const api = useContext(DrawApiContext);
    if (!api) {
        throw new Error('useImageEditDraw must be used inside ImageEditDrawProvider');
    }
    return api;
}

// ---------------------------------------------------------------- 図形の描き方

function ShapeViewBase({shape}: {shape: Shape}) {
    const color = IMAGE_EDIT_COLORS[shape.color];
    if (shape.kind === 'text') {
        const size = textFontSize(shape.width);
        return (
            <SvgText
                x={shape.at.x}
                y={shape.at.y + (size * TEXT_BASELINE_RATIO)}
                fontSize={size}
                fill={color}
                fontWeight='bold'
            >
                {shape.text}
            </SvgText>
        );
    }
    return (
        <Path
            d={shapePath(shape)}
            fill='none'
            stroke={color}
            strokeWidth={IMAGE_EDIT_WIDTHS[shape.width]}
            strokeLinecap='round'
            strokeLinejoin='round'
        />
    );
}
const ShapeView = memo(ShapeViewBase);

const viewBoxOf = (base: Size) => `0 0 ${base.width} ${base.height}`;

// ② 表示の下半分: 地・表示枠・画像・確定済みの層。途中の図形が変わっても描き直さない（受け取るのは uri・stage・base・shapes・動かしている図形の id だけ。I-9）
function BaseLayerBase({uri, stage, base, shapes, hiddenId}: {uri: string; stage: Stage; base: Size | null; shapes: Shape[]; hiddenId: number | null}) {
    const source = useMemo(() => ({uri}), [uri]);
    return (
        <View style={[styles.fill, styles.noTouch]}>
            <View style={[styles.stageBox, {left: stage.x, top: stage.y, width: stage.width, height: stage.height}]}>
                <Image
                    source={source}
                    style={styles.fill}
                    resizeMode='stretch'
                    fadeDuration={0}
                />
                {base ? (
                    <Svg
                        width={stage.width}
                        height={stage.height}
                        viewBox={viewBoxOf(base)}
                        preserveAspectRatio='none'
                        style={styles.svgLayer}
                    >
                        {shapes.map((s) => (s.id === hiddenId ? null : (
                            <ShapeView
                                key={s.id}
                                shape={s}
                            />
                        )))}
                    </Svg>
                ) : null}
            </View>
        </View>
    );
}
const BaseLayer = memo(BaseLayerBase);

const rectPath = (x: number, y: number, w: number, h: number) => `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`;

// ② 表示の上半分: 途中の層。途中の図形・動かしている図形・選択の枠・入力中の印
function DraftLayer({stage, base, model}: {stage: Stage; base: Size; model: DrawModel}) {
    const {draft, selectedId, shapes, editing} = model;
    const px = 1 / stage.scale;

    let live: Shape | null = null;
    if (draft && draft.kind === 'new') {
        live = draft.shape;
    } else if (draft && draft.kind === 'move') {
        const moving = shapes.find((s) => s.id === draft.id);
        live = moving ? translateShape(moving, draft.dx, draft.dy) : null;
    }

    const movingSelected = draft && draft.kind === 'move' && draft.id === selectedId;
    const selected = movingSelected ? live : (shapes.find((s) => s.id === selectedId) ?? null);

    let frame: React.ReactNode = null;
    if (selected) {
        const b = shapeBounds(selected);
        const m = SELECT_MARGIN * px;
        const d = rectPath(b.x - m, b.y - m, b.width + (2 * m), b.height + (2 * m));
        frame = (
            <>
                <Path
                    d={d}
                    fill='none'
                    stroke={BLACK}
                    strokeOpacity={0.5}
                    strokeWidth={SELECT_BLACK_WIDTH * px}
                />
                <Path
                    d={d}
                    fill='none'
                    stroke={WHITE}
                    strokeWidth={SELECT_WHITE_WIDTH * px}
                    strokeDasharray={`${SELECT_DASH_ON * px} ${SELECT_DASH_OFF * px}`}
                />
            </>
        );
    }

    let caret: React.ReactNode = null;
    if (editing) {
        const target = editing.id === null ? null : shapes.find((s) => s.id === editing.id);
        const size = textFontSize(target ? target.width : model.width);
        const top = editing.id === null ? editing.at.y - (size * TEXT_CENTER_RATIO) : editing.at.y;
        const d = `M ${editing.at.x} ${top} L ${editing.at.x} ${top + (size * TEXT_HEIGHT_RATIO)}`;
        caret = (
            <>
                <Path
                    d={d}
                    stroke={BLACK}
                    strokeWidth={CARET_BLACK_WIDTH * px}
                />
                <Path
                    d={d}
                    stroke={WHITE}
                    strokeWidth={CARET_WHITE_WIDTH * px}
                />
            </>
        );
    }

    if (!live && !frame && !caret) {
        return null;
    }
    return (
        <Svg
            width={stage.width}
            height={stage.height}
            viewBox={viewBoxOf(base)}
            preserveAspectRatio='none'
            style={[styles.svgLayer, {left: stage.x, top: stage.y}]}
        >
            {live ? (
                <ShapeView shape={live}/>
            ) : null}
            {frame}
            {caret}
        </Svg>
    );
}

// ---------------------------------------------------------------- ③ 入力の層

type LiveLayout = {stage: Stage | null; base: Size | null};

type InputLayerProps = {
    live: React.RefObject<LiveLayout>;
    modelRef: React.RefObject<DrawModel>;
    dispatch: React.Dispatch<DrawAction>;
    commitText: () => void;
};

// 指は Gesture.Pan().runOnJS(true) 1つだけ（R-15 で実機で動いた形）。1回の指の間の控えは DrawGestureState 1つを ref で持ち、変換は stepGesture に任せる。
// ジェスチャーは取り付けの間に1回だけ作る（コールバックは ref から最新の stage・base・model を読む）。props はすべて安定した参照なので、なぞる間は描き直されない
function InputLayerBase({live, modelRef, dispatch, commitText}: InputLayerProps) {
    const stateRef = useRef<DrawGestureState>(DRAW_GESTURE_IDLE);
    const frameRef = useRef<number | null>(null);
    const feedRef = useRef<(event: DrawGestureEvent) => void>(() => undefined);

    // どの出来事も、この1つの手順で処理する（順を変えない）: ①stepGesture ②文字の確定 ③action を順に出す ④点が残っていれば描画フレームを1つ予約
    const feed = useCallback((event: DrawGestureEvent) => {
        const step = stepGesture(stateRef.current, event);
        stateRef.current = step.state;
        if (step.commitText) {
            commitText();
        }
        for (const action of step.actions) {
            dispatch(action);
        }

        const hasPending = step.state.pending.length > 0;
        if (hasPending && frameRef.current === null) {
            frameRef.current = requestAnimationFrame(() => {
                frameRef.current = null;
                feedRef.current({type: 'frame'});
            });
        } else if (!hasPending && frameRef.current !== null) {
            cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
        }
    }, [commitText, dispatch]);
    feedRef.current = feed;

    // 入力の層が外れるとき: 予約を取り消し、控えを戻す（stepGesture は通さない。途中の図形の後始末は外す側の操作が行う）
    useEffect(() => () => {
        if (frameRef.current !== null) {
            cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
        }
        stateRef.current = DRAW_GESTURE_IDLE;
    }, []);

    const gesture = useMemo(() => {
        const toPoint = (e: {x: number; y: number}): Point | null => {
            const {stage, base} = live.current;
            return stage && base ? toBase({x: e.x, y: e.y}, stage, base) : null;
        };
        const slopNow = () => IMAGE_EDIT_HIT_SLOP / (live.current.stage ? live.current.stage.scale : 1);

        return Gesture.Pan().
            runOnJS(true).
            onBegin((e) => {
                const p = toPoint(e);
                if (p) {
                    feedRef.current({type: 'begin', p, editing: modelRef.current.editing !== null});
                }
            }).
            onStart((e) => {
                const p = toPoint(e);
                if (p) {
                    feedRef.current({type: 'start', p, slop: slopNow()});
                }
            }).
            onUpdate((e) => {
                const p = toPoint(e);
                if (p) {
                    feedRef.current({type: 'update', p});
                }
            }).
            onEnd(() => {
                feedRef.current({type: 'end'});
            }).
            onFinalize(() => {
                feedRef.current({type: 'finalize', slop: slopNow()});
            });
    }, [live, modelRef]);

    return (
        <GestureDetector gesture={gesture}>
            <View
                testID='image_edit.input_layer'
                collapsable={false}
                style={styles.fill}
            />
        </GestureDetector>
    );
}
const InputLayer = memo(InputLayerBase);

// ---------------------------------------------------------------- ① 書き出し専用の面

type SurfaceProps = {
    gen: number;
    uri: string;
    size: Size;
    base: Size | null;
    shapes: Shape[];
    quality: number;
    onDone: (gen: number, uri: string | null) => void;
};

type CaptureLatest = {current: {quality: number; onDone: (gen: number, uri: string | null) => void}};

// 描画フレームを IMAGE_EDIT_EXPORT_SETTLE_FRAMES 回待ってから、面を1回だけ撮る。戻り値は取り消し（面が外れたら、待ちも結果も捨てる）。
// 撮り方は §7.7 の4: 幅・高さは渡さず（面の大きさ＝出力の画素）、useRenderInContext を常に渡す（iOS は既定の撮り方だと、大きい面で白紙を成功で返す）
function captureAfterFrames(surfaceRef: React.RefObject<View | null>, gen: number, latest: CaptureLatest): () => void {
    let cancelled = false;
    let frameId: number | null = null;

    const done = (shot: string | null) => {
        if (!cancelled) {
            latest.current.onDone(gen, shot);
        }
    };

    const capture = () => {
        captureRef(surfaceRef, {format: 'jpg', quality: latest.current.quality, result: 'tmpfile', useRenderInContext: true}).then(done, () => done(null));
    };

    const wait = (frames: number) => {
        if (frames <= 0) {
            frameId = null;
            capture();
            return;
        }
        frameId = requestAnimationFrame(() => wait(frames - 1));
    };
    wait(IMAGE_EDIT_EXPORT_SETTLE_FRAMES);

    return () => {
        cancelled = true;
        if (frameId !== null) {
            cancelAnimationFrame(frameId);
        }
    };
}

// 確定済みの図形だけを、出力と同じ大きさ（snapshotSize）で描く。選択の枠・途中の図形・入力中の印・入力欄・案内は入れない（I-6）。
// 中身は View・Image・Svg（Path・Text）だけにする（renderInContext の引き換えに当たる物を置かない）。
// 画像の読み込みと配置の両方が済み、描画フレームを待ってから、1回だけ撮る
function ExportSurface({gen, uri, size, base, shapes, quality, onDone}: SurfaceProps) {
    const surfaceRef = useRef<View>(null);
    const [loaded, setLoaded] = useState(false);
    const [laid, setLaid] = useState(false);
    const source = useMemo(() => ({uri}), [uri]);

    // 撮る処理が読む値は ref 経由にする（依存に入れると、描き直しのたびに待ちが最初からになる）
    const latest = useRef({quality, onDone});
    latest.current = {quality, onDone};

    useEffect(() => {
        if (!loaded || !laid) {
            return undefined;
        }
        return captureAfterFrames(surfaceRef, gen, latest);
    }, [loaded, laid, gen]);

    const onLayout = useCallback((e: LayoutChangeEvent) => {
        const {width, height} = e.nativeEvent.layout;
        if (width > 0 && height > 0) {
            setLaid(true);
        }
    }, []);

    return (
        <View
            ref={surfaceRef}
            testID='image_edit.export_surface'
            collapsable={false}
            onLayout={onLayout}
            style={[styles.surface, {width: size.width, height: size.height}]}
        >
            <Image
                testID='image_edit.export_image'
                source={source}
                style={styles.fill}
                resizeMode='stretch'
                fadeDuration={0}
                onLoad={() => setLoaded(true)}
                onError={() => onDone(gen, null)}
            />
            {base ? (
                <Svg
                    width={size.width}
                    height={size.height}
                    viewBox={viewBoxOf(base)}
                    preserveAspectRatio='none'
                    style={styles.svgLayer}
                >
                    {shapes.map((s) => (
                        <ShapeView
                            key={s.id}
                            shape={s}
                        />
                    ))}
                </Svg>
            ) : null}
        </View>
    );
}

// ---------------------------------------------------------------- 描画面

type CanvasProps = {
    canvasKey: number;
    uri: string;
    snapshotSize: {width: number; height: number};
    quality: number;
    inputEnabled: boolean;
    onExported: (canvasKey: number, uri: string) => void;
};

// canvasKey が変わると、根の View から下の5層と、その描画面だけの控え（取り付けられた時点の世代番号・入れ物の大きさ・書き出しの待ち）を作り直す。
// 図形・選択・控え・道具・色・太さ・base は Provider に残る（I-4）
export function ImageEditCanvas({canvasKey, uri, snapshotSize, quality, inputEnabled, onExported}: CanvasProps) {
    return (
        <CanvasBody
            key={canvasKey}
            canvasKey={canvasKey}
            uri={uri}
            snapshotSize={snapshotSize}
            quality={quality}
            inputEnabled={inputEnabled}
            onExported={onExported}
        />
    );
}

function CanvasBody({canvasKey, uri, snapshotSize, quality, inputEnabled, onExported}: CanvasProps) {
    const ctx = useContext(CanvasContext);
    if (!ctx) {
        throw new Error('ImageEditCanvas must be used inside ImageEditDrawProvider');
    }
    const {model, dispatch, request, modelRef, genRef, liveTextRef, commitText, commitEditing, finishRequest} = ctx;
    const t = useWeaverMessage();

    // 入れ物の大きさ（根の View の onLayout）。作り直しで未定に戻る
    const [container, setContainer] = useState<Size | null>(null);

    // この描画面が取り付けられた時点の世代番号。これ以下の要求では撮らない（I-8）
    const [mountGen] = useState(() => genRef.current);

    const aliveRef = useRef(true);
    useEffect(() => {
        aliveRef.current = true;
        return () => {
            aliveRef.current = false;
        };
    }, []);

    const onExportedRef = useRef(onExported);
    onExportedRef.current = onExported;

    const stage = useMemo(() => (container ? fitStage(container, snapshotSize, model.base) : null), [container, snapshotSize, model.base]);

    const live = useRef<LiveLayout>({stage, base: model.base});
    live.current = {stage, base: model.base};

    const onLayout = useCallback((e: LayoutChangeEvent) => {
        const {width, height} = e.nativeEvent.layout;
        setContainer((prev) => (prev && prev.width === width && prev.height === height ? prev : {width, height}));

        // base を決める（2回目以降は reducer が無視する。入れ物が小さい配置では決めない）
        const fitted = fitStage({width, height}, snapshotSize, null);
        if (fitted) {
            dispatch({type: 'SET_BASE', size: {width: fitted.width, height: fitted.height}, container: {width, height}});
        }
    }, [snapshotSize, dispatch]);

    const onSurfaceDone = useCallback((gen: number, shot: string | null) => {
        // 世代が違う・描画面が外れた → 何も呼ばない
        if (!aliveRef.current || genRef.current !== gen) {
            return;
        }
        if (shot) {
            onExportedRef.current(canvasKey, shot);
        }
        finishRequest(gen);
    }, [canvasKey, genRef, finishRequest]);

    // 入力欄は入力ごとに作り直す（key）
    const editKey = useRef<{editing: TextEditing | null; n: number}>({editing: null, n: 0});
    if (editKey.current.editing !== model.editing) {
        editKey.current = {editing: model.editing, n: editKey.current.n + 1};
    }

    const base = model.base;
    const showSurface = request !== null && request.gen > mountGen;
    const hiddenId = model.draft && model.draft.kind === 'move' ? model.draft.id : null;
    const editing = model.editing;
    const label = t('weaver.image_edit.tool.text');

    return (
        <View
            testID='image_edit.canvas_root'
            style={styles.root}
            onLayout={onLayout}
        >
            {showSurface && request ? (
                <ExportSurface
                    gen={request.gen}
                    uri={uri}
                    size={snapshotSize}
                    base={base}
                    shapes={model.shapes}
                    quality={quality}
                    onDone={onSurfaceDone}
                />
            ) : null}
            <View style={styles.cover}>
                {stage ? (
                    <BaseLayer
                        uri={uri}
                        stage={stage}
                        base={base}
                        shapes={model.shapes}
                        hiddenId={hiddenId}
                    />
                ) : null}
                {stage && base ? (
                    <DraftLayer
                        stage={stage}
                        base={base}
                        model={model}
                    />
                ) : null}
            </View>
            {inputEnabled && base && stage ? (
                <InputLayer
                    live={live}
                    modelRef={modelRef}
                    dispatch={dispatch}
                    commitText={commitText}
                />
            ) : null}
            {model.tool === null && !request ? (
                <View
                    testID='image_edit.hint'
                    style={styles.hintWrap}
                >
                    <View style={styles.hintBox}>
                        <Text style={styles.hintText}>{t('weaver.image_edit.hint')}</Text>
                    </View>
                </View>
            ) : null}
            {editing && !request ? (
                <TextInput
                    key={editKey.current.n}
                    testID='image_edit.text_input'
                    style={styles.textInput}
                    autoFocus={true}
                    defaultValue={editing.initial}
                    onChangeText={(text) => {
                        liveTextRef.current = text;
                    }}
                    onSubmitEditing={() => commitEditing(editing)}
                    onBlur={() => commitEditing(editing)}
                    returnKeyType='done'
                    placeholder={label}
                    accessibilityLabel={label}
                />
            ) : null}
        </View>
    );
}
