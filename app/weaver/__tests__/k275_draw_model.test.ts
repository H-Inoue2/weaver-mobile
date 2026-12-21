// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-275（画像を添付する前の編集）単体テスト K275-UT-09〜14。対象: app/weaver/image_edit/draw_model.ts（純関数。React・ネイティブ・モック不要）。
// 正は詳細設計 K275_詳細設計書.md v0.5 §7.3 の表・§7.8 の境界、単体テスト設計 §8。期待値は設計書の表と式から手計算した具体値（実装から写していない）。
// 1ID＝1つのデータ駆動の表。行の番号（A-nn・B-n・C-nn・D-n・E-nn・G-n）はテスト設計と同じ（A-39 は欠番）。
// 基準の寸法 base=400×300・slop=22・色 red・太さ medium(=4pt。文字の大きさ 18)・scale=1。

import {countMarks} from '../image_edit/rules';
import {
    DRAW_GESTURE_IDLE,
    clampMove,
    drawReducer,
    estimateTextWidth,
    fitStage,
    hitShape,
    hitTest,
    initialDrawModel,
    marksInput,
    normalizeText,
    placeText,
    shapePath,
    stepGesture,
    toBase,
    type DrawAction,
    type DrawGestureEvent,
    type DrawGestureState,
    type DrawModel,
    type Point,
    type Shape,
} from '../image_edit/draw_model';

// ---------------------------------------------------------------- 共通の準備（単体設計 §8.2）

const pt = (x: number, y: number): Point => ({x, y});
const BASE = {width: 400, height: 300};
const SLOP = 22;
const HISTORY_LIMIT = 200;

// 図形の見本（色は赤・太さは普通）
const P1: Shape = {id: 1, kind: 'pen', color: 'red', width: 'medium', points: [pt(10, 10), pt(50, 10)]};
const A1: Shape = {id: 2, kind: 'arrow', color: 'red', width: 'medium', from: pt(100, 100), to: pt(200, 100)};
const R1: Shape = {id: 3, kind: 'rect', color: 'red', width: 'medium', from: pt(100, 100), to: pt(200, 200)};
const T1: Shape = {id: 4, kind: 'text', color: 'red', width: 'medium', at: pt(20, 20), text: 'abc'};

const act = (a: Record<string, unknown>) => a as unknown as DrawAction;
const model = (over: Partial<DrawModel> = {}): DrawModel => ({...initialDrawModel(), base: BASE, ...over});
const newPen = (points: Point[]): DrawModel['draft'] => ({kind: 'new', shape: {id: 0, kind: 'pen', color: 'red', width: 'medium', points}});
const newShape = (kind: 'arrow' | 'rect' | 'ellipse', from: Point, to: Point): DrawModel['draft'] => ({kind: 'new', shape: {id: 0, kind, color: 'red', width: 'medium', from, to}});
const newText = (): DrawModel['editing'] => ({id: null, at: pt(100, 100), initial: ''});
const nums = (d: string) => (d.match(/-?\d+(\.\d+)?/g) || []).map(Number);

// 不変条件 M-1〜M-5 の検査（M-6 は各ケースが同一参照を表明する）。U-A の各ケース・U-B の1手ごとに呼ぶ
function checkInvariants(prev: DrawModel, next: DrawModel, action: DrawAction) {
    const type = (action as unknown as {type: string}).type;
    const ids = next.shapes.map((s) => s.id);
    // M-1
    for (const s of next.shapes) {
        if (s.kind === 'text') {
            expect(s.text).not.toBe('');
            expect(s.text).toBe(normalizeText(s.text));
        }
    }
    // M-2
    if (next.selectedId !== null) {
        expect(ids).toContain(next.selectedId);
    }
    // M-3
    expect(next.draft !== null && next.editing !== null).toBe(false);
    if (next.draft && next.draft.kind === 'move') {
        expect(ids).toContain(next.draft.id);
    }
    if (next.editing && next.editing.id !== null) {
        expect(ids).toContain(next.editing.id);
    }
    // M-4
    if (type === 'PAN_MOVE') {
        expect(next.shapes).toBe(prev.shapes);
        expect(next.history).toBe(prev.history);
        expect(next.selectedId).toBe(prev.selectedId);
    }
    // M-5
    expect(next.history.length).toBeLessThanOrEqual(HISTORY_LIMIT);
    if (type === 'UNDO') {
        if (next.shapes !== prev.shapes) {
            expect(next.history.length).toBe(prev.history.length - 1);
            expect(next.shapes).toBe(prev.history[prev.history.length - 1]);
        } else {
            expect(next.history.length).toBe(prev.history.length);
        }
    } else if (next.shapes !== prev.shapes) {
        expect(next.history[next.history.length - 1]).toBe(prev.shapes);
        expect(next.history.length).toBe(Math.min(prev.history.length + 1, HISTORY_LIMIT));
    } else {
        expect(next.history.length).toBe(prev.history.length);
    }
}

// 指定した欄以外が同一参照であること
function onlyChanged(next: DrawModel, prev: DrawModel, keys: Array<keyof DrawModel>) {
    for (const k of Object.keys(prev) as Array<keyof DrawModel>) {
        if (!keys.includes(k)) {
            expect(next[k]).toBe(prev[k]);
        }
    }
}

function run(start: DrawModel, actions: DrawAction[]): DrawModel[] {
    const out: DrawModel[] = [];
    let cur = start;
    for (const a of actions) {
        const next = drawReducer(cur, a);
        checkInvariants(cur, next, a);
        out.push(next);
        cur = next;
    }
    return out;
}

const stroke = (p0: Point, p: Point, moves: Point[] = []): DrawAction[] => [
    act({type: 'PAN_START', p0, p, slop: SLOP}),
    ...(moves.length ? [act({type: 'PAN_MOVE', points: moves})] : []),
    act({type: 'PAN_END'}),
];
const tap = (p: Point) => act({type: 'TAP', p, slop: SLOP});
const setTool = (tool: string | null) => act({type: 'SET_TOOL', tool});

// ---------------------------------------------------------------- UT-09 drawReducer

type Case = {prev: DrawModel; action: DrawAction; check: (next: DrawModel, prev: DrawModel) => void};
const same = (next: DrawModel, prev: DrawModel) => expect(next).toBe(prev);
const sameCase = (prev: DrawModel, action: DrawAction): Case => ({prev, action, check: same});

const SET_BASE = (size: {width: number; height: number}, container: {width: number; height: number}) => act({type: 'SET_BASE', size, container});
const BASE_NULL = {...initialDrawModel(), base: null};
const NEW_ARROW_0_8 = newShape('arrow', pt(0, 0), pt(8, 0));
const NEW_ARROW_0_5 = newShape('arrow', pt(0, 0), pt(5, 0));
const EDIT_T1 = {id: 4, at: pt(20, 20), initial: 'abc'};
const PEN_3999: Point[] = Array.from({length: 3999}, (_v, i) => pt(3 * i, 0));

