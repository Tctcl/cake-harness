function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export interface RecoveryPageOptions {
  currentHubUrl: string;
  unreachableUrl?: string;
  errorDescription?: string;
  mode?: 'welcome' | 'recovery';
}

const LOCAL_HUB_URL = 'http://127.0.0.1:3100';

/**
 * Builds an inline `data:text/html` welcome, recovery & Hub URL picker page styled in Cake dark espresso.
 */
export function buildRecoveryPageDataUrl(options: RecoveryPageOptions): string {
  const isWelcome = options.mode === 'welcome' && !options.unreachableUrl;
  const safeCurrentUrl = isWelcome ? '' : escapeHtml(options.currentHubUrl);
  const hasFailure = Boolean(options.unreachableUrl);
  const heading = isWelcome
    ? 'Welcome to Cake'
    : hasFailure
      ? 'Cannot reach Cake Hub'
      : 'Switch Cake Hub';
  const subtitle = isWelcome
    ? 'Enter your Cake Hub URL to get started (for example https://cake.example.com), or connect to a local Hub running on this machine.'
    : hasFailure
      ? `Could not load ${escapeHtml(options.unreachableUrl ?? options.currentHubUrl)}${
          options.errorDescription ? ` (${escapeHtml(options.errorDescription)})` : ''
        }. Start your Hub or enter a different Hub URL below.`
      : 'Enter the URL of the Cake Hub you want this desktop app to connect to.';
  const placeholder = isWelcome ? 'https://cake.example.com' : LOCAL_HUB_URL;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${heading} — Cake</title>
  <style>
    :root {
      color-scheme: dark;
      font-family: Figtree, system-ui, -apple-system, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: #161412;
      color: #f3eae0;
    }
    .card {
      width: 100%;
      max-width: 460px;
      background: #211c19;
      border: 1px solid #3a2f2a;
      border-radius: 14px;
      padding: 28px;
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.35);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #ffb84d;
      margin-bottom: 12px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #ffb84d;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 20px;
      font-weight: 600;
      line-height: 1.3;
    }
    p {
      margin: 0 0 20px;
      font-size: 14px;
      line-height: 1.5;
      color: #b5a59a;
      word-break: break-word;
    }
    label {
      display: block;
      font-size: 13px;
      font-weight: 500;
      margin-bottom: 6px;
      color: #e2d5c8;
    }
    input {
      width: 100%;
      height: 40px;
      padding: 0 12px;
      border-radius: 9px;
      border: 1px solid #3a2f2a;
      background: #161412;
      color: #f3eae0;
      font-size: 14px;
      font-family: 'Geist Mono', ui-monospace, Consolas, monospace;
      outline: none;
    }
    input:focus {
      border-color: #ffb84d;
    }
    .actions {
      display: flex;
      gap: 10px;
      margin-top: 16px;
    }
    button {
      height: 38px;
      padding: 0 16px;
      border-radius: 9px;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      border: 1px solid #3a2f2a;
      background: #2b231f;
      color: #f3eae0;
    }
    button:hover:not(:disabled) {
      background: #362c27;
    }
    button.primary {
      background: #f3eae0;
      color: #161412;
      border-color: #f3eae0;
      flex: 1;
    }
    button.primary:hover:not(:disabled) {
      opacity: 0.92;
      background: #f3eae0;
    }
    button:disabled {
      opacity: 0.6;
      cursor: default;
    }
    .status {
      margin-top: 14px;
      font-size: 13px;
      line-height: 1.45;
      color: #f2a093;
      min-height: 18px;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge"><span class="dot"></span>Cake Desktop</div>
    <h1>${heading}</h1>
    <p>${subtitle}</p>
    <form id="hub-form">
      <label for="hub-url">Hub URL</label>
      <input id="hub-url" name="hubUrl" type="url" required value="${safeCurrentUrl}" placeholder="${placeholder}" />
      <div class="actions">
        <button id="connect-btn" class="primary" type="submit">Connect</button>
        ${isWelcome ? '' : '<button id="retry-btn" type="button">Retry</button>'}
        <button id="local-btn" type="button">Use Local Hub</button>
      </div>
      <div id="status" class="status" role="status" aria-live="polite"></div>
    </form>
  </main>
  <script>
    (function () {
      const form = document.getElementById('hub-form');
      const input = document.getElementById('hub-url');
      const connectBtn = document.getElementById('connect-btn');
      const retryBtn = document.getElementById('retry-btn');
      const localBtn = document.getElementById('local-btn');
      const statusEl = document.getElementById('status');
      const initialUrl = ${JSON.stringify(options.currentHubUrl)};
      const localUrl = ${JSON.stringify(LOCAL_HUB_URL)};

      function setDisabled(disabled) {
        connectBtn.disabled = disabled;
        if (retryBtn) retryBtn.disabled = disabled;
        if (localBtn) localBtn.disabled = disabled;
      }

      async function connectTo(url) {
        if (!window.cakeDesktop || typeof window.cakeDesktop.setHubUrl !== 'function') {
          statusEl.textContent = 'Desktop bridge unavailable.';
          return;
        }
        setDisabled(true);
        statusEl.textContent = '';
        try {
          await window.cakeDesktop.setHubUrl(url);
        } catch (err) {
          statusEl.textContent = err && err.message ? err.message : 'Could not switch Hub URL.';
          setDisabled(false);
        }
      }

      form.addEventListener('submit', function (event) {
        event.preventDefault();
        void connectTo(input.value);
      });

      if (retryBtn) {
        retryBtn.addEventListener('click', function () {
          input.value = initialUrl;
          void connectTo(initialUrl);
        });
      }

      if (localBtn) {
        localBtn.addEventListener('click', function () {
          input.value = localUrl;
          void connectTo(localUrl);
        });
      }
    })();
  </script>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
