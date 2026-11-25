import { IconBook, IconClose, IconSwap, IconWand } from './icons';

export interface EntryProps {
  kind: 'read' | 'adapt' | 'continue';
  onClick(): void;
  onDismiss(): void;
}

const ENTRY_META: Record<EntryProps['kind'], { label: string; title: string }> = {
  read: { label: '阅读模式', title: '进入阅读模式' },
  adapt: { label: '适配本站', title: '点选正文和下一章来适配本站' },
  continue: { label: '外站续看', title: '在第三方站点搜索并续看当前章节' },
};

export function Entry({ kind, onClick, onDismiss }: EntryProps) {
  const { label, title } = ENTRY_META[kind];
  const Icon = kind === 'read' ? IconBook : kind === 'adapt' ? IconWand : IconSwap;
  return (
    <div class="nr-ui nr-entry" data-theme="dark">
      <button class="nr-entry-main" onClick={onClick} title={title}>
        <Icon width={18} height={18} />
        {label}
      </button>
      <button class="nr-entry-close" onClick={onDismiss} title="本页隐藏">
        <IconClose />
      </button>
    </div>
  );
}
