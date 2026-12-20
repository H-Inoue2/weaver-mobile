// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-275 結合テスト K275-IT-03〜13: 編集画面 SCR-01（app/weaver/screens/image_edit.tsx）の状態遷移と結果の受け渡し。
// 実物: 画面本体・rules.ts・session.ts・既存の DraftHandler の addFiles（検査とアップロード開始）。
// 差し替え（詳細設計 §13.2 T-2）: draw_adapter（部品に触れる唯一のファイル。偽物は k275_fakes.cjs）と file_io（寸法・サイズ）。
// 時間は疑似時計で進める。時間切れの値は定数を参照する（値を直書きしない）。
// 期待結果は結合・総合テスト設計 §2 と詳細設計 §5.2 の遷移表から導いた具体値。文言は expected_messages.cjs（en）。
//
// 設計の行との対応（行を統合・省略したものと理由）:
//  - IT-03(b) 文字入力中の添付: 確定は adapter の中（偽物では見えない。G-02・G-06 が見る）。画面の側は requestExport() が1回、で IT-03 に含める。
//  - IT-04(c)・IT-05(e) 空の文字だけ: 数え方は単体 K275-UT-05。画面から見ると getMarksCount()=0 で (a) と同じ入力なので別行にしない。
//  - IT-09(b) 禁止サーバー: メニューが先に止める既存の動作で、upstream の attachment_options.test.tsx（canUploadFiles=false の3行）が見る。

import {act, fireEvent} from '@testing-library/react-native';
import React from 'react';
import {Alert, type AlertButton} from 'react-native';

import {addFilesToDraft} from '@actions/local/draft';
import DraftHandler from '@components/post_draft/draft_handler/draft_handler';
import useAndroidHardwareBackHandler from '@hooks/android_back_handler';
import DraftEditPostUploadManager from '@managers/draft_upload_manager';
import {navigateBack} from '@screens/navigation';
import CallbackStore from '@store/callback_store';
import {renderWithIntlAndTheme} from '@test/intl-test-helper';

import {IMAGE_EDIT_EXPORT_TIMEOUT_MS, IMAGE_EDIT_SIZE_TIMEOUT_MS} from '../image_edit/constants';
import * as fileIo from '../image_edit/file_io';
import {beginImageEditSession, deliverImageEditResult, getImageEditSession} from '../image_edit/session';
import ImageEditScreen from '../screens/image_edit';

const {world} = require('./k275_fakes.cjs');
const {EN} = require('./expected_messages.cjs') as {EN: Record<string, string>};

jest.mock('../image_edit/draw_adapter', () => require('./k275_fakes.cjs').drawAdapterModule());
jest.mock('../image_edit/file_io', () => ({
    ...jest.requireActual('../image_edit/file_io'),
    getImageSize: jest.fn(),
    getFileSize: jest.fn(),
}));
jest.mock('@screens/navigation');
jest.mock('@hooks/android_back_handler', () => ({__esModule: true, default: jest.fn()}));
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
jest.mock('@react-native-camera-roll/camera-roll', () => ({CameraRoll: {save: jest.fn(), saveAsset: jest.fn()}}));

const getImageSize = fileIo.getImageSize as jest.Mock;
const getFileSize = fileIo.getFileSize as jest.Mock;
const alertSpy = jest.spyOn(Alert, 'alert');

const SHOT = 'file:///tmp/vs/shot-1.jpg';
const SHOT_SIZE = 812345;
const original = () => ({localPath: 'file:///tmp/pick/IMG_0001.jpg', name: 'IMG_0001.jpg', mime_type: 'image/jpeg', size: 2400000, clientId: 'orig-1'});
const T = (k: string) => EN['weaver.image_edit.' + k];

type Size = {width: number; height: number} | 'reject' | 'hang';
type Render = ReturnType<typeof renderWithIntlAndTheme>;

function sizeImpl(size: Size) {
    if (size === 'reject') {
        return () => Promise.reject(new Error('cannot read image (test)'));
    }
    if (size === 'hang') {
        // 契約（詳細 §4.5）: 時間切れは getImageSize が reject する。画面に別の時計があっても通る
        return (_uri: string, timeoutMs: number) => new Promise((_res, rej) => setTimeout(() => rej(new Error('timeout (test)')), timeoutMs));
    }
    return () => Promise.resolve(size);
}

