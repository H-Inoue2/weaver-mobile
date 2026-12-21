// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-275 自前の描画の純関数（詳細設計 §7.3）。React・ネイティブ・gesture-handler・svg に依存しない（constants だけ import する）。
// 図形の位置はすべて「基準の寸法」base の中の座標（pt）で持つ。図形・配列は書き換えず、変えるときは新しいものを作る。
// 結果が変わらない action は、同じ model の参照を返す（描き直しを起こさない。M-6）。

import {
    IMAGE_EDIT_DEFAULT_COLOR,
    IMAGE_EDIT_DEFAULT_WIDTH,
    IMAGE_EDIT_HISTORY_LIMIT,
    IMAGE_EDIT_MIN_BASE_CONTAINER,
    IMAGE_EDIT_MIN_SHAPE,
    IMAGE_EDIT_PEN_MAX_POINTS,
    IMAGE_EDIT_PEN_MIN_STEP,
    IMAGE_EDIT_TEXT_MAX_LENGTH,
    IMAGE_EDIT_WIDTHS,
    type DrawColor,
    type DrawTool,
    type DrawWidth,
} from './constants';

export type Point = {x: number; y: number};
export type Size = {width: number; height: number};
export type Stage = {x: number; y: number; width: number; height: number; scale: number};
type Box = {x: number; y: number; width: number; height: number};

type ShapeCommon = {id: number; color: DrawColor; width: DrawWidth};
export type Shape =
    (ShapeCommon & {kind: 'pen'; points: Point[]}) |
    (ShapeCommon & {kind: 'arrow' | 'rect' | 'ellipse'; from: Point; to: Point}) |
    (ShapeCommon & {kind: 'text'; at: Point; text: string});

export type Draft =
    {kind: 'new'; shape: Shape} |
    {kind: 'move'; id: number; origin: Point; dx: number; dy: number};

export type TextEditing = {id: number | null; at: Point; initial: string};

export type DrawModel = {
    base: Size | null;
    shapes: Shape[];
    selectedId: number | null;
    history: Shape[][];
    nextId: number;
    tool: DrawTool | null;
    color: DrawColor;
    width: DrawWidth;
    draft: Draft | null;
    editing: TextEditing | null;
};

export type DrawAction =
    {type: 'SET_BASE'; size: Size; container: Size} |
    {type: 'SET_TOOL'; tool: DrawTool | null} |
    {type: 'SET_COLOR'; color: DrawColor} |
    {type: 'SET_WIDTH'; width: DrawWidth} |
    {type: 'PAN_START'; p0: Point; p: Point; slop: number} |
    {type: 'PAN_MOVE'; points: Point[]} |
    {type: 'PAN_END'} |
    {type: 'TAP'; p: Point; slop: number} |
    {type: 'TEXT_COMMIT'; text: string} |
    {type: 'DELETE_SELECTED'} |
    {type: 'UNDO'} |
    {type: 'DESELECT'};

export function initialDrawModel(): DrawModel {
    return {
        base: null,
        shapes: [],
        selectedId: null,
        history: [],
        nextId: 1,
        tool: null,
        color: IMAGE_EDIT_DEFAULT_COLOR,
        width: IMAGE_EDIT_DEFAULT_WIDTH,
        draft: null,
        editing: null,
    };
}

// ---------------------------------------------------------------- 文字

// 文字の大きさ（基準の pt）。v0.2 の部品の式（10＋太さ×2）を引き継ぐ
export function textFontSize(width: DrawWidth): number {
    return 10 + (IMAGE_EDIT_WIDTHS[width] * 2);
}

// 文字の箱の高さ・基線・押した点（上下の中央）の、大きさに対する比
export const TEXT_HEIGHT_RATIO = 1.25;
export const TEXT_BASELINE_RATIO = 0.85;
export const TEXT_CENTER_RATIO = 0.625;

