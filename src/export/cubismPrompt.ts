import type { Locale } from '../i18n/translations';

export const CUBISM_EXPORT_COPY: Record<
  Locale,
  {
    button: string;
    buttonTitle: string;
    working: string;
    failed: string;
    dialogTitle: string;
    dialogBody: (layers: number, expressions: number) => string;
    copy: string;
    copied: string;
    close: string;
    paletteKeywords: string;
  }
> = {
  'zh-CN': {
    button: '导出到 VTS',
    buttonTitle: '导出到 VTube Studio：分层 PSD、表情和给 AI 的规则（自动转换需要 Windows 电脑）',
    working: '正在导出 PSD…',
    failed: '导出失败',
    dialogTitle: '已导出，下一步交给你的 AI',
    dialogBody: (layers, expressions) =>
      `压缩包里有 ${layers} 层的 PSD、${expressions} 个表情文件、参数表和写给 AI 的中英文说明（AGENTS.md）。在 Windows 电脑上解压，在那个文件夹里打开你的 AI 编程助手（Claude Code、Codex 等），把下面这段话发给它：它会下载转换工具 langcore-vts-kit、装好缺的组件，再把角色转成 VTube Studio 能加载的模型。自动转换只支持 Windows；其他系统可以用包里的 PSD 和 PROMPT.md 在 Cubism Editor 里手工绑定。`,
    copy: '复制提示词',
    copied: '已复制',
    close: '关闭',
    paletteKeywords: 'export psd cubism vtube studio moc3 expression 导出 分层 表情 提示词',
  },
  'zh-TW': {
    button: '匯出到 VTS',
    buttonTitle: '匯出到 VTube Studio：分層 PSD、表情和給 AI 的規則（自動轉換需要 Windows 電腦）',
    working: '正在匯出 PSD…',
    failed: '匯出失敗',
    dialogTitle: '已匯出，下一步交給你的 AI',
    dialogBody: (layers, expressions) =>
      `壓縮檔裡有 ${layers} 層的 PSD、${expressions} 個表情檔、參數表和寫給 AI 的中英文說明（AGENTS.md）。在 Windows 電腦上解壓，在那個資料夾裡開啟你的 AI 程式助手（Claude Code、Codex 等），把下面這段話發給它：它會下載轉換工具 langcore-vts-kit、裝好缺少的元件，再把角色轉成 VTube Studio 能載入的模型。自動轉換只支援 Windows；其他系統可以用包裡的 PSD 和 PROMPT.md 在 Cubism Editor 裡手動綁定。`,
    copy: '複製提示詞',
    copied: '已複製',
    close: '關閉',
    paletteKeywords: 'export psd cubism vtube studio moc3 expression 匯出 分層 表情 提示詞',
  },
  en: {
    button: 'To VTS',
    buttonTitle: 'Export for VTube Studio: layered PSD, expressions and rules for your AI (the automatic conversion needs a Windows PC)',
    working: 'Exporting PSD…',
    failed: 'Export failed',
    dialogTitle: 'Exported. Hand the next step to your AI',
    dialogBody: (layers, expressions) =>
      `The archive includes a ${layers}-layer PSD, ${expressions} expression files, parameter tables and instructions in English and Chinese (AGENTS.md). On Windows, unzip the archive and open your AI coding assistant in that folder. Send it the message below. With your permission, it can download langcore-vts-kit and prepare the model for VTube Studio. On other systems, use the PSD and PROMPT.md to rig by hand in Cubism Editor.`,
    copy: 'Copy prompt',
    copied: 'Copied',
    close: 'Close',
    paletteKeywords: 'export psd cubism vtube studio moc3 expression layered prompt',
  },
  ja: {
    button: 'VTS へ出力',
    buttonTitle: 'VTube Studio 向けに出力：レイヤー分け PSD・表情・AI 向けルール（自動変換には Windows PC が必要）',
    working: 'PSD を出力中…',
    failed: '出力に失敗しました',
    dialogTitle: '出力しました。続きは AI に任せましょう',
    dialogBody: (layers, expressions) =>
      `アーカイブには ${layers} レイヤーの PSD、${expressions} 個の表情ファイル、パラメータ表、AI 向けのルール（AGENTS.md、中国語・英語）が入っています。Windows PC で解凍し、そのフォルダーで AI コーディングアシスタント（Claude Code、Codex など）を開いて下のメッセージを送ってください。変換キット langcore-vts-kit をダウンロードし、不足しているコンポーネントをインストールして、VTube Studio で読み込めるモデルに変換します。自動変換は Windows のみ対応です。他の OS では同梱の PSD と PROMPT.md を使って Cubism Editor で手作業でリギングできます。`,
    copy: 'プロンプトをコピー',
    copied: 'コピーしました',
    close: '閉じる',
    paletteKeywords: 'export psd cubism vtube studio moc3 expression 出力 レイヤー 表情 プロンプト',
  },
  ko: {
    button: 'VTS로 내보내기',
    buttonTitle: 'VTube Studio용 내보내기: 레이어 PSD, 표정, AI용 규칙(자동 변환에는 Windows PC 필요)',
    working: 'PSD 내보내는 중…',
    failed: '내보내기 실패',
    dialogTitle: '내보냈습니다. 다음 단계는 AI에게 맡기세요',
    dialogBody: (layers, expressions) =>
      `압축 파일에는 ${layers}개 레이어의 PSD, 표정 파일 ${expressions}개, 파라미터 표, AI용 규칙(AGENTS.md, 중국어 및 영어)이 들어 있습니다. Windows PC에서 압축을 풀고 그 폴더에서 AI 코딩 도우미(Claude Code, Codex 등)를 열어 아래 메시지를 보내세요. 변환 키트 langcore-vts-kit을 내려받고 부족한 구성 요소를 설치한 뒤 VTube Studio에서 불러올 수 있는 모델로 변환합니다. 자동 변환은 Windows에서만 됩니다. 다른 OS에서는 함께 들어 있는 PSD와 PROMPT.md로 Cubism Editor에서 직접 리깅할 수 있습니다.`,
    copy: '프롬프트 복사',
    copied: '복사됨',
    close: '닫기',
    paletteKeywords: 'export psd cubism vtube studio moc3 expression 내보내기 레이어 표정 프롬프트',
  },
};
