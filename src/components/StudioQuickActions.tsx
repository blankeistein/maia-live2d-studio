import { Download, Search, SquareDashedMousePointer } from 'lucide-react';
import { useI18n } from '../i18n/translations';
import { QQLogoIcon, DISCORD_URL, DiscordLogoIcon, BILIBILI_URL, BilibiliLogoIcon, X_POST_URL, XLogoIcon } from './BrandLinkWithGuide';

interface Props {
  onSource: () => void;
  onSearch: () => void;
  onOpenGroup: () => void;
  onFeedback?: () => void;
  feedbackLabel: string;
  feedbackOpen: boolean;
  feedbackCount: number;
}

export function StudioQuickActions({ onSource, onSearch, onOpenGroup, onFeedback, feedbackLabel, feedbackOpen, feedbackCount }: Props) {
  const { t } = useI18n();
  const apple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <div className="studio-quick-actions" data-tour="quick-actions">
      <button type="button" className="md3-interactive quick-search" onClick={onSearch}
        aria-haspopup="dialog" aria-keyshortcuts="Meta+k Control+k" aria-label={t.commandPalette}
        data-tooltip={t.commandHint}>
        <Search size={15} />
        <span>{t.commandPalette}</span>
        <kbd className="studio-kbd">{apple ? '⌘K' : 'Ctrl+K'}</kbd>
      </button>
      <button type="button" className="md3-interactive" onClick={onOpenGroup}
        aria-haspopup="dialog" aria-label={t.qqSupportTitle} data-tooltip={t.qqTooltip}>
        <QQLogoIcon className="size-4" /><span className="quick-qq">{t.qqLabel}</span>
      </button>
      {([
        [DISCORD_URL, t.discordTooltip, DiscordLogoIcon],
        [BILIBILI_URL, t.biliTooltip, BilibiliLogoIcon],
        [X_POST_URL, t.xPostTooltip, XLogoIcon],
      ] as const).map(([href, label, Icon]) => (
        <a key={href} href={href} target="_blank" rel="noopener noreferrer"
          className={`quick-social md3-interactive${href === DISCORD_URL ? '' : ' quick-social-wide'}`}
          aria-label={label} data-tooltip={label}><Icon /></a>
      ))}
      <button type="button" className="md3-interactive" disabled={!onFeedback}
        aria-pressed={feedbackOpen} onClick={onFeedback} aria-label={feedbackLabel}
        data-tooltip={onFeedback ? t.feedbackGuide : t.feedbackUnavailable}>
        <SquareDashedMousePointer size={15} />{feedbackLabel}
        {feedbackCount > 0 && <span className="quick-count">{feedbackCount}</span>}
      </button>
      {import.meta.env.VITE_SOURCE_ZIP && (
        <button className="md3-interactive source-zip" type="button" onClick={onSource}
          aria-haspopup="dialog" aria-label={t.sourceZipHint} data-tooltip={t.sourceZipHint}>
          <Download size={15} aria-hidden="true" />
          <span>{t.sourceZip}</span><span className="zip-format">ZIP</span>
        </button>
      )}
    </div>
  );
}
