// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// 編集の置き場（1枠）。元の onUploadFiles（編集を始めたチャンネル・スレッドの addFiles の実体）と元のファイルを持ち、
// 結果を高々1回だけ元の onUploadFiles へ渡す（詳細設計 §4.3）。CallbackStore は使わない（ほかの機能が上書きするため）。
// onUploadFiles は外へ出さない（取り出す関数を置かない）。

type UploadFiles = (files: ExtractedFileInfo[]) => void;

type Slot = {
    id: number;
    file: ExtractedFileInfo;
    onUploadFiles: UploadFiles;
};

let slot: Slot | undefined;
let lastId = 0;

// 新しい id を返す。前の枠があれば捨てて置き換える
export function beginImageEditSession(file: ExtractedFileInfo, onUploadFiles: UploadFiles): number {
    lastId += 1;
    slot = {id: lastId, file, onUploadFiles};
    return lastId;
}

export function getImageEditSession(): {id: number; file: ExtractedFileInfo} | undefined {
    return slot ? {id: slot.id, file: slot.file} : undefined;
}

// id が現在の枠と一致するときだけ、枠を空にしてから onUploadFiles(files) を1回呼ぶ。それ以外は false で何もしない
export function deliverImageEditResult(id: number, files: ExtractedFileInfo[]): boolean {
    if (!slot || slot.id !== id) {
        return false;
    }
    const {onUploadFiles} = slot;
    slot = undefined;
    onUploadFiles(files);
    return true;
}

// id が一致するときだけ空にする（何も渡さない）
export function endImageEditSession(id: number): void {
    if (slot && slot.id === id) {
        slot = undefined;
    }
}
