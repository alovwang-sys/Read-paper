import { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, ExternalLink, FileText, LoaderCircle, Minus, Plus, RefreshCw } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { SourceCandidate, SourceDiscovery, WorkspaceScope } from '../../domain/types';
import { collectSource, findSource, resolveSource, isCollectingSource, sourceRecommendation } from '../../services/sources';
import { parsePdfBytes } from '../../services/pdf';
import { useWorkspace } from '../../services/workspace';
import { externalSourceUrl } from './SourcesView';
import './library.css';
import './source-intake.css';

function PreviewPdfPage({
  pdf,
  pageNumber,
  scale,
}: {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(pageNumber <= 3);
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 680, height: 880 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || visible) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: { cancel(): void; promise: Promise<void> } | undefined;

    void pdf
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssWidth = Math.round(viewport.width);
        const cssHeight = Math.round(viewport.height);
        setSize({ width: cssWidth, height: cssHeight });

        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.round(viewport.width * dpr);
        canvas.height = Math.round(viewport.height * dpr);
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({ canvasContext: ctx, viewport, canvas });
        return renderTask.promise;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdf, pageNumber, scale, visible]);

  return (
    <div
      ref={wrapRef}
      className="source-preview-pdf-page"
      style={{ width: size.width, minHeight: size.height }}
      data-preview-page={pageNumber}
    >
      <canvas ref={canvasRef} />
      <span className="source-preview-page-num">第 {pageNumber} 页</span>
    </div>
  );
}

