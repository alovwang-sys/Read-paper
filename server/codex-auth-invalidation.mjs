// Ported and adapted from makecindy/cindy (apps/desktop/src/main/maker-host/codex-auth-invalidation.ts,
// apps/desktop/src/main/maker-host/codex-auth-identity.ts &
// apps/desktop/src/main/maker-host/codex-local-auth-state.ts @ f6ca9a46),
// licensed under Apache-2.0 (Copyright 2026 XD Inc.). Modified for Papertrail single-user ESM server.

import { createHash } from 'node:crypto';
import fs, { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { formatCodexPlanLabel } from './subscription-plan-label.mjs';

export const CODEX_USER_DISCONNECT_REASON = 'user_disconnected';

export function codexAccountDisplayKey(email, workspaceId) {
  if (typeof email !== 'string' || !email.trim() || typeof workspaceId !== 'string' || !workspaceId.trim()) {
    return undefined;
  }
  return createHash('sha256')
    .update(JSON.stringify(['openai', email.trim().toLowerCase(), workspaceId]))
    .digest('hex');
}

export function readChatgptIdTokenClaims(idToken) {
  try {
    if (typeof idToken !== 'string') return null;
    const part = idToken.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf-8'));
  } catch {
    return null;
  }
}

export function codexWorkspaceIdFromTokens(tokens) {
  if (typeof tokens?.account_id === 'string' && tokens.account_id.length > 0) {
    return tokens.account_id;
  }
  const claims = typeof tokens?.id_token === 'string' ? readChatgptIdTokenClaims(tokens.id_token) : null;
  const nested = claims?.['https://api.openai.com/auth']?.chatgpt_account_id;
  if (typeof nested === 'string' && nested.length > 0) return nested;
  const topLevel = claims?.chatgpt_account_id;
  return typeof topLevel === 'string' && topLevel.length > 0 ? topLevel : null;
}

export function codexPlanTypeFromTokens(tokens) {
  for (const rawToken of [tokens?.id_token, tokens?.access_token]) {
    if (typeof rawToken !== 'string' || !rawToken) continue;
    const claims = readChatgptIdTokenClaims(rawToken);
    if (!claims || typeof claims !== 'object') continue;
    const nested = claims['https://api.openai.com/auth']?.chatgpt_plan_type;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
    const topLevel = claims.chatgpt_plan_type;
    if (typeof topLevel === 'string' && topLevel.trim()) return topLevel.trim();
  }
  return null;
}

export function parseCodexAccountIdentity(raw) {
  try {
    const value = JSON.parse(raw);
    if (typeof value?.tokens?.access_token !== 'string' || !value.tokens.access_token) return null;
    const jwt = value.tokens.id_token ?? value.tokens.access_token;
    const part = jwt.split('.')[1];
    if (!part) return null;
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    const account =
      value.tokens.account_id ?? claims['https://api.openai.com/auth']?.chatgpt_account_id;
    const subject = claims.sub;
    if (typeof account !== 'string' || typeof subject !== 'string') return null;
    return {
      principal: createHash('sha256').update(`${subject}\0${account}`).digest('hex'),
      label:
        typeof claims.email === 'string'
          ? claims.email
          : typeof claims.name === 'string'
            ? claims.name
            : 'ChatGPT',
    };
  } catch {
    return null;
  }
}

export function getCodexAuthInvalidationMarkerPath(codexHome) {
  return path.join(codexHome, 'auth-invalidated-system.json');
}

export function inspectCodexAuthInvalidationMarkerPresence(codexHome) {
  try {
    fs.lstatSync(getCodexAuthInvalidationMarkerPath(codexHome), { bigint: true });
    return 'present';
  } catch (error) {
    return error?.code === 'ENOENT' ? 'absent' : 'unknown';
  }
}

export function readInvalidatedSystemCodexAuthMarker(codexHome) {
  const file = getCodexAuthInvalidationMarkerPath(codexHome);
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const hasLocalFingerprint =
      parsed.localDev !== undefined ||
      parsed.localIno !== undefined ||
      parsed.localSize !== undefined ||
      parsed.localMtimeMs !== undefined ||
      parsed.localSha256 !== undefined;
    const validLocalFingerprint =
      !hasLocalFingerprint ||
      (typeof parsed.localDev === 'number' &&
        typeof parsed.localIno === 'number' &&
        typeof parsed.localSize === 'number' &&
        typeof parsed.localMtimeMs === 'number' &&
        (parsed.localSha256 === undefined || typeof parsed.localSha256 === 'string'));
    const validDurableDisconnect =
      parsed.durableDisconnect === undefined || typeof parsed.durableDisconnect === 'boolean';
    const validUnprovenCredentialAttribution =
      parsed.unprovenCredentialAttribution === undefined ||
      parsed.unprovenCredentialAttribution === true;
    const validCredentialScope =
      parsed.credentialScope === undefined ||
      parsed.credentialScope === 'system-shared' ||
      parsed.credentialScope === 'instance-isolated' ||
      parsed.credentialScope === 'unknown';
    if (
      typeof parsed.reason === 'string' &&
      validDurableDisconnect &&
      validUnprovenCredentialAttribution &&
      validCredentialScope &&
      typeof parsed.dev === 'number' &&
      typeof parsed.ino === 'number' &&
      typeof parsed.size === 'number' &&
      typeof parsed.mtimeMs === 'number' &&
      (parsed.sha256 === undefined || typeof parsed.sha256 === 'string') &&
      validLocalFingerprint
    ) {
      return parsed;
    }
  } catch {
  }
  try {
    fs.unlinkSync(file);
  } catch {
  }
  return null;
}

