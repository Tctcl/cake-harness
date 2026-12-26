import { useState, type FormEvent } from 'react';
import type { InstanceInfo, UserPublic } from '@cake/shared';
import {
  ApiError,
  bootstrapAdmin,
  joinWithInvite,
  login,
  resetPasswordWithToken,
} from '../api/client.ts';
import { BrandMark } from './BrandMark.tsx';

export interface AuthScreenProps {
  needsBootstrap: boolean;
  bootstrapTokenRequired?: boolean | undefined;
  initialInviteToken: string | null;
  initialResetToken?: string | null | undefined;
  instanceInfo?: InstanceInfo | null | undefined;
  onAuthenticated: (user: UserPublic) => void;
}

type AuthMode = 'bootstrap' | 'login' | 'invite' | 'reset';

function extractInviteToken(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    const param = parsed.searchParams.get('invite');
    if (param) {
      return param.trim();
    }
  } catch {
    // Not a full URL; treat as raw token or query snippet.
  }
  const match = /[?&]invite=([^&]+)/.exec(trimmed);
  if (match && match[1]) {
    return decodeURIComponent(match[1]).trim();
  }
  return trimmed;
}

function extractResetToken(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    const param = parsed.searchParams.get('reset');
    if (param) {
      return param.trim();
    }
  } catch {
    // Not a full URL; treat as raw token or query snippet.
  }
  const match = /[?&]reset=([^&]+)/.exec(trimmed);
  if (match && match[1]) {
    return decodeURIComponent(match[1]).trim();
  }
  return trimmed;
}

