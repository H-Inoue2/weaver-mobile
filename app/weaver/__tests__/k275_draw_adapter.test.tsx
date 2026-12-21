// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-275 結合テスト K275-IT-14・IT-15: 実物のアダプター（app/weaver/image_edit/draw_adapter.tsx）の配線。
// 画面の jest（k275_screen.test.tsx）は偽のアダプター（k275_fakes.cjs）を使うが、ここは実物を読み込む。
// 差し替え: react-native-view-shot の captureRef・react-native-svg（何も描かない箱）・react-native-gesture-handler（IT-14(g) が控えたコールバックを直接呼べる小さな偽物。
// アダプターが使うのは Gesture.Pan() に続く runOnJS・onBegin・onStart・onUpdate・onEnd・onFinalize と GestureDetector だけ＝詳細 §7.4）。描画フレームは自前の待ち行列で1つずつ進める。
// 要素の特定は testID の4つ（詳細 §7.2 の表）と image_edit.hint・image_edit.text_input だけ。型・props・並び順では探さない。
// 期待結果は結合・総合テスト設計 §12.3（v0.5）と詳細設計 §7.2・§7.6・§7.7 から導いた具体値。
// 時間を区切って書いている（0.1日まで）。gesture-handler・svg・view-shot の jest での読み込みで詰まったら、IT-14(a)〜(c) だけに縮める（N-V10）。

import {act, fireEvent, screen} from '@testing-library/react-native';
import React from 'react';
import {captureRef} from 'react-native-view-shot';

import {renderWithIntlAndTheme} from '@test/intl-test-helper';

import {ImageEditCanvas, ImageEditDrawProvider, useImageEditDraw} from '../image_edit/draw_adapter';

jest.mock('react-native-view-shot', () => ({captureRef: jest.fn()}));

jest.mock('react-native-svg', () => {
    const {createElement} = require('react');
    const {Text, View} = require('react-native');
    const box = (props: Record<string, unknown>) => createElement(View, props);
    return {__esModule: true, default: box, Svg: box, Path: box, G: box, Rect: box, Circle: box, Defs: box, Text};
});

jest.mock('react-native-gesture-handler', () => {
    const {Children} = require('react');
    const holder = {current: null as null | {cbs: Record<string, (...args: unknown[]) => void>}};
    (global as unknown as {__k275Gesture: typeof holder}).__k275Gesture = holder;
    const Gesture = {
        Pan: () => {
            const cbs: Record<string, (...args: unknown[]) => void> = {};
            const gesture: Record<string, unknown> = {cbs, runOnJS: () => gesture};
            for (const name of ['onBegin', 'onStart', 'onUpdate', 'onEnd', 'onFinalize']) {
                gesture[name] = (fn: (...args: unknown[]) => void) => {
                    cbs[name] = fn;
                    return gesture;
                };
            }
            return gesture;
        },
    };
    const GestureDetector = ({gesture, children}: {gesture: {cbs: Record<string, (...args: unknown[]) => void>}; children: React.ReactNode}) => {
        holder.current = gesture;
        return Children.only(children);
    };
    return {Gesture, GestureDetector};
});

const capture = captureRef as jest.Mock;
const SNAPSHOT = {width: 2309, height: 1732}; // 12MP の写真を縮めた後の送る大きさ（pt＝画素）
const SETTLE_FRAMES = 2; // 詳細 §4.1 IMAGE_EDIT_EXPORT_SETTLE_FRAMES（値は設計の表。ここでは固定して数える）

type Draw = ReturnType<typeof useImageEditDraw>;
const probe: {current: Draw | null; renders: number} = {current: null, renders: 0};

function Probe() {
    probe.current = useImageEditDraw();
    probe.renders += 1;
    return null;
}

type CanvasProps = React.ComponentProps<typeof ImageEditCanvas>;
const baseProps = (over: Partial<CanvasProps>): CanvasProps => ({
    canvasKey: 1,
    uri: 'file:///tmp/src.jpg',
    snapshotSize: SNAPSHOT,
    quality: 0.9,
    inputEnabled: true,
    onExported: jest.fn(),
    ...over,
});

