/**
 * Большой чат в области редактора (#032): WebviewPanel переиспользует тот же
 * UI/контракт, что и сайдбар (#005/#008/#024), и один ChatController.
 */

import { randomBytes } from 'node:crypto';

import * as vscode from 'vscode';

import type { ChatController } from './chatEvents';
import { dispatchWebviewMessage } from './chatDispatch';
import type {
  ApprovalDispatchPort,
  BoardDispatchPort,
  ChatSessionDispatchPort,
  NewSessionDispatchPort,
  SettingsDispatchPort
} from './chatDispatch';
import {
  ChatSession,
  buildChatViewHtml,
  parseWebviewMessage,
  type ChatPanelStateDto,
  type ExtensionMessage
} from './chatHtml';

export const CHAT_EDITOR_VIEW_TYPE = 'dsh.chatEditor';

export { shouldOpenEditorPanel, type ChatEditorOpenMode } from './chatEditorSettings';

export interface ChatEditorOptions {
  readonly extensionUri: vscode.Uri;
  readonly state: () => Omit<ChatPanelStateDto, 'status'>;
  readonly log?: ((line: string) => void) | undefined;
  readonly chat?: ChatController | undefined;
  readonly newSession?: NewSessionDispatchPort | undefined;
  readonly approvals?: ApprovalDispatchPort | undefined;
  readonly chatSession?: ChatSessionDispatchPort | undefined;
  readonly settings?: SettingsDispatchPort | undefined;
  /** Доска Kanban (#036/#042): установка/скрытие баннера из большой панели. */
  readonly board?: BoardDispatchPort | undefined;
  readonly echo?: ((text: string, locale: 'ru' | 'en') => string) | undefined;
  readonly getActiveTab?: (() => 'chat' | 'board') | undefined;
  readonly setActiveTab?: ((tab: 'chat' | 'board') => void) | undefined;
  /** Загрузить данные доски (extension делает refresh + boardOpen). */
  readonly onBoardRequested?: (() => Promise<void> | void) | undefined;
  readonly isBoardAvailable?: (() => Promise<boolean> | boolean) | undefined;
  /** Восстановить сессию после reload панели (#032). */
  readonly restoreSession?: ((sessionId: string) => Promise<void> | void) | undefined;
}

interface PanelState {
  readonly sessionId: string | null;
}

/** Управляет единственной панелью редактора (не десятком). */
export class ChatEditorController implements vscode.Disposable {
  readonly #options: ChatEditorOptions;
  readonly #session: ChatSession;
  #chat: ChatController | undefined;
  #newSession: NewSessionDispatchPort | undefined;
  #approvals: ApprovalDispatchPort | undefined;
  #chatSession: ChatSessionDispatchPort | undefined;
  #settings: SettingsDispatchPort | undefined;
  #panel: vscode.WebviewPanel | undefined;
  #state: PanelState = { sessionId: null };
  #lastTitle: string | null = null;
  #boardAvailable = false;
  #pendingSessionId: string | null = null;
  #activeTab: 'chat' | 'board';
  #disposed = false;

  constructor(options: ChatEditorOptions) {
    this.#options = options;
    this.#activeTab = options.getActiveTab?.() ?? 'chat';
    this.#session = new ChatSession({ echo: options.echo });
    this.setPorts({
      chat: options.chat,
      newSession: options.newSession,
      approvals: options.approvals,
      chatSession: options.chatSession,
      settings: options.settings
    });
  }

  /** Повторить отложенное восстановление сессии (SessionManager появился). */
  async retryRestore(): Promise<void> {
    await this.#restorePending();
  }

  setActiveTab(tab: 'chat' | 'board'): void {
    this.#activeTab = tab;
    this.#options.setActiveTab?.(tab);
  }

  /** Подключить/сменить компоненты активного рантайма (как у сайдбара). */
  setPorts(ports: {
    readonly chat?: ChatController | undefined;
    readonly newSession?: NewSessionDispatchPort | undefined;
    readonly approvals?: ApprovalDispatchPort | undefined;
    readonly chatSession?: ChatSessionDispatchPort | undefined;
    readonly settings?: SettingsDispatchPort | undefined;
  }): void {
    this.#chat = ports.chat;
    this.#newSession = ports.newSession;
    this.#approvals = ports.approvals;
    this.#chatSession = ports.chatSession;
    this.#settings = ports.settings;
    this.#syncChat();
    void this.#restorePending();
  }

  get panel(): vscode.WebviewPanel | undefined {
    return this.#panel;
  }

  get sessionId(): string | null {
    return this.#state.sessionId;
  }

