// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-275 結合テスト（k275_*.test.tsx）の共有部品。jest は __tests__ 内の .ts/.tsx をすべてテストとして拾うので .cjs にしている。
//
// 差し替え点の1つ目: 描画部品の口（詳細設計 §4.6 の draw_adapter）の偽物。
//   - 実物のアダプターは、この偽物では読み込まない（自前の描画。実物は k275_draw_adapter.test.tsx と実機の項目が見る。詳細 §13.5）。
//   - 偽物は §4.6 の口（ImageEditDrawProvider・ImageEditCanvas・useImageEditDraw）をそのまま持つ。
//   - 呼び出しの順序は world.calls に文字列で記録する（IT-08 の「cancelExport → 描画面の作り直し」の順序検査に使う）。
// jest.mock の工場関数から require して使う（外の変数は参照できないため）。

const React = require('react');
const {View} = require('react-native');

const listeners = new Set();

const world = {
    calls: [],
    marks: 0,
    canUndo: false,
    hasSelection: false,
    canvas: null,
    keysSeen: [],
    exportThrows: false,
    onUndo: null,
    drafts: {},
    version: 0,
    log(s) {
        this.calls.push(s);
    },
    count(s) {
        return this.calls.filter((c) => c === s).length;
    },
    set(patch) {
        Object.assign(this, patch);
        this.version += 1;
        listeners.forEach((l) => l());
    },
    reset() {
        this.calls = [];
        this.marks = 0;
        this.canUndo = false;
        this.hasSelection = false;
        this.canvas = null;
        this.keysSeen = [];
        this.exportThrows = false;
        this.onUndo = null;
        this.drafts = {};
    },
};

const subscribe = (l) => {
    listeners.add(l);
    return () => listeners.delete(l);
};

function drawAdapterModule() {
    function ImageEditDrawProvider({children}) {
        return children;
    }

    function ImageEditCanvas(props) {
        world.canvas = props;
        if (!world.keysSeen.includes(props.canvasKey)) {
            world.keysSeen.push(props.canvasKey);
            world.log('canvas:key:' + props.canvasKey);
        }
        return React.createElement(View, {testID: 'fake.canvas'});
    }

    function useImageEditDraw() {
        React.useSyncExternalStore(subscribe, () => world.version);
        return {
            canUndo: world.canUndo,
            hasSelection: world.hasSelection,
            getMarksCount: () => world.marks,
            setTool: (t) => world.log('setTool:' + t),
            setColor: (c) => world.log('setColor:' + c),
            setWidth: (w) => world.log('setWidth:' + w),
            undo: () => {
                world.log('undo');
                if (world.onUndo) {
                    world.onUndo();
                }
            },
            deleteSelected: () => world.log('deleteSelected'),
            requestExport: () => {
                world.log('requestExport');
                if (world.exportThrows) {
                    throw new Error('export failed (test)');
                }
            },
            cancelExport: () => world.log('cancelExport'),
        };
    }

    return {__esModule: true, ImageEditDrawProvider, ImageEditCanvas, useImageEditDraw};
}

module.exports = {world, drawAdapterModule};
