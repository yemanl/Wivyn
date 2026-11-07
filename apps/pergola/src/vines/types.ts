import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Turn } from '@wivyn/accord';
import type { ToolItem } from '@/trace/describe';

export type TurnStatus = Turn['status'] | null;

export type ToolCallProps = { item: ToolItem; conversationId: string; turn: TurnStatus; writable: boolean };

/** How the window shows one tool's calls: on their own, in place of a row in the trace. */
export type ToolView = {
  readonly Call: ComponentType<ToolCallProps>;
  /** Whether Wivyn waits on the owner in this call; the turn then reads as waiting. */
  readonly waiting?: (item: ToolItem, turn: TurnStatus) => boolean;
};

export type SettingsSectionProps = {
  /** The settings page is open. A section reads fresh data each time it opens. */
  readonly active: boolean;
  /** This section is the one showing. */
  readonly selected: boolean;
};

export type SettingsSection = { readonly id: string; readonly label: string; readonly icon: LucideIcon; readonly Section: ComponentType<SettingsSectionProps> };

/**
 * A Vine's part in the window: views for its tools, keyed by tool name, and its sections in Settings. `name` is its
 * Heartwood Vine's name; a part that lives only in the window, such as appearance, takes a name of its own.
 */
export type PergolaVine = {
  readonly name: string;
  readonly tools?: Readonly<Record<string, ToolView>>;
  readonly settings?: readonly SettingsSection[];
};
