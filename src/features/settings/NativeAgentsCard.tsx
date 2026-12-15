import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, FolderSearch, LogIn, RefreshCw, ShieldCheck, Unplug, X } from 'lucide-react';
import type { AgentConnection, ExternalAgentProfile } from '../../domain/types';
import {
  AGENTS_CHANGED_EVENT,
  agentAccountSummary,
  agentLoginErrorMessage,
  agentScopeLabel,
  attachAgentProfile,
  cancelAgentLogin,
  disconnectAgent,
  getAgents,
  loginAgent,
  refreshAgents,
  scanAgentProfiles,
  type AgentLoginMode,
  type AgentLoginProgress,
} from '../../services/agents';
import { agentStateLabel } from '../ai/AgentPicker';

type LoginState = {
  id: 'codex' | 'claude';
  mode: AgentLoginMode;
  progress?: AgentLoginProgress;
};

export function NativeAgentsCard() {
  const [agents, setAgents] = useState<AgentConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [offline, setOffline] = useState(false);
  const [busyId, setBusyId] = useState<'codex' | 'claude' | null>(null);
  const [loginState, setLoginState] = useState<LoginState | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [openProfilesId, setOpenProfilesId] = useState<'codex' | 'claude' | null>(null);
  const [profilesByAgent, setProfilesByAgent] = useState<Partial<Record<'codex' | 'claude', ExternalAgentProfile[]>>>({});
  const [scanningProfilesId, setScanningProfilesId] = useState<'codex' | 'claude' | null>(null);
  const [customDirectory, setCustomDirectory] = useState('');
  const [profileError, setProfileError] = useState('');

  async function load(force = false) {
    if (force) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const list = force ? await refreshAgents() : await getAgents();
      setAgents(list);
      setOffline(false);
    } catch {
      setOffline(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void load(false);
    const onChanged = () => { void load(false); };
    window.addEventListener(AGENTS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(AGENTS_CHANGED_EVENT, onChanged);
  }, []);

  async function handleLogin(id: 'codex' | 'claude', mode: AgentLoginMode) {
    setError('');
    setStatusMessage('');
    setCopiedCode(false);
    setBusyId(id);
    setLoginState({ id, mode });
    try {
      const result = await loginAgent(id, mode, (progress) => {
        setLoginState((current) => (current?.id === id ? { ...current, progress } : current));
      });
      if (result.agent) {
        setAgents((prev) => prev.map((item) => (item.id === id ? result.agent! : item)));
      } else {
        await load(true);
      }
      if (result.ok) {
        const summary = agentAccountSummary(result.agent?.account);
        setStatusMessage(`已接入 ${result.agent?.name ?? id}${summary ? `（${summary}）` : ''}。`);
      } else {
        setError(agentLoginErrorMessage(result.reason));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '登录失败，请重试。');
    } finally {
      setBusyId(null);
      setLoginState(null);
    }
  }

  async function handleCancel(id: 'codex' | 'claude') {
    await cancelAgentLogin(id);
  }

  async function handleDisconnect(id: 'codex' | 'claude') {
    setError('');
    setStatusMessage('');
    setBusyId(id);
    try {
      const updated = await disconnectAgent(id);
      setAgents((prev) => prev.map((item) => (item.id === id ? updated : item)));
      setStatusMessage(`已断开 ${updated.name} 在本应用内的连接，终端原登录凭据未受影响。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '断开连接失败，请重试。');
    } finally {
      setBusyId(null);
    }
  }

  async function scanProfilesFor(id: 'codex' | 'claude') {
    setScanningProfilesId(id);
    setProfileError('');
    try {
      const profiles = await scanAgentProfiles(id);
      setProfilesByAgent((prev) => ({ ...prev, [id]: profiles }));
    } catch (caught) {
      setProfileError(caught instanceof Error ? caught.message : '扫描本机账号目录失败，请重试。');
    } finally {
      setScanningProfilesId(null);
    }
  }

  function handleToggleProfiles(id: 'codex' | 'claude') {
    if (openProfilesId === id) {
      setOpenProfilesId(null);
      setProfileError('');
      return;
    }
    setOpenProfilesId(id);
    setCustomDirectory('');
    setProfileError('');
    void scanProfilesFor(id);
  }

  async function handleAttachProfile(id: 'codex' | 'claude', target: { receipt?: string; directory?: string }) {
    setError('');
    setProfileError('');
    setStatusMessage('');
    setBusyId(id);
    try {
      const updated = await attachAgentProfile(id, target);
      setAgents((prev) => prev.map((item) => (item.id === id ? updated : item)));
      const label = updated.account?.profileLabel || (updated.account?.credentialScope === 'system-shared' ? '默认目录' : '');
      const summary = agentAccountSummary(updated.account);
      setStatusMessage(
        `已切换 ${updated.name} 账号目录${label ? `（${label}）` : ''}${summary ? ` · ${summary}` : ''}，原有终端凭据未受影响。`,
      );
      setCustomDirectory('');
      await scanProfilesFor(id);
    } catch (caught) {
      setProfileError(caught instanceof Error ? caught.message : '切换账号目录失败，请重新扫描后重试。');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="ai-settings-card native-agents-card" aria-label="本机 Agent 订阅连接">
      <div className="ai-settings-head">
        <div>
          <h3>
            <ShieldCheck size={15} />
            本机 Agent 订阅
          </h3>
          <p className="muted">
            {offline
              ? '本地 AI 服务未启动。启动后会自动识别本机已登录的 Codex、Claude Code 与 OpenCode 订阅。'
              : '自动识别本机已登录的 CLI 订阅；在本应用断开不会删除你的终端登录凭据。'}
          </p>
        </div>
        <button
          type="button"
          className="button"
          disabled={loading || refreshing || busyId !== null}
          onClick={() => void load(true)}
        >
          <RefreshCw size={12} />
          {refreshing ? '检测中…' : '重新检测'}
        </button>
      </div>

      {loading && <p className="muted" role="status">正在检测本机 Agent 工具与订阅状态…</p>}
      {!loading && !offline && (
        <div className="native-agents-list">
          {agents.map((agent) => {
            const supportsAuth = agent.id === 'codex' || agent.id === 'claude';
            const isLoggingIn = (loginState?.id === agent.id) || agent.loginInProgress === true;
            const isBusy = busyId === agent.id;
            const accountText = agentAccountSummary(agent.account);
            const scopeText = agentScopeLabel(agent.account);
            const detectedText = agentAccountSummary(agent.detectedSystemAccount);
            const progress = loginState?.id === agent.id ? loginState.progress : undefined;

            return (
              <article key={agent.id} className="native-agent-row" data-agent-id={agent.id}>
                <div className="native-agent-row-head">
                  <div className="native-agent-title">
                    <strong>{agent.name}</strong>
                    <span className={`native-agent-badge ${agent.state === 'ready' ? 'is-ready' : ''}`}>
                      {agentStateLabel[agent.state]}
                    </span>
                    {scopeText && agent.state === 'ready' && (
                      <span className="native-agent-scope">{scopeText}</span>
                    )}
                    {agent.version && <small className="native-agent-version">{agent.version}</small>}
                  </div>

                  <div className="native-agent-actions">
                    {supportsAuth && isLoggingIn && (
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => void handleCancel(agent.id as 'codex' | 'claude')}
                      >
                        <X size={12} />
                        取消登录
                      </button>
                    )}

                    {supportsAuth && !isLoggingIn && agent.state !== 'not-installed' && (
                      <button
                        type="button"
                        className="text-button"
                        aria-expanded={openProfilesId === agent.id}
                        disabled={busyId !== null}
                        onClick={() => handleToggleProfiles(agent.id as 'codex' | 'claude')}
                      >
                        <FolderSearch size={12} />
                        多目录账号
                      </button>
                    )}

                    {supportsAuth && !isLoggingIn && agent.state === 'ready' && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={isBusy}
                        onClick={() => void handleDisconnect(agent.id as 'codex' | 'claude')}
                      >
                        <Unplug size={12} />
                        断开连接
                      </button>
                    )}

                    {supportsAuth && !isLoggingIn && agent.state === 'needs-auth' && agent.disconnected && agent.detectedSystemAccount && (
                      <button
                        type="button"
                        className="button primary"
                        disabled={busyId !== null}
                        onClick={() => void handleLogin(agent.id as 'codex' | 'claude', 'local')}
                      >
                        <LogIn size={12} />
                        接入本机订阅
                      </button>
                    )}

                    {supportsAuth && !isLoggingIn && agent.state === 'needs-auth' && (
                      <button
                        type="button"
                        className={agent.disconnected && agent.detectedSystemAccount ? 'button' : 'button primary'}
                        disabled={busyId !== null}
                        onClick={() => void handleLogin(agent.id as 'codex' | 'claude', 'browser')}
                      >
                        <LogIn size={12} />
                        {agent.disconnected && agent.detectedSystemAccount ? '登录其他账号' : '一键登录'}
                      </button>
                    )}

                    {agent.id === 'codex' && !isLoggingIn && agent.state === 'needs-auth' && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={busyId !== null}
                        onClick={() => void handleLogin('codex', 'device-code')}
                      >
                        设备码登录
                      </button>
                    )}

                    {agent.state === 'not-installed' && agent.installation && (
                      <a
                        className="text-button"
                        href={agent.installation.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink size={12} />
                        安装说明
                      </a>
                    )}
                  </div>
                </div>

                {accountText && agent.state === 'ready' && (
                  <p className="native-agent-account">{accountText}</p>
                )}

                {agent.state === 'needs-auth' && agent.disconnected && detectedText && (
                  <p className="native-agent-account">
                    检测到本机订阅：{detectedText}（当前已在本应用内断开）
                  </p>
                )}

                {isLoggingIn && (
                  <div className="native-agent-login-progress" role="status">
                    <span>
                      {loginState?.mode === 'device-code'
                        ? '正在等待设备码授权完成…'
                        : '正在打开浏览器完成账号授权，完成后将自动接入…'}
                    </span>
                    {progress?.userCode && (
                      <div className="native-agent-device-code">
                        <code>{progress.userCode}</code>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => {
                            void navigator.clipboard.writeText(progress.userCode!).then(() => setCopiedCode(true)).catch(() => {});
                          }}
                        >
                          <Copy size={12} />
                          {copiedCode ? '已复制验证码' : '复制验证码'}
                        </button>
                      </div>
                    )}
                    {progress?.verificationUrl && (
                      <a
                        className="text-button"
                        href={progress.verificationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink size={12} />
                        打开授权页面
                      </a>
                    )}
                  </div>
                )}

                {agent.detail && !isLoggingIn && (
                  <p className="native-agent-detail">{agent.detail}</p>
                )}

                {supportsAuth && openProfilesId === agent.id && (
                  <div className="native-agent-profiles" aria-label={`${agent.name} 多目录账号列表`}>
                    <div className="native-agent-profiles-head">
                      <span>
                        本机 {agent.id === 'codex' ? '~/.codex*' : '~/.claude*'} 账号目录
                      </span>
                      <div className="native-agent-profiles-head-actions">
                        <button
                          type="button"
                          className="text-button"
                          disabled={scanningProfilesId === agent.id || busyId !== null}
                          onClick={() => void scanProfilesFor(agent.id as 'codex' | 'claude')}
                        >
                          <RefreshCw size={11} />
                          {scanningProfilesId === agent.id ? '扫描中…' : '重新扫描'}
                        </button>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => {
                            setOpenProfilesId(null);
                            setProfileError('');
                          }}
                        >
                          收起
                        </button>
                      </div>
                    </div>

                    {scanningProfilesId === agent.id && (
                      <p className="native-agent-detail" role="status">
                        正在扫描本机已登录的 {agent.name} 配置目录…
                      </p>
                    )}

                    {scanningProfilesId !== agent.id && (profilesByAgent[agent.id as 'codex' | 'claude']?.length ?? 0) > 0 && (
                      <ul className="native-agent-profiles-list">
                        {(profilesByAgent[agent.id as 'codex' | 'claude'] ?? []).map((profile) => {
                          const profileSummary = agentAccountSummary(profile);
                          return (
                            <li key={profile.directory} className="native-agent-profile-item">
                              <div className="native-agent-profile-meta">
                                <div className="native-agent-profile-title">
                                  <strong>{profile.label}</strong>
                                  {profile.isDefault && <span className="native-agent-scope">默认目录</span>}
                                  {profileSummary && <span className="native-agent-profile-identity">{profileSummary}</span>}
                                </div>
                                <code className="native-agent-profile-path" title={profile.directory}>
                                  {profile.directory}
                                </code>
                              </div>
                              {profile.isActive ? (
                                <span className="native-agent-badge is-ready">当前使用</span>
                              ) : (
                                <button
                                  type="button"
                                  className="button"
                                  disabled={busyId !== null}
                                  onClick={() =>
                                    void handleAttachProfile(agent.id as 'codex' | 'claude', { receipt: profile.receipt })
                                  }
                                >
                                  切换使用
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    {scanningProfilesId !== agent.id && (profilesByAgent[agent.id as 'codex' | 'claude']?.length ?? 0) === 0 && (
                      <p className="native-agent-detail">
                        未在用户主目录发现已登录的 {agent.id === 'codex' ? '~/.codex*' : '~/.claude*'} 账号目录，可在下方手动指定绝对路径。
                      </p>
                    )}

                    <div className="native-agent-profile-manual">
                      <input
                        type="text"
                        value={customDirectory}
                        onChange={(event) => setCustomDirectory(event.target.value)}
                        placeholder={
                          agent.id === 'codex'
                            ? '手动指定目录，例如 /Users/you/.codex-work'
                            : '手动指定目录，例如 /Users/you/.claude-work'
                        }
                        aria-label={`手动指定 ${agent.name} 配置目录`}
                      />
                      <button
                        type="button"
                        className="button"
                        disabled={busyId !== null || !customDirectory.trim()}
                        onClick={() =>
                          void handleAttachProfile(agent.id as 'codex' | 'claude', {
                            directory: customDirectory.trim(),
                          })
                        }
                      >
                        使用此目录
                      </button>
                    </div>

                    {profileError && (
                      <p className="ai-error" role="alert">
                        {profileError}
                      </p>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {statusMessage && (
        <p className="ai-settings-ok" role="status">
          <Check size={14} />
          {statusMessage}
        </p>
      )}
      {error && <p className="ai-error" role="alert">{error}</p>}
    </section>
  );
}
