import type { ReactNode } from 'react';
import { useState } from 'react';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './components/ui/resizable';
import { SidebarInset, SidebarProvider } from './components/ui/sidebar';
import { SIDEBAR_MIN, SIDEBAR_MAX, useShellStore } from './shell-store';
import './shell.css';

export function DesktopShell({ sidebar, header, children }: { sidebar: ReactNode; header: ReactNode; children: ReactNode }) {
  const [initialWidth] = useState(() => useShellStore.getState().sidebarWidth);
  return <div className="workspace">
    <SidebarProvider className="desktop-shell">
      <ResizablePanelGroup orientation="horizontal" id="desktop-layout">
        <ResizablePanel id="conversation-navigation" defaultSize={`${initialWidth}px`} minSize={`${SIDEBAR_MIN}px`} maxSize={`${SIDEBAR_MAX}px`}
          groupResizeBehavior="preserve-pixel-size" onResize={size => useShellStore.getState().setSidebarWidth(size.inPixels)}>
          {sidebar}
        </ResizablePanel>
        <ResizableHandle id="conversation-sidebar-resize" className="sidebar-resize" aria-label="Resize conversation sidebar" />
        <ResizablePanel id="desktop-main" minSize="440px">
          <SidebarInset className="desktop-main">
            {header}
            <div className="desktop-content">{children}</div>
          </SidebarInset>
        </ResizablePanel>
      </ResizablePanelGroup>
    </SidebarProvider>
  </div>;
}