export function isDurableDisconnectMarker(marker) {
  return marker.reason === CODEX_USER_DISCONNECT_REASON || marker.durableDisconnect === true;
}

export function currentCodexAuthFileFingerprint(authPath) {
  try {
    const stat = fs.statSync(authPath);
    const bytes = fs.readFileSync(authPath);
    return {
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  } catch {
    return null;
  }
}

export function currentCodexAuthMarker(authPath, reason, credentialScope) {
  const fingerprint = currentCodexAuthFileFingerprint(authPath);
  if (!fingerprint) return null;
  return { reason, ...(credentialScope ? { credentialScope } : {}), ...fingerprint };
}

export function currentSystemCodexAuthMarker(systemAuthPath, reason, credentialScope) {
  const fingerprint = currentCodexAuthFileFingerprint(systemAuthPath);
  if (!fingerprint) return null;
  return { reason, ...(credentialScope ? { credentialScope } : {}), ...fingerprint };
}

function persistInvalidatedSystemCodexAuthMarker(codexHome, marker) {
  const file = getCodexAuthInvalidationMarkerPath(codexHome);
  const tempFile = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tempFile, JSON.stringify(marker, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tempFile, file);
    return true;
  } catch {
    try {
      fs.unlinkSync(tempFile);
    } catch {
    }
    return false;
  }
}

export function writeUnprovenCodexAuthSuppressionMarker(
  codexHome,
  systemAuthPath,
  localAuthPath,
  reason,
  credentialScope,
) {
  const previous = readInvalidatedSystemCodexAuthMarker(codexHome);
  if (previous && isDurableDisconnectMarker(previous)) return false;
  const baseline =
    currentCodexAuthFileFingerprint(localAuthPath) ??
    currentCodexAuthFileFingerprint(systemAuthPath);
  if (!baseline) return false;
  return persistInvalidatedSystemCodexAuthMarker(codexHome, {
    reason,
    credentialScope,
    unprovenCredentialAttribution: true,
    ...baseline,
  });
}

function fileMatchesInvalidatedMarker(marker, authPath) {
  try {
    const stat = fs.statSync(authPath);
    if (marker.sha256) {
      const bytes = fs.readFileSync(authPath);
      return createHash('sha256').update(bytes).digest('hex') === marker.sha256;
    }
    return (
      stat.dev === marker.dev &&
      stat.ino === marker.ino &&
      stat.size === marker.size &&
      stat.mtimeMs === marker.mtimeMs
    );
  } catch {
    return false;
  }
}

function localFileMatchesInvalidatedMarker(marker, localAuthPath) {
  if (marker.localSha256) {
    return currentCodexAuthFileFingerprint(localAuthPath)?.sha256 === marker.localSha256;
  }
  if (
    marker.localDev == null ||
    marker.localIno == null ||
    marker.localSize == null ||
    marker.localMtimeMs == null
  ) {
    return false;
  }
  try {
    const stat = fs.statSync(localAuthPath);
    return (
      stat.dev === marker.localDev &&
      stat.ino === marker.localIno &&
      stat.size === marker.localSize &&
      stat.mtimeMs === marker.localMtimeMs
    );
  } catch {
    return false;
  }
}