const tree = (props: CanvasProps) => (
    <ImageEditDrawProvider>
        <ImageEditCanvas {...props}/>
        <Probe/>
    </ImageEditDrawProvider>
);

function renderCanvas(over: Partial<CanvasProps> = {}) {
    const props = baseProps(over);
    const utils = renderWithIntlAndTheme(tree(props));
    return {props, onExported: props.onExported as jest.Mock, rerenderWith: (more: Partial<CanvasProps>) => utils.rerender(tree({...props, ...more}))};
}

const layoutEvent = (width: number, height: number) => ({nativeEvent: {layout: {x: 0, y: 0, width, height}}});
const layout = (testID: string, width: number, height: number) => fireEvent(screen.getByTestId(testID), 'layout', layoutEvent(width, height));
const count = (testID: string) => screen.queryAllByTestId(testID).length;
const draw = () => probe.current as Draw;
const gestureCallbacks = () => (global as unknown as {__k275Gesture: {current: {cbs: Record<string, (...args: unknown[]) => void>}}}).__k275Gesture.current.cbs;

// 描画フレーム: 今ある予約だけを1回分進める（その中で重ねた予約は次の1回）
type Raf = {id: number; cb: () => void};
let queue: Raf[] = [];
let nextId = 0;
const globalRaf = global as unknown as {requestAnimationFrame: (cb: () => void) => number; cancelAnimationFrame: (id: number) => void};
const realRaf = globalRaf.requestAnimationFrame;
const realCancel = globalRaf.cancelAnimationFrame;

async function frame() {
    const now = queue;
    queue = [];
    await act(async () => {
        now.forEach((q) => q.cb());
    });
}

beforeEach(() => {
    queue = [];
    probe.current = null;
    probe.renders = 0;
    globalRaf.requestAnimationFrame = (cb) => {
        nextId += 1;
        queue.push({id: nextId, cb});
        return nextId;
    };
    globalRaf.cancelAnimationFrame = (id) => {
        queue = queue.filter((q) => q.id !== id);
    };
});

afterEach(() => {
    globalRaf.requestAnimationFrame = realRaf;
    globalRaf.cancelAnimationFrame = realCancel;
});

