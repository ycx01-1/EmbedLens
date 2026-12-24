import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CheckCircle, Chip, ListBullets, Refresh, Warning, X } from './icons';
import {
  addKnowledge,
  listKnowledge,
  readLlmStatus,
  removeKnowledge,
  sendChat,
  type ChatMessage,
  type KnowledgeEntry,
  type LlmStatus,
} from '../lib/bridgeClient';
import { useWorkbench } from '../store/useWorkbench';
import { buildLiveEvidence } from '../lib/evidence';
import { telemetryEngine } from '../lib/TelemetryEngine';

type ThreadId = 'main' | 'side';

interface Bubble {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  at: number;
  adopted?: boolean;
  knowledgeUsed?: number;
  evidenceUsed?: number;
  toolUsed?: number;
  tools?: string[];
}

const STORAGE_KEY = 'embedlens.chat.v1';

const SYSTEM_PROMPTS: Record<ThreadId, string> = {
  main: '你是 EmbedLens 的主项目对话助手，目标是把这个嵌入式项目（STM32 循迹小车调试台）真正做完：给可执行的结论、步骤、风险和验证方式，必要时给出接线或固件改动建议。回答简洁、具体，不要把原理课讲成教材。',
  side: '你是旁对话答疑助手，只负责把概念讲清楚、让用户真正学会：可以做类比、拆步骤、举例子，不擅自改动项目文件、不输出无关的整段代码。最后用一两句话说明它和当前项目的关系。',
};

