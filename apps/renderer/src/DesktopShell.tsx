import type { ReactNode } from 'react';
import { useState } from 'react';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './components/ui/resizable';
import { SidebarInset, SidebarProvider } from './components/ui/sidebar';
import { TooltipProvider } from './components/ui/tooltip';
import { SIDEBAR_MIN, SIDEBAR_MAX, useShellStore } from './shell-store';

export function DesktopShell({ sidebar, header, children }: { sidebar: ReactNode; header: ReactNode; children: ReactNode }) {
  const [initialWidth] = useState(() => useShellStore.getState().sidebarWidth);
  return <TooltipProvider delayDuration={400}>
    <SidebarProvider className="desktop-shell h-svh min-h-0 bg-transparent">
      <ResizablePanelGroup orientation="horizontal" id="desktop-layout">
        <ResizablePanel id="conversation-navigation" defaultSize={`${initialWidth}px`} minSize={`${SIDEBAR_MIN}px`} maxSize={`${SIDEBAR_MAX}px`}
          groupResizeBehavior="preserve-pixel-size" onResize={size => useShellStore.getState().setSidebarWidth(size.inPixels)}>
          {sidebar}
        </ResizablePanel>
        <ResizableHandle id="conversation-sidebar-resize" aria-label="Resize conversation sidebar"
          className="sidebar-resize w-2 bg-transparent after:w-px after:bg-transparent hover:after:bg-ring focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:ring-0 data-[separator=active]:after:bg-ring" />
        <ResizablePanel id="desktop-main" minSize="440px">
          <SidebarInset className="desktop-main h-full min-w-0 bg-transparent">
            {header}
            <div className="desktop-content flex min-h-0 flex-1 flex-col">{children}</div>
          </SidebarInset>
        </ResizablePanel>
      </ResizablePanelGroup>
      <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 hidden h-8 [-webkit-app-region:drag] in-data-[titlebar=inset]:block" />
    </SidebarProvider>
  </TooltipProvider>;
}