const rowsA: Array<[string, Case[]]> = [
    ['A-01 SET_BASE（base が null・正常）', [{
        prev: BASE_NULL,
        action: SET_BASE({width: 400, height: 300}, {width: 400, height: 600}),
        check: (n, p) => {
            expect(n.base).toEqual({width: 400, height: 300});
            onlyChanged(n, p, ['base']);
        },
    }]],
    ['A-02 SET_BASE（size の不正・container の下限 48 の境界）', [
        ...[{width: 0, height: 300}, {width: NaN, height: 300}, {width: 400, height: Infinity}].map((size) => sameCase(BASE_NULL, SET_BASE(size, {width: 400, height: 600}))),
        ...[{width: 400, height: 47}, {width: 47, height: 600}, {width: NaN, height: 600}].map((container) => sameCase(BASE_NULL, SET_BASE({width: 400, height: 300}, container))),
        {
            prev: BASE_NULL,
            action: SET_BASE({width: 48, height: 36}, {width: 48, height: 48}),
            check: (n) => expect(n.base).toEqual({width: 48, height: 36}),
        },
    ]],
    ['A-03 SET_BASE（決めた後は変えない）', [sameCase(model(), SET_BASE({width: 500, height: 500}, {width: 400, height: 600}))]],
    ['A-04 SET_TOOL（選択・入力・途中を捨てる）', [{
        prev: model({shapes: [T1], selectedId: 4, editing: EDIT_T1}),
        action: setTool('pen'),
        check: (n, p) => {
            expect(n.tool).toBe('pen');
            expect(n.selectedId).toBeNull();
            expect(n.draft).toBeNull();
            expect(n.editing).toBeNull();
            expect(n.shapes).toBe(p.shapes);
            expect(n.history).toBe(p.history);
        },
    }]],
    ['A-05 SET_COLOR（選択中・違う値）', [{
        prev: model({shapes: [A1], selectedId: 2}),
        action: act({type: 'SET_COLOR', color: 'blue'}),
        check: (n, p) => {
            expect(n.color).toBe('blue');
            expect(n.shapes).toEqual([{...A1, color: 'blue'}]);
            expect(n.history).toHaveLength(1);
            expect(n.history[0]).toBe(p.shapes);
            expect(n.selectedId).toBe(2);
        },
    }]],
    ['A-06 SET_COLOR（選択中・図形は既に同じ色）', [{
        prev: model({shapes: [A1], selectedId: 2, color: 'blue'}),
        action: act({type: 'SET_COLOR', color: 'red'}),
        check: (n, p) => {
            expect(n.color).toBe('red');
            expect(n.shapes).toBe(p.shapes);
            expect(n.history).toBe(p.history);
        },
    }]],
    ['A-07 SET_COLOR（選択なし）', [{
        prev: model({shapes: [A1]}),
        action: act({type: 'SET_COLOR', color: 'blue'}),
        check: (n, p) => {
            expect(n.color).toBe('blue');
            onlyChanged(n, p, ['color']);
        },
    }]],
    ['A-08 SET_COLOR（選択なし・現在の色と同じ）', [sameCase(model(), act({type: 'SET_COLOR', color: 'red'}))]],
    ['A-09 SET_WIDTH（選択中・違う値）', [{
        prev: model({shapes: [A1], selectedId: 2}),
        action: act({type: 'SET_WIDTH', width: 'thick'}),
        check: (n, p) => {
            expect(n.width).toBe('thick');
            expect(n.shapes).toEqual([{...A1, width: 'thick'}]);
            expect(n.history).toHaveLength(1);
            expect(n.history[0]).toBe(p.shapes);
        },
    }]],
    ['A-10 PAN_START（入力中・途中・base なしは変えない）', (() => {
        const a = act({type: 'PAN_START', p0: pt(150, 115), p: pt(160, 115), slop: SLOP});
        const sel = {shapes: [A1], selectedId: 2, tool: 'pen' as const};
        return [
            sameCase(model({...sel, editing: newText()}), a),
            sameCase(model({...sel, draft: newPen([pt(1, 1)])}), a),
            sameCase({...model(sel), base: null}, a),
        ];
    })()],
    ['A-11 PAN_START（選択中の図形の箱の中＝動かす）', [{
        prev: model({shapes: [A1], selectedId: 2, tool: 'pen'}),
        action: act({type: 'PAN_START', p0: pt(150, 115), p: pt(158, 121), slop: SLOP}),
        check: (n, p) => {
            expect(n.draft).toEqual({kind: 'move', id: 2, origin: pt(150, 115), dx: 8, dy: 6});
            expect(n.selectedId).toBe(2);
            expect(n.shapes).toBe(p.shapes);
        },
    }]],
    ['A-12 PAN_START（文字の道具でも、移動が道具の判定より先）', [{
        prev: model({shapes: [T1], selectedId: 4, tool: 'text'}),
        action: act({type: 'PAN_START', p0: pt(30, 30), p: pt(40, 35), slop: SLOP}),
        check: (n) => expect(n.draft).toEqual({kind: 'move', id: 4, origin: pt(30, 30), dx: 10, dy: 5}),
    }]],
    ['A-13 PAN_START（選択なしで道具が null・文字は何も起きない）', (() => {
        const a = act({type: 'PAN_START', p0: pt(150, 115), p: pt(160, 115), slop: SLOP});
        return [sameCase(model({shapes: [A1], tool: null}), a), sameCase(model({shapes: [A1], tool: 'text'}), a)];
    })()],
    ['A-14 PAN_START（箱の外＝新しいペン。点の間隔 2 の境界）', [
        {i: 1, p: pt(151, 200), points: [pt(150, 200)]},
        {i: 2, p: pt(153, 200), points: [pt(150, 200), pt(153, 200)]},
    ].map(({p, points}) => ({
        prev: model({shapes: [A1], selectedId: 2, tool: 'pen'}),
        action: act({type: 'PAN_START', p0: pt(150, 200), p, slop: SLOP}),
        check: (n: DrawModel) => {
            expect(n.selectedId).toBeNull();
            expect(n.draft).toMatchObject({kind: 'new', shape: {kind: 'pen', color: 'red', width: 'medium', points}});
        },
    }))],
    ['A-15 PAN_START（矢印・四角・丸＝作り方は同じ）', (['arrow', 'rect', 'ellipse'] as const).map((tool) => ({
        prev: model({tool}),
        action: act({type: 'PAN_START', p0: pt(100, 100), p: pt(120, 130), slop: SLOP}),
        check: (n: DrawModel) => {
            expect(n.draft).toMatchObject({kind: 'new', shape: {kind: tool, from: pt(100, 100), to: pt(120, 130), color: 'red', width: 'medium'}});
            expect(n.selectedId).toBeNull();
        },
    }))],
    ['A-16 PAN_MOVE（draft なし）', [sameCase(model(), act({type: 'PAN_MOVE', points: [pt(10, 10)]}))]],
    ['A-17 PAN_MOVE（ペンの点の間引き。比べる相手は points の末尾の点。ちょうど 2 は足す）', [{
        prev: model({draft: newPen([pt(10, 10)])}),
        action: act({type: 'PAN_MOVE', points: [pt(11, 10), pt(11.9, 10), pt(12, 10)]}),
        check: (n) => expect(n.draft).toMatchObject({kind: 'new', shape: {points: [pt(10, 10), pt(12, 10)]}}),
    }]],
    ['A-18 PAN_MOVE（ペンの点の上限 4000）', [{
        prev: model({draft: newPen(PEN_3999)}),
        action: act({type: 'PAN_MOVE', points: [pt(0, 100), pt(0, 200)]}),
        check: (n) => {
            const pts = (n.draft as {shape: {points: Point[]}}).shape.points;
            expect(pts).toHaveLength(4000);
            expect(pts[3999]).toEqual(pt(0, 100));
        },
    }]],
    ['A-19 PAN_MOVE（新しい矢印は to が最後の点）', [{
        prev: model({draft: newShape('arrow', pt(100, 100), pt(110, 100))}),
        action: act({type: 'PAN_MOVE', points: [pt(120, 100), pt(150, 160)]}),
        check: (n) => expect(n.draft).toMatchObject({kind: 'new', shape: {from: pt(100, 100), to: pt(150, 160)}}),
    }]],
    ['A-20 PAN_MOVE（動かしている＝最後の点 − origin）', [{
        prev: model({shapes: [A1], selectedId: 2, draft: {kind: 'move', id: 2, origin: pt(150, 115), dx: 8, dy: 6}}),
        action: act({type: 'PAN_MOVE', points: [pt(160, 120), pt(170, 125)]}),
        check: (n) => expect(n.draft).toMatchObject({kind: 'move', id: 2, dx: 20, dy: 10}),
    }]],
    ['A-21 PAN_MOVE（点が増えない＝描き直さない）', [sameCase(model({draft: newPen([pt(10, 10)])}), act({type: 'PAN_MOVE', points: [pt(10.5, 10)]}))]],
    ['A-22 PAN_END（draft なし）', [sameCase(model(), act({type: 'PAN_END'}))]],
    ['A-23 PAN_END（矢印の距離 5 ＜ 8＝捨てる）', [{
        prev: model({shapes: [P1], nextId: 2, draft: NEW_ARROW_0_5}),
        action: act({type: 'PAN_END'}),
        check: (n, p) => {
            expect(n.draft).toBeNull();
            expect(n.shapes).toBe(p.shapes);
            expect(n.history).toBe(p.history);
            expect(n.nextId).toBe(2);
        },
    }]],
    ['A-24 PAN_END（矢印の距離ちょうど 8＝確定。選択しない）', [{
        prev: model({shapes: [P1], nextId: 2, draft: NEW_ARROW_0_8}),
        action: act({type: 'PAN_END'}),
        check: (n, p) => {
            expect(n.shapes).toEqual([P1, {id: 2, kind: 'arrow', from: pt(0, 0), to: pt(8, 0), color: 'red', width: 'medium'}]);
            expect(n.shapes[0]).toBe(P1);
            expect(n.history).toHaveLength(1);
            expect(n.history[0]).toBe(p.shapes);
            expect(n.nextId).toBe(3);
            expect(n.draft).toBeNull();
            expect(n.selectedId).toBeNull();
        },
    }]],
    ['A-25 PAN_END（ペン1点でも確定＝点になる）', [{
        prev: model({draft: newPen([pt(10, 10)])}),
        action: act({type: 'PAN_END'}),
        check: (n) => {
            expect(n.shapes).toEqual([{id: 1, kind: 'pen', color: 'red', width: 'medium', points: [pt(10, 10)]}]);
            expect(n.history).toHaveLength(1);
        },
    }]],
    ['A-26 PAN_END（動かして (0,0)＝控えない。選択は保つ）', [{
        prev: model({shapes: [A1], selectedId: 2, draft: {kind: 'move', id: 2, origin: pt(150, 115), dx: 0, dy: 0}}),
        action: act({type: 'PAN_END'}),
        check: (n, p) => {
            expect(n.draft).toBeNull();
            expect(n.shapes).toBe(p.shapes);
            expect(n.history).toBe(p.history);
            expect(n.selectedId).toBe(2);
        },
    }]],
    ['A-27 PAN_END（動かして確定。1回で draft=null と入れ替えが同時＝I-5）', [{
        prev: model({shapes: [P1, A1], selectedId: 2, draft: {kind: 'move', id: 2, origin: pt(150, 115), dx: 10, dy: 5}}),
        action: act({type: 'PAN_END'}),
        check: (n, p) => {
            expect(n.shapes).toEqual([P1, {...A1, from: pt(110, 105), to: pt(210, 105)}]);
            expect(n.shapes[0]).toBe(P1);
            expect(n.history).toHaveLength(1);
            expect(n.history[0]).toBe(p.shapes);
            expect(n.draft).toBeNull();
            expect(n.selectedId).toBe(2);
        },
    }]],
    ['A-28 TAP（入力中・途中・base なしは変えない）', (() => {
        const a = tap(pt(30, 30));
        return [
            sameCase(model({shapes: [T1], tool: 'text', editing: newText()}), a),
            sameCase(model({shapes: [T1], tool: 'text', draft: newPen([pt(1, 1)])}), a),
            sameCase({...model({shapes: [T1], tool: 'text'}), base: null}, a),
        ];
    })()],
    ['A-29 TAP（文字の道具×文字＝打ち直し。上の図形が勝つ）', [{
        prev: model({shapes: [P1, T1], tool: 'text'}),
        action: tap(pt(30, 30)),
        check: (n) => {
            expect(n.selectedId).toBe(4);
            expect(n.editing).toEqual(EDIT_T1);
        },
    }]],
    ['A-30 TAP（打ち直しは「文字の道具×文字」のときだけ）', [
        {
            prev: model({shapes: [T1], tool: 'pen'}),
            action: tap(pt(30, 30)),
            check: (n: DrawModel) => {
                expect(n.selectedId).toBe(4);
                expect(n.editing).toBeNull();
            },
        },
        {
            prev: model({shapes: [A1], tool: 'text'}),
            action: tap(pt(150, 100)),
            check: (n: DrawModel) => {
                expect(n.selectedId).toBe(2);
                expect(n.editing).toBeNull();
            },
        },
    ]],
    ['A-31 TAP（文字の道具・当たり無し＝新しい文字）', [{
        prev: model({shapes: [A1], selectedId: 2, tool: 'text'}),
        action: tap(pt(300, 250)),
        check: (n) => {
            expect(n.selectedId).toBeNull();
            expect(n.editing).toEqual({id: null, at: pt(300, 250), initial: ''});
        },
    }]],
    ['A-32 TAP（ほかの道具・当たり無し＝選択を外す／既に無ければ変えない）', [
        {
            prev: model({shapes: [A1], selectedId: 2, tool: 'pen'}),
            action: tap(pt(300, 250)),
            check: (n: DrawModel) => expect(n.selectedId).toBeNull(),
        },
        sameCase(model({shapes: [A1], tool: 'pen'}), tap(pt(300, 250))),
    ]],
    ['A-33 TEXT_COMMIT（2回呼んでも1回分・editing なしは変えない）', [
        {
            prev: model({editing: newText()}),
            action: act({type: 'TEXT_COMMIT', text: 'abc'}),
            check: (n: DrawModel) => {
                expect(n.shapes).toHaveLength(1);
                expect(drawReducer(n, act({type: 'TEXT_COMMIT', text: 'abc'}))).toBe(n);
            },
        },
        sameCase(model(), act({type: 'TEXT_COMMIT', text: 'abc'})),
    ]],
    ['A-34 TEXT_COMMIT（新しい文字で空・空白だけ＝置かない）', [{
        prev: model({editing: newText(), nextId: 5}),
        action: act({type: 'TEXT_COMMIT', text: '  \n '}),
        check: (n, p) => {
            expect(n.editing).toBeNull();
            expect(n.shapes).toBe(p.shapes);
            expect(n.history).toBe(p.history);
            expect(n.nextId).toBe(5);
        },
    }]],
    ['A-35 TEXT_COMMIT（新しい文字＝押した点が左端・上下の中央。置いた直後は選択）', [{
        prev: model({editing: newText()}),
        action: act({type: 'TEXT_COMMIT', text: 'abc'}),
        check: (n, p) => {
            expect(n.shapes).toEqual([{id: 1, kind: 'text', at: pt(100, 88.75), text: 'abc', color: 'red', width: 'medium'}]);
            expect(n.history).toHaveLength(1);
            expect(n.history[0]).toBe(p.shapes);
            expect(n.nextId).toBe(2);
            expect(n.editing).toBeNull();
            expect(n.selectedId).toBe(1);
        },
    }]],
    ['A-36 TEXT_COMMIT（打ち直しで空＝その図形を消す）', [{
        prev: model({shapes: [P1, T1], selectedId: 4, editing: EDIT_T1}),
        action: act({type: 'TEXT_COMMIT', text: ' '}),
        check: (n, p) => {
            expect(n.shapes).toEqual([P1]);
            expect(n.shapes[0]).toBe(P1);
            expect(n.history).toHaveLength(1);
            expect(n.history[0]).toBe(p.shapes);
            expect(n.selectedId).toBeNull();
            expect(n.editing).toBeNull();
        },
    }]],
    ['A-37 TEXT_COMMIT（打ち直しで元と同じ＝控えない。選択は保つ）', [{
        prev: model({shapes: [P1, T1], selectedId: 4, editing: EDIT_T1}),
        action: act({type: 'TEXT_COMMIT', text: 'abc'}),
        check: (n, p) => {
            expect(n.editing).toBeNull();
            expect(n.shapes).toBe(p.shapes);
            expect(n.history).toBe(p.history);
            expect(n.selectedId).toBe(4);
        },
    }]],
    ['A-38 TEXT_COMMIT（打ち直しで変更）', [{
        prev: model({shapes: [P1, T1], selectedId: 4, editing: EDIT_T1}),
        action: act({type: 'TEXT_COMMIT', text: ' abcd '}),
        check: (n, p) => {
            expect(n.shapes).toEqual([P1, {...T1, text: 'abcd', at: pt(20, 20)}]);
            expect(n.history).toHaveLength(1);
            expect(n.history[0]).toBe(p.shapes);
            expect(n.selectedId).toBe(4);
            expect(n.editing).toBeNull();
        },
    }]],
    ['A-40 DELETE_SELECTED（選択なし）', [sameCase(model({shapes: [A1]}), act({type: 'DELETE_SELECTED'}))]],
    ['A-41 DELETE_SELECTED（選択中。動かしている最中でも draft は消える）', [{
        prev: model({shapes: [P1, A1, R1], selectedId: 2, draft: {kind: 'move', id: 2, origin: pt(150, 105), dx: 3, dy: 3}}),
        action: act({type: 'DELETE_SELECTED'}),
        check: (n, p) => {
            expect(n.shapes).toEqual([P1, R1]);
            expect(n.history).toHaveLength(1);
            expect(n.history[0]).toBe(p.shapes);
            expect(n.selectedId).toBeNull();
            expect(n.draft).toBeNull();
            expect(n.editing).toBeNull();
        },
    }]],
    ['A-42 UNDO（入力中＝入力の取りやめ。履歴は減らない）', [{
        prev: model({shapes: [P1, T1], history: [[P1]], selectedId: 4, editing: EDIT_T1}),
        action: act({type: 'UNDO'}),
        check: (n, p) => {
            expect(n.editing).toBeNull();
            expect(n.shapes).toBe(p.shapes);
            expect(n.history).toBe(p.history);
            expect(n.selectedId).toBe(4);
        },
    }]],
    ['A-43 UNDO（途中の図形がある＝捨てる。履歴は減らない）', [{
        prev: model({shapes: [P1], history: [[]], draft: NEW_ARROW_0_8}),
        action: act({type: 'UNDO'}),
        check: (n, p) => {
            expect(n.draft).toBeNull();
            expect(n.shapes).toBe(p.shapes);
            expect(n.history).toBe(p.history);
        },
    }]],
    ['A-44 UNDO（履歴が空）', [sameCase(model({shapes: [P1]}), act({type: 'UNDO'}))]],
    ['A-45 UNDO（履歴の末尾に戻る。選択は外れる）', [{
        prev: model({shapes: [P1, A1, R1], history: [[P1], [P1, A1]], selectedId: 3}),
        action: act({type: 'UNDO'}),
        check: (n, p) => {
            expect(n.shapes).toBe(p.history[1]);
            expect(n.history).toHaveLength(1);
            expect(n.history[0]).toBe(p.history[0]);
            expect(n.selectedId).toBeNull();
        },
    }]],
    ['A-46 DESELECT（選択なしは変えない／選択中は外す）', [
        sameCase(model({shapes: [R1]}), act({type: 'DESELECT'})),
        {
            prev: model({shapes: [R1], selectedId: 3}),
            action: act({type: 'DESELECT'}),
            check: (n: DrawModel, p: DrawModel) => {
                expect(n.selectedId).toBeNull();
                expect(n.shapes).toBe(p.shapes);
                expect(n.history).toBe(p.history);
            },
        },
    ]],
];

