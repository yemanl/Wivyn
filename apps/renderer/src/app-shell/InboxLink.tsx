import { Inbox } from 'lucide-react';
import { SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { useBridgeRead, type BridgeRead } from '@/lib/use-bridge-read';
import { readUnreadCount } from './read-unread-count';

export function InboxLink({ active, open }: { active: boolean; open: () => void }) {
  const [unread] = useBridgeRead((wivyn, signal) => readUnreadCount(wivyn.proactive, signal), { everyMs: 5_000 });
  const { label, badge } = unreadPresentation(unread);

  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={active} onClick={open} aria-label={label} title={label}>
        <Inbox /><span>收件箱</span>
      </SidebarMenuButton>
      {badge !== null && <SidebarMenuBadge aria-hidden="true" className="text-subtle-foreground">{badge}</SidebarMenuBadge>}
    </SidebarMenuItem>
  );
}

function unreadPresentation(unread: BridgeRead<number>): { label: string; badge: string | null } {
  switch (unread.status) {
    case 'loading': return { label: '收件箱，正在读取未读数', badge: '…' };
    case 'failed': return { label: '收件箱，暂时读不到未读数', badge: '?' };
    case 'ready':
      if (unread.value >= 100) return { label: '收件箱，超过 99 条未读', badge: '99+' };
      return { label: `收件箱，${unread.value} 条未读`, badge: unread.value > 0 ? String(unread.value) : null };
  }
}
