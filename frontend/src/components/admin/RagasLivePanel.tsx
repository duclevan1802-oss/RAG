// Bảng giám sát RAGAS Realtime + Langfuse ngay trong trang Admin (cập nhật tức thì qua SSE).

import { Fragment, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  getAdminRagasEvals,
  subscribeAdminRagasStream,
  type RagasEvalConfigInfo,
  type RagasEvalLogItem,
} from '../../services/api';
import Icon from '../Icon';

function fmtPct(value: number | null | undefined): string {
  if (value == null) return '—';
  return `${Math.round(value * 1000) / 10}%`;
}

function scoreTone(value: number | null | undefined): 'good' | 'warn' | 'bad' | 'neutral' {
  if (value == null) return 'neutral';
  if (value >= 0.8) return 'good';
  if (value >= 0.6) return 'warn';
  return 'bad';
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function computeClientSummary(items: RagasEvalLogItem[]) {
  const citations = items.map(i => (i.citation_pass ? 1 : 0));
  const distances = items.map(i => i.retrieval_avg_distance).filter((v): v is number => v != null);
  const faiths = items.map(i => i.ragas_faithfulness).filter((v): v is number => v != null);
  const rels = items.map(i => i.ragas_answer_relevancy).filter((v): v is number => v != null);
  const precs = items.map(i => i.ragas_context_precision).filter((v): v is number => v != null);

  const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const alertCount = items.filter(item => {
    const low = [item.ragas_faithfulness, item.ragas_answer_relevancy, item.ragas_context_precision]
      .some(s => s != null && s < 0.6);
    return !item.citation_pass || low || item.status === 'failed';
  }).length;

  return {
    total: items.length,
    pending: items.filter(i => i.status === 'pending').length,
    citationRate: avg(citations),
    avgDistance: avg(distances),
    avgFaithfulness: avg(faiths),
    avgRelevancy: avg(rels),
    avgPrecision: avg(precs),
    alertCount,
  };
}

function RagasTrendChart({ items }: { items: RagasEvalLogItem[] }) {
  const { t } = useTranslation();
  const evaluated = useMemo(
    () => items.filter(i => i.status === 'completed').slice(0, 12).reverse(),
    [items],
  );

  if (evaluated.length === 0) return null;

  const width = 620;
  const height = 190;
  const padX = 38;
  const padY = 20;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const xAt = (idx: number) =>
    evaluated.length === 1 ? padX + innerW / 2 : padX + (idx / (evaluated.length - 1)) * innerW;
  const yAt = (val: number) => padY + (1 - Math.max(0, Math.min(1, val))) * innerH;

  const series: { key: string; label: string; color: string; pick: (i: RagasEvalLogItem) => number | null }[] = [
    { key: 'faith', label: 'Faithfulness', color: '#10b981', pick: i => i.ragas_faithfulness },
    { key: 'rel', label: 'Answer Relevancy', color: '#0ea5e9', pick: i => i.ragas_answer_relevancy },
    { key: 'prec', label: 'Context Precision', color: '#f59e0b', pick: i => i.ragas_context_precision },
  ];

  return (
    <div className="ragas-chart-card">
      <div className="ragas-chart-head">
        <h3>{t('admin.ragas.trendTitle')}</h3>
        <div className="ragas-legend">
          {series.map(s => (
            <span key={s.key} className="ragas-legend-item">
              <i style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      </div>
      <svg className="ragas-trend-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t('admin.ragas.trendTitle')}>
        {[0, 0.5, 1].map(tick => (
          <g key={tick}>
            <line x1={padX} y1={yAt(tick)} x2={width - padX} y2={yAt(tick)} className="ragas-grid-line" />
            <text x={padX - 6} y={yAt(tick) + 4} textAnchor="end" className="ragas-axis-text">
              {Math.round(tick * 100)}%
            </text>
          </g>
        ))}

        {series.map(s => {
          const pts = evaluated
            .map((item, idx) => ({ idx, val: s.pick(item) }))
            .filter((p): p is { idx: number; val: number } => p.val != null);
          if (pts.length === 0) return null;

          const d = pts
            .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(p.idx).toFixed(1)} ${yAt(p.val).toFixed(1)}`)
            .join(' ');

          return (
            <g key={s.key}>
              {pts.length > 1 && (
                <path d={d} fill="none" stroke={s.color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              )}
              {pts.map(p => (
                <circle key={p.idx} cx={xAt(p.idx)} cy={yAt(p.val)} r="3.8" fill={s.color} />
              ))}
            </g>
          );
        })}

        {evaluated.map((item, idx) => (
          <text key={item.message_id} x={xAt(idx)} y={height - 4} textAnchor="middle" className="ragas-axis-text">
            #{idx + 1}
          </text>
        ))}
      </svg>
    </div>
  );
}

export default function RagasLivePanel() {
  const { t } = useTranslation();
  const [config, setConfig] = useState<RagasEvalConfigInfo | null>(null);
  const [items, setItems] = useState<RagasEvalLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  async function loadInitial() {
    setLoading(true);
    setError('');
    try {
      const data = await getAdminRagasEvals(30);
      setConfig(data.config);
      setItems(data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.ragas.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadInitial();

    const controller = new AbortController();
    let reconnectTimer: number | undefined;

    async function connectLoop() {
      while (!controller.signal.aborted) {
        try {
          await subscribeAdminRagasStream(
            incoming => {
              setItems(prev => {
                const exists = prev.some(i => i.message_id === incoming.message_id);
                if (exists) {
                  return prev.map(i => (i.message_id === incoming.message_id ? incoming : i));
                }
                return [incoming, ...prev].slice(0, 50);
              });
            },
            setConnected,
            controller.signal,
          );
        } catch {
          setConnected(false);
        }
        if (controller.signal.aborted) break;
        await new Promise<void>(resolve => {
          reconnectTimer = window.setTimeout(resolve, 4000);
        });
      }
    }

    void connectLoop();

    return () => {
      controller.abort();
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
    };
  }, []);

  const summary = useMemo(() => computeClientSummary(items), [items]);

  return (
    <div className="ragas-live-panel">
      <div className="ragas-status-bar">
        <div className="ragas-status-pills">
          <span className={`ragas-pill ${connected ? 'is-live' : 'is-off'}`}>
            <i className="ragas-live-dot" aria-hidden="true" />
            {connected ? t('admin.ragas.streamConnected') : t('admin.ragas.streamReconnecting')}
          </span>
          {config && (
            <>
              <span className={`ragas-pill ${config.langfuse_enabled ? 'is-ok' : 'is-off'}`}>
                Langfuse: {config.langfuse_enabled ? t('admin.ragas.on') : t('admin.ragas.off')}
              </span>
              <span className={`ragas-pill ${config.ragas_configured ? 'is-ok' : 'is-off'}`}>
                RAGAS: {config.ragas_configured ? config.ragas_model : t('admin.ragas.off')}
              </span>
            </>
          )}
        </div>
        <div className="ragas-status-actions">
          {config?.langfuse_enabled && (
            <a
              className="secondary ragas-ext-btn"
              href={config.langfuse_base_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>{t('admin.ragas.openLangfuse')}</span>
            </a>
          )}
          <button type="button" className="secondary ragas-ext-btn" onClick={() => void loadInitial()} disabled={loading}>
            <span>{t('admin.ragas.refresh')}</span>
          </button>
        </div>
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      <div className="admin-stats-grid ragas-kpi-grid">
        <div className="admin-stat-card">
          <div className="admin-stat-head"><span>Faithfulness</span></div>
          <strong className={`ragas-score is-${scoreTone(summary.avgFaithfulness)}`}>
            {fmtPct(summary.avgFaithfulness)}
          </strong>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-head"><span>Answer Relevancy</span></div>
          <strong className={`ragas-score is-${scoreTone(summary.avgRelevancy)}`}>
            {fmtPct(summary.avgRelevancy)}
          </strong>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-head"><span>Context Precision</span></div>
          <strong className={`ragas-score is-${scoreTone(summary.avgPrecision)}`}>
            {fmtPct(summary.avgPrecision)}
          </strong>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-head"><span>{t('admin.ragas.citationRate')}</span></div>
          <strong className={`ragas-score is-${scoreTone(summary.citationRate)}`}>
            {fmtPct(summary.citationRate)}
          </strong>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-head"><span>{t('admin.ragas.avgDistance')}</span></div>
          <strong>{summary.avgDistance != null ? summary.avgDistance.toFixed(3) : '—'}</strong>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-head"><span>{t('admin.ragas.alerts')}</span></div>
          <strong className={`ragas-score ${summary.alertCount > 0 ? 'is-bad' : 'is-good'}`}>
            {summary.alertCount}
          </strong>
        </div>
      </div>

      <RagasTrendChart items={items} />

      {loading ? (
        <div className="chat-load-state" role="status">
          <span className="status-spinner" />
          <p>{t('admin.ragas.loading')}</p>
        </div>
      ) : items.length === 0 ? (
        <div className="empty-docs">
          <p>{t('admin.ragas.empty')}</p>
        </div>
      ) : (
        <div className="table-scroll admin-table-wrap">
          <table className="admin-table ragas-table">
            <thead>
              <tr>
                <th>{t('admin.ragas.table.question')}</th>
                <th>{t('admin.ragas.table.status')}</th>
                <th>Faithfulness</th>
                <th>Relevancy</th>
                <th>Precision</th>
                <th>{t('admin.ragas.table.citation')}</th>
                <th>Trace</th>
              </tr>
            </thead>
            <tbody>
              {items.map(item => {
                const isOpen = expandedId === item.message_id;
                const hasAlert = !item.citation_pass
                  || item.status === 'failed'
                  || [item.ragas_faithfulness, item.ragas_answer_relevancy, item.ragas_context_precision]
                    .some(s => s != null && s < 0.6);

                return (
                  <Fragment key={item.message_id}>
                    <tr
                      className={`ragas-row${hasAlert ? ' is-alert' : ''}`}
                      onClick={() => setExpandedId(isOpen ? null : item.message_id)}
                    >
                      <td className="ragas-question-td">
                        <div className="ragas-question-cell">
                          <strong>{item.question}</strong>
                          <small>{formatTime(item.created_at)} · {item.sources.length} {t('admin.ragas.chunksUnit')}</small>
                        </div>
                      </td>
                      <td>
                        <span className={`status ${
                          item.status === 'completed'
                            ? 'ready'
                            : item.status === 'failed'
                              ? 'failed'
                              : 'uploaded'
                        }`}>
                          <i aria-hidden="true" />
                          {t(`admin.ragas.status.${item.status}`)}
                        </span>
                      </td>
                      <td>
                        <strong className={`ragas-score is-${scoreTone(item.ragas_faithfulness)}`}>
                          {fmtPct(item.ragas_faithfulness)}
                        </strong>
                      </td>
                      <td>
                        <strong className={`ragas-score is-${scoreTone(item.ragas_answer_relevancy)}`}>
                          {fmtPct(item.ragas_answer_relevancy)}
                        </strong>
                      </td>
                      <td>
                        <strong className={`ragas-score is-${scoreTone(item.ragas_context_precision)}`}>
                          {fmtPct(item.ragas_context_precision)}
                        </strong>
                      </td>
                      <td>
                        <span className={`status ${item.citation_pass ? 'ready' : 'failed'}`}>
                          <i aria-hidden="true" />
                          {item.citation_pass ? t('admin.ragas.pass') : t('admin.ragas.fail')}
                        </span>
                      </td>
                      <td onClick={e => e.stopPropagation()}>
                        {item.trace_url ? (
                          <a
                            className="secondary ragas-trace-link"
                            href={item.trace_url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <Icon name="file" size={14} />
                            <span>Langfuse ↗</span>
                          </a>
                        ) : (
                          <span className="ragas-muted">—</span>
                        )}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="ragas-detail-row">
                        <td colSpan={7}>
                          <div className="ragas-detail-box">
                            <div>
                              <strong>{t('admin.ragas.detail.sources')} ({item.sources.length}):</strong>
                              {item.sources.length === 0 ? (
                                <p className="ragas-muted">{t('admin.ragas.detail.noSources')}</p>
                              ) : (
                                <ul className="ragas-source-list">
                                  {item.sources.map(src => (
                                    <li key={`${src.source_number}-${src.filename}`}>
                                      <code>[{src.source_number}] {src.filename} (dist={src.distance})</code>
                                      <span>{src.excerpt}</span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                            <div>
                              <strong>{t('admin.ragas.detail.answer')}:</strong>
                              <p className="ragas-answer-text">{item.answer}</p>
                            </div>
                            {item.citation_comment && (
                              <p className="error"><strong>{t('admin.ragas.table.citation')}:</strong> {item.citation_comment}</p>
                            )}
                            {item.error && (
                              <p className="error"><strong>{t('admin.ragas.detail.error')}:</strong> {item.error}</p>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
