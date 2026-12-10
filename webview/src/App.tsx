import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ReactElement } from 'react';

import { ApprovalCard } from './approvals/ApprovalCard';
import type { ApprovalDecisionKind } from './approvals/approvalModel';
import { chatFeedReducer, initialChatFeedState } from './chat/reducer';
import { NewSessionModal } from './newSession/NewSessionModal';
import { SettingsScreen } from './context/SettingsScreen';
import { SessionsPanel } from './sessions/SessionsPanel';
import type { SessionsGroupDto } from './messages';
import { Board } from './board/Board';
import type { BoardDataDto } from './board/boardModel';
import { DraftStore, switchSessionDraft } from './chat/drafts';
import { Composer } from './components/Composer';
import { Header } from './components/Header';
import { MessageList } from './components/MessageList';
import { PanelStatus } from './components/PanelStatus';
import { createTranslator, resolveLocale } from './i18n';
import type {
  ApprovalRequestMessage,
  ChatPanelState,
  ChatPanelStatus,
  ChatSessionDto,
  ExtensionToWebview,
  NewSessionFormDto,
  NewSessionValuesDto
} from './messages';
import { onExtensionMessage, postToExtension, setWebviewState } from './vscodeApi';

/**
 * Панель DSH: шапка, лента с потоковыми токенами и tool-call блоками,
 * composer и статус-строка.
 *
 * Лента собирается редьюсером `chatFeedReducer` из событий extension host
 * (`chatToken`, `chatToolCall`, `chatToolResult`, `chatDone`, `chatCancelled`,
 * `chatStatus`); «плоские» `message` остаются для эхо-режима каркаса.
 */
