// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-275 結合テスト K275-IT-01・02: 接続点（AttachmentQuickAction → withImageEdit）の配線。
// 実物の AttachmentQuickAction を描画し、openAttachmentOptions に渡る onUploadFiles（＝包まれた関数）を取り出して呼ぶ。
// 述語の判定そのもの（どの MIME が対象か）は単体 K275-UT-01 で見る。ここは「開く／素通し」の配線だけ。
// 正は詳細設計 §4.4・結合・総合テスト設計 §2。画面 ID は設計 §3 の文字列 'image_edit' で書く（定数を経由しない）。

import {fireEvent, waitFor} from '@testing-library/react-native';
import React from 'react';

import DraftHandler from '@components/post_draft/draft_handler/draft_handler';
import AttachmentQuickAction from '@components/post_draft/quick_actions/attachment_quick_action';
import {useKeyboardState} from '@context/keyboard_state';
import {navigateToScreen} from '@screens/navigation';
import {renderWithIntlAndTheme} from '@test/intl-test-helper';
import {openAttachmentOptions} from '@utils/navigation';

import {endImageEditSession, getImageEditSession} from '../image_edit/session';

const {world} = require('./k275_fakes.cjs');

jest.mock('@context/keyboard_state', () => ({useKeyboardState: jest.fn()}));
jest.mock('@utils/navigation');
jest.mock('@screens/navigation');
jest.mock('@actions/local/draft', () => ({addFilesToDraft: jest.fn(), removeDraft: jest.fn()}));
jest.mock('@managers/draft_upload_manager', () => ({
    __esModule: true,
    default: {prepareUpload: jest.fn(), registerErrorHandler: jest.fn(() => jest.fn()), isUploading: jest.fn(() => false)},
}));
jest.mock('@components/post_draft/send_handler', () => ({
    __esModule: true,
    default: (props: {channelId: string}) => {
        require('./k275_fakes.cjs').world.drafts[props.channelId] = props;
        return null;
    },
}));

const IMG = {localPath: '/tmp/pick/IMG_0001.jpg', name: 'IMG_0001.jpg', mime_type: 'image/jpeg', size: 2400000, clientId: 'orig-1'};
const IMG2 = {localPath: '/tmp/pick/IMG_0002.jpg', name: 'IMG_0002.jpg', mime_type: 'image/jpeg', size: 2400000, clientId: 'orig-2'};

type Files = Array<typeof IMG>;

// 「＋」を押し、openAttachmentOptions に渡った onUploadFiles（包まれた関数）を取り出す
async function wrappedFor(onUploadFiles: jest.Mock) {
    const {getByTestId} = renderWithIntlAndTheme(
        <AttachmentQuickAction
            disabled={false}
            fileCount={0}
            onUploadFiles={onUploadFiles}
            maxFilesReached={false}
            maxFileCount={10}
            testID='k275-attachment'
        />,
    );
    fireEvent.press(getByTestId('k275-attachment'));
    await waitFor(() => expect(jest.mocked(openAttachmentOptions)).toHaveBeenCalledTimes(1));
    return jest.mocked(openAttachmentOptions).mock.calls[0][0].onUploadFiles as (files: Files) => void;
}

describe('K275 接続点の配線', () => {
    beforeEach(() => {
        world.reset();
        jest.mocked(useKeyboardState).mockReturnValue({blurAndDismissKeyboard: jest.fn(() => Promise.resolve())} as unknown as ReturnType<typeof useKeyboardState>);
    });

    afterEach(() => {
        const s = getImageEditSession();
        if (s) {
            endImageEditSession(s.id);
        }
    });

    describe('K275-IT-01 素通し（FR-02・NFR-05）', () => {
        it('(a) 画像2件: 元の onUploadFiles が同じ配列で1回呼ばれ、編集画面は開かない', async () => {
            const onUpload = jest.fn();
            const wrapped = await wrappedFor(onUpload);
            const files = [IMG, IMG2];
            wrapped(files);
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(onUpload.mock.calls[0][0]).toBe(files); // 複製・並べ替え・加工をしない
            expect(jest.mocked(navigateToScreen)).not.toHaveBeenCalled();
            expect(getImageEditSession()).toBeUndefined();
        });

        it('(c) 0件: 編集画面は開かない（空の配列がそのまま元へ渡り、既存の addFiles が何もしない）', async () => {
            const onUpload = jest.fn();
            const wrapped = await wrappedFor(onUpload);
            const files: Files = [];
            wrapped(files);
            expect(jest.mocked(navigateToScreen)).not.toHaveBeenCalled();
            expect(getImageEditSession()).toBeUndefined();
            expect(onUpload.mock.calls.every((c) => c[0] === files)).toBe(true);
        });

        it('(b) 貼り付け（メニューを通らない経路）: 実物の addFiles に画像1件を直接渡すと従来どおり下書きに入り、編集画面は開かない', () => {
            const {addFilesToDraft} = require('@actions/local/draft');
            renderWithIntlAndTheme(
                <DraftHandler
                    channelId='chA'
                    cursorPosition={0}
                    files={[]}
                    maxFileCount={10}
                    maxFileSize={52428800}
                    canUploadFiles={true}
                    updateCursorPosition={jest.fn()}
                    updatePostInputTop={jest.fn()}
                    updateValue={jest.fn()}
                    value=''
                    setIsFocused={jest.fn()}
                />,
            );
            world.drafts.chA.addFiles([IMG]);
            expect(addFilesToDraft).toHaveBeenCalledTimes(1);
            expect(jest.mocked(navigateToScreen)).not.toHaveBeenCalled();
            expect(getImageEditSession()).toBeUndefined();
        });
    });

    // 設計の (a) 通常の下書き／(b) 投稿の編集 は、接続点（AttachmentQuickAction）では同じコード・同じ入力で、
    // 違うのは渡される onUploadFiles の持ち主だけ（検査が別の枝を通らない）ので、1本にまとめた（§7.0）。
    it('K275-IT-02 画像1件: 画面 image_edit を引数なしで1回開き、元の onUploadFiles は呼ばれない（編集前の元画像はアップロードされない）', async () => {
        const onUpload = jest.fn();
        const wrapped = await wrappedFor(onUpload);
        wrapped([IMG]);
        // 引数なしで1回（ファイルは params に載せず、専用の置き場に入れる。詳細 §4.4）
        expect(jest.mocked(navigateToScreen).mock.calls).toEqual([['image_edit']]);
        expect(onUpload).not.toHaveBeenCalled();
        expect(getImageEditSession()?.file).toBe(IMG);
    });
});
