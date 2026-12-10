/**
 * Контракт сообщений WebView панели DSH ↔ extension host.
 *
 * Копия типов живёт в `extension/src/views/chatHtml.ts` (обратная зависимость
 * extension → webview запрещена); совпадение списков типов проверяется тестом
 * `tests/chat-view.test.mjs`.
 */

/** Пресет рантайма для формы New Session. */
export interface NewSessionPresetDto {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
}

/** Значения формы New Session (wire). */
export interface NewSessionValuesDto {
  readonly preset: string;
  readonly model: string;
  readonly sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
  readonly approval: 'ask' | 'auto' | 'never';
  readonly title: string;
  readonly confirmDanger: boolean;
}

/** Форма New Session. */
export interface NewSessionFormDto {
  readonly presets: readonly NewSessionPresetDto[];
  readonly models: readonly string[];
  readonly values: NewSessionValuesDto;
  readonly errors: Readonly<Record<string, string>>;
}

/** Решение по approval-запросу. */
export type ApprovalDecisionKind = 'allow' | 'allow-session' | 'deny';

/** Запрос подтверждения инструмента. */
export interface ApprovalRequestMessage {
  readonly id: string;
  readonly tool: string;
  readonly kind: 'read' | 'write' | 'execute' | 'network';
  readonly targetPath?: string | undefined;
  readonly arguments?: Record<string, unknown> | undefined;
  readonly sessionId: string;
  readonly createdAt: string;
}

/** Запись ленты в порядке поступления (#024). */
export type FeedRecordDto =
  | { readonly kind: 'message'; readonly message: ChatMessage }
  | { readonly kind: 'toolCall'; readonly call: ChatToolCall }
  | { readonly kind: 'toolResult'; readonly result: ChatToolResult };

/** Состояние привязки чата к сессии (#024). */
export interface ChatSessionDto {
  readonly sessionId: string | null;
  readonly title: string | null;
  readonly model: string;
  readonly preset: string;
  readonly status: string;
  readonly historyState: 'replayed' | 'empty' | 'unavailable';
}

/** Сообщения WebView → extension host. */
export const WEBVIEW_MESSAGE_TYPES = [
  'ready',
  'sendMessage',
  'stop',
  'newSessionSubmit',
  'newSessionCancel',
  'approvalResolve',
  'approvalShowDiff',
  'draftChanged',
  'openNewSession',
  'retryChat',
  'settingsApply',
  'sessionsSelect',
  'sessionsAction',
  'sessionsRefresh',
  'sessionsClose',
  'showBoard',
  'panelTab',
  'boardRefresh',
  'boardInstall',
  'boardHidePlugin',
  'boardOpenCard',
  'boardCreate',
  'boardClose',
  'boardNewTask',
  'boardAction',
  'boardOpenBranch',
  'boardOpenDiff'
] as const;

/** Сообщения extension host → WebView. */
export const EXTENSION_MESSAGE_TYPES = [
  'state',
  'message',
  'status',
  'replaceMessages',
  'chatStatus',
  'chatToken',
  'chatToolCall',
  'chatToolResult',
  'chatDone',
  'chatCancelled',
  'newSessionOpen',
  'newSessionUpdate',
  'newSessionClose',
  'approvalRequest',
  'approvalResolved',
  'chatSession',
  'composerDraft',
  'replaceFeed',
  'settingsOpen',
  'sessionsOpen'
] as const;

/** Статус потока ответа. */
export type ChatStreamStatus = 'idle' | 'streaming' | 'cancelled' | 'error';

/** Вызов инструмента агента. */
export interface ChatToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