// 疑似時計を ms 進め、待っている Promise を流す（act の中で advanceTimersByTimeAsync を使うと止まるので、同期の advance＋microtask の空回し）
const flush = async (ms = 0) => {
    await act(async () => {
        if (ms > 0) {
            jest.advanceTimersByTime(ms);
        }
        for (let i = 0; i < 20; i++) {
            await Promise.resolve();
        }
    });
};

async function openScreen(opts: {size?: Size; marks?: number; onUpload?: jest.Mock; file?: ReturnType<typeof original>} = {}) {
    const file = opts.file ?? original();
    const onUpload = opts.onUpload ?? jest.fn();
    getImageSize.mockImplementation(sizeImpl(opts.size ?? {width: 4032, height: 3024}));
    world.set({marks: opts.marks ?? 0});
    const id = beginImageEditSession(file as never, onUpload);
    const r = renderWithIntlAndTheme(<ImageEditScreen/>);
    await flush();
    return {r, onUpload, id, file};
}

const press = async (r: Render, testID: string) => {
    fireEvent.press(r.getByTestId('image_edit.' + testID));
    await flush();
};

const exportDone = async (uri: string = SHOT, canvas = world.canvas) => {
    await act(async () => {
        canvas.onExported(canvas.canvasKey, uri);
    });
    await flush();
};

const lastAlert = () => {
    const c = alertSpy.mock.calls[alertSpy.mock.calls.length - 1];
    return {text: `${c[0]}\n${c[1] ?? ''}`, buttons: (c[2] ?? []) as AlertButton[]};
};

const pressAlert = async (label: string) => {
    const b = lastAlert().buttons.find((x) => x.text === label);
    expect(b).toBeDefined();
    await act(async () => {
        b!.onPress?.();
    });
    await flush();
};

const androidBack = async () => {
    const cb = jest.mocked(useAndroidHardwareBackHandler).mock.calls.slice(-1)[0][1] as () => void;
    await act(async () => {
        cb();
    });
    await flush();
};

const editedArg = (name = 'IMG_0001_edit.jpg', size = SHOT_SIZE) => [{
    clientId: expect.any(String),
    localPath: SHOT,
    name,
    mime_type: 'image/jpeg',
    extension: 'jpg',
    size,
    progress: 0,
    loading: true,
}];

// 書き込み1件で「添付」を押し、書き出し中にしておく
async function startExport(marks = 1) {
    const o = await openScreen({marks});
    const first = world.canvas;
    await press(o.r, 'attach');
    return {...o, first};
}

// 失敗の入口まで進める（3つの失敗の型のうち、無信号）
async function failByTimeout(marks = 3) {
    const o = await startExport(marks);
    await flush(IMAGE_EDIT_EXPORT_TIMEOUT_MS);
    return o;
}