describe('K275-UT-09 drawReducer（詳細 §7.3 の表の各行を1ケース。A-39 は欠番。各ケースで checkInvariants）', () => {
    it.each(rowsA)('%s', (_id, cases) => {
        for (const c of cases) {
            const next = drawReducer(c.prev, c.action);
            c.check(next, c.prev);
            checkInvariants(c.prev, next, c.action);
        }
    });
});

// ---------------------------------------------------------------- UT-10 操作の列

describe('K275-UT-10 操作の列（M-1〜M-6 と、元に戻すを最初まで押すと空に戻る。1手ごとに checkInvariants）', () => {
    it('B-1 図形5種→選ぶ→動かす→色→消す→戻し切る', () => {
        const steps: DrawAction[] = [
            setTool('pen'), ...stroke(pt(10, 10), pt(14, 10), [pt(20, 10), pt(30, 10)]),
            setTool('arrow'), ...stroke(pt(100, 100), pt(110, 100), [pt(200, 100)]),
            setTool('rect'), ...stroke(pt(100, 150), pt(200, 250)),
            setTool('ellipse'), ...stroke(pt(250, 150), pt(350, 250)),
            setTool('text'), tap(pt(30, 200)), act({type: 'TEXT_COMMIT', text: 'abc'}),
        ];
        const afterBuild = run(model(), steps);
        const built = afterBuild[afterBuild.length - 1];
        expect(built.shapes.map((s) => s.id)).toEqual([1, 2, 3, 4, 5]);
        expect(built.shapes[0]).toMatchObject({kind: 'pen', points: [pt(10, 10), pt(14, 10), pt(20, 10), pt(30, 10)]});
        expect(built.shapes[1]).toMatchObject({kind: 'arrow', from: pt(100, 100), to: pt(200, 100)});
        expect(built.shapes[4]).toMatchObject({kind: 'text', at: pt(30, 188.75), text: 'abc'});
        expect(built.selectedId).toBe(5);
        expect(built.history).toHaveLength(5);

        // ⑥ 選ぶ（上から ellipse・rect を外し、矢印の線上で当たる）→ ⑦ 動かす → ⑧ 色 → ⑨ 消す
        const ms = run(built, [setTool('arrow'), tap(pt(150, 100)), ...stroke(pt(150, 105), pt(155, 110), [pt(170, 125)]), act({type: 'SET_COLOR', color: 'blue'}), act({type: 'DELETE_SELECTED'})]);
        expect(ms[1].selectedId).toBe(2);
        expect(ms[4].shapes[1]).toMatchObject({id: 2, from: pt(120, 120), to: pt(220, 120)});
        expect(ms[4].selectedId).toBe(2);
        expect(ms[4].history).toHaveLength(6);
        expect(ms[5].shapes[1]).toMatchObject({id: 2, from: pt(120, 120), to: pt(220, 120), color: 'blue'});
        expect(ms[5].history).toHaveLength(7);
        const afterDelete = ms[6];
        expect(afterDelete.shapes.map((s) => s.id)).toEqual([1, 3, 4, 5]);
        expect(afterDelete.history).toHaveLength(8);
        expect(afterDelete.selectedId).toBeNull();

        const undos = run(afterDelete, Array.from({length: 8}, () => act({type: 'UNDO'})));
        expect(undos[0].shapes).toHaveLength(5);
        expect(undos[0].shapes[1]).toMatchObject({id: 2, color: 'blue', from: pt(120, 120)});
        expect(undos[1].shapes[1]).toMatchObject({id: 2, color: 'red', from: pt(120, 120)});
        expect(undos[2].shapes[1]).toMatchObject({id: 2, from: pt(100, 100), to: pt(200, 100)});
        expect(undos[3].shapes.map((s) => s.id)).toEqual([1, 2, 3, 4]);
        expect(undos[4].shapes).toHaveLength(3);
        expect(undos[5].shapes).toHaveLength(2);
        expect(undos[6].shapes).toHaveLength(1);
        expect(undos[7].shapes).toEqual([]);
        expect(undos[7].history).toEqual([]);
        expect(drawReducer(undos[7], act({type: 'UNDO'}))).toBe(undos[7]);
    });

    it('B-2 文字: 新規→打ち直し→空で消す→戻し切る', () => {
        const ms = run(model(), [
            setTool('text'), tap(pt(100, 100)), act({type: 'TEXT_COMMIT', text: 'abc'}),
            tap(pt(110, 100)), act({type: 'TEXT_COMMIT', text: 'abcd'}),
            tap(pt(110, 100)), act({type: 'TEXT_COMMIT', text: '  '}),
            act({type: 'UNDO'}), act({type: 'UNDO'}), act({type: 'UNDO'}),
        ]);
        expect(ms[2].shapes).toEqual([{id: 1, kind: 'text', at: pt(100, 88.75), text: 'abc', color: 'red', width: 'medium'}]);
        expect(ms[2].selectedId).toBe(1);
        expect(ms[3].editing).toMatchObject({id: 1, initial: 'abc'});
        expect(ms[4].shapes[0]).toMatchObject({text: 'abcd'});
        expect(ms[4].history).toHaveLength(2);
        expect(ms[6].shapes).toEqual([]);
        expect(ms[6].selectedId).toBeNull();
        expect(ms[6].history).toHaveLength(3);
        expect(ms[7].shapes[0]).toMatchObject({text: 'abcd'});
        expect(ms[8].shapes[0]).toMatchObject({text: 'abc'});
        expect(ms[9].shapes).toEqual([]);
        expect(ms[9].history).toEqual([]);
    });

    it('B-3 全部消す→戻す（元の順に復活）', () => {
        const ms = run(model(), [
            setTool('pen'), ...stroke(pt(10, 10), pt(14, 10)),
            setTool('rect'), ...stroke(pt(100, 150), pt(200, 250)),
            setTool('pen'), tap(pt(10, 10)), act({type: 'DELETE_SELECTED'}),
            tap(pt(100, 200)), act({type: 'DELETE_SELECTED'}),
            act({type: 'UNDO'}), act({type: 'UNDO'}),
        ]);
        const n = ms.length;
        expect(ms[n - 5].shapes.map((s) => s.kind)).toEqual(['rect']);
        expect(ms[n - 5].history).toHaveLength(3);
        expect(ms[n - 3].shapes).toEqual([]);
        expect(ms[n - 3].history).toHaveLength(4);
        expect(ms[n - 2].shapes.map((s) => s.kind)).toEqual(['rect']);
        expect(ms[n - 2].selectedId).toBeNull();
        expect(ms[n - 1].shapes.map((s) => s.kind)).toEqual(['pen', 'rect']);
        expect(ms[n - 1].selectedId).toBeNull();
    });

    it('B-4 控えの上限（201 操作）', () => {
        let cur = run(model(), [setTool('pen')])[0];
        for (let i = 0; i < 201; i++) {
            cur = run(cur, stroke(pt(10, 10), pt(20, 10))).pop() as DrawModel;
        }
        expect(cur.shapes).toHaveLength(201);
        expect(cur.history).toHaveLength(200);
        expect(cur.nextId).toBe(202);
        for (let i = 0; i < 200; i++) {
            cur = run(cur, [act({type: 'UNDO'})])[0];
        }
        expect(cur.shapes).toHaveLength(1);
        expect(cur.shapes[0].id).toBe(1);
        expect(cur.history).toEqual([]);
        expect(drawReducer(cur, act({type: 'UNDO'}))).toBe(cur);
    });

    it('B-5 なぞっている途中の UNDO・SET_TOOL・DELETE_SELECTED（取り残しなし）', () => {
        // (a) ペン途中の UNDO
        const a = run(model({tool: 'pen'}), [act({type: 'PAN_START', p0: pt(10, 10), p: pt(14, 10), slop: SLOP}), act({type: 'UNDO'}), act({type: 'PAN_MOVE', points: [pt(30, 10)]})]);
        expect(a[0].draft).not.toBeNull();
        expect(a[1].draft).toBeNull();
        expect(a[1].history).toEqual([]);
        expect(a[2]).toBe(a[1]);
        // (b) 矢印途中の SET_TOOL
        const b = run(model({tool: 'arrow'}), [act({type: 'PAN_START', p0: pt(100, 100), p: pt(120, 100), slop: SLOP}), setTool('pen'), act({type: 'PAN_END'})]);
        expect(b[1].draft).toBeNull();
        expect(b[1].tool).toBe('pen');
        expect(b[2]).toBe(b[1]);
        expect(b[2].shapes).toEqual([]);
        // (c) 選択中の矢印を動かしている途中の DELETE_SELECTED
        const c = run(model({shapes: [A1], selectedId: 2, tool: 'pen', nextId: 3}), [act({type: 'PAN_START', p0: pt(150, 105), p: pt(155, 110), slop: SLOP}), act({type: 'DELETE_SELECTED'}), act({type: 'PAN_END'})]);
        expect(c[0].draft).toMatchObject({kind: 'move', id: 2});
        expect(c[1].shapes).toEqual([]);
        expect(c[1].draft).toBeNull();
        expect(c[1].history).toHaveLength(1);
        expect(c[2]).toBe(c[1]);
    });
});