function loadThreads(): Record<ThreadId, Bubble[]> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    return { main: Array.isArray(parsed.main) ? parsed.main : [], side: Array.isArray(parsed.side) ? parsed.side : [] };
  } catch {
    return { main: [], side: [] };
  }
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function ChatSidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { bridgeUrl, scenario } = useWorkbench();
  const [thread, setThread] = useState<ThreadId>('main');
  const [threads, setThreads] = useState<Record<ThreadId, Bubble[]>>(() => ({ main: [], side: [] }));
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [attachEvidence, setAttachEvidence] = useState(true);
  const [llm, setLlm] = useState<LlmStatus | null>(null);
  const [knowledge, setKnowledge] = useState<KnowledgeEntry[]>([]);
  const [error, setError] = useState('');
  const [adopting, setAdopting] = useState<string | null>(null);
  const [adoptForm, setAdoptForm] = useState({ question: '', answer: '', tags: '' });
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setThreads(loadThreads());
  }, []);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(threads));
  }, [threads]);

  const loadMeta = useCallback(async () => {
    try {
      const [status, entries] = await Promise.all([readLlmStatus(bridgeUrl), listKnowledge(bridgeUrl)]);
      setLlm(status);
      setKnowledge(entries);
    } catch (cause) {
      setLlm({ configured: false, baseUrl: '', model: '', detail: cause instanceof Error ? cause.message : String(cause), tools: [] });
    }
  }, [bridgeUrl]);

  useEffect(() => {
    if (open) void loadMeta();
  }, [open, loadMeta]);

  const messages = threads[thread];

  useEffect(() => {
    const node = logRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages.length, thread]);

  const push = (threadId: ThreadId, bubble: Bubble) => {
    setThreads((current) => ({ ...current, [threadId]: [...current[threadId], bubble] }));
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setError('');
    setDraft('');
    const outgoing: Bubble = { id: `u${Date.now()}`, role: 'user', content: text, at: Date.now() };
    const history = [...messages, outgoing];
    push(thread, outgoing);
    setBusy(true);
    try {
      const payload: ChatMessage[] = [
        { role: 'system', content: SYSTEM_PROMPTS[thread] },
        ...history.slice(-12).map((bubble) => ({ role: bubble.role, content: bubble.content })),
      ];
      // 现场证据在发送前现取：只放实测值、链路状态与规则诊断，模型据此引用。
      const snapshot = telemetryEngine.getSnapshot();
      const connection = snapshot.connection.state === 'connected'
        ? `${snapshot.connection.label}（${snapshot.connection.state}）`
        : `${snapshot.connection.label}（${snapshot.connection.state}${snapshot.connection.detail ? `：${snapshot.connection.detail}` : ''}）`;
      const evidence = attachEvidence
        ? buildLiveEvidence({ frame: snapshot.frame, diagnostics: snapshot.diagnostics, connection, scenario })
        : [];
      const result = await sendChat(bridgeUrl, payload, thread, evidence);
      push(thread, {
        id: `a${Date.now()}`,
        role: 'assistant',
        content: result.reply,
        at: Date.now(),
        knowledgeUsed: result.knowledgeUsed,
        evidenceUsed: result.evidenceUsed,
        toolUsed: result.toolUsed,
        tools: result.tools,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const startAdopt = (bubble: Bubble) => {
    const previousUser = [...messages].reverse().find((item) => item.role === 'user');
    setAdopting(bubble.id);
    setAdoptForm({ question: previousUser?.content.slice(0, 120) ?? '旁对话结论', answer: bubble.content, tags: '' });
  };

  const confirmAdopt = async () => {
    setError('');
    try {
      const entry = await addKnowledge(bridgeUrl, {
        question: adoptForm.question,
        answer: adoptForm.answer,
        thread,
        tags: adoptForm.tags.split(/[,，\s]+/).filter(Boolean),
        source: '旁对话采纳',
      });
      setKnowledge((current) => [entry, ...current]);
      setThreads((current) => ({
        ...current,
        [thread]: current[thread].map((item) => (item.id === adopting ? { ...item, adopted: true } : item)),
      }));
      setAdopting(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const dropKnowledge = async (id: string) => {
    try {
      await removeKnowledge(bridgeUrl, id);
      setKnowledge((current) => current.filter((entry) => entry.id !== id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const clearThread = () => {
    setThreads((current) => ({ ...current, [thread]: [] }));
  };

  const placeholder = useMemo(
    () => (thread === 'main' ? '描述要做的事，例如：低速直行时左右轮抖动，先查什么？' : '随便问，例如：编码器 A/B 相为什么要错开？'),
    [thread],
  );

  if (!open) return null;

  return (
    <aside className="chat-drawer" aria-label="对话侧栏">
      <header className="chat-head">
        <div>
          <span className="eyebrow">ASSISTANT</span>
          <strong>{thread === 'main' ? '主对话 · 推进项目' : '旁对话 · 答疑解惑'}</strong>
        </div>
        <button className="secondary-button small" onClick={onClose} aria-label="关闭对话"><X size={14} /></button>
      </header>

      <div className="chat-tabs" role="tablist">
        <button role="tab" aria-selected={thread === 'main'} className={thread === 'main' ? 'active' : ''} onClick={() => setThread('main')}>
          <Chip size={14} />主对话<b>{threads.main.length}</b>
        </button>
        <button role="tab" aria-selected={thread === 'side'} className={thread === 'side' ? 'active' : ''} onClick={() => setThread('side')}>
          <ListBullets size={14} />旁对话<b>{threads.side.length}</b>
        </button>
      </div>

      {llm && !llm.configured && (
        <p className="chat-banner" role="status"><Warning size={14} weight="fill" />{llm.detail}</p>
      )}
      {llm?.configured && <p className="chat-banner ok" role="status"><CheckCircle size={14} weight="fill" />{llm.detail}{llm.tools.length > 0 ? ` · 只读工具 ${llm.tools.length} 个` : ''}</p>}

      <div className="chat-log" ref={logRef}>
        {messages.length === 0 && (
          <div className="chat-empty">
            <strong>{thread === 'main' ? '主对话：把项目做完' : '旁对话：把原理学懂'}</strong>
            <p>{thread === 'main'
              ? '这里讨论项目本身的决策、接线与固件问题，产出直接用于推进项目。'
              : '这里只答疑，不会改动项目；如果结论涉及设计或开发，可以点「采纳到项目」写成知识条目。'}</p>
          </div>
        )}
        {messages.map((bubble) => (
          <article key={bubble.id} className={`chat-bubble ${bubble.role}`}>
            <div className="chat-bubble-head">
              <span>{bubble.role === 'user' ? '你' : '助手'}</span>
              <small>{formatTime(bubble.at)}</small>
              {bubble.adopted && <span className="chat-adopted">已采纳</span>}
              {!!bubble.knowledgeUsed && <span className="chat-adopted">引用 {bubble.knowledgeUsed} 条项目知识</span>}
              {!!bubble.evidenceUsed && <span className="chat-adopted">引用 {bubble.evidenceUsed} 条现场证据</span>}
              {!!bubble.toolUsed && (
                <span className="chat-adopted" title={bubble.tools?.join('、')}>只读工具 {bubble.toolUsed} 次</span>
              )}
            </div>
            <p>{bubble.content}</p>
            {bubble.role === 'assistant' && thread === 'side' && !bubble.adopted && (
              <button className="chat-link" onClick={() => startAdopt(bubble)}>采纳到项目 <ArrowRight size={12} /></button>
            )}
          </article>
        ))}
        {busy && <p className="chat-thinking">正在生成回答…</p>}
      </div>

      {adopting && (
        <div className="chat-adopt">
          <strong>把这条答疑写成项目知识</strong>
          <label htmlFor="adopt-question">它在回答什么问题</label>
          <input id="adopt-question" value={adoptForm.question} onChange={(event) => setAdoptForm((form) => ({ ...form, question: event.target.value }))} />
          <label htmlFor="adopt-answer">结论</label>
          <textarea id="adopt-answer" rows={4} value={adoptForm.answer} onChange={(event) => setAdoptForm((form) => ({ ...form, answer: event.target.value }))} />
          <label htmlFor="adopt-tags">标签（逗号分隔，可留空）</label>
          <input id="adopt-tags" value={adoptForm.tags} placeholder="PID, 编码器" onChange={(event) => setAdoptForm((form) => ({ ...form, tags: event.target.value }))} />
          <div className="chat-adopt-actions">
            <button className="primary-button" onClick={confirmAdopt}>写入项目知识</button>
            <button className="secondary-button small" onClick={() => setAdopting(null)}>取消</button>
          </div>
        </div>
      )}

      {error && <p className="chat-error" role="alert"><Warning size={13} weight="fill" />{error}</p>}

      <div className="chat-input">
        <textarea
          value={draft}
          rows={2}
          placeholder={placeholder}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="chat-input-actions">
          <button
            className="secondary-button small"
            aria-pressed={attachEvidence}
            title="把当前遥测、参数、引脚与诊断结论作为只读证据发给模型"
            onClick={() => setAttachEvidence((current) => !current)}
            disabled={busy}
          >
            {attachEvidence ? '附现场证据 · 开' : '附现场证据 · 关'}
          </button>
          <button className="secondary-button small" onClick={clearThread} disabled={busy || messages.length === 0}><Refresh size={13} />清空</button>
          <button className="primary-button" onClick={send} disabled={busy || !draft.trim() || !llm?.configured}>发送</button>
        </div>
      </div>

      <div className="chat-knowledge">
        <span className="list-caption">项目知识 <b>{knowledge.length}</b></span>
        {knowledge.length === 0 && <p className="code-hint">旁对话里被采纳的结论会出现在这里，同时写入项目知识库文件。</p>}
        <ul>
          {knowledge.slice(0, 8).map((entry) => (
            <li key={entry.id}>
              <div>
                <strong>{entry.question}</strong>
                <p>{entry.answer.slice(0, 160)}{entry.answer.length > 160 ? '…' : ''}</p>
              </div>
              <button onClick={() => { void dropKnowledge(entry.id); }} aria-label={`删除知识 ${entry.question}`}><X size={12} /></button>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
