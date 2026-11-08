import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Turn } from '@wivyn/accord';
import type { ToolDescription, ToolItem } from '@/trace/describe';

export type TurnStatus = Turn['status'] | null;

export type ToolCallProps = { item: ToolItem; conversationId: string; turn: TurnStatus; writable: boolean };

/** A tool call that stays a row of the trace, read in its Vine's words. */
export type ToolRow = {
  /** The row's title in the right tense, what the call touched and a short trailing fact. */
  describe(item: ToolItem): ToolDescription;
  /** What the row opens to; without one, the body its content kind gives. */
  readonly Body?: ComponentType<{ item: ToolItem }>;
};

/**
 * How the window shows one tool's calls. `Call` takes each out of the trace and shows it on its own, as a subagent's
 * card; `row` keeps each a row of the trace, as a background process's reads. A tool with neither reads by its content
 * kind.
 */
export type ToolView = {
  readonly Call?: ComponentType<ToolCallProps>;
  readonly row?: ToolRow;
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

export type VinePageProps = {
  /** The page is showing. It stays mounted while another shows, so it reads fresh data each time this turns true. */
  readonly active: boolean;
};

/** A page of a Vine's own: an entry in the sidebar above the conversations, and the main area while it is chosen. */
export type VinePage = { readonly id: string; readonly label: string; readonly icon: LucideIcon; readonly Page: ComponentType<VinePageProps> };

export type ComposerPartProps = {
  readonly conversationId: string;
  /** The composer takes no input now: archived, offline, or a message or setting on its way. */
  readonly disabled: boolean;
};

/**
 * Something a Vine puts in the composer of every conversation. `above` (the default) pins it over the input, such as
 * Wivyn's task list; `footer` makes it a control beside the project and the model, such as planning first. It renders
 * nothing when it has nothing to show for this conversation.
 */
export type ComposerPart = { readonly id: string; readonly Part: ComponentType<ComposerPartProps>; readonly place?: 'above' | 'footer' };

export type VinePanelProps = {
  readonly conversationId: string;
  /** Heartwood answers, so writes can be sent. */
  readonly writable: boolean;
};

/**
 * A panel of a Vine's own beside the conversation, such as the review of the project's changes. Its button sits at the
 * end of the title bar; one panel is open at a time, and it stays open across conversations until the owner closes it.
 */
export type VinePanel = { readonly id: string; readonly label: string; readonly icon: LucideIcon; readonly Panel: ComponentType<VinePanelProps> };

export type MessageActionProps = {
  readonly conversationId: string;
  /** The turn the owner's message started, and how it stands. */
  readonly requestId: string;
  readonly turn: TurnStatus;
  readonly writable: boolean;
};

/**
 * Something a Vine offers on each of the owner's messages, such as going back to just before it. It renders its own
 * trigger (a `MessageActionButton`, shown while the message is hovered or focused) and anything it opens, and nothing
 * when it has nothing to offer for this message.
 */
export type MessageAction = { readonly id: string; readonly Action: ComponentType<MessageActionProps> };

/**
 * A Vine's part in the window: views for its tools, keyed by tool name, its sections in Settings, its pages, what it
 * puts in the composer, what it offers on the owner's messages and its panels beside the conversation. `name` is its Heartwood Vine's name; a part that lives only in the window, such as
 * appearance, takes a name of its own.
 */
export type PergolaVine = {
  readonly name: string;
  readonly tools?: Readonly<Record<string, ToolView>>;
  readonly settings?: readonly SettingsSection[];
  readonly pages?: readonly VinePage[];
  readonly composer?: readonly ComposerPart[];
  readonly messageActions?: readonly MessageAction[];
  readonly panels?: readonly VinePanel[];
};