export function SourcePreview({
  candidate,
  scope,
  discovery,
}: {
  candidate: SourceCandidate;
  scope: WorkspaceScope;
  discovery?: SourceDiscovery;
}) {
  const { data, saveStatus, actions } = useWorkspace();
  const [source, setSource] = useState(candidate);
  const [loading, setLoading] = useState(false);
  const [resolvingError, setResolvingError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);

  const [tab, setTab] = useState<'pdf' | 'info'>('info');
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy>();
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState('');
  const [pdfRetry, setPdfRetry] = useState(0);
  const [scale, setScale] = useState(1.25);

  useEffect(() => {
    let active = true;
    setSource(candidate);
    setLoading(true);
    setResolvingError('');
    setSaveError('');
    void resolveSource(candidate)
      .then((result) => {
        if (active) setSource(result);
      })
      .catch((error) => {
        if (active)
          setResolvingError(
            error instanceof Error ? error.message : '暂未取得文献信息，可以先保存链接。',
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [candidate.url, retry]);

  // Automatically fetch and render an in-memory PDF.js preview when a public pdfUrl is available
  useEffect(() => {
    const targetPdfUrl = source.pdfUrl;
    if (!targetPdfUrl) {
      setPdfDoc(undefined);
      setPdfLoading(false);
      setPdfError('');
      return;
    }
    let cancelled = false;
    let loadedDoc: PDFDocumentProxy | undefined;
    const controller = new AbortController();
    setPdfLoading(true);
    setPdfError('');
    void fetch('/api/sources/pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: targetPdfUrl }),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(
            typeof body?.error === 'string' ? body.error : '暂未获取到公开 PDF 全文。',
          );
        }
        const bytes = await response.arrayBuffer();
        if (cancelled) return;
        const parsed = await parsePdfBytes(bytes);
        if (cancelled) {
          await parsed.loadingTask.destroy().catch(() => {});
          return;
        }
        loadedDoc = parsed;
        setPdfDoc(parsed);
        setTab('pdf');
      })
      .catch((err) => {
        if (!cancelled && err?.name !== 'AbortError') {
          setPdfError(err instanceof Error ? err.message : '暂未获取到公开 PDF 全文。');
        }
      })
      .finally(() => {
        if (!cancelled) setPdfLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
      if (loadedDoc) void loadedDoc.loadingTask.destroy().catch(() => {});
    };
  }, [source.pdfUrl, pdfRetry]);

  const existing = findSource(source);
  const linked =
    !!existing &&
    (scope.kind === 'library' || !!data.researches[scope.researchId]?.documentIds.includes(existing.id));
  const collecting = saving || isCollectingSource(source, scope);
  const saved = linked && saveStatus !== 'error' && !collecting;
  const recommendation =
    discovery &&
    sourceRecommendation(
      data.requests[discovery.requestId ?? '']?.body ?? discovery.recommendation ?? '',
      candidate,
    );

  const save = async () => {
    setSaving(true);
    setSaveError('');
    try {
      await collectSource(source, scope, discovery);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`source-preview-shell ${tab === 'pdf' && pdfDoc ? 'is-pdf-mode' : ''}`}>
      <header className="source-preview-bar">
        <div className="source-preview-bar-left">
          <div className="companion-subtabs" role="tablist" aria-label="文献预览模式">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'pdf'}
              disabled={!pdfDoc && !pdfLoading && !loading}
              onClick={() => setTab('pdf')}
            >
              <FileText size={13} />
              <span>
                {loading || pdfLoading
                  ? '加载全文中…'
                  : pdfDoc
                    ? `全文预览（${pdfDoc.numPages} 页）`
                    : '暂无公开 PDF'}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'info'}
              onClick={() => setTab('info')}
            >
              <BookOpen size={13} />
              <span>摘要与信息</span>
            </button>
          </div>
          {(loading || pdfLoading) && <LoaderCircle size={14} className="spin" aria-hidden="true" />}
          {tab === 'pdf' && pdfDoc && (
            <div className="source-preview-zoom">
              <button
                type="button"
                className="icon-button"
                aria-label="缩小预览"
                onClick={() => setScale((s) => Math.max(0.75, +(s - 0.15).toFixed(2)))}
              >
                <Minus size={13} />
              </button>
              <span>{Math.round((scale / 1.25) * 100)}%</span>
              <button
                type="button"
                className="icon-button"
                aria-label="放大预览"
                onClick={() => setScale((s) => Math.min(2.2, +(s + 0.15).toFixed(2)))}
              >
                <Plus size={13} />
              </button>
            </div>
          )}
          {!loading && !pdfLoading && !pdfDoc && (
            <button
              type="button"
              className="text-button"
              onClick={() => setRetry((value) => value + 1)}
            >
              <RefreshCw size={13} />
              重新查找全文
            </button>
          )}
        </div>

        <div className="source-preview-bar-actions">
          <a className="text-button" href={source.url} target="_blank" rel="noreferrer">
            <ExternalLink size={13} />
            原网页
          </a>
          {saved ? (
            <>
              <span className="source-collected">
                <Check size={14} />
                {scope.kind === 'research' ? '已在本研究' : '已存入资料库'}
              </span>
              <button
                type="button"
                className="primary"
                disabled={collecting}
                onClick={() =>
                  actions.openResource({ kind: 'document', id: existing!.id }, { scope, target: 'main' })
                }
              >
                打开正式阅读
              </button>
            </>
          ) : (
            <button type="button" className="primary" disabled={collecting} onClick={() => void save()}>
              {collecting
                ? '正在保存…'
                : linked
                  ? '重试保存'
                  : scope.kind === 'research'
                    ? '加入本研究'
                    : '保存到资料库'}
            </button>
          )}
        </div>
      </header>

      {saveError && (
        <p className="source-error source-preview-alert" role="alert">
          {saveError}
        </p>
      )}

      {tab === 'pdf' && pdfDoc ? (
        <div className="source-preview-pdf-stage" aria-label="PDF 全文预览区域">
          <div className="source-preview-pdf-pages">
            {Array.from({ length: pdfDoc.numPages }, (_, idx) => (
              <PreviewPdfPage
                key={`${source.pdfUrl}:${idx + 1}`}
                pdf={pdfDoc}
                pageNumber={idx + 1}
                scale={scale}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="page-content document-detail source-preview">
          <div className="muted">
            {linked ? '已收录 · 来源预览' : '临时预览 · 浏览后再决定是否加入研究'}
          </div>
          <div className="source-preview-kind">
            <BookOpen size={16} />
            {source.kind === 'paper' ? '论文' : '网页'}
            <span>{new URL(source.url).hostname.replace(/^www\./, '')}</span>
          </div>
          <h1>{source.title}</h1>
          <p className="source-preview-byline">
            {[source.authors, source.year].filter(Boolean).join(' · ') || '作者与年份暂未取得'}
          </p>

          {(loading || pdfLoading) && (
            <div className="source-intake-status" role="status">
              <RefreshCw size={15} />
              正在为你查找并加载公开 PDF 全文预览…
              <span>无需先加入研究，看完满意再决定收录。</span>
            </div>
          )}
          {!pdfLoading && pdfError && (
            <div className="source-intake-status">
              <p>公开 PDF 暂不可直接预览（{pdfError}）。可先浏览下方摘要或点右上角打开原网页。</p>
              <button
                type="button"
                className="text-button"
                onClick={() => setPdfRetry((value) => value + 1)}
              >
                重试加载全文
              </button>
            </div>
          )}
          {(resolvingError || source.warning) && (
            <div className="source-intake-status">
              <p>{resolvingError || source.warning}</p>
              <button
                type="button"
                className="text-button"
                disabled={loading}
                onClick={() => setRetry((value) => value + 1)}
              >
                重新读取信息
              </button>
            </div>
          )}
          {!!source.identifiers && (
            <div className="source-identifiers">
              {Object.entries(source.identifiers)
                .filter(([kind]) => kind !== 'url')
                .map(([kind, value]) => (
                  <p key={kind}>
                    {kind === 'arxiv' ? 'arXiv' : kind.toUpperCase()}：{value}
                  </p>
                ))}
            </div>
          )}
          {source.abstract ? (
            <section className="source-abstract">
              <h2>{source.kind === 'paper' ? '作者摘要' : '原网页简介'}</h2>
              <p>{source.abstract.text}</p>
              <a
                className="text-button"
                href={externalSourceUrl(source.abstract.url)}
                target="_blank"
                rel="noreferrer"
              >
                摘要来源 ↗
              </a>
            </section>
          ) : (
            !loading && (
              <section className="source-abstract">
                <h2>摘要</h2>
                <p className="muted">原来源暂未提供可读取的摘要。AI 的推荐说明会保留在发现记录中。</p>
              </section>
            )
          )}
          {discovery?.kind === 'ai' && (
            <section className="source-preview-discovery">
              <h2>发现于 AI 对话</h2>
              <p>{data.conversations[discovery.conversationId ?? '']?.title || '原研究对话'}</p>
              {recommendation && (
                <>
                  <h2>AI 推荐说明</h2>
                  <p className="source-preview-recommendation">{recommendation}</p>
                </>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