export function App(): ReactElement {
  const [locale, setLocale] = useState<'ru' | 'en'>(() =>
    resolveLocale(typeof navigator === 'undefined' ? undefined : navigator.language)
  );
  const [panel, setPanel] = useState<ChatPanelState | null>(null);
  const [feed, dispatch] = useReducer(chatFeedReducer, initialChatFeedState);
  const [draft, setDraft] = useState('');
  const [newSession, setNewSession] = useState<NewSessionFormDto | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sessionsGroup, setSessionsGroup] = useState<SessionsGroupDto | null>(null);
  const [settingsValues, setSettingsValues] = useState<Readonly<Record<string, unknown>>>({});
  const [boardData, setBoardData] = useState<BoardDataDto | null>(null);
  const [editorMode, setEditorMode] = useState(false);
  const [boardAvailable, setBoardAvailable] = useState(false);
  const [panelTab, setPanelTab] = useState<'chat' | 'board'>(() => {
    if (typeof localStorage === 'undefined') {
      return 'chat';
    }
    return localStorage.getItem('dsh.panelTab') === 'board' ? 'board' : 'chat';
  });
  // Скрытие баннера плагина живёт до перезагрузки webview, а не Board.
  const [boardPluginHidden, setBoardPluginHidden] = useState(false);
  const [approvals, setApprovals] = useState<readonly ApprovalRequestMessage[]>([]);
  const [session, setSession] = useState<ChatSessionDto | null>(null);
  const draftsRef = useRef(new DraftStore());
  const activeSessionRef = useRef<string | null>(null);
  const draftRef = useRef('');

  const t = useMemo(() => createTranslator(locale), [locale]);

  useEffect(() => {
    const dispose = onExtensionMessage((message: ExtensionToWebview) => {
      switch (message.type) {
        case 'state': {
          setPanel(message.state);
          setLocale(message.state.locale);
          break;
        }
        case 'message': {
          dispatch({ type: 'appendMessage', message: message.message });
          break;
        }
        case 'status': {
          setPanel((previous) =>
            previous === null ? previous : { ...previous, status: message.status }
          );
          break;
        }
        case 'replaceMessages': {
          dispatch({ type: 'replaceMessages', messages: message.messages });
          break;
        }
        case 'chatStatus': {
          dispatch({ type: 'status', status: message.status });
          if (message.status === 'error') {
            dispatch({ type: 'error', message: message.detail ?? 'DSH error' });
          }
          break;
        }
        case 'chatToken': {
          dispatch({ type: 'token', turnId: message.turnId, text: message.text });
          break;
        }
        case 'chatToolCall': {
          dispatch({
            type: 'toolCall',
            callId: message.call.id,
            name: message.call.name,
            arguments: message.call.arguments
          });
          break;
        }
        case 'chatToolResult': {
          dispatch(
            message.result.error === undefined
              ? {
                  type: 'toolResult',
                  callId: message.result.callId,
                  ok: message.result.ok,
                  result: message.result.result
                }
              : {
                  type: 'toolResult',
                  callId: message.result.callId,
                  ok: message.result.ok,
                  error: message.result.error
                }
          );
          break;
        }
        case 'chatDone': {
          dispatch({
            type: 'done',
            turnId: message.turnId,
            finishReason: message.finishReason
          });
          break;
        }
        case 'chatCancelled': {
          dispatch({ type: 'cancelled' });
          break;
        }
        case 'newSessionOpen':
        case 'newSessionUpdate': {
          setNewSession(message.form);
          break;
        }
        case 'newSessionClose': {
          setNewSession(null);
          break;
        }
        case 'settingsOpen': {
          setSettingsValues(message.values);
          setSettingsOpen(true);
          break;
        }
        case 'sessionsOpen': {
          setSessionsGroup(message.group);
          break;
        }
        case 'panelMode': {
          setEditorMode(message.editor);
          setBoardAvailable(message.boardAvailable);
          setPanelTab(message.activeTab);
          break;
        }
        case 'boardOpen': {
          setBoardData(message.data as never);
          if (message.data.plugin.bannerHidden === true) {
            setBoardPluginHidden(true);
          }
          setBoardAvailable(true);
          setPanelTab('board');
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('dsh.panelTab', 'board');
          }
          break;
        }
        case 'approvalRequest': {
          setApprovals((previous) =>
            previous.some((item) => item.id === message.request.id)
              ? previous
              : [...previous, message.request]
          );
          break;
        }
        case 'approvalResolved': {
          setApprovals((previous) => previous.filter((item) => item.id !== message.id));
          break;
        }
        case 'replaceFeed': {
          dispatch({
            type: 'replaceFeed',
            records: message.records.map((record) =>
              record.kind === 'message'
                ? { kind: 'message' as const, message: record.message }
                : record.kind === 'toolCall'
                  ? {
                      kind: 'toolCall' as const,
                      callId: record.call.id,
                      name: record.call.name,
                      arguments: record.call.arguments
                    }
                  : {
                      kind: 'toolResult' as const,
                      callId: record.result.callId,
                      ok: record.result.ok,
                      ...(record.result.error === undefined
                        ? { result: record.result.result }
                        : { error: record.result.error })
                    }
            )
          });
          break;
        }
        case 'chatSession': {
          setWebviewState({ sessionId: message.session.sessionId });
          const previousId = activeSessionRef.current;
          const nextId = message.session.sessionId;
          if (previousId !== nextId) {
            const next = switchSessionDraft(
              draftsRef.current,
              previousId,
              nextId,
              draftRef.current
            );
            activeSessionRef.current = nextId;
            // id сессии не должен оказаться текстом composer (#027).
            const safeDraft = /^session-[0-9a-f-]{8,}$/i.test(next.trim()) ? '' : next;
            draftRef.current = safeDraft;
            setDraft(safeDraft);
          }
          setSession(message.session);
          break;
        }
        case 'composerDraft': {
          draftsRef.current.set(activeSessionRef.current, message.text);
          draftRef.current = message.text;
          setDraft(message.text);
          break;
        }
        default:
          break;
      }
    });

    postToExtension({ type: 'ready' });
    return dispose;
  }, []);

  const send = useCallback(() => {
    // Блокируем только явную сессию без id; при отсутствии chatSession —
    // эхо-режим каркаса (#005), отправка должна работать.
    if (session !== null && session.sessionId === null) {
      return;
    }
    const text = draft.trim();
    if (text === '') {
      return;
    }
    draftsRef.current.set(activeSessionRef.current, '');
    draftRef.current = '';
    setDraft('');
    postToExtension({ type: 'draftChanged', text: '' });
    postToExtension({ type: 'sendMessage', text });
    setDraft('');
  }, [draft]);

  const stop = useCallback(() => {
    postToExtension({ type: 'stop' });
  }, []);

  /** Скрыть баннер плагина навсегда: host пишет workspaceState (#042). */
  const hidePluginBanner = useCallback(() => {
    setBoardPluginHidden(true);
    postToExtension({ type: 'boardHidePlugin' });
  }, []);

  const submitNewSession = useCallback((values: NewSessionValuesDto) => {
    postToExtension({ type: 'newSessionSubmit', values });
  }, []);

  const cancelNewSession = useCallback(() => {
    postToExtension({ type: 'newSessionCancel' });
  }, []);

  const resolveApproval = useCallback((id: string, decision: ApprovalDecisionKind) => {
    setApprovals((previous) => previous.filter((item) => item.id !== id));
    postToExtension({ type: 'approvalResolve', id, decision });
  }, []);

  const showApprovalDiff = useCallback((id: string) => {
    postToExtension({ type: 'approvalShowDiff', id });
  }, []);

  const changeDraft = useCallback(
    (value: string) => {
      draftRef.current = value;
      setDraft(value);
      draftsRef.current.set(activeSessionRef.current, value);
      postToExtension({ type: 'draftChanged', text: value });
    },
    []
  );

  const openNewSession = useCallback(() => {
    postToExtension({ type: 'openNewSession' });
  }, []);

  const retryChat = useCallback(() => {
    postToExtension({ type: 'retryChat' });
  }, []);

  // Эхо-режим каркаса (без ChatController) шлёт chatStatus из ChatSession,
  // а потоковый — свои статусы; учитываем оба, иначе Stop «залипает».
  const panelStatus: ChatPanelStatus =
    feed.status === 'streaming'
      ? 'thinking'
      : feed.status === 'cancelled'
        ? 'stopped'
        : feed.status === 'error'
          ? 'stopped'
          : (panel?.status ?? 'idle');

  return (
    <main className="dsh-panel">
      {editorMode ? (
        <div className="dsh-panel-tabs dsh-panel-tabs--persistent" role="tablist" aria-label="Панель DSH">
          <button
            type="button"
            role="tab"
            aria-selected={panelTab === 'chat'}
            className={`dsh-panel-tab${panelTab === 'chat' ? ' dsh-panel-tab--active' : ''}`}
            onClick={() => {
              setPanelTab('chat');
              postToExtension({ type: 'panelTab', tab: 'chat' });
              if (typeof localStorage !== 'undefined') {
                localStorage.setItem('dsh.panelTab', 'chat');
              }
            }}
          >
            Чат
          </button>
          {boardAvailable ? (
          <button
            type="button"
            role="tab"
            aria-selected={panelTab === 'board'}
            className={`dsh-panel-tab${panelTab === 'board' ? ' dsh-panel-tab--active' : ''}`}
            onClick={() => {
              setPanelTab('board');
              postToExtension({ type: 'panelTab', tab: 'board' });
              postToExtension({ type: 'showBoard' });
              if (typeof localStorage !== 'undefined') {
                localStorage.setItem('dsh.panelTab', 'board');
              }
            }}
          >
            Доска
            {boardData?.plugin.installed ? (
              <span className="dsh-panel-tab__badge" title="dsh-kanban активен">
                плагин
              </span>
            ) : null}
          </button>
          ) : null}
        </div>
      ) : null}
      {editorMode && panelTab === 'board' && boardAvailable ? (
        boardData === null ? (
          <p className="dsh-panel-tab__hint">Доска ещё не загружена. Нажмите «Доска» в шапке или дождитесь обновления.</p>
        ) : (
          <Board
            data={boardData}
            onRefresh={() => postToExtension({ type: 'boardRefresh' })}
            onInstall={() => postToExtension({ type: 'boardInstall' })}
            onOpenCard={(card) => postToExtension({ type: 'boardOpenCard', path: card.path })}
            onCreateBoard={() => postToExtension({ type: 'boardCreate' })}
            pluginBannerHidden={boardPluginHidden}
            onHidePlugin={hidePluginBanner}
          />
        )
      ) : (
        <>
      <Header
        t={t}
        workspaceName={panel?.workspaceName ?? t('state.noWorkspace')}
        model={panel?.model ?? '—'}
        sandboxMode={panel?.sandboxMode ?? '—'}
        status={panelStatus}
        onStop={stop}
        sessionTitle={session?.title ?? null}
        sessionStatus={session?.status}
        sessionModel={session?.model}
        sessionPreset={session?.preset}
        onShowBoard={() => {
          postToExtension({ type: 'showBoard' });
          setPanelTab('board');
        }}
      />
      {feed.status === 'error' || session?.status === 'error' || session?.status === 'offline' ? (
        <div className="dsh-banner" role="alert">
          <span>{feed.error ?? t('status.error')}</span>
          <button type="button" className="dsh-button" onClick={retryChat}>
            {t('chat.retry')}
          </button>
        </div>
      ) : null}
      {session?.historyState === 'unavailable' ? (
        <p className="dsh-chat-note">{t('chat.historyUnavailable')}</p>
      ) : null}
      <MessageList t={t} entries={feed.entries} />
      {approvals.map((request) => (
        <ApprovalCard
          key={request.id}
          t={t}
          request={request}
          onDecision={resolveApproval}
          onShowDiff={showApprovalDiff}
        />
      ))}
      <Composer
        t={t}
        value={draft}
        onChange={changeDraft}
        onSubmit={send}
        disabled={session !== null && session.sessionId === null}
        onCreateSession={openNewSession}
      />
        </>
      )}
      {sessionsGroup === null ? null : (
        <div className="dsh-modal-backdrop" role="dialog" aria-label="Сессии DSH">
          <div className="dsh-modal">
            <SessionsPanel
              group={sessionsGroup}
              onSelect={(id) => postToExtension({ type: 'sessionsSelect', id })}
              onAction={(id, action) =>
                postToExtension({ type: 'sessionsAction', id, action })
              }
              onRefresh={() => postToExtension({ type: 'sessionsRefresh' })}
              onClose={() => {
                setSessionsGroup(null);
                postToExtension({ type: 'sessionsClose' });
              }}
            />
          </div>
        </div>
      )}
      {!editorMode && boardData !== null ? (
        <div className="dsh-modal-backdrop" role="dialog" aria-label="Kanban">
          <div className="dsh-modal dsh-modal--wide">
            <div className="dsh-panel-tabs" role="tablist" aria-label="Панель DSH">
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'chat'}
                className={`dsh-panel-tab${panelTab === 'chat' ? ' dsh-panel-tab--active' : ''}`}
                onClick={() => {
                  setPanelTab('chat');
                  setBoardData(null);
                  if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('dsh.panelTab', 'chat');
                  }
                }}
              >
                Чат
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'board'}
                className={`dsh-panel-tab${panelTab === 'board' ? ' dsh-panel-tab--active' : ''}`}
                onClick={() => setPanelTab('board')}
              >
                Доска
                {boardData.plugin.installed ? (
                  <span className="dsh-panel-tab__badge" title="dsh-kanban активен">
                    плагин
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                className="dsh-button"
                onClick={() => {
                  setBoardData(null);
                  postToExtension({ type: 'boardClose' });
                }}
                aria-label="Закрыть доску"
              >
                ×
              </button>
            </div>
            {panelTab === 'board' ? (
              <Board
                data={boardData}
                onRefresh={() => postToExtension({ type: 'boardRefresh' })}
                onInstall={() => postToExtension({ type: 'boardInstall' })}
                onOpenCard={(card) => postToExtension({ type: 'boardOpenCard', path: card.path })}
                onCreateBoard={() => postToExtension({ type: 'boardCreate' })}
                onNewTask={() => postToExtension({ type: 'boardNewTask' })}
                onAction={(card, action) =>
                  postToExtension({ type: 'boardAction', id: card.id, action })
                }
                onOpenBranch={(card) =>
                  postToExtension({ type: 'boardOpenBranch', id: card.id, branch: card.branch })
                }
                onOpenDiff={(card) => postToExtension({ type: 'boardOpenDiff', path: card.path })}
                pluginBannerHidden={boardPluginHidden}
                onHidePlugin={hidePluginBanner}
              />
            ) : (
              <p className="dsh-panel-tab__hint">
                Закройте доску, чтобы вернуться к разговору, или выберите вкладку «Доска».
              </p>
            )}
          </div>
        </div>
      ) : null}
      {settingsOpen ? (
        <div className="dsh-modal-backdrop" role="dialog" aria-label="DSH settings">
          <div className="dsh-modal">
            <h2 className="dsh-modal__title">Настройки DSH</h2>
            <SettingsScreen
              initial={settingsValues}
              onApply={(values) => {
                postToExtension({ type: 'settingsApply', values });
                setSettingsOpen(false);
              }}
            />
            <div className="dsh-modal__actions">
              <button
                type="button"
                className="dsh-button"
                onClick={() => setSettingsOpen(false)}
              >
                Закрыть
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {newSession === null ? null : (
        <NewSessionModal
          t={t}
          form={newSession}
          onSubmit={submitNewSession}
          onCancel={cancelNewSession}
        />
      )}
      <PanelStatus t={t} status={panelStatus} streamStatus={feed.status} error={feed.error} />
    </main>
  );
}
