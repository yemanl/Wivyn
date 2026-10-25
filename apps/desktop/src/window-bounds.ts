import { chmodSync, closeSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { BrowserWindow, Rectangle } from 'electron';

export type WindowBounds = Rectangle;
type WorkAreas = { getAllDisplays(): { workArea: WindowBounds }[]; getPrimaryDisplay(): { workArea: WindowBounds } };
const validBounds = (value: unknown): value is WindowBounds => {
  if (!value || typeof value !== 'object') return false;
  return 'x' in value && Number.isSafeInteger(value.x) && 'y' in value && Number.isSafeInteger(value.y)
    && 'width' in value && Number.isSafeInteger(value.width) && typeof value.width === 'number' && value.width > 0
    && 'height' in value && Number.isSafeInteger(value.height) && typeof value.height === 'number' && value.height > 0;
};

export function fitWindowBounds(saved: WindowBounds | undefined, areas: WindowBounds[], primary: WindowBounds): WindowBounds {
  if (!saved) {
    const minimum = minimumWindowSize(primary);
    const width = Math.min(1440, Math.max(minimum.width, primary.width - 48));
    const height = Math.min(900, Math.max(minimum.height, primary.height - 48));
    return { x: primary.x + Math.floor((primary.width - width) / 2), y: primary.y + Math.floor((primary.height - height) / 2), width, height };
  }
  let target = primary;
  let largest = 0;
  for (const area of areas) {
    const overlap = Math.max(0, Math.min(saved.x + saved.width, area.x + area.width) - Math.max(saved.x, area.x))
      * Math.max(0, Math.min(saved.y + saved.height, area.y + area.height) - Math.max(saved.y, area.y));
    if (overlap > largest) { largest = overlap; target = area; }
  }
  const minimum = minimumWindowSize(target);
  const width = Math.min(Math.max(saved.width, minimum.width), target.width);
  const height = Math.min(Math.max(saved.height, minimum.height), target.height);
  return { x: Math.max(target.x, Math.min(saved.x, target.x + target.width - width)), y: Math.max(target.y, Math.min(saved.y, target.y + target.height - height)), width, height };
}

function minimumWindowSize(area: WindowBounds) {
  return { width: Math.min(900, area.width), height: Math.min(600, area.height) };
}

export class DesktopWindowState {
  private normal: WindowBounds | undefined;
  private readonly path: string;
  constructor(directory: string, private readonly warn: () => void = () => {}) {
    this.path = join(directory, 'desktop-window-state.json');
    try {
      if (statSync(this.path).size > 1024) throw new Error('invalid_window_state');
      const value: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
      if (!value || typeof value !== 'object' || !('schemaVersion' in value) || value.schemaVersion !== 1 || !('bounds' in value) || !validBounds(value.bounds)) throw new Error('invalid_window_state');
      this.normal = value.bounds;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) this.warn();
    }
  }
  fit(screen: WorkAreas): WindowBounds {
    this.normal = fitWindowBounds(this.normal, screen.getAllDisplays().map(display => display.workArea), screen.getPrimaryDisplay().workArea);
    return { ...this.normal };
  }
  save(bounds: WindowBounds): void {
    this.normal = { ...bounds };
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temporary, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ schemaVersion: 1, bounds: this.normal }));
        fsyncSync(fd);
      } finally { closeSync(fd); }
      chmodSync(temporary, 0o600);
      renameSync(temporary, this.path);
    } catch { this.warn(); }
    finally { try { unlinkSync(temporary); } catch {} }
  }
  bind(window: Pick<BrowserWindow, 'isDestroyed' | 'isMaximized' | 'isFullScreen' | 'isMinimized' | 'getNormalBounds' | 'setBounds' | 'setMinimumSize'> & { on(event: string, listener: () => void): unknown }, screen: WorkAreas & { on(event: string, listener: () => void): unknown; off(event: string, listener: () => void): unknown }) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const capture = () => {
      if (!window.isDestroyed() && !window.isMaximized() && !window.isFullScreen() && !window.isMinimized()) this.normal = window.getNormalBounds();
    };
    const flush = () => {
      clearTimeout(timer); timer = undefined;
      capture();
      if (this.normal) this.save(this.normal);
    };
    const changed = () => {
      if (fitting) return;
      capture(); fit(); clearTimeout(timer);
      timer = setTimeout(flush, 200); timer.unref();
    };
    let fitting = false;
    const fit = () => {
      if (fitting || window.isDestroyed()) return;
      fitting = true;
      try {
        const bounds = this.fit(screen);
        const minimum = minimumWindowSize(bounds);
        window.setMinimumSize(minimum.width, minimum.height);
        if (!window.isMaximized() && !window.isFullScreen() && !window.isMinimized()) {
          const current = window.getNormalBounds();
          if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) window.setBounds(bounds);
        }
      } finally { fitting = false; }
    };
    capture(); fit();
    for (const event of ['move', 'resize'] as const) window.on(event, changed);
    for (const event of ['unmaximize', 'leave-full-screen', 'restore'] as const) window.on(event, () => { fit(); changed(); });
    window.on('close', flush);
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed'] as const) screen.on(event, fit);
    window.on('closed', () => {
      clearTimeout(timer);
      if (this.normal) this.save(this.normal);
      for (const event of ['display-added', 'display-removed', 'display-metrics-changed'] as const) screen.off(event, fit);
    });
    return { flush, fit };
  }
}