/** Результат инструмента. */
export interface ChatToolResult {
  readonly callId: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

/** Роль автора сообщения. */
export type ChatRole = 'user' | 'assistant' | 'system';

/** Сообщение в ленте. */
export interface ChatMessage {
  readonly id: string;
  readonly role: ChatRole;
  readonly text: string;
}

/** Состояние панели. */
export type ChatPanelStatus = 'idle' | 'thinking' | 'stopped';

/** Что панель знает о воркспейсе и настройках. */
export interface ChatPanelState {
  readonly workspaceName: string;
  readonly model: string;
  readonly sandboxMode: string;
  readonly status: ChatPanelStatus;
  readonly locale: 'ru' | 'en';
}

export interface SessionsRowDto {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly active: boolean;
  readonly actions?: readonly ('rename' | 'stop' | 'delete')[];
}
export interface SessionsGroupDto {
  readonly workspaceName: string;
  readonly sessions: readonly SessionsRowDto[];
  readonly activeId: string | null;
  readonly error?: string;
}
export interface BoardCardDto {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly owner: string;
  readonly branch: string;
  readonly updated: string;
  readonly inBranch: boolean;
  readonly path: string;
}
export interface BoardColumnDto {
  readonly status: string;
  readonly label: string;
  readonly cards: readonly BoardCardDto[];
}
export interface BoardPluginDto {
  readonly installed: boolean;
  readonly profile: string;
  readonly installCommand: string;
  readonly reason?: string;
  /** Баннер скрыт пользователем навсегда (workspaceState, #042). */
  readonly bannerHidden?: boolean;
  /** Источник установки: локальный путь / GitHub / npm-пакет (#042). */
  readonly source?: string;
}
export interface BoardDataDto {
  readonly columns: readonly BoardColumnDto[];
  readonly plugin: BoardPluginDto;
  readonly empty: boolean;
}

/** Сообщение из WebView в extension host. */
export type WebviewToExtension =
  | { readonly type: 'ready' }
  | { readonly type: 'sendMessage'; readonly text: string }
  | { readonly type: 'stop' }
  | { readonly type: 'newSessionSubmit'; readonly values: NewSessionValuesDto }
  | { readonly type: 'newSessionCancel' }
  | { readonly type: 'approvalResolve'; readonly id: string; readonly decision: ApprovalDecisionKind }
  | { readonly type: 'approvalShowDiff'; readonly id: string }
  | { readonly type: 'draftChanged'; readonly text: string }
  | { readonly type: 'openNewSession' }
  | { readonly type: 'retryChat' }
  | { readonly type: 'settingsApply'; readonly values: Readonly<Record<string, unknown>> }
  | { readonly type: 'sessionsSelect'; readonly id: string }
  | { readonly type: 'sessionsAction'; readonly id: string; readonly action: 'rename' | 'stop' | 'delete' }
  | { readonly type: 'sessionsRefresh' }
  | { readonly type: 'sessionsClose' }
  | { readonly type: 'showBoard' }
  | { readonly type: 'panelTab'; readonly tab: 'chat' | 'board' }
  | { readonly type: 'boardRefresh' }
  | { readonly type: 'boardInstall' }
  | { readonly type: 'boardHidePlugin' }
  | { readonly type: 'boardOpenCard'; readonly path: string }
  | { readonly type: 'boardCreate' }
  | { readonly type: 'boardClose' }
  | { readonly type: 'boardNewTask' }
  | { readonly type: 'boardAction'; readonly id: string; readonly action: 'promote' | 'backlog' | 'merge' }
  | { readonly type: 'boardOpenBranch'; readonly id: string; readonly branch: string }
  | { readonly type: 'boardOpenDiff'; readonly path: string };

/** Сообщение из extension host в WebView. */
export type ExtensionToWebview =
  | { readonly type: 'state'; readonly state: ChatPanelState }
  | { readonly type: 'message'; readonly message: ChatMessage }
  | { readonly type: 'status'; readonly status: ChatPanelStatus }
  | { readonly type: 'replaceMessages'; readonly messages: readonly ChatMessage[] }
  | { readonly type: 'chatStatus'; readonly status: ChatStreamStatus; readonly detail?: string }
  | { readonly type: 'chatToken'; readonly turnId: string; readonly text: string }
  | { readonly type: 'chatToolCall'; readonly call: ChatToolCall }
  | { readonly type: 'chatToolResult'; readonly result: ChatToolResult }
  | { readonly type: 'chatDone'; readonly turnId: string; readonly finishReason: 'stop' | 'cancelled' | 'error' }
  | { readonly type: 'chatCancelled' }
  | { readonly type: 'newSessionOpen'; readonly form: NewSessionFormDto }
  | { readonly type: 'newSessionUpdate'; readonly form: NewSessionFormDto }
  | { readonly type: 'newSessionClose' }
  | { readonly type: 'approvalRequest'; readonly request: ApprovalRequestMessage }
  | { readonly type: 'approvalResolved'; readonly id: string; readonly decision: ApprovalDecisionKind }
  | { readonly type: 'chatSession'; readonly session: ChatSessionDto }
  | { readonly type: 'composerDraft'; readonly text: string }
  | { readonly type: 'replaceFeed'; readonly records: readonly FeedRecordDto[] }
  | { readonly type: 'settingsOpen'; readonly values: Readonly<Record<string, unknown>> }
  | { readonly type: 'sessionsOpen'; readonly group: SessionsGroupDto }
  | { readonly type: 'boardOpen'; readonly data: BoardDataDto }
  | {
      readonly type: 'panelMode';
      readonly editor: boolean;
      readonly boardAvailable: boolean;
      readonly activeTab: 'chat' | 'board';
    };