export function markerMatchesCurrentSystemCodexAuth(marker, systemAuthPath) {
  if (isDurableDisconnectMarker(marker)) return true;
  const current = currentSystemCodexAuthMarker(systemAuthPath, marker.reason);
  return Boolean(
    current &&
    (marker.sha256
      ? current.sha256 === marker.sha256
      : current.dev === marker.dev &&
        current.ino === marker.ino &&
        current.size === marker.size &&
        current.mtimeMs === marker.mtimeMs),
  );
}

export function getActiveInvalidatedSystemCodexAuthMarker(codexHome, systemAuthPath, localAuthPath) {
  const marker = readInvalidatedSystemCodexAuthMarker(codexHome);
  if (!marker) return null;
  if (marker.unprovenCredentialAttribution) {
    const baselinePath =
      marker.credentialScope === 'system-shared' ? systemAuthPath : localAuthPath;
    if (!baselinePath || currentCodexAuthFileFingerprint(baselinePath) === null) return marker;
    return fileMatchesInvalidatedMarker(marker, baselinePath) ? marker : null;
  }
  if (marker.credentialScope === 'instance-isolated' || marker.credentialScope === 'unknown') {
    return marker;
  }
  if (
    marker.credentialScope === 'system-shared' &&
    currentCodexAuthFileFingerprint(systemAuthPath) === null
  ) {
    return marker;
  }
  if (markerMatchesCurrentSystemCodexAuth(marker, systemAuthPath)) return marker;
  return null;
}

export function writeInvalidatedSystemCodexAuthMarker(
  codexHome,
  systemAuthPath,
  reason,
  localAuthPath,
  credentialScope,
  invalidatedFingerprint,
) {
  const previous = readInvalidatedSystemCodexAuthMarker(codexHome);
  const durableDisconnect =
    reason === CODEX_USER_DISCONNECT_REASON ||
    (previous !== null && isDurableDisconnectMarker(previous));
  const localFingerprint = localAuthPath ? currentCodexAuthFileFingerprint(localAuthPath) : null;
  const sharedInvalidatedCredential =
    credentialScope === 'system-shared' && (invalidatedFingerprint ?? localFingerprint)
      ? {
          reason,
          credentialScope,
          ...(invalidatedFingerprint ?? localFingerprint),
        }
      : null;
  const marker =
    sharedInvalidatedCredential ??
    currentSystemCodexAuthMarker(systemAuthPath, reason, credentialScope) ??
    (durableDisconnect
      ? {
          reason,
          ...(credentialScope ? { credentialScope } : {}),
          dev: 0,
          ino: 0,
          size: 0,
          mtimeMs: 0,
        }
      : credentialScope === 'instance-isolated' || credentialScope === 'unknown'
        ? {
            reason,
            credentialScope,
            dev: 0,
            ino: 0,
            size: 0,
            mtimeMs: 0,
          }
        : null);
  if (!marker) return false;
  if (durableDisconnect) marker.durableDisconnect = true;
  const invalidatedLocalFingerprint = invalidatedFingerprint ?? localFingerprint;
  if (invalidatedLocalFingerprint) {
    marker.localDev = invalidatedLocalFingerprint.dev;
    marker.localIno = invalidatedLocalFingerprint.ino;
    marker.localSize = invalidatedLocalFingerprint.size;
    marker.localMtimeMs = invalidatedLocalFingerprint.mtimeMs;
    marker.localSha256 = invalidatedLocalFingerprint.sha256;
  }
  return persistInvalidatedSystemCodexAuthMarker(codexHome, marker);
}

export function updateInvalidatedSystemCodexAuthMarkerCredentialScope(codexHome, credentialScope) {
  const marker = readInvalidatedSystemCodexAuthMarker(codexHome);
  if (!marker) return false;
  return persistInvalidatedSystemCodexAuthMarker(codexHome, { ...marker, credentialScope });
}

export function shouldSuppressLocalCodexAuth(codexHome, localAuthPath) {
  const marker = readInvalidatedSystemCodexAuthMarker(codexHome);
  return Boolean(
    marker &&
    (localFileMatchesInvalidatedMarker(marker, localAuthPath) ||
      fileMatchesInvalidatedMarker(marker, localAuthPath)),
  );
}

export function clearInvalidatedSystemCodexAuthMarker(codexHome) {
  try {
    fs.unlinkSync(getCodexAuthInvalidationMarkerPath(codexHome));
    return true;
  } catch (err) {
    return err?.code === 'ENOENT';
  }
}