describe('K275-IT-14 取り付けの出し分け・作り直し・口の戻りの参照・口が出す順（I-4・I-7・I-10・FR-03。詳細 §7.2・§7.6）', () => {
    const rows: Array<[string, string | null, boolean, number, number]> = [
        ['(a) 道具なし・inputEnabled=false＝案内あり・入力の層なし', null, false, 1, 0],
        ['(b) 道具あり・inputEnabled=false＝案内なし・入力の層なし', 'pen', false, 0, 0],
        ['(c) 道具あり・inputEnabled=true＝案内なし・入力の層あり', 'pen', true, 0, 1],
    ];
    it.each(rows)('%s', (_name, tool, inputEnabled, hints, layers) => {
        renderCanvas({inputEnabled});
        if (tool) {
            act(() => draw().setTool(tool as never));
        }
        layout('image_edit.canvas_root', 400, 600);
        expect(count('image_edit.hint')).toBe(hints);
        expect(count('image_edit.input_layer')).toBe(layers);
    });

    it('(d) 配置が 0×0 の間は入力の層なし（stage が無い）→ 400×600 で付く', () => {
        renderCanvas({inputEnabled: true});
        act(() => draw().setTool('pen'));
        layout('image_edit.canvas_root', 0, 0);
        expect(count('image_edit.input_layer')).toBe(0);
        layout('image_edit.canvas_root', 400, 600);
        expect(count('image_edit.input_layer')).toBe(1);
    });

    it('(e) canvasKey を 1→2 に変えて作り直しても、道具は保たれる（Provider の reducer が持つ）。再配置で入力の層が付く', () => {
        const {rerenderWith} = renderCanvas({inputEnabled: true});
        act(() => draw().setTool('pen'));
        layout('image_edit.canvas_root', 400, 600);
        expect(count('image_edit.input_layer')).toBe(1);
        const rootBefore = screen.getByTestId('image_edit.canvas_root');

        rerenderWith({canvasKey: 2});
        const rootAfter = screen.getByTestId('image_edit.canvas_root');
        expect(rootAfter).not.toBe(rootBefore);
        expect(count('image_edit.hint')).toBe(0);
        expect(count('image_edit.input_layer')).toBe(0); // 作り直しで配置は未定に戻る
        layout('image_edit.canvas_root', 400, 600);
        expect(count('image_edit.input_layer')).toBe(1);
        expect(count('image_edit.hint')).toBe(0);
    });

    it('(f) 色の変更（選択なし）では、口の戻りが同じ参照のまま・受け取る側が描き直されない（I-10）', () => {
        renderCanvas({inputEnabled: true});
        act(() => draw().setTool('pen'));
        layout('image_edit.canvas_root', 400, 600);
        const before = draw();
        const rendersBefore = probe.renders;

        act(() => draw().setColor('blue'));

        expect(draw()).toBe(before);
        expect(probe.renders).toBe(rendersBefore);
    });

    it('(g) 口が出す順: setTool は確定が先・requestExport は確定→選択を外す、の順', () => {
        renderCanvas({inputEnabled: true});
        layout('image_edit.canvas_root', 400, 600);
        const press = (x: number, y: number) => act(() => {
            gestureCallbacks().onBegin({x, y});
            gestureCallbacks().onFinalize({x, y}, true);
        });

        // 文字の道具で押す→入力欄が1つ→打つ→道具を替える: 確定が先（入力欄 0・書き込み 1・元に戻せる）
        act(() => draw().setTool('text'));
        press(200, 300);
        expect(count('image_edit.text_input')).toBe(1);
        fireEvent.changeText(screen.getByTestId('image_edit.text_input'), 'abc');
        act(() => draw().setTool('pen'));
        expect(count('image_edit.text_input')).toBe(0);
        expect(draw().getMarksCount()).toBe(1);
        expect(draw().canUndo).toBe(true);

        // もう一度、別の点で文字→「添付」: 確定→選択を外す、の順（書き込み 2・選択なし・書き出し専用の面 1）
        act(() => draw().setTool('text'));
        press(100, 200);
        expect(count('image_edit.text_input')).toBe(1);
        fireEvent.changeText(screen.getByTestId('image_edit.text_input'), 'de');
        act(() => draw().requestExport());
        expect(count('image_edit.text_input')).toBe(0);
        expect(draw().getMarksCount()).toBe(2);
        expect(draw().hasSelection).toBe(false);
        expect(count('image_edit.export_surface')).toBe(1);
    });

    it('(h) 文字を入力中に画像へ押す（onBegin→onFinalize）: 確定が1回（書き込み 1・入力欄 0）。その指で次の入力欄は開かない（G-4〜G-6 の結線）', () => {
        renderCanvas({inputEnabled: true});
        layout('image_edit.canvas_root', 400, 600);
        const press = (x: number, y: number) => act(() => {
            gestureCallbacks().onBegin({x, y});
            gestureCallbacks().onFinalize({x, y}, true);
        });

        act(() => draw().setTool('text'));
        press(200, 300);
        expect(count('image_edit.text_input')).toBe(1);
        fireEvent.changeText(screen.getByTestId('image_edit.text_input'), 'abc');

        press(100, 200); // 入力中の指: 確定だけに使う
        expect(count('image_edit.text_input')).toBe(0); // 押した点で新しい入力欄が開かない＝TAP が出ていない
        expect(draw().getMarksCount()).toBe(1);
        expect(draw().canUndo).toBe(true);
    });

    it('(i) ペンで onBegin→onStart→onUpdate×2→1フレーム: 描きかけが1つに数えられる。onEnd→onFinalize で確定しても 1・元に戻せる（D-R04 の結線）', async () => {
        renderCanvas({inputEnabled: true});
        layout('image_edit.canvas_root', 400, 600);
        act(() => draw().setTool('pen'));
        expect(draw().getMarksCount()).toBe(0);

        act(() => {
            gestureCallbacks().onBegin({x: 100, y: 100});
            gestureCallbacks().onStart({x: 120, y: 100});
            gestureCallbacks().onUpdate({x: 160, y: 120});
            gestureCallbacks().onUpdate({x: 200, y: 140});
        });
        await frame();
        expect(draw().getMarksCount()).toBe(1); // 描きかけ（まだ指を離していない）

        act(() => {
            gestureCallbacks().onEnd({x: 200, y: 140}, true);
            gestureCallbacks().onFinalize({x: 200, y: 140}, true);
        });
        expect(draw().getMarksCount()).toBe(1); // 確定しても増えない（TAP は出ない）
        expect(draw().canUndo).toBe(true);
    });
});