export function AuthScreen({
  needsBootstrap,
  bootstrapTokenRequired = false,
  initialInviteToken,
  initialResetToken = null,
  instanceInfo = null,
  onAuthenticated,
}: AuthScreenProps) {
  const [mode, setMode] = useState<AuthMode>(() => {
    if (needsBootstrap) return 'bootstrap';
    if (initialResetToken) return 'reset';
    if (initialInviteToken) return 'invite';
    return 'login';
  });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [bootstrapToken, setBootstrapToken] = useState('');
  const [inviteInput, setInviteInput] = useState(initialInviteToken ?? '');
  const [showRawInviteInput, setShowRawInviteInput] = useState(!initialInviteToken);
  const [resetInput, setResetInput] = useState(initialResetToken ?? '');
  const [showRawResetInput, setShowRawResetInput] = useState(!initialResetToken);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const hubName = instanceInfo?.name?.trim() || 'Cake';

  const heading =
    mode === 'bootstrap'
      ? 'Create admin account'
      : mode === 'invite'
        ? `Join ${hubName}`
        : mode === 'reset'
          ? 'Reset your password'
          : 'Sign in';

  const subtitle =
    mode === 'bootstrap'
      ? `First-time setup for ${hubName}.`
      : mode === 'invite'
        ? 'Pick a username and password to get started.'
        : mode === 'reset'
          ? 'Choose a new password for your account.'
          : `${hubName} is invite-only. Sign in to continue.`;

  const showPasswordHint = mode !== 'login';

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (mode === 'reset') {
      const token = extractResetToken(resetInput);
      if (!token) {
        setError('Enter a valid password reset token or link.');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await resetPasswordWithToken(token, password);
        if (window.location.search.includes('reset=')) {
          const url = new URL(window.location.href);
          url.searchParams.delete('reset');
          window.history.replaceState({}, '', url.pathname + url.search);
        }
        if (res.user) {
          onAuthenticated(res.user);
        } else {
          setPassword('');
          setMode('login');
          setNotice('Password updated. Sign in with your new password.');
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not reach the Cake Hub.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError('Enter a username and password.');
      return;
    }
    if ((mode === 'bootstrap' || mode === 'invite') && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'bootstrap') {
        const trimmedToken = bootstrapToken.trim();
        if (bootstrapTokenRequired && !trimmedToken) {
          setError('Enter the first-run setup token from your Hub env or startup logs.');
          return;
        }
        const res = await bootstrapAdmin({
          username: trimmedUser,
          password,
          ...(trimmedToken ? { bootstrapToken: trimmedToken } : {}),
        });
        onAuthenticated(res.user);
      } else if (mode === 'invite') {
        const token = extractInviteToken(inviteInput);
        if (!token) {
          setError('Enter a valid invite token or link.');
          return;
        }
        const res = await joinWithInvite({ token, username: trimmedUser, password });
        if (window.location.search.includes('invite=')) {
          const url = new URL(window.location.href);
          url.searchParams.delete('invite');
          window.history.replaceState({}, '', url.pathname + url.search);
        }
        onAuthenticated(res.user);
      } else {
        const res = await login({ username: trimmedUser, password });
        onAuthenticated(res.user);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not reach the Cake Hub.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-page">
      <div className="auth-card">
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <BrandMark />
        </div>

        <form className="auth-box" onSubmit={(e) => void handleSubmit(e)}>
          <div>
            <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600 }}>{heading}</h1>
            <p className="settings-row__desc" style={{ margin: '4px 0 0' }}>
              {subtitle}
            </p>
          </div>

          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          {notice && (
            <div className="auth-notice" role="status">
              {notice}
            </div>
          )}

          {mode === 'bootstrap' && bootstrapTokenRequired && (
            <label className="auth-field">
              <span className="auth-field__label">Setup token</span>
              <input
                type="password"
                className="cake-input cake-mono"
                autoComplete="off"
                placeholder="CAKE_BOOTSTRAP_TOKEN from server env or logs"
                value={bootstrapToken}
                onChange={(e) => setBootstrapToken(e.target.value)}
                required
              />
            </label>
          )}

          {mode === 'invite' && (
            showRawInviteInput ? (
              <label className="auth-field">
                <span className="auth-field__label">Invite link or token</span>
                <input
                  type="text"
                  className="cake-input cake-mono"
                  autoComplete="off"
                  placeholder="Paste invite link or token"
                  value={inviteInput}
                  onChange={(e) => setInviteInput(e.target.value)}
                  required
                />
              </label>
            ) : (
              <div className="auth-token-pill-row">
                <span className="auth-token-pill">Using invite link</span>
                <button
                  type="button"
                  className="auth-token-pill__edit"
                  onClick={() => setShowRawInviteInput(true)}
                >
                  Change
                </button>
              </div>
            )
          )}

          {mode === 'reset' && (
            showRawResetInput ? (
              <label className="auth-field">
                <span className="auth-field__label">Reset link or token</span>
                <input
                  type="text"
                  className="cake-input cake-mono"
                  autoComplete="off"
                  placeholder="Paste reset link or token"
                  value={resetInput}
                  onChange={(e) => setResetInput(e.target.value)}
                  required
                />
              </label>
            ) : (
              <div className="auth-token-pill-row">
                <span className="auth-token-pill">Using password reset link</span>
                <button
                  type="button"
                  className="auth-token-pill__edit"
                  onClick={() => setShowRawResetInput(true)}
                >
                  Change
                </button>
              </div>
            )
          )}

          {mode !== 'reset' && (
            <label className="auth-field">
              <span className="auth-field__label">Username</span>
              <input
                type="text"
                className="cake-input"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
            </label>
          )}

          <label className="auth-field">
            <span className="auth-field__label">
              {mode === 'reset' ? 'New password' : 'Password'}
            </span>
            <div className="auth-password-wrap">
              <input
                type={showPassword ? 'text' : 'password'}
                className="cake-input auth-password-wrap__input"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                minLength={showPasswordHint ? 8 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className="auth-password-toggle"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            {showPasswordHint && (
              <span className="auth-field__hint">At least 8 characters</span>
            )}
          </label>

          <button
            type="submit"
            className="cake-btn cake-btn--primary"
            disabled={submitting}
            style={{ width: '100%' }}
          >
            {submitting
              ? 'Working…'
              : mode === 'bootstrap'
                ? 'Create admin account'
                : mode === 'invite'
                  ? 'Join Hub'
                  : mode === 'reset'
                    ? 'Set new password'
                    : 'Sign in'}
          </button>

          {!needsBootstrap && (
            <div style={{ display: 'flex', justifyContent: 'center', paddingTop: '4px' }}>
              {mode === 'login' ? (
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  style={{ border: 0, color: 'var(--cake-ink-muted)' }}
                  onClick={() => {
                    setError(null);
                    setNotice(null);
                    setShowRawInviteInput(true);
                    setMode('invite');
                  }}
                >
                  Have an invite link?
                </button>
              ) : (
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  style={{ border: 0, color: 'var(--cake-ink-muted)' }}
                  onClick={() => {
                    setError(null);
                    setNotice(null);
                    setMode('login');
                  }}
                >
                  Sign in instead
                </button>
              )}
            </div>
          )}
        </form>
      </div>
    </main>
  );
}