export function settleInvalidationMarkerAfterLogin(codexHome, systemAuthPath, localAuthPath) {
  const marker = readInvalidatedSystemCodexAuthMarker(codexHome);
  if (marker?.credentialScope === 'instance-isolated' || marker?.credentialScope === 'unknown') {
    return { keepSuppressed: true };
  }
  return {
    keepSuppressed:
      getActiveInvalidatedSystemCodexAuthMarker(codexHome, systemAuthPath, localAuthPath) != null,
  };
}

export function restoreInvalidationStateOnStartup(codexHome, systemAuthPath, localAuthPath) {
  const persistedMarker = readInvalidatedSystemCodexAuthMarker(codexHome);
  if (!persistedMarker) {
    return { suppressReconcile: false, invalidatedReason: null };
  }
  const marker = getActiveInvalidatedSystemCodexAuthMarker(
    codexHome,
    systemAuthPath,
    localAuthPath,
  );
  if (!marker) {
    return {
      suppressReconcile: false,
      invalidatedReason: null,
      ...(persistedMarker.credentialScope ? { credentialScope: persistedMarker.credentialScope } : {}),
      ...(isDurableDisconnectMarker(persistedMarker)
        ? {}
        : { recoveryRequiredReason: persistedMarker.reason }),
    };
  }
  const localExists = fs.existsSync(localAuthPath);
  const hasReplacementLocalCredential =
    localExists &&
    !fileMatchesInvalidatedMarker(marker, localAuthPath) &&
    !localFileMatchesInvalidatedMarker(marker, localAuthPath);
  const recoveryRequiredReason =
    !isDurableDisconnectMarker(marker) && hasReplacementLocalCredential ? marker.reason : undefined;
  return {
    suppressReconcile: true,
    ...(marker.credentialScope ? { credentialScope: marker.credentialScope } : {}),
    ...(recoveryRequiredReason ? { recoveryRequiredReason } : {}),
    invalidatedReason:
      marker.reason === CODEX_USER_DISCONNECT_REASON
        ? null
        : hasReplacementLocalCredential
          ? null
          : marker.reason,
  };
}

async function readLocalAuth(codexHome, { detached = false, includeAccountKey = false, ignoreSuppression = false } = {}) {
  if (detached) return { authenticated: false };
  const authPath = path.join(codexHome, 'auth.json');
  if (!existsSync(authPath)) return { authenticated: false };
  if (!ignoreSuppression && shouldSuppressLocalCodexAuth(codexHome, authPath)) {
    return { authenticated: false };
  }
  try {
    const raw = await fsp.readFile(authPath, 'utf-8');
    const obj = JSON.parse(raw);
    const identity = typeof obj?.account?.email === 'string' && obj.account.email.trim()
      ? obj.account.email.trim()
      : parseCodexAccountIdentity(raw)?.label;
    const expiresAt = typeof obj?.expires_at === 'number' ? obj.expires_at : undefined;
    const hasOAuthToken =
      typeof obj?.tokens?.access_token === 'string' && obj.tokens.access_token.length > 0;
    const hasApiKey =
      typeof obj?.OPENAI_API_KEY === 'string' && obj.OPENAI_API_KEY.trim().length > 0;
    const planType = hasOAuthToken ? codexPlanTypeFromTokens(obj.tokens) : null;
    const plan = planType ? formatCodexPlanLabel(planType) : undefined;
    const workspace = includeAccountKey && hasOAuthToken ? codexWorkspaceIdFromTokens(obj.tokens) : null;
    const accountKey = identity && workspace ? codexAccountDisplayKey(identity, workspace) : undefined;
    if (hasOAuthToken) {
      return {
        authenticated: true,
        ...(identity ? { identity } : {}),
        ...(plan ? { plan } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        authSource: 'oauth',
        ...(accountKey ? { accountKey } : {}),
      };
    }
    if (hasApiKey) {
      return {
        authenticated: true,
        ...(identity ? { identity } : {}),
        authSource: 'api-key',
      };
    }
    return { authenticated: false };
  } catch {
    return { authenticated: false, errorReason: 'auth_parse_failed' };
  }
}

export function readCodexLocalAuthState(codexHome, detached = false) {
  return readLocalAuth(codexHome, { detached, includeAccountKey: false, ignoreSuppression: false });
}

export function readCodexLocalAuthPreview(codexHome) {
  return readLocalAuth(codexHome, { detached: false, includeAccountKey: true, ignoreSuppression: true });
}