// ---------------------------------------------------------------- UT-11 当たり判定（許容＝slop＋太さ÷2＝22＋2＝24）

const arrowShape = (from: Point, to: Point): Shape => ({id: 1, kind: 'arrow', color: 'red', width: 'medium', from, to});
const ellipseShape = (from: Point, to: Point): Shape => ({id: 1, kind: 'ellipse', color: 'red', width: 'medium', from, to});
const textShape = (text: string): Shape => ({id: 4, kind: 'text', color: 'red', width: 'medium', at: pt(20, 20), text});

type HitRow = [string, Shape, Array<[Point, boolean]>];
const hitRows: HitRow[] = [
    ['C-01 ペン（許容ちょうど＝当たり、すぐ外＝外れ）', {id: 1, kind: 'pen', color: 'red', width: 'medium', points: [pt(0, 0), pt(100, 0)]}, [[pt(50, 24), true], [pt(50, 24.5), false], [pt(50, -24), true]]],
    ['C-02 ペン1点（点への距離）', {id: 1, kind: 'pen', color: 'red', width: 'medium', points: [pt(50, 50)]}, [[pt(74, 50), true], [pt(75, 50), false]]],
    ['C-03 矢印（線分であって直線ではない）', arrowShape(pt(0, 0), pt(100, 0)), [[pt(50, 24), true], [pt(50, 25), false], [pt(124, 0), true], [pt(130, 0), false]]],
    ['C-04 四角（4辺への距離。内側は当たりにしない）', {...R1, id: 1}, [[pt(150, 100), true], [pt(150, 120), true], [pt(150, 76), true], [pt(150, 75), false], [pt(150, 150), false]]],
    ['C-05 丸（円周への距離。中心は外れ）', ellipseShape(pt(100, 100), pt(200, 200)), [[pt(200, 150), true], [pt(150, 215), true], [pt(150, 235), false], [pt(150, 150), false]]],
    ['C-06 丸の幅 0（箱の4辺で判定。NaN にならない）', ellipseShape(pt(100, 100), pt(100, 200)), [[pt(100, 150), true], [pt(200, 150), false]]],
    ['C-07 文字（各辺 44 以上へ広げた箱の中）', textShape('abc'), [[pt(15, 30), true], [pt(13, 30), false], [pt(30, 53), true], [pt(30, 54.5), false]]],
    ['C-08 長い文字（横は 44 以上なので広げない）', textShape('abcdefghij'), [[pt(127, 30), true], [pt(129, 30), false], [pt(19, 30), false]]],
];

