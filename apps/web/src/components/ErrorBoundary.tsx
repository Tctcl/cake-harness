import { Component, type ErrorInfo, type ReactNode } from 'react';
import { BrandMark } from './BrandMark.tsx';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Top-level React error boundary rendering a calm Cake recovery card on render crashes.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    error: null,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Cake UI render error:', error, info.componentStack);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <main className="auth-page" role="alert">
          <div className="auth-card">
            <BrandMark />
            <div className="auth-box">
              <h1 className="empty-state__title" style={{ margin: 0 }}>
                Something went wrong
              </h1>
              <p className="empty-state__body" style={{ margin: 0 }}>
                Cake hit an unexpected interface error. Your chats and data on the server are safe.
              </p>
              {this.state.error.message && (
                <pre className="tool-output-box" style={{ maxHeight: '160px', margin: 0 }}>
                  {this.state.error.message}
                </pre>
              )}
              <div>
                <button
                  type="button"
                  className="cake-btn cake-btn--primary"
                  onClick={this.handleReload}
                >
                  Reload Cake
                </button>
              </div>
            </div>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}