// 幅の目安。選択の枠・当たり・置き直しにだけ使う（描く幅は OS が決める）
export function estimateTextWidth(text: string, fontSize: number): number {
    let units = 0;
    for (const ch of text) {
        const code = ch.codePointAt(0) as number;
        const narrow = (code >= 0x20 && code <= 0x7E) || (code >= 0xFF61 && code <= 0xFF9F);
        units += narrow ? 0.6 : 1;
    }
    return units * fontSize;
}

// 改行を含む空白の並びは空白1つ → 前後の空白を除く → コードポイントで上限に切る → 切った後の末尾の空白を除く。もう一度掛けても同じ
export function normalizeText(raw: string): string {
    let t = raw.replace(/\s*[\r\n]\s*/g, ' ').trim();
    const points = Array.from(t);
    if (points.length > IMAGE_EDIT_TEXT_MAX_LENGTH) {
        t = points.slice(0, IMAGE_EDIT_TEXT_MAX_LENGTH).join('');
    }
    return t.trimEnd();
}

// 文字の箱（左上 at・幅の目安・高さ）を画像の中へ寄せた左上
export function placeText(at: Point, text: string, fontSize: number, base: Size): Point {
    const width = estimateTextWidth(text, fontSize);
    const height = fontSize * TEXT_HEIGHT_RATIO;
    return {
        x: Math.max(0, Math.min(at.x, base.width - width)),
        y: Math.max(0, Math.min(at.y, base.height - height)),
    };
}

// ---------------------------------------------------------------- 座標・配置

const isPositive = (n: number) => Number.isFinite(n) && n > 0;

export function fitStage(container: Size, snapshot: Size, base: Size | null): Stage | null {
    if (!isPositive(container.width) || !isPositive(container.height) || !isPositive(snapshot.width) || !isPositive(snapshot.height)) {
        return null;
    }
    const k = Math.min(container.width / snapshot.width, container.height / snapshot.height);
    const width = snapshot.width * k;
    const height = snapshot.height * k;
    return {
        x: (container.width - width) / 2,
        y: (container.height - height) / 2,
        width,
        height,
        scale: base ? width / base.width : 1,
    };
}

// 入力の位置（入力の層の中の pt）を基準の座標へ。base の矩形の中へ寄せる
export function toBase(p: Point, stage: Stage, base: Size): Point {
    return {
        x: Math.min(Math.max((p.x - stage.x) / stage.scale, 0), base.width),
        y: Math.min(Math.max((p.y - stage.y) / stage.scale, 0), base.height),
    };
}

export function shapeBounds(shape: Shape): Box {
    switch (shape.kind) {
        case 'pen': {
            const xs = shape.points.map((p) => p.x);
            const ys = shape.points.map((p) => p.y);
            const x = Math.min(...xs);
            const y = Math.min(...ys);
            return {x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y};
        }
        case 'text': {
            const size = textFontSize(shape.width);
            return {x: shape.at.x, y: shape.at.y, width: estimateTextWidth(shape.text, size), height: size * TEXT_HEIGHT_RATIO};
        }
        default: {
            const x = Math.min(shape.from.x, shape.to.x);
            const y = Math.min(shape.from.y, shape.to.y);
            return {x, y, width: Math.abs(shape.to.x - shape.from.x), height: Math.abs(shape.to.y - shape.from.y)};
        }
    }
}

export function translateShape(shape: Shape, dx: number, dy: number): Shape {
    const move = (p: Point): Point => ({x: p.x + dx, y: p.y + dy});
    switch (shape.kind) {
        case 'pen':
            return {...shape, points: shape.points.map(move)};
        case 'text':
            return {...shape, at: move(shape.at)};
        default:
            return {...shape, from: move(shape.from), to: move(shape.to)};
    }
}