describe('K275-UT-11 hitShape・hitTest（許容＝slop＋太さ÷2＝24）', () => {
    it.each(hitRows)('%s', (_id, shape, inputs) => {
        for (const [p, expected] of inputs) {
            expect([p, hitShape(shape, p, SLOP)]).toEqual([p, expected]);
        }
    });

    it('C-09 hitTest: 重なりは上（配列の後ろ）が勝つ', () => {
        const R = {...R1, id: 1};
        const A = {...A1, id: 2};
        expect(hitTest([R, A], pt(150, 100), SLOP)?.id).toBe(2);
        expect(hitTest([A, R], pt(150, 100), SLOP)?.id).toBe(1);
    });

    it('C-10 hitTest: 上の図形が外れたら下へ', () => {
        expect(hitTest([A1, T1], pt(150, 100), SLOP)).toBe(A1);
    });

    it('C-11 hitTest: 当たり無し・図形なしは null', () => {
        expect(hitTest([P1, A1], pt(300, 250), SLOP)).toBeNull();
        expect(hitTest([], pt(300, 250), SLOP)).toBeNull();
    });
});

// ---------------------------------------------------------------- UT-12 fitStage・toBase

describe('K275-UT-12 fitStage・toBase', () => {
    const close = (actual: Record<string, number>, expected: Record<string, number>) => {
        for (const k of Object.keys(expected)) {
            expect(actual[k]).toBeCloseTo(expected[k], 6);
        }
    };

    it('D-1〜D-4 fitStage（横長・縦長・同じ比・scale≠1）', () => {
        const rows: Array<[string, ReturnType<typeof fitStage>, Record<string, number>]> = [
            ['D-1 横長・上下中央', fitStage({width: 400, height: 600}, {width: 2000, height: 1000}, null), {x: 0, y: 200, width: 400, height: 200, scale: 1}],
            ['D-2 縦長・左右中央', fitStage({width: 400, height: 600}, {width: 1000, height: 2000}, null), {x: 50, y: 0, width: 300, height: 600, scale: 1}],
            ['D-3 同じ比', fitStage({width: 400, height: 300}, {width: 4000, height: 3000}, null), {x: 0, y: 0, width: 400, height: 300, scale: 1}],
            ['D-4 base が表示枠の半分', fitStage({width: 400, height: 600}, {width: 2000, height: 1000}, {width: 200, height: 100}), {width: 400, scale: 2}],
        ];
        for (const [name, actual, expected] of rows) {
            expect([name, actual === null]).toEqual([name, false]);
            close(actual as unknown as Record<string, number>, expected);
        }
    });

    it('D-5 fitStage: 入れ物・画像の不正は null', () => {
        const ok = {width: 400, height: 600};
        const snap = {width: 2000, height: 1000};
        for (const c of [{width: 0, height: 600}, {width: 400, height: NaN}, {width: -1, height: 600}]) {
            expect(fitStage(c, snap, null)).toBeNull();
        }
        for (const s of [{width: 0, height: 100}, {width: 100, height: Infinity}]) {
            expect(fitStage(ok, s, null)).toBeNull();
        }
    });

    it('D-6・D-7 toBase（基準の座標へ。画像の外は端へ寄せる）', () => {
        const stage = {x: 0, y: 200, width: 400, height: 200, scale: 2};
        const b = {width: 200, height: 100};
        expect(toBase(pt(100, 300), stage, b)).toEqual(pt(50, 50));
        expect(toBase(pt(-10, 150), stage, b)).toEqual(pt(0, 0));
        expect(toBase(pt(500, 1000), stage, b)).toEqual(pt(200, 100));
    });
});