// 実物の DraftHandler（既存の addFiles を持つ）を描画する。SendHandler は偽物に差し替えてあり、渡された props を world.drafts に残す
const mountDraft = (channelId: string) => {
    renderWithIntlAndTheme(
        <DraftHandler
            channelId={channelId}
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
};
const addFiles = (ch: string) => (files: unknown[]) => world.drafts[ch].addFiles(files);

describe('K275 編集画面（結合）', () => {
    beforeEach(() => {
        // React の act は queueMicrotask を使うので、疑似時計から外す（外さないと await act が止まる）
        jest.useFakeTimers({doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate']});
        world.reset();
        alertSpy.mockReset();
        alertSpy.mockImplementation(() => world.log('alert'));
        getFileSize.mockReset();
        getFileSize.mockImplementation((uri: string) => (uri === SHOT ? SHOT_SIZE : null));
        jest.mocked(navigateBack).mockClear();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    describe('K275-IT-03 添付（書き込みあり）', () => {
        it('書き込み1件→添付: 書き出しを1回要求し、結果は新しい1件（実ファイルのサイズ・元と別の uri・名前 _edit.jpg）で元の onUploadFiles に1回だけ渡り、閉じる', async () => {
            const {r, onUpload} = await openScreen({marks: 1});
            await press(r, 'attach');
            expect(world.count('requestExport')).toBe(1);
            expect(onUpload).not.toHaveBeenCalled(); // 書き出しが済むまで渡さない
            await exportDone();
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(onUpload).toHaveBeenCalledWith(editedArg());
            expect(onUpload.mock.calls[0][0][0].clientId).not.toBe(original().clientId); // 新規の clientId
            expect(onUpload.mock.calls[0][0][0].localPath).not.toBe(original().localPath);
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
        });
    });

    describe('K275-IT-04 添付（書き込み0件は元のまま）', () => {
        it('(a) 書き込み0件: 書き出さず、元の同じオブジェクトが1回渡って閉じる', async () => {
            const {r, onUpload, file} = await openScreen({marks: 0});
            await press(r, 'attach');
            expect(world.count('requestExport')).toBe(0);
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(onUpload.mock.calls[0][0]).toHaveLength(1);
            expect(onUpload.mock.calls[0][0][0]).toBe(file);
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
        });

        it('(b) 書き込み1件→元に戻すで0件→添付: (a) と同じ', async () => {
            const {r, onUpload, file} = await openScreen({marks: 1});
            world.onUndo = () => world.set({marks: 0, canUndo: false});
            await act(async () => world.set({canUndo: true}));
            await press(r, 'undo');
            expect(world.count('undo')).toBe(1);
            await press(r, 'attach');
            expect(world.count('requestExport')).toBe(0);
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(onUpload.mock.calls[0][0][0]).toBe(file);
        });
    });

    describe('K275-IT-05 キャンセル', () => {
        it('(a) 書き込み0件: 確認なしで閉じ、何も渡さない', async () => {
            const {r, onUpload} = await openScreen({marks: 0});
            await press(r, 'cancel');
            expect(alertSpy).not.toHaveBeenCalled();
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
            expect(onUpload).not.toHaveBeenCalled();
        });

        it('(b) 書き込み1件: 確認が1回出る。［編集を続ける］で画面は閉じず、何も渡さない', async () => {
            const {r, onUpload} = await openScreen({marks: 1});
            await press(r, 'cancel');
            expect(alertSpy).toHaveBeenCalledTimes(1);
            expect(lastAlert().text).toContain(T('discard.title'));
            expect(lastAlert().buttons.map((b) => b.text).sort()).toEqual([T('discard.confirm'), T('discard.keep')].sort());
            await pressAlert(T('discard.keep'));
            expect(jest.mocked(navigateBack)).not.toHaveBeenCalled();
            expect(onUpload).not.toHaveBeenCalled();
            expect(r.getByTestId('image_edit.attach')).toBeTruthy();
        });

        it('(c) 書き込み1件→［破棄する］: 閉じ、何も渡さない', async () => {
            const {r, onUpload} = await openScreen({marks: 1});
            await press(r, 'cancel');
            await pressAlert(T('discard.confirm'));
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
            expect(onUpload).not.toHaveBeenCalled();
        });

        it('(d) Android の戻る操作（書き込み0件）: (a) と同じ結果', async () => {
            const {onUpload} = await openScreen({marks: 0});
            await androidBack();
            expect(alertSpy).not.toHaveBeenCalled();
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
            expect(onUpload).not.toHaveBeenCalled();
        });
    });

    describe('K275-IT-06 二重送信・書き出し中', () => {
        it('(a) 添付を同じ瞬間に2回: 書き出しも渡しも1回・1件', async () => {
            const {r, onUpload} = await openScreen({marks: 1});
            await act(async () => {
                fireEvent.press(r.getByTestId('image_edit.attach'));
                fireEvent.press(r.getByTestId('image_edit.attach'));
            });
            await flush();
            expect(world.count('requestExport')).toBe(1);
            await exportDone();
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(onUpload.mock.calls[0][0]).toHaveLength(1);
        });

        it('(b) 書き出し中: キャンセル・元に戻す・道具・Android の戻るは無反応。書き出しを解決すると渡しは1回で、キャンセルとの両立は起きない', async () => {
            const {r, onUpload} = await openScreen({marks: 1});
            await act(async () => world.set({canUndo: true}));
            await press(r, 'attach');
            await press(r, 'cancel');
            await press(r, 'undo');
            await press(r, 'tool.pen');
            await androidBack();
            expect(alertSpy).not.toHaveBeenCalled();
            expect(jest.mocked(navigateBack)).not.toHaveBeenCalled();
            expect(world.count('undo')).toBe(0);
            expect(world.count('setTool:pen')).toBe(0);
            await exportDone();
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
        });
    });

    describe('K275-IT-07 読み込み・編集不可（FR-09(a)）', () => {
        const unsupported: Array<[string, Size]> = [
            ['(a) 寸法の取得が失敗', 'reject'],
            ['(b1) 8064×6048（入力30MP超）', {width: 8064, height: 6048}],
            ['(b2) 1170×8000（縮めると短辺が下限を割る）', {width: 1170, height: 8000}],
            ['(c) 寸法が時間切れで返らない', 'hang'],
        ];

        it.each(unsupported)('%s: 確認（2択）が出て描画面は載らず、［添付］で元の同じオブジェクトが1回渡って閉じる', async (_n, size) => {
            const {onUpload, file} = await openScreen({size});
            if (size === 'hang') {
                await flush(IMAGE_EDIT_SIZE_TIMEOUT_MS);
            }
            expect(getImageSize).toHaveBeenCalledWith(file.localPath, IMAGE_EDIT_SIZE_TIMEOUT_MS);
            expect(world.canvas).toBeNull();
            expect(alertSpy).toHaveBeenCalledTimes(1);
            expect(lastAlert().text).toContain(T('load_failed'));
            expect(lastAlert().buttons.map((b) => b.text)).toEqual([T('cancel'), T('load_failed.attach')]);
            expect(onUpload).not.toHaveBeenCalled();
            await pressAlert(T('load_failed.attach'));
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(onUpload.mock.calls[0][0]).toHaveLength(1);
            expect(onUpload.mock.calls[0][0][0]).toBe(file);
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
        });

        it('(d) 確認で［キャンセル］: 何も渡さず閉じる', async () => {
            const {onUpload} = await openScreen({size: 'reject'});
            await pressAlert(T('cancel'));
            expect(onUpload).not.toHaveBeenCalled();
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['5712×4284（24MP）', {width: 5712, height: 4284}],
            ['1170×5000（縮小後の短辺 958）', {width: 1170, height: 5000}],
        ])('(e) 対照 %s: 描画面を載せ、確認は出ない', async (_n, size) => {
            await openScreen({size});
            expect(world.canvas).not.toBeNull();
            expect(alertSpy).not.toHaveBeenCalled();
        });
    });

    describe('K275-IT-08 書き出しの失敗（FR-09(b)）', () => {
        type Kind = 'throw' | 'empty' | 'timeout';

        async function failWith(kind: Kind) {
            const o = await openScreen({marks: 3});
            const first = world.canvas;
            if (kind === 'throw') {
                world.set({exportThrows: true});
            }
            await press(o.r, 'attach');
            if (kind === 'empty') {
                await exportDone('', first);
            }
            if (kind === 'timeout') {
                await flush(IMAGE_EDIT_EXPORT_TIMEOUT_MS);
            }
            return {...o, first};
        }

        it.each([
            ['例外', 'throw'],
            ['結果が空', 'empty'],
            ['無信号（時間切れ）', 'timeout'],
        ] as Array<[string, Kind]>)('(a) 失敗の型: %s → 1回目から3択。先に撮影の要求を消してから描画面を1回作り直す。何も渡さない', async (_n, kind) => {
            const {onUpload} = await failWith(kind);
            expect(alertSpy).toHaveBeenCalledTimes(1);
            expect(lastAlert().text).toContain(T('export_failed'));
            expect(lastAlert().buttons.map((b) => b.text)).toEqual([T('export_failed.retry'), T('export_failed.attach_original'), T('export_failed.back')]);
            expect(onUpload).not.toHaveBeenCalled();
            // 失敗の入口の順序（詳細 §5.2・T-8）: cancelExport → 描画面の作り直し（canvasKey＋1）。逆順・0回は不合格
            expect(world.count('cancelExport')).toBe(1);
            expect(world.keysSeen).toEqual([0, 1]);
            expect(world.calls.filter((c: string) => c === 'cancelExport' || c.startsWith('canvas:key:'))).toEqual(['canvas:key:0', 'cancelExport', 'canvas:key:1']);
        });

        it('(b) ［もう一度試す］→今度は成功: 書き出しを再要求し、IT-03 と同じ形で1回・1件', async () => {
            const {onUpload} = await failByTimeout();
            await pressAlert(T('export_failed.retry'));
            expect(world.count('requestExport')).toBe(2);
            await exportDone();
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(onUpload).toHaveBeenCalledWith(editedArg());
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
        });

        it('(c) ［編集せずに添付］: 元の同じオブジェクトが1回渡って閉じる', async () => {
            const {onUpload, file} = await failByTimeout();
            await pressAlert(T('export_failed.attach_original'));
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(onUpload.mock.calls[0][0][0]).toBe(file);
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
        });

        it('(d) ［編集に戻る］: 閉じず何も渡さない。「添付」は再び押せて、押すと書き出しを再要求する', async () => {
            const {r, onUpload} = await failByTimeout();
            await pressAlert(T('export_failed.back'));
            expect(onUpload).not.toHaveBeenCalled();
            expect(jest.mocked(navigateBack)).not.toHaveBeenCalled();
            expect(r.getByTestId('image_edit.attach')).not.toBeDisabled();
            await press(r, 'attach');
            expect(world.count('requestExport')).toBe(2);
        });

        it('(e) 無信号で失敗扱いにした後に、遅れて結果が届く: 捨てる（渡さない・閉じない・3択も増えない）', async () => {
            const {onUpload, first} = await failByTimeout();
            await exportDone(SHOT, first);
            expect(onUpload).not.toHaveBeenCalled();
            expect(jest.mocked(navigateBack)).not.toHaveBeenCalled();
            expect(alertSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('K275-IT-08(f) 黒塗りがあるときの書き出し失敗は2択（追補 §2.4 J-A。元画像を渡す道を出さない）', () => {
        it('黒塗りあり→失敗: 確認は［もう一度試す］［編集に戻る］の2択で何も渡さない。［編集に戻る］で黒塗りを消して再び「添付」→失敗すると3択に戻る（押した時点の状態で決まる）', async () => {
            const {r, onUpload} = await (async () => {
                const o = await openScreen({marks: 2});
                await act(async () => world.set({redaction: true}));
                await press(o.r, 'attach');
                await flush(IMAGE_EDIT_EXPORT_TIMEOUT_MS);
                return o;
            })();
            expect(alertSpy).toHaveBeenCalledTimes(1);
            expect(lastAlert().text).toContain(T('export_failed'));
            expect(lastAlert().buttons.map((b) => b.text)).toEqual([T('export_failed.retry'), T('export_failed.back')]);
            expect(onUpload).not.toHaveBeenCalled();
            expect(jest.mocked(navigateBack)).not.toHaveBeenCalled();
            await pressAlert(T('export_failed.back'));
            await act(async () => world.set({redaction: false}));
            await press(r, 'attach');
            await flush(IMAGE_EDIT_EXPORT_TIMEOUT_MS);
            expect(alertSpy).toHaveBeenCalledTimes(2);
            expect(lastAlert().buttons.map((b) => b.text)).toEqual([T('export_failed.retry'), T('export_failed.attach_original'), T('export_failed.back')]);
            expect(onUpload).not.toHaveBeenCalled();
        });
    });

    describe('K275-IT-09 既存の検査（実物の addFiles）を通る（FR-08）', () => {
        it('(a) 書き出し後の実サイズが上限（50MB）超: 既存のサイズ超過の拒否が出て、アップロードは開始されない', async () => {
            mountDraft('chA');
            getFileSize.mockImplementation(() => 60000000);
            const {r} = await openScreen({marks: 1, onUpload: jest.fn(addFiles('chA'))});
            await press(r, 'attach');
            await exportDone();
            expect(jest.mocked(addFilesToDraft)).not.toHaveBeenCalled();
            expect(jest.mocked(DraftEditPostUploadManager.prepareUpload)).not.toHaveBeenCalled();
            expect(world.drafts.chA.uploadFileError).toBeTruthy();
        });

        it('(c) 元の size が上限超でも、書き出し後の実サイズが上限内なら通る（検査は編集後のファイルで行う）', async () => {
            mountDraft('chA');
            const file = {...original(), size: 60000000};
            const {r} = await openScreen({marks: 1, file, onUpload: jest.fn(addFiles('chA'))});
            await press(r, 'attach');
            await exportDone();
            expect(jest.mocked(addFilesToDraft)).toHaveBeenCalledTimes(1);
            const args = jest.mocked(addFilesToDraft).mock.calls[0];
            expect(args[1]).toBe('chA');
            expect(args[3]).toEqual(editedArg());
            expect(jest.mocked(DraftEditPostUploadManager.prepareUpload)).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['取得が失敗（null）', null],
            ['0 を返す', 0],
        ])('(d) 書き出し後のファイルサイズ: %s → 書き出しの失敗として扱い、3択・何も渡さない（0 のまま渡さない）', async (_n, value) => {
            mountDraft('chA');
            getFileSize.mockImplementation(() => value);
            const {r} = await openScreen({marks: 1, onUpload: jest.fn(addFiles('chA'))});
            await press(r, 'attach');
            await exportDone();
            expect(lastAlert().text).toContain(T('export_failed'));
            expect(jest.mocked(addFilesToDraft)).not.toHaveBeenCalled();
        });
    });

    describe('K275-IT-10 元に触れない・権限を増やさない（FR-07・NFR-02）', () => {
        it('書き込みありで添付まで通す: ファイルの書き込み・削除・移動、写真ライブラリ保存、権限要求が0回。結果は元と別の uri', async () => {
            const {File} = require('expo-file-system');
            const {request, requestMultiple} = require('react-native-permissions');
            const {CameraRoll} = require('@react-native-camera-roll/camera-roll');
            // 実物の getFileSize を通し、File の使われ方を記録する
            getFileSize.mockImplementation(jest.requireActual('../image_edit/file_io').getFileSize);
            jest.mocked(File).mockImplementation((...a: string[]) => ({uri: a.join(''), exists: true, size: SHOT_SIZE, delete: jest.fn(), move: jest.fn(), copy: jest.fn(), create: jest.fn(), write: jest.fn(), info: jest.fn()}));
            const {r, onUpload} = await openScreen({marks: 1});
            await press(r, 'attach');
            await exportDone();
            expect(onUpload).toHaveBeenCalledTimes(1);
            for (const res of jest.mocked(File).mock.results) {
                for (const m of ['delete', 'move', 'copy', 'create', 'write']) {
                    expect([m, res.value[m].mock.calls.length]).toEqual([m, 0]);
                }
            }
            expect(CameraRoll.save).not.toHaveBeenCalled();
            expect(CameraRoll.saveAsset).not.toHaveBeenCalled();
            expect(request).not.toHaveBeenCalled();
            expect(requestMultiple).not.toHaveBeenCalled();
            expect(onUpload.mock.calls[0][0][0].localPath).not.toBe(original().localPath);
        });
    });

    describe('K275-IT-11 宛先（データ整合）', () => {
        it('(a) チャンネルAの下書きから開いた編集の結果は、Aの下書きにだけ1件入り、Bには入らない', async () => {
            mountDraft('chA');
            mountDraft('chB');
            const {r} = await openScreen({marks: 1, onUpload: jest.fn(addFiles('chA'))});
            await press(r, 'attach');
            await exportDone();
            const channels = jest.mocked(addFilesToDraft).mock.calls.map((c) => c[1]);
            expect(channels).toEqual(['chA']);
        });

        it('(b) 編集中に共有の CallbackStore を別の機能が別の関数で上書きしても、結果は元の onUploadFiles にだけ渡る（CallbackStore は触らない）', async () => {
            const {r, onUpload} = await openScreen({marks: 1});
            const other = jest.fn();
            CallbackStore.setCallback(other);
            await press(r, 'attach');
            await exportDone();
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(other).not.toHaveBeenCalled();
            expect(CallbackStore.getCallback()).toBe(other);
            CallbackStore.removeCallback();
        });
    });

    describe('K275-IT-12 状態遷移（高々1回・閉じた後）', () => {
        // 閉じる経路ごとに、渡った回数と後始末（専用の置き場が空・もう一度渡せない）を同じ検査で見る
        const paths: Array<[string, number, (o: Awaited<ReturnType<typeof openScreen>>) => Promise<void>, Parameters<typeof openScreen>[0]]> = [
            ['添付（書き出し成功）', 1, async (o) => {
                await press(o.r, 'attach');
                await exportDone();
            }, {marks: 1}],
            ['添付（書き込み0件＝元のまま）', 1, async (o) => {
                await press(o.r, 'attach');
            }, {marks: 0}],
            ['キャンセル（0件）', 0, async (o) => {
                await press(o.r, 'cancel');
            }, {marks: 0}],
            ['破棄', 0, async (o) => {
                await press(o.r, 'cancel');
                await pressAlert(T('discard.confirm'));
            }, {marks: 1}],
            ['編集できない→編集せずに添付', 1, async () => {
                await pressAlert(T('load_failed.attach'));
            }, {size: 'reject' as const}],
            ['編集できない→キャンセル', 0, async () => {
                await pressAlert(T('cancel'));
            }, {size: 'reject' as const}],
        ];

        it.each(paths)('(a) %s: 渡しは高々1回で、閉じた後はもう一度渡せず、置き場は空', async (_n, delivered, act1, opts) => {
            const o = await openScreen(opts);
            await act1(o);
            o.r.unmount(); // 画面が外れる（後始末は unmount）
            expect(o.onUpload).toHaveBeenCalledTimes(delivered);
            expect(deliverImageEditResult(o.id, [original() as never])).toBe(false);
            expect(o.onUpload).toHaveBeenCalledTimes(delivered);
            expect(getImageEditSession()).toBeUndefined();
        });

        it('(b) 書き出し中に同じ canvasKey で onExported が2回届く: 渡しは1回・1件、閉じるのも1回', async () => {
            const {onUpload} = await startExport(1);
            const c = world.canvas;
            await exportDone(SHOT, c);
            await exportDone(SHOT, c);
            expect(onUpload).toHaveBeenCalledTimes(1);
            expect(onUpload.mock.calls[0][0]).toHaveLength(1);
            expect(jest.mocked(navigateBack)).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['編集できない確認の［添付］', T('load_failed.attach'), 'reject'],
            ['保存できませんでした3択の［編集せずに添付］', T('export_failed.attach_original'), 'export_failed'],
        ])('(c) 画面が外れた後に残った %s を押す: 何も渡さず、無関係な画面を閉じない', async (_n, label, via) => {
            const o = via === 'reject' ? await openScreen({size: 'reject'}) : await failByTimeout();
            const buttons = lastAlert().buttons;
            o.r.unmount(); // 通知からの遷移などで画面が外れた。OS の確認は残る
            jest.mocked(navigateBack).mockClear();
            await act(async () => {
                buttons.find((b) => b.text === label)!.onPress?.();
            });
            await flush();
            expect(o.onUpload).not.toHaveBeenCalled();
            expect(jest.mocked(navigateBack)).not.toHaveBeenCalled();
        });
    });

    describe('K275-IT-13 画面の状態（FR-03・FR-04）', () => {
        const TOOLS = ['pen', 'arrow', 'text', 'rect', 'ellipse', 'redact'];

        it('(a) 開いた直後: 道具は6つとも未選択・色と太さは出ない・描画面は入力を受けない・元に戻す無効・削除なし・添付は有効', async () => {
            const {r} = await openScreen();
            for (const t of TOOLS) {
                expect(r.getByTestId('image_edit.tool.' + t)).not.toBeSelected();
            }
            expect(r.queryByTestId('image_edit.color.red')).toBeNull();
            expect(r.queryByTestId('image_edit.width.medium')).toBeNull();
            expect(world.canvas.inputEnabled).toBe(false);
            expect(r.getByTestId('image_edit.undo')).toBeDisabled();
            expect(r.queryByTestId('image_edit.delete')).toBeNull();
            expect(r.getByTestId('image_edit.attach')).not.toBeDisabled();
        });

        it('(b) 道具を選ぶ→色（既定 赤）・太さ（既定 普通）が出て選択状態が付き、描画面が入力を受ける。選び直す／別の道具は切り替わり、解除で戻る', async () => {
            const {r} = await openScreen();
            await press(r, 'tool.pen');
            expect(world.calls).toContain('setTool:pen');
            expect(r.getByTestId('image_edit.tool.pen')).toBeSelected();
            expect(r.getByTestId('image_edit.color.red')).toBeSelected();
            expect(r.getByTestId('image_edit.width.medium')).toBeSelected();
            expect(world.canvas.inputEnabled).toBe(true);
            await press(r, 'tool.arrow');
            expect(world.calls).toContain('setTool:arrow');
            expect(r.getByTestId('image_edit.tool.arrow')).toBeSelected();
            expect(r.getByTestId('image_edit.tool.pen')).not.toBeSelected();
            await press(r, 'color.blue');
            await press(r, 'width.thick');
            expect(world.calls).toContain('setColor:blue');
            expect(world.calls).toContain('setWidth:thick');
            expect(r.getByTestId('image_edit.color.blue')).toBeSelected();
            await press(r, 'tool.arrow'); // 選択中の同じ道具をもう一度＝解除
            expect(world.calls[world.calls.length - 1]).toBe('setTool:null');
            expect(r.queryByTestId('image_edit.color.red')).toBeNull();
            expect(world.canvas.inputEnabled).toBe(false);
        });

        it('(d) 黒塗り（追補 §1.2・R-3）: 選ぶと色・太さの段の中身が出ない（描ける）。色・太さの呼び出しは増えず、別の道具へ替えると前に選んでいた色・太さの表示で戻る', async () => {
            const {r} = await openScreen();
            await press(r, 'tool.pen');
            await press(r, 'color.blue');
            await press(r, 'width.thick');
            await press(r, 'tool.redact');
            expect(world.calls[world.calls.length - 1]).toBe('setTool:redact');
            expect(r.getByTestId('image_edit.tool.redact')).toBeSelected();
            expect(r.getByTestId('image_edit.tool.pen')).not.toBeSelected();
            for (const c of ['red', 'yellow', 'blue', 'black', 'white']) {
                expect(r.queryByTestId('image_edit.color.' + c)).toBeNull();
            }
            for (const w of ['thin', 'medium', 'thick']) {
                expect(r.queryByTestId('image_edit.width.' + w)).toBeNull();
            }
            expect(world.canvas.inputEnabled).toBe(true);
            await press(r, 'tool.arrow');
            expect(world.calls[world.calls.length - 1]).toBe('setTool:arrow');
            expect(r.getByTestId('image_edit.color.blue')).toBeSelected();
            expect(r.getByTestId('image_edit.width.thick')).toBeSelected();
            // 黒・太さ 24 を入れるのも、前の値へ戻すのも、アダプターの中（切替の順序は R-1。実機の G-12(3)）。画面からは色・太さを1回ずつしか渡さない
            expect(world.calls.filter((c: string) => c.startsWith('setColor:'))).toEqual(['setColor:blue']);
            expect(world.calls.filter((c: string) => c.startsWith('setWidth:'))).toEqual(['setWidth:thick']);
        });

        it('(c) 元に戻すは取り消せる履歴があるときだけ有効で、押すと取り消しが1回。削除は書き込みを選んでいる間だけ出て、押すと削除が1回', async () => {
            const {r} = await openScreen({marks: 1});
            expect(r.getByTestId('image_edit.undo')).toBeDisabled();
            await act(async () => world.set({canUndo: true, hasSelection: true}));
            expect(r.getByTestId('image_edit.undo')).not.toBeDisabled();
            await press(r, 'undo');
            expect(world.count('undo')).toBe(1);
            await press(r, 'delete');
            expect(world.count('deleteSelected')).toBe(1);
            await act(async () => world.set({hasSelection: false}));
            expect(r.queryByTestId('image_edit.delete')).toBeNull();
        });
    });
});
