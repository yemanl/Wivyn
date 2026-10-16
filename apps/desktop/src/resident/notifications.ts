import { InboxItemSchema, type InboxItem } from '@wivyn/contracts';

export type NotificationHandle = {
  on(event: 'click' | 'close' | 'failed', listener: () => void): void;
  off(event: 'click' | 'close' | 'failed', listener: () => void): void;
  show(): void;
  close(): void;
};
export type NotificationStatus = 'disabled' | 'available' | 'unsupported' | 'permission_denied' | 'failed' | 'target_unavailable';
export type NotificationPorts = {
  /** D supplies Electron Notification.isSupported plus truthful platform permission state. */
  capability(): 'available' | 'unsupported' | 'permission_denied';
  create(options: { title: 'Wivyn'; body: 'A task update is available.' }): NotificationHandle;
  /** Private Engine lookup + current destination authorization; unknown/stale/unauthorized returns null. */
  resolve(itemId: string): Promise<InboxItem | null>;
  navigate(item: InboxItem): void;
  status(status: NotificationStatus): void;
};
/** Inject Electron's Notification constructor; importing this file never contacts the OS. */
export function createNotificationAdapter(ports: NotificationPorts) {
  let enabled = false;
  let disposed = false;
  let generation = 0;
  const active = new Set<() => void>();
  const clear = () => { for (const cleanup of [...active]) cleanup(); };
  return {
    setEnabled(value: boolean) {
      if (typeof value !== 'boolean' || disposed) throw new Error('invalid_input');
      if (value !== enabled) { enabled = value; generation++; clear(); }
      ports.status(enabled ? ports.capability() : 'disabled');
    },
    async notify(input: { itemId: string; title: 'Wivyn'; body: 'A task update is available.' }): Promise<'sent' | 'unavailable'> {
      if (!InboxItemSchema.shape.itemId.safeParse(input.itemId).success || input.title !== 'Wivyn' || input.body !== 'A task update is available.' || Object.keys(input).length !== 3) throw new Error('invalid_input');
      if (!enabled || disposed) { ports.status('disabled'); return 'unavailable'; }
      const capability = ports.capability();
      if (capability !== 'available') { ports.status(capability); return 'unavailable'; }
      let cleanup: (() => void) | undefined;
      try {
        if (active.size >= 32) active.values().next().value?.();
        const notification = ports.create({ title: 'Wivyn', body: 'A task update is available.' });
        let live = true;
        let clicked = false;
        const issued = generation;
        cleanup = () => {
          if (!live) return;
          live = false; active.delete(cleanup!);
          notification.off('click', click); notification.off('close', close); notification.off('failed', failed);
          notification.close();
        };
        const close = () => cleanup!();
        const failed = () => { ports.status('failed'); cleanup!(); };
        const click = () => {
          if (!live || clicked || !enabled || disposed) return;
          clicked = true;
          cleanup!();
          void Promise.resolve().then(() => ports.resolve(input.itemId)).then(value => {
            if (!enabled || disposed || issued !== generation) return;
            const parsed = InboxItemSchema.safeParse(value);
            if (!parsed.success || parsed.data.itemId !== input.itemId) ports.status('target_unavailable');
            else ports.navigate(parsed.data);
          }).catch(() => { if (!disposed && issued === generation) ports.status('target_unavailable'); });
        };
        notification.on('click', click); notification.on('close', close); notification.on('failed', failed);
        active.add(cleanup); notification.show();
        if (!live) return 'unavailable';
        ports.status('available');
        // Means show() accepted locally, never OS delivery or user-read confirmation.
        return 'sent';
      } catch { cleanup?.(); ports.status('failed'); return 'unavailable'; }
    },
    dispose() { if (disposed) return; disposed = true; enabled = false; generation++; clear(); },
  };
}