describe('K275-IT-15 書き出しの配線（I-8・§7.7・FR-05）', () => {
    let resolveCapture: (uri: string) => void;
    const loadEvent = {nativeEvent: {source: {width: SNAPSHOT.width, height: SNAPSHOT.height}}};

    beforeEach(() => {
        capture.mockImplementation(() => new Promise<string>((resolve) => {
            resolveCapture = resolve;
        }));
    });

    // 要求→面が付く→画像の読み込み→面の配置→待ちのフレームまで進めて、captureRef が呼ばれた状態にする
    async function reachCapture() {
        const r = renderCanvas({inputEnabled: true});
        layout('image_edit.canvas_root', 400, 600);
        act(() => draw().requestExport());
        expect(count('image_edit.export_surface')).toBe(1);
        fireEvent(screen.getByTestId('image_edit.export_image'), 'load', loadEvent);
        layout('image_edit.export_surface', SNAPSHOT.width, SNAPSHOT.height);
        for (let i = 0; i < SETTLE_FRAMES; i++) {
            await frame();
        }
        return r;
    }

    it('(a) 読み込み・配置・待ちのフレームがそろってから1回だけ撮る。useRenderInContext を渡す。解決後に onExported(1, uri) を1回', async () => {
        const r = renderCanvas({inputEnabled: true});
        layout('image_edit.canvas_root', 400, 600);
        act(() => draw().requestExport());
        expect(count('image_edit.export_surface')).toBe(1);

        // onLoad だけの間は撮らない
        fireEvent(screen.getByTestId('image_edit.export_image'), 'load', loadEvent);
        for (let i = 0; i < 3; i++) {
            await frame();
        }
        expect(capture).toHaveBeenCalledTimes(0);

        // onLayout（snapshotSize と同じ値）まで揃っても、待ちのフレームが済むまでは撮らない
        layout('image_edit.export_surface', SNAPSHOT.width, SNAPSHOT.height);
        await frame();
        expect(capture).toHaveBeenCalledTimes(0);
        await frame();
        expect(capture).toHaveBeenCalledTimes(1);
        // 幅・高さの欄が無く、useRenderInContext が真（この1語が落ちると iOS は白紙を成功で返す経路に戻る）
        expect(capture).toHaveBeenCalledWith(expect.anything(), {format: 'jpg', quality: 0.9, result: 'tmpfile', useRenderInContext: true});

        await act(async () => {
            resolveCapture('file:///tmp/x.jpg');
        });
        expect(r.onExported).toHaveBeenCalledTimes(1);
        expect(r.onExported).toHaveBeenCalledWith(1, 'file:///tmp/x.jpg');
        expect(count('image_edit.export_surface')).toBe(0);
    });

    it('(b) 撮っている途中の cancelExport の後に解決した結果は捨てる（onExported 0回・面は外れている）', async () => {
        const r = await reachCapture();
        expect(capture).toHaveBeenCalledTimes(1);
        act(() => draw().cancelExport());
        await act(async () => {
            resolveCapture('file:///tmp/x.jpg');
        });
        expect(r.onExported).not.toHaveBeenCalled();
        expect(count('image_edit.export_surface')).toBe(0);
    });

    it('(c) 要求が立ったまま canvasKey を 1→2 に変えて作り直した描画面は、前の要求で撮り始めない（I-8）', async () => {
        const r = renderCanvas({inputEnabled: true});
        layout('image_edit.canvas_root', 400, 600);
        act(() => draw().requestExport());
        expect(count('image_edit.export_surface')).toBe(1);

        r.rerenderWith({canvasKey: 2});
        layout('image_edit.canvas_root', 400, 600);
        expect(count('image_edit.export_surface')).toBe(0);
        for (let i = 0; i < SETTLE_FRAMES + 2; i++) {
            await frame();
        }
        expect(capture).not.toHaveBeenCalled();
        expect(r.onExported).not.toHaveBeenCalled();
    });
});