  /** Открыть/показать панель, при необходимости с колонкой. */
  async open(
    column: vscode.ViewColumn = vscode.ViewColumn.Beside,
    options: { readonly preserveFocus?: boolean | undefined } = {}
  ): Promise<vscode.WebviewPanel> {
    const preserveFocus = options.preserveFocus ?? false;
    if (this.#panel !== undefined) {
      this.#panel.reveal(column, preserveFocus);
      // Не перезаписываем html: это перезагрузило бы webview и потеряло состояние.
      this.#syncChat();
      return this.#panel;
    }
    const panel = vscode.window.createWebviewPanel(
      CHAT_EDITOR_VIEW_TYPE,
      this.#lastTitle ?? 'DSH Chat',
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.#distUri()]
      }
    );
    this.#attach(panel);
    return panel;
  }

  /** Сообщение из общего ChatController → в панель (broadcast). */
  async post(message: ExtensionMessage): Promise<void> {
    if (message.type === 'boardOpen') {
      this.#boardAvailable = true;
      this.#activeTab = 'board';
      this.#options.setActiveTab?.('board');
    }
    if (message.type === 'chatSession') {
      const title = message.session.title;
      this.#state = { sessionId: message.session.sessionId };
      if (typeof title === 'string' && title !== '') {
        this.#lastTitle = title;
        if (this.#panel !== undefined) {
          this.#panel.title = title;
        }
      }
      this.#panel?.webview.postMessage(message);
      return;
    }
    await this.#panel?.webview.postMessage(message);
  }

  /** Восстановление после reload окна. */
  async restore(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    if (this.#panel !== undefined && this.#panel !== panel) {
      this.#panel.dispose();
    }
    const restored = (state ?? {}) as Partial<PanelState>;
    this.#state = { sessionId: typeof restored.sessionId === 'string' ? restored.sessionId : null };
    this.#pendingSessionId = this.#state.sessionId;
    await this.#restorePending();
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.#distUri()]
    };
    this.#attach(panel);
  }

  dispose(): void {
    this.#disposed = true;
    this.#panel?.dispose();
    this.#panel = undefined;
  }

  #distUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.#options.extensionUri, 'dist', 'webview');
  }

  #attach(panel: vscode.WebviewPanel): void {
    this.#panel = panel;
    this.#options.log?.('чат: панель редактора открыта');
    void this.#renderHtml(panel.webview).then((html) => {
      panel.webview.html = html;
      this.#syncChat();
    });
    panel.onDidDispose(() => {
      if (this.#panel === panel) {
        this.#panel = undefined;
        this.#options.log?.('чат: панель редактора закрыта');
      }
    });
    panel.webview.onDidReceiveMessage((raw: unknown) => {
      void this.#handleMessage(raw);
    });
  }

  async #restorePending(): Promise<void> {
    if (this.#pendingSessionId === null || this.#options.restoreSession === undefined) {
      return;
    }
    const sessionId = this.#pendingSessionId;
    try {
      await this.#options.restoreSession(sessionId);
      if (this.#pendingSessionId === sessionId) {
        this.#pendingSessionId = null;
      }
    } catch (error) {
      this.#options.log?.(
        `чат: сессия ${sessionId} ещё не доступна (${error instanceof Error ? error.message : String(error)})`
      );
    }
  }

  #syncChat(): void {
    this.#chat?.syncNow();
  }

  async #renderHtml(webview: vscode.Webview): Promise<string> {
    const nonce = randomBytes(16).toString('base64');
    const indexUri = vscode.Uri.joinPath(this.#distUri(), 'index.html');
    return buildChatViewHtml({
      cspSource: webview.cspSource,
      nonce,
      locale: this.#options.state().locale,
      readIndexHtml: async () => {
        try {
          const content = await vscode.workspace.fs.readFile(indexUri);
          return new TextDecoder().decode(content);
        } catch (error) {
          this.#options.log?.(
            `чат: webview/dist не загружен (${error instanceof Error ? error.message : String(error)})`
          );
          return null;
        }
      },
      toWebviewUri: (relative) =>
        webview.asWebviewUri(vscode.Uri.joinPath(this.#distUri(), relative.replace(/^\.?\//, ''))).toString()
    });
  }

  async #handleMessage(raw: unknown): Promise<void> {
    if (this.#disposed) {
      return;
    }
    const message = parseWebviewMessage(raw);
    if (message === null) {
      return;
    }
    await dispatchWebviewMessage(message, {
      chat: this.#chat,
      session: this.#session,
      state: () => this.#options.state(),
      post: (outgoing) => {
        void this.post(outgoing);
      },
      log: this.#options.log,
      newSession: this.#newSession,
      approvals: this.#approvals,
      chatSession: this.#chatSession,
      settings: this.#settings,
      board: this.#options.board
    });
    if (message.kind === 'ready') {
      this.#syncChat();
    }
    if (message.kind === 'panelTab') {
      this.#activeTab = message.tab;
      this.#options.setActiveTab?.(message.tab);
    }
    if (message.kind === 'ready' || message.kind === 'showBoard' || message.kind === 'panelTab') {
      if (message.kind === 'showBoard') {
        this.#activeTab = 'board';
        this.#options.setActiveTab?.('board');
      }
      const available = this.#options.isBoardAvailable === undefined
        ? this.#boardAvailable
        : await this.#options.isBoardAvailable();
      const requestedTab = this.#options.getActiveTab?.() ?? this.#activeTab;
      const activeTab = available ? requestedTab : 'chat';
      await this.post({
        type: 'panelMode',
        editor: true,
        boardAvailable: available,
        activeTab
      });
      if (message.kind === 'ready' && activeTab === 'board') {
        // Reload с активной Board-вкладкой: подгружаем доску сразу.
        await this.#options.onBoardRequested?.();
      }
    }
  }
}