// ---------------------------------------------------------------- UT-13 文字・配置・押し出し・書き込みの数え方・線の形

describe('K275-UT-13 文字・配置・押し出し・数え方・線の形', () => {
    const textRows: Array<[string, string, string]> = [
        // E-01
        ['E-01 前後の空白（半角・全角）', '  abc  ', 'abc'],
        ['E-01 全角空白', '　あ　', 'あ'],
        ['E-01 空白だけ', '   ', ''],
        ['E-01 空', '', ''],
        // E-02（改行を含む空白の並びは並びごと空白1つ）
        ['E-02 改行', 'abc\ndef', 'abc def'],
        ['E-02 空白に挟まれた改行', 'abc \n def', 'abc def'],
        ['E-02 連続改行', 'a\n\nb', 'a b'],
        ['E-02 CRLF', 'a\r\nb', 'a b'],
        ['E-02 空白と改行の混在', 'a \n \r\n b', 'a b'],
        // E-03（200 コードポイント）
        ['E-03 200 字ちょうど', 'a'.repeat(200), 'a'.repeat(200)],
        ['E-03 201 字は切る', 'a'.repeat(201), 'a'.repeat(200)],
        ['E-03 絵文字はコードポイントで切る', '😀'.repeat(201), '😀'.repeat(200)],
        ['E-03 切った後の末尾の空白を除く', `${'a'.repeat(199)} ${'b'.repeat(5)}`, 'a'.repeat(199)],
    ];
    it.each(textRows)('%s: normalizeText', (_name, input, expected) => {
        expect(normalizeText(input)).toBe(expected);
        expect(normalizeText(normalizeText(input))).toBe(normalizeText(input)); // 再適用で変わらない（A-37 の判定が依る）
    });

    it('E-04 estimateTextWidth（大きさ 18）', () => {
        const rows: Array<[string, number]> = [['abc', 32.4], ['あいう', 54], ['ｱｲ', 21.6], ['😀', 18]];
        for (const [t, w] of rows) {
            expect([t, estimateTextWidth(t, 18)]).toEqual([t, expect.closeTo(w, 6)]);
        }
    });

    it('E-05〜E-10 placeText（画像の中へ寄せる）', () => {
        const b = BASE;
        const rows: Array<[string, Point, string, {width: number; height: number}, Point]> = [
            ['E-05 収まるなら動かさない', pt(100, 100), 'abc', b, pt(100, 100)],
            ['E-06 右にはみ出す分だけ左へ', pt(390, 100), 'abcdef', b, pt(335.2, 100)],
            ['E-07 それでも入らなければ x=0', pt(50, 100), 'あ'.repeat(30), b, pt(0, 100)],
            ['E-08 負は 0', pt(-5, -5), 'abc', b, pt(0, 0)],
            ['E-09 下にはみ出す分だけ上へ', pt(100, 295), 'abc', b, pt(100, 277.5)],
            ['E-10 高さが足りなければ y=0', pt(10, 10), 'abc', {width: 400, height: 20}, pt(10, 0)],
        ];
        for (const [name, at, text, base, expected] of rows) {
            const got = placeText(at, text, 18, base);
            expect([name, got.x]).toEqual([name, expect.closeTo(expected.x, 6)]);
            expect([name, got.y]).toEqual([name, expect.closeTo(expected.y, 6)]);
        }
    });

    it('E-11〜E-13 clampMove（箱の中心が画像の中に残る）', () => {
        expect(clampMove(A1, {dx: 20, dy: 20}, BASE)).toEqual({dx: 20, dy: 20});
        expect(clampMove(A1, {dx: 500, dy: 500}, BASE)).toEqual({dx: 250, dy: 200});
        expect(clampMove(A1, {dx: -500, dy: -500}, BASE)).toEqual({dx: -150, dy: -100});
    });

    it('E-14〜E-17 marksInput＋countMarks（書き込みの数え方）', () => {
        const count = (m: DrawModel, live: string) => {
            const {doneItems, currentItem} = marksInput(m, live);
            return {done: doneItems.map((i) => i.type), current: currentItem, n: countMarks(doneItems, currentItem)};
        };
        // E-14 新規の文字（確定前の入力も数える）
        let r = count(model({shapes: [P1], editing: newText()}), ' x ');
        expect(r.done).toEqual(['pen']);
        expect(r.current).toMatchObject({type: 'text', text: 'x'});
        expect(r.n).toBe(2);
        // E-15 打ち直し中の図形は除く
        r = count(model({shapes: [P1, T1], editing: EDIT_T1}), 'abcd');
        expect(r.done).toEqual(['pen']);
        expect(r.current).toMatchObject({type: 'text', text: 'abcd'});
        expect(r.n).toBe(2);
        // E-16 離せば確定する描きかけは数える／捨てられる大きさ・動かしている途中は数えない
        const withDraft = (draft: DrawModel['draft']) => count(model({shapes: [P1, T1], draft}), '');
        r = withDraft(NEW_ARROW_0_8);
        expect(r.done).toEqual(['pen', 'text']);
        expect(r.current).toMatchObject({type: 'arrow'});
        expect(r.n).toBe(3);
        r = withDraft(NEW_ARROW_0_5);
        expect(r.done).toEqual(['pen', 'text']);
        expect(r.current).toBeNull();
        expect(r.n).toBe(2);
        r = withDraft({kind: 'move', id: 1, origin: pt(0, 0), dx: 0, dy: 0});
        expect(r.done).toEqual(['pen', 'text']);
        expect(r.current).toBeNull();
        expect(r.n).toBe(2);
        // 確定済み 0 件で描きかけのペン1点だけ（「添付」が元のまま渡さない根拠）
        r = count(model({draft: newPen([pt(10, 10)])}), '');
        expect(r.current).toMatchObject({type: 'pen'});
        expect(r.n).toBe(1);
        // E-17 確定前の空は数えない
        r = count(model({shapes: [P1], editing: newText()}), '  ');
        expect(r.current).toMatchObject({type: 'text', text: ''});
        expect(r.n).toBe(1);
    });

    it('E-18 shapePath: ペン1点は同じ点を2つ（丸い点）', () => {
        const d = shapePath({id: 1, kind: 'pen', color: 'red', width: 'medium', points: [pt(10, 20)]});
        expect(nums(d)).toEqual([10, 20, 10, 20]);
        expect(d).toContain('M');
        expect(d).toContain('L');
    });

    it('E-19 shapePath: 四角は左上→右上→右下→左下・Z。引く向きに依らない', () => {
        const mk = (from: Point, to: Point): Shape => ({id: 1, kind: 'rect', color: 'red', width: 'medium', from, to});
        for (const [from, to] of [[pt(10, 20), pt(50, 60)], [pt(50, 60), pt(10, 20)]]) {
            const d = shapePath(mk(from, to));
            expect(nums(d)).toEqual([10, 20, 50, 20, 50, 60, 10, 60]);
            expect(d.trim().endsWith('Z')).toBe(true);
        }
    });

    it('E-20・E-21 shapePath: 矢印の矢じりは to の側（長さ=min(max(w×4,12), 距離×0.5)・±28°）', () => {
        const heads = (to: number) => {
            const n = nums(shapePath(arrowShape(pt(0, 0), pt(to, 0))));
            return {start: n.slice(0, 4), h1: [n[4], n[5]], h2: [n[8], n[9]]};
        };
        const long = heads(100);
        expect(long.start).toEqual([0, 0, 100, 0]);
        for (const h of [long.h1, long.h2]) {
            expect(h[0]).toBeCloseTo(85.9, 1);
            expect(Math.abs(h[1])).toBeCloseTo(7.5, 1);
        }
        expect(long.h1[1] * long.h2[1]).toBeLessThan(0);
        const short = heads(10);
        for (const h of [short.h1, short.h2]) {
            expect(h[0]).toBeCloseTo(5.6, 1);
            expect(Math.abs(h[1])).toBeCloseTo(2.3, 1);
        }
    });

    it('E-22 shapePath: つぶれた丸（真横。ry=0）は弧を使わず線分。向きに依らない', () => {
        for (const [from, to] of [[pt(10, 20), pt(50, 20)], [pt(50, 20), pt(10, 20)]]) {
            const d = shapePath(ellipseShape(from, to));
            expect(nums(d)).toEqual([10, 20, 50, 20]);
            expect(d).not.toContain('A');
        }
    });
});

