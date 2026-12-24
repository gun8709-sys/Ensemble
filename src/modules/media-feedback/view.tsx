// 그림·영상·3D 모델 위에 표시를 그려 보내는 창.

import { MediaFeedbackHost } from '@ui/components/MediaFeedback';
import type { IModuleView } from '../view';

export default { Host: MediaFeedbackHost } satisfies IModuleView as IModuleView;
