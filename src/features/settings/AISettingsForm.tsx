import { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, Sparkles } from 'lucide-react';
import { getAIConfig, saveAIConfig, type AIConfig } from '../../services/ai';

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