// 動かした後の箱の中心が base の矩形の中に残るように寄せる（画像の外へ全部は出せない＝見失わない）
export function clampMove(shape: Shape, d: {dx: number; dy: number}, base: Size): {dx: number; dy: number} {
    const box = shapeBounds(shape);
    const cx = box.x + (box.width / 2);
    const cy = box.y + (box.height / 2);
    const nx = Math.min(Math.max(cx + d.dx, 0), base.width);
    const ny = Math.min(Math.max(cy + d.dy, 0), base.height);
    return {dx: nx - cx, dy: ny - cy};
}

// ---------------------------------------------------------------- 当たり判定

function distToSegment(p: Point, a: Point, b: Point): number {
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = (vx * vx) + (vy * vy);
    if (len2 === 0) {
        return Math.hypot(p.x - a.x, p.y - a.y);
    }
    const t = Math.min(Math.max((((p.x - a.x) * vx) + ((p.y - a.y) * vy)) / len2, 0), 1);
    return Math.hypot(p.x - (a.x + (t * vx)), p.y - (a.y + (t * vy)));
}

function distToBoxEdges(p: Point, box: Box): number {
    const x1 = box.x;
    const y1 = box.y;
    const x2 = box.x + box.width;
    const y2 = box.y + box.height;
    return Math.min(
        distToSegment(p, {x: x1, y: y1}, {x: x2, y: y1}),
        distToSegment(p, {x: x2, y: y1}, {x: x2, y: y2}),
        distToSegment(p, {x: x2, y: y2}, {x: x1, y: y2}),
        distToSegment(p, {x: x1, y: y2}, {x: x1, y: y1}),
    );
}

const insideBox = (p: Point, box: Box) => p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;

const growBox = (box: Box, by: number): Box => ({x: box.x - by, y: box.y - by, width: box.width + (2 * by), height: box.height + (2 * by)});

export function hitShape(shape: Shape, p: Point, slop: number): boolean {
    const tol = slop + (IMAGE_EDIT_WIDTHS[shape.width] / 2);
    switch (shape.kind) {
        case 'pen': {
            const pts = shape.points;
            if (pts.length === 1) {
                return Math.hypot(p.x - pts[0].x, p.y - pts[0].y) <= tol;
            }
            for (let i = 0; i < pts.length - 1; i++) {
                if (distToSegment(p, pts[i], pts[i + 1]) <= tol) {
                    return true;
                }
            }
            return false;
        }
        case 'arrow':
            return distToSegment(p, shape.from, shape.to) <= tol;
        case 'rect':
            return distToBoxEdges(p, shapeBounds(shape)) <= tol;
        case 'ellipse': {
            const box = shapeBounds(shape);
            const rx = box.width / 2;
            const ry = box.height / 2;
            if (rx < 1 || ry < 1) {
                return distToBoxEdges(p, box) <= tol;
            }
            const cx = box.x + rx;
            const cy = box.y + ry;
            const r = Math.sqrt((((p.x - cx) / rx) ** 2) + (((p.y - cy) / ry) ** 2));
            return Math.abs(r - 1) * Math.min(rx, ry) <= tol;
        }
        default: {
            // 文字: 箱を、各辺が 2×slop 以上になるまで（足りなければその分を両側へ）広げた矩形の中
            const box = shapeBounds(shape);
            const padX = Math.max(0, ((2 * slop) - box.width) / 2);
            const padY = Math.max(0, ((2 * slop) - box.height) / 2);
            return insideBox(p, {x: box.x - padX, y: box.y - padY, width: box.width + (2 * padX), height: box.height + (2 * padY)});
        }
    }
}

// 上（配列の後ろ）から見て、最初に当たった図形
export function hitTest(shapes: Shape[], p: Point, slop: number): Shape | null {
    for (let i = shapes.length - 1; i >= 0; i--) {
        if (hitShape(shapes[i], p, slop)) {
            return shapes[i];
        }
    }
    return null;
}

// ---------------------------------------------------------------- 線の形

const fix = (n: number) => n.toFixed(1);
const pt = (x: number, y: number) => `${fix(x)} ${fix(y)}`;