// ---------------------------------------------------------------- UT-14 stepGesture（指の入力の状態機械）

const ga = pt(10, 10);
const gb = pt(20, 10);
const gc = pt(30, 10);
const gd = pt(40, 10);
const ge = pt(50, 10);
const ev = {
    begin: (p: Point, editing = false): DrawGestureEvent => ({type: 'begin', p, editing}),
    start: (p: Point): DrawGestureEvent => ({type: 'start', p, slop: SLOP}),
    update: (p: Point): DrawGestureEvent => ({type: 'update', p}),
    frame: (): DrawGestureEvent => ({type: 'frame'}),
    end: (): DrawGestureEvent => ({type: 'end'}),
    finalize: (): DrawGestureEvent => ({type: 'finalize', slop: SLOP}),
};
const A_ = {
    panStart: (p0: Point, p: Point) => ({type: 'PAN_START', p0, p, slop: SLOP}),
    panMove: (points: Point[]) => ({type: 'PAN_MOVE', points}),
    panEnd: () => ({type: 'PAN_END'}),
    tap: (p: Point) => ({type: 'TAP', p, slop: SLOP}),
};

function feedAll(events: DrawGestureEvent[]) {
    let state: DrawGestureState = DRAW_GESTURE_IDLE;
    const actions: unknown[] = [];
    let commits = 0;
    for (const event of events) {
        const step = stepGesture(state, event);
        state = step.state;
        actions.push(...step.actions);
        commits += step.commitText ? 1 : 0;
    }
    return {state, actions, commits};
}

