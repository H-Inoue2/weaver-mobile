// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

import {Screens} from '@constants';
import {navigateToScreen, navigateToScreenWithBaseRoute} from '@screens/navigation';

import {IMAGE_EDIT_DIAG, IMAGE_EDIT_OPEN_DELAY_MS, getImageEditDiagNextOpening} from './constants';
import {shouldOpenImageEdit} from './rules';
import {beginImageEditSession} from './session';

import type {AvailableScreens} from '@typings/screens/navigation';

// IMAGE_EDIT_DIAG（診断ビルド D2 専用。main の前に、この分岐と openImageEdit の分岐を消す）: 診断の「開き方」で経路を選ぶ。
// S＝現行（/(modals)/image_edit）／M＝/(bottom_sheet)/image_edit_diag／C＝/(authenticated)/image_edit_diag。Screens の定数・並びは変えない
const DIAG_SCREEN = 'image_edit_diag' as unknown as AvailableScreens;

function openImageEdit() {
    if (IMAGE_EDIT_DIAG) {
        const opening = getImageEditDiagNextOpening();
        if (opening === 'M') {
            navigateToScreenWithBaseRoute('/(bottom_sheet)', DIAG_SCREEN);
            return;
        }
        if (opening === 'C') {
            navigateToScreenWithBaseRoute('/(authenticated)', DIAG_SCREEN);
            return;
        }
    }
    navigateToScreen(Screens.IMAGE_EDIT);
}

// 添付メニューの結果（ExtractedFileInfo[]）を受け取る関数を包む（接続点は attachment_quick_action/index.tsx の1か所）。
// 画像1件なら編集画面を開き（元の onUploadFiles はこの時点では呼ばない）、それ以外は渡ってきた配列をそのまま元へ渡す。
// ファイルは params に載せない（params は文字列化されて経路に残るため）。専用の置き場（session.ts）に入れる。
export function withImageEdit(onUploadFiles: (files: ExtractedFileInfo[]) => void): (files: ExtractedFileInfo[]) => void {
    return (files: ExtractedFileInfo[]) => {
        if (!shouldOpenImageEdit(files)) {
            onUploadFiles(files);
            return;
        }

        beginImageEditSession(files[0], onUploadFiles);
        if (IMAGE_EDIT_OPEN_DELAY_MS > 0) {
            setTimeout(openImageEdit, IMAGE_EDIT_OPEN_DELAY_MS);
            return;
        }
        openImageEdit();
    };
}