const ARROW_HEAD_ANGLE = (28 * Math.PI) / 180;

export function shapePath(shape: Shape): string {
    switch (shape.kind) {
        case 'pen': {
            const pts = shape.points.length === 1 ? [shape.points[0], shape.points[0]] : shape.points;
            return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${pt(p.x, p.y)}`).join(' ');
        }
        case 'arrow': {
            const {from, to} = shape;
            const dist = Math.hypot(to.x - from.x, to.y - from.y);
            const headLen = Math.min(Math.max(IMAGE_EDIT_WIDTHS[shape.width] * 4, 12), dist * 0.5);
            const theta = Math.atan2(to.y - from.y, to.x - from.x);
            const head = (delta: number) => {
                const a = theta + Math.PI + delta;
                return pt(to.x + (headLen * Math.cos(a)), to.y + (headLen * Math.sin(a)));
            };
            return `M ${pt(from.x, from.y)} L ${pt(to.x, to.y)} M ${head(ARROW_HEAD_ANGLE)} L ${pt(to.x, to.y)} L ${head(-ARROW_HEAD_ANGLE)}`;
        }
        case 'rect': {
            const b = shapeBounds(shape);
            const x2 = b.x + b.width;
            const y2 = b.y + b.height;
            return `M ${pt(b.x, b.y)} L ${pt(x2, b.y)} L ${pt(x2, y2)} L ${pt(b.x, y2)} Z`;
        }
        case 'ellipse': {
            const b = shapeBounds(shape);
            const rx = b.width / 2;
            const ry = b.height / 2;
            if (rx < 1 || ry < 1) {
                // 半径 0 の弧を描画側がどう描くかは未確認なので、真横・真縦の丸は線分にする
                return `M ${pt(b.x, b.y)} L ${pt(b.x + b.width, b.y + b.height)}`;
            }
            const cx = b.x + rx;
            const cy = b.y + ry;
            const arc = `A ${fix(rx)} ${fix(ry)} 0 1 0`;
            return `M ${pt(cx - rx, cy)} ${arc} ${pt(cx + rx, cy)} ${arc} ${pt(cx - rx, cy)} Z`;
        }
        default:
            return '';
    }
}

// ---------------------------------------------------------------- 書き込みの数え方

type MarkItem = {type: string; text?: string};

// 「いま PAN_END が来たら、図形が1つ増えるか」。reducer の PAN_END の分け目と marksInput の両方がこの関数を使う
export function willCommitDraft(draft: Draft | null): boolean {
    if (!draft || draft.kind !== 'new') {
        return false;
    }
    const shape = draft.shape;
    if (shape.kind === 'pen') {
        return true;
    }
    if (shape.kind === 'text') {
        return false;
    }
    return Math.hypot(shape.to.x - shape.from.x, shape.to.y - shape.from.y) >= IMAGE_EDIT_MIN_SHAPE;
}

// countMarks（rules.ts）へ渡す2つ。確定前の文字の入力・離せば確定する描きかけの図形も数える
export function marksInput(model: DrawModel, liveText: string): {doneItems: MarkItem[]; currentItem: MarkItem | null} {
    const editingId = model.editing ? model.editing.id : null;
    const doneItems: MarkItem[] = model.shapes.
        filter((s) => editingId === null || s.id !== editingId).
        map((s) => (s.kind === 'text' ? {type: s.kind, text: s.text} : {type: s.kind}));

    let currentItem: MarkItem | null = null;
    if (model.editing) {
        currentItem = {type: 'text', text: normalizeText(liveText)};
    } else if (model.draft && model.draft.kind === 'new' && willCommitDraft(model.draft)) {
        currentItem = {type: model.draft.shape.kind};
    }
    return {doneItems, currentItem};
}

// ---------------------------------------------------------------- reducer

const findShape = (shapes: Shape[], id: number | null): Shape | undefined => (id === null ? undefined : shapes.find((s) => s.id === id));

// 控える: 今の shapes を末尾に足し、上限を超えたら古い方から捨てる
function pushHistory(history: Shape[][], shapes: Shape[]): Shape[][] {
    const next = [...history, shapes];
    return next.length > IMAGE_EDIT_HISTORY_LIMIT ? next.slice(next.length - IMAGE_EDIT_HISTORY_LIMIT) : next;
}

function replaceShape(shapes: Shape[], id: number, next: Shape): Shape[] {
    return shapes.map((s) => (s.id === id ? next : s));
}

const farEnough = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y) >= IMAGE_EDIT_PEN_MIN_STEP;

function startDraft(model: DrawModel, p0: Point, p: Point): DrawModel {
    const common = {id: 0, color: model.color, width: model.width};
    const tool = model.tool;
    if (tool === 'pen') {
        const points = farEnough(p0, p) ? [p0, p] : [p0];
        return {...model, selectedId: null, draft: {kind: 'new', shape: {...common, kind: 'pen', points}}};
    }
    if (tool === 'arrow' || tool === 'rect' || tool === 'ellipse') {
        return {...model, selectedId: null, draft: {kind: 'new', shape: {...common, kind: tool, from: p0, to: p}}};
    }
    return model;
}

function moveDraft(model: DrawModel, points: Point[]): DrawModel {
    const draft = model.draft;
    if (!draft || points.length === 0) {
        return model;
    }
    const last = points[points.length - 1];
    if (draft.kind === 'move') {
        const shape = findShape(model.shapes, draft.id);
        if (!shape || !model.base) {
            return model;
        }
        const d = clampMove(shape, {dx: last.x - draft.origin.x, dy: last.y - draft.origin.y}, model.base);
        if (d.dx === draft.dx && d.dy === draft.dy) {
            return model;
        }
        return {...model, draft: {...draft, dx: d.dx, dy: d.dy}};
    }
    const shape = draft.shape;
    if (shape.kind === 'pen') {
        let pts = shape.points;
        for (const p of points) {
            if (pts.length < IMAGE_EDIT_PEN_MAX_POINTS && farEnough(pts[pts.length - 1], p)) {
                pts = [...pts, p];
            }
        }
        return pts === shape.points ? model : {...model, draft: {kind: 'new', shape: {...shape, points: pts}}};
    }
    if (shape.kind === 'text') {
        return model;
    }
    if (shape.to.x === last.x && shape.to.y === last.y) {
        return model;
    }
    return {...model, draft: {kind: 'new', shape: {...shape, to: last}}};
}

function endDraft(model: DrawModel): DrawModel {
    const draft = model.draft;
    if (!draft) {
        return model;
    }
    if (draft.kind === 'new') {
        if (!willCommitDraft(draft)) {
            return {...model, draft: null};
        }
        const shape = {...draft.shape, id: model.nextId} as Shape;
        return {
            ...model,
            shapes: [...model.shapes, shape],
            history: pushHistory(model.history, model.shapes),
            nextId: model.nextId + 1,
            draft: null,
        };
    }
    const shape = findShape(model.shapes, draft.id);
    if (!shape || (draft.dx === 0 && draft.dy === 0)) {
        return {...model, draft: null};
    }
    return {
        ...model,
        shapes: replaceShape(model.shapes, draft.id, translateShape(shape, draft.dx, draft.dy)),
        history: pushHistory(model.history, model.shapes),
        draft: null,
    };
}

function tapAt(model: DrawModel, p: Point, slop: number): DrawModel {
    if (model.editing || model.draft || !model.base) {
        return model;
    }
    const hit = hitTest(model.shapes, p, slop);
    if (hit) {
        if (hit.kind === 'text' && model.tool === 'text') {
            return {...model, selectedId: hit.id, editing: {id: hit.id, at: hit.at, initial: hit.text}};
        }
        return model.selectedId === hit.id ? model : {...model, selectedId: hit.id};
    }
    if (model.tool === 'text') {
        return {...model, selectedId: null, editing: {id: null, at: p, initial: ''}};
    }
    return model.selectedId === null ? model : {...model, selectedId: null};
}

function commitText(model: DrawModel, raw: string): DrawModel {
    const editing = model.editing;
    if (!editing) {
        return model;
    }
    const base = model.base;
    const t = normalizeText(raw);
    if (editing.id === null) {
        if (t === '' || !base) {
            return {...model, editing: null};
        }
        const size = textFontSize(model.width);
        const at = placeText({x: editing.at.x, y: editing.at.y - (size * TEXT_CENTER_RATIO)}, t, size, base);
        const shape: Shape = {id: model.nextId, kind: 'text', color: model.color, width: model.width, at, text: t};
        return {
            ...model,
            shapes: [...model.shapes, shape],
            history: pushHistory(model.history, model.shapes),
            nextId: model.nextId + 1,
            selectedId: shape.id,
            editing: null,
        };
    }
    const target = findShape(model.shapes, editing.id);
    if (!target || target.kind !== 'text' || !base) {
        return {...model, editing: null};
    }
    if (t === '') {
        return {
            ...model,
            shapes: model.shapes.filter((s) => s.id !== target.id),
            history: pushHistory(model.history, model.shapes),
            selectedId: null,
            editing: null,
        };
    }
    if (t === target.text) {
        return {...model, editing: null};
    }
    const updated: Shape = {...target, text: t, at: placeText(target.at, t, textFontSize(target.width), base)};
    return {
        ...model,
        shapes: replaceShape(model.shapes, target.id, updated),
        history: pushHistory(model.history, model.shapes),
        editing: null,
    };
}

export function drawReducer(model: DrawModel, action: DrawAction): DrawModel {
    switch (action.type) {
        case 'SET_BASE': {
            const {size, container} = action;
            const minC = IMAGE_EDIT_MIN_BASE_CONTAINER;
            if (model.base || !isPositive(size.width) || !isPositive(size.height)) {
                return model;
            }
            if (!Number.isFinite(container.width) || !Number.isFinite(container.height) || container.width < minC || container.height < minC) {
                return model;
            }
            return {...model, base: {width: size.width, height: size.height}};
        }
        case 'SET_TOOL':
            if (model.tool === action.tool && model.selectedId === null && model.draft === null && model.editing === null) {
                return model;
            }
            return {...model, tool: action.tool, selectedId: null, draft: null, editing: null};
        case 'SET_COLOR': {
            const selected = findShape(model.shapes, model.selectedId);
            if (selected && selected.color !== action.color) {
                return {
                    ...model,
                    color: action.color,
                    shapes: replaceShape(model.shapes, selected.id, {...selected, color: action.color}),
                    history: pushHistory(model.history, model.shapes),
                };
            }
            return model.color === action.color ? model : {...model, color: action.color};
        }
        case 'SET_WIDTH': {
            const selected = findShape(model.shapes, model.selectedId);
            if (selected && selected.width !== action.width) {
                return {
                    ...model,
                    width: action.width,
                    shapes: replaceShape(model.shapes, selected.id, {...selected, width: action.width}),
                    history: pushHistory(model.history, model.shapes),
                };
            }
            return model.width === action.width ? model : {...model, width: action.width};
        }
        case 'PAN_START': {
            if (model.editing || model.draft || !model.base) {
                return model;
            }
            const selected = findShape(model.shapes, model.selectedId);
            if (selected && insideBox(action.p0, growBox(shapeBounds(selected), action.slop))) {
                const d = clampMove(selected, {dx: action.p.x - action.p0.x, dy: action.p.y - action.p0.y}, model.base);
                return {...model, draft: {kind: 'move', id: selected.id, origin: action.p0, dx: d.dx, dy: d.dy}};
            }
            return startDraft(model, action.p0, action.p);
        }
        case 'PAN_MOVE':
            return moveDraft(model, action.points);
        case 'PAN_END':
            return endDraft(model);
        case 'TAP':
            return tapAt(model, action.p, action.slop);
        case 'TEXT_COMMIT':
            return commitText(model, action.text);
        case 'DELETE_SELECTED': {
            const selected = findShape(model.shapes, model.selectedId);
            if (!selected) {
                return model;
            }
            return {
                ...model,
                shapes: model.shapes.filter((s) => s.id !== selected.id),
                history: pushHistory(model.history, model.shapes),
                selectedId: null,
                editing: null,
                draft: null,
            };
        }
        case 'UNDO': {
            if (model.editing) {
                return {...model, editing: null};
            }
            if (model.draft) {
                return {...model, draft: null};
            }
            if (model.history.length === 0) {
                return model;
            }
            return {
                ...model,
                shapes: model.history[model.history.length - 1],
                history: model.history.slice(0, -1),
                selectedId: null,
            };
        }
        case 'DESELECT':
            return model.selectedId === null ? model : {...model, selectedId: null};
        default:
            return model;
    }
}

// ---------------------------------------------------------------- 指の入力の状態機械（詳細設計 §7.3。アダプターは出来事を渡して、返った action を出すだけ）

// 1回の指の間の控え。pending＝まだ出していない点
export type DrawGestureState = {p0: Point | null; started: boolean; consumed: boolean; pending: Point[]};

// 位置 p は、アダプターが toBase で基準の座標に直してから渡す
export type DrawGestureEvent =
    {type: 'begin'; p: Point; editing: boolean} |
    {type: 'start'; p: Point; slop: number} |
    {type: 'update'; p: Point} |
    {type: 'frame'} |
    {type: 'end'} |
    {type: 'finalize'; slop: number};

export type DrawGestureStep = {state: DrawGestureState; actions: DrawAction[]; commitText: boolean};

export const DRAW_GESTURE_IDLE: DrawGestureState = {p0: null, started: false, consumed: false, pending: []};

export function stepGesture(state: DrawGestureState, event: DrawGestureEvent): DrawGestureStep {
    const keep: DrawGestureStep = {state, actions: [], commitText: false};
    switch (event.type) {
        case 'begin':
            // 文字を入力中の指は確定だけに使う（線も選択も起こさない）。前の指の控えは引き継がない
            return {state: {p0: event.p, started: false, consumed: event.editing, pending: []}, actions: [], commitText: event.editing};
        case 'start':
            if (state.consumed) {
                return keep;
            }

            // begin が届かなかったときは、認識された位置を始点にする（線は引ける）
            return {
                state: {...state, started: true},
                actions: [{type: 'PAN_START', p0: state.p0 ?? event.p, p: event.p, slop: event.slop}],
                commitText: false,
            };
        case 'update':
            if (state.consumed || !state.started) {
                return keep;
            }
            return {state: {...state, pending: [...state.pending, event.p]}, actions: [], commitText: false};
        case 'frame':
            if (state.pending.length === 0) {
                return keep;
            }
            return {state: {...state, pending: []}, actions: [{type: 'PAN_MOVE', points: state.pending}], commitText: false};
        case 'end': {
            if (state.consumed || !state.started) {
                return keep;
            }

            // p0 を消す: finalize も次の begin も届かなかった場合に、次の線が前の線の始点から始まらないようにする
            const actions: DrawAction[] = state.pending.length > 0 ? [{type: 'PAN_MOVE', points: state.pending}, {type: 'PAN_END'}] : [{type: 'PAN_END'}];
            return {state: {...state, pending: [], p0: null}, actions, commitText: false};
        }
        case 'finalize':
            if (!state.consumed && !state.started && state.p0) {
                return {state: DRAW_GESTURE_IDLE, actions: [{type: 'TAP', p: state.p0, slop: event.slop}], commitText: false};
            }
            return {state: DRAW_GESTURE_IDLE, actions: [], commitText: false};
        default:
            return keep;
    }
}