const G4 = [ev.begin(ga, true), ev.finalize()];
const gRows: Array<[string, DrawGestureEvent[], unknown[], number]> = [
    ['G-1 押すだけ', [ev.begin(ga), ev.finalize()], [A_.tap(ga)], 0],
    ['G-2 なぞる（描画フレームをまたぐ）', [ev.begin(ga), ev.start(gb), ev.update(gc), ev.update(gd), ev.frame(), ev.update(ge), ev.end(), ev.finalize()], [A_.panStart(ga, gb), A_.panMove([gc, gd]), A_.panMove([ge]), A_.panEnd()], 0],
    ['G-3 認識の直後に離す（点なし）', [ev.begin(ga), ev.start(gb), ev.end(), ev.finalize()], [A_.panStart(ga, gb), A_.panEnd()], 0],
    ['G-4 文字を入力中に押す', G4, [], 1],
    ['G-5 文字を入力中になぞる', [ev.begin(ga, true), ev.start(gb), ev.update(gc), ev.frame(), ev.end(), ev.finalize()], [], 1],
    ['G-6 入力中の指の次の指（consumed を持ち越さない）', [...G4, ev.begin(ga), ev.finalize()], [A_.tap(ga)], 1],
    ['G-7 begin が届かない', [ev.start(gb), ev.update(gc), ev.end(), ev.finalize()], [A_.panStart(gb, gb), A_.panMove([gc]), A_.panEnd()], 0],
    ['G-8 finalize も次の begin も届かない（前の始点を持ち越さない）', [ev.begin(ga), ev.start(gb), ev.end(), ev.start(gc), ev.end()], [A_.panStart(ga, gb), A_.panEnd(), A_.panStart(gc, gc), A_.panEnd()], 0],
    ['G-9 認識の前の update・end は捨てる', [ev.begin(ga), ev.update(gc), ev.end(), ev.finalize()], [A_.tap(ga)], 0],
    ['G-10 点が無いときの frame', [ev.frame()], [], 0],
];

describe('K275-UT-14 stepGesture（入力の列 → 出る action の列と commitText の回数）', () => {
    it.each(gRows)('%s', (_name, events, expectedActions, expectedCommits) => {
        const r = feedAll(events);
        expect(r.actions).toEqual(expectedActions);
        expect(r.commits).toBe(expectedCommits);
    });

    it('G-2 の終わりの state は IDLE／G-10 は同じ state の参照', () => {
        expect(feedAll(gRows[1][1]).state).toEqual(DRAW_GESTURE_IDLE);
        expect(stepGesture(DRAW_GESTURE_IDLE, ev.frame()).state).toBe(DRAW_GESTURE_IDLE);
    });
});
