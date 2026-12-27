// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react';

import WorkScreen from '../../../weaver/embed/work_screen';

// 下のタブ「ワークフローとカレンダー」のルート（K-279）。iPhone だけに置く（(home)/_layout.tsx）。
export default function WeaverWorkTab() {
    return <WorkScreen/>;
}
