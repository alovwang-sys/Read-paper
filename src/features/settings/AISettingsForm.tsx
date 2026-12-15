import { useEffect, useState } from 'react';
import { Check, Download, Eye, EyeOff, KeyRound, RefreshCw, Sparkles } from 'lucide-react';
import type { LocalConfigImportItem, LocalConfigScanSource } from '../../domain/types';
import {
  applyLocalConfigImport,
  getAIConfig,
  saveAIConfig,
  scanLocalConfigImports,
  type AIConfig,
} from '../../services/ai';

const PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', images: false },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', images: true },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', model: 'glm-5.3-flash', images: false },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash', images: true },
] as const;

export function AISettingsForm() {
  const [config, setConfig] = useState<AIConfig>();
  const [serviceOffline, setServiceOffline] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [model, setModel] = useState('deepseek-chat');
  const [images, setImages] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [scanningImports, setScanningImports] = useState(false);
  const [importSources, setImportSources] = useState<LocalConfigScanSource[] | null>(null);
  const [importError, setImportError] = useState('');
  const [selectedModels, setSelectedModels] = useState<Record<string, string>>({});
  const [importingId, setImportingId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getAIConfig()
      .then((loaded) => {
        if (cancelled) return;
        setConfig(loaded);
        setServiceOffline(false);
        if (loaded.baseUrl) setBaseUrl(loaded.baseUrl);
        else {
          const matched = PRESETS.find((p) => p.label.startsWith(loaded.provider));
          if (matched) setBaseUrl(matched.baseUrl);
        }
        if (loaded.model) setModel(loaded.model);
        setImages(loaded.images);
      })
      .catch(() => {
        if (!cancelled) setServiceOffline(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setStatusMessage('');
    try {
      const updated = await saveAIConfig({
        apiKey: apiKey.trim() || undefined,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        images,
      });
      setConfig(updated);
      setApiKey('');
      setStatusMessage(
        updated.configured
          ? `已保存并生效：${updated.provider} · ${updated.model}（已写入本地 .env.local）`
          : '已更新模型与接口地址（尚未填写 API Key）',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请确认本地 AI 服务已启动。');
    } finally {
      setSaving(false);
    }
  }

  async function handleClearKey() {
    setSaving(true);
    setError('');
    setStatusMessage('');
    try {
      const updated = await saveAIConfig({ clearKey: true });
      setConfig(updated);
      setApiKey('');
      setStatusMessage('已清除本地保存的 API Key。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '清除失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  async function runLocalImportScan() {
    setScanningImports(true);
    setImportError('');
    try {
      const scanned = await scanLocalConfigImports();
      setImportSources(scanned);
      const defaults: Record<string, string> = {};
      for (const source of scanned) {
        for (const item of source.items) {
          defaults[item.importId] = item.defaultModel || item.models[0] || '';
        }
      }
      setSelectedModels(defaults);
    } catch (caught) {
      setImportError(caught instanceof Error ? caught.message : '扫描本机工具配置失败，请重试。');
    } finally {
      setScanningImports(false);
    }
  }

  function handleToggleImport() {
    if (importOpen) {
      setImportOpen(false);
      setImportError('');
      return;
    }
    setImportOpen(true);
    setImportError('');
    void runLocalImportScan();
  }

  async function handleApplyImport(item: LocalConfigImportItem) {
    const chosenModel = (selectedModels[item.importId] ?? item.defaultModel ?? '').trim();
    if (!chosenModel) {
      setImportError('请先选择或填写要使用的模型名称。');
      return;
    }
    setImportingId(item.importId);
    setImportError('');
    setError('');
    setStatusMessage('');
    try {
      const result = await applyLocalConfigImport({
        importId: item.importId,
        model: chosenModel,
        images: item.supportsImages,
      });
      setConfig(result.config);
      if (item.baseUrl) setBaseUrl(item.baseUrl);
      if (result.config.model) setModel(result.config.model);
      setImages(result.config.images);
      setApiKey('');
      setImportOpen(false);
      const storageHint = window.papertrailDesktop ? '已加密保存到桌面设置' : '已写入本地配置';
      setStatusMessage(
        `已从 ${item.sourceLabel}（${item.name}）导入并生效：${result.config.provider} · ${result.config.model}（${storageHint}）`,
      );
    } catch (caught) {
      setImportError(caught instanceof Error ? caught.message : '导入配置失败，请重新扫描后重试。');
    } finally {
      setImportingId(null);
    }
  }

  const discoveredItems = (importSources ?? [])
    .flatMap((source) => source.items)
    .sort((a, b) => Number(b.compatibleWithModelDirect) - Number(a.compatibleWithModelDirect));

  return (
    <section className="ai-settings-card" aria-label="AI 模型与密钥配置">
      <div className="ai-settings-head">
        <div>
          <h3>
            <Sparkles size={15} />
            AI 伴读模型配置
          </h3>
          <p className="muted">
            {serviceOffline
              ? '本地 AI 服务未启动。在终端运行 npm run ai 后即可在此直接填 Key 生效。'
              : config?.configured
                ? `当前已连接：${config.provider} · ${config.model}`
                : '支持任何 OpenAI 兼容接口（DeepSeek / OpenAI / 智谱 / OpenRouter）。'}
          </p>
        </div>
        <div className="ai-settings-head-actions">
          {!serviceOffline && (
            <button
              type="button"
              className="button"
              aria-expanded={importOpen}
              onClick={handleToggleImport}
            >
              <Download size={13} />
              从本机工具导入
            </button>
          )}
          {window.papertrailDesktop && (
            <button
              type="button"
              className="button"
              onClick={() => void window.papertrailDesktop?.openAISettings()}
            >
              桌面端配置
            </button>
          )}
        </div>
      </div>

      {!serviceOffline && importOpen && (
        <div className="local-import-panel" aria-label="从本机 AI 工具导入配置">
          <div className="local-import-head">
            <div>
              <strong>从本机 AI 工具导入模型配置</strong>
              <p className="native-agent-detail">
                扫描 OpenCode、CC-Switch、Alma、Codex 与 Claude Code；API Key 仅在本地服务内导入，不会返回页面。
              </p>
            </div>
            <div className="local-import-head-actions">
              <button
                type="button"
                className="text-button"
                disabled={scanningImports || importingId !== null}
                onClick={() => void runLocalImportScan()}
              >
                <RefreshCw size={11} />
                {scanningImports ? '扫描中…' : '重新扫描'}
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setImportOpen(false);
                  setImportError('');
                }}
              >
                收起
              </button>
            </div>
          </div>

          {scanningImports && (
            <p className="native-agent-detail" role="status">
              正在扫描本机已安装的 AI 工具配置…
            </p>
          )}

          {!scanningImports && importSources && (
            <>
              <div className="local-import-sources" aria-label="扫描来源概况">
                {importSources.map((source) => {
                  const compatibleCount = source.items.filter((i) => i.compatibleWithModelDirect).length;
                  const summary = source.items.length
                    ? compatibleCount > 0
                      ? `${compatibleCount} 项可导`
                      : `${source.items.length} 项不兼容`
                    : source.issue === 'sqliteUnavailable'
                      ? '需 SQLite 支持'
                      : '未发现';
                  return (
                    <span
                      key={source.source}
                      className={`local-import-source-chip ${compatibleCount > 0 ? 'has-items' : ''}`}
                    >
                      {source.sourceLabel} · {summary}
                    </span>
                  );
                })}
              </div>

              {discoveredItems.length === 0 ? (
                <p className="native-agent-detail">
                  未在常见本机工具目录中发现可读取的 API 供应商配置，你可以继续在下方手动填写。
                </p>
              ) : (
                <ul className="local-import-list">
                  {discoveredItems.map((item) => {
                    const chosenModel = selectedModels[item.importId] ?? '';
                    return (
                      <li key={item.importId} className="local-import-item" data-import-source={item.source}>
                        <div className="local-import-item-top">
                          <div className="local-import-item-title">
                            <span className="native-agent-scope">{item.sourceLabel}</span>
                            <strong>{item.name}</strong>
                            <span className={`native-agent-badge ${item.compatibleWithModelDirect ? 'is-ready' : ''}`}>
                              {item.compatibleWithModelDirect ? '可直接导入' : '暂不兼容直连'}
                            </span>
                          </div>
                          {item.hasCredential && <small className="native-agent-version">已含本机密钥</small>}
                        </div>

                        {item.baseUrl && (
                          <code className="native-agent-profile-path" title={item.baseUrl}>
                            {item.baseUrl}
                          </code>
                        )}

                        {item.compatibleWithModelDirect ? (
                          <div className="local-import-item-controls">
                            {item.models.length > 0 ? (
                              <select
                                aria-label={`选择 ${item.name} 模型`}
                                value={chosenModel}
                                onChange={(event) =>
                                  setSelectedModels((prev) => ({ ...prev, [item.importId]: event.target.value }))
                                }
                              >
                                {item.models.map((modelId) => (
                                  <option key={modelId} value={modelId}>
                                    {modelId}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                aria-label={`填写 ${item.name} 模型名称`}
                                value={chosenModel}
                                onChange={(event) =>
                                  setSelectedModels((prev) => ({ ...prev, [item.importId]: event.target.value }))
                                }
                                placeholder="填写模型名，例如 gpt-4o-mini"
                              />
                            )}
                            <button
                              type="button"
                              className="button primary"
                              disabled={importingId !== null || !chosenModel.trim()}
                              onClick={() => void handleApplyImport(item)}
                            >
                              {importingId === item.importId ? '导入中…' : '确认导入'}
                            </button>
                          </div>
                        ) : (
                          <p className="native-agent-detail">{item.compatibilityNote}</p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}

          {importError && (
            <p className="error-text" role="alert">
              {importError}
            </p>
          )}
        </div>
      )}

      {!serviceOffline && (
        <form className="ai-settings-form" onSubmit={handleSave}>
          <div className="ai-preset-row" role="group" aria-label="常用模型预设">
            {PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`ai-preset-pill ${baseUrl === preset.baseUrl ? 'is-active' : ''}`}
                onClick={() => {
                  setBaseUrl(preset.baseUrl);
                  setModel(preset.model);
                  setImages(preset.images);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <label className="field">
            <span>API Key</span>
            <div className="ai-key-input-wrap">
              <KeyRound size={14} className="ai-key-icon" />
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder={
                  config?.configured ? '已配置密钥（留空则保持不变，粘贴新密钥覆盖）' : 'sk-...'
                }
                autoComplete="off"
              />
              <button
                type="button"
                className="icon-button"
                aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                onClick={() => setShowKey((prev) => !prev)}
              >
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
          </label>

          <div className="ai-settings-grid">
            <label className="field">
              <span>接口地址（Base URL）</span>
              <input
                type="url"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder="https://api.deepseek.com/v1"
                required
              />
            </label>
            <label className="field">
              <span>模型名称（Model）</span>
              <input
                type="text"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="deepseek-chat"
                required
              />
            </label>
          </div>

          <label className="ai-images-toggle">
            <input
              type="checkbox"
              checked={images}
              onChange={(event) => setImages(event.target.checked)}
            />
            <span>启用 PDF 区域截图识图（需模型支持多模态视觉输入）</span>
          </label>

          {error && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}
          {statusMessage && (
            <p className="ai-settings-ok" role="status">
              <Check size={14} />
              {statusMessage}
            </p>
          )}

          <div className="button-row">
            <button type="submit" className="primary" disabled={saving}>
              {saving ? '正在保存…' : '保存并立即生效'}
            </button>
            {config?.configured && (
              <button type="button" className="button" disabled={saving} onClick={handleClearKey}>
                清除密钥
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
