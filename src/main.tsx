import { Component, ErrorInfo, ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Global error handlers for desktop renderer diagnostics (console only; never interrupts user UI)
if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    if (
      (event.filename && event.filename.includes('chrome-extension:')) ||
      (event.message && (event.message.includes('fetch') || event.message.includes('getter')))
    ) {
      event.preventDefault();
      return;
    }
    if (import.meta.env.DEV) {
      console.error('[ARIA Renderer Error]', event.message, event.filename, event.lineno, event.colno, event.error);
    }
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    if (
      reason &&
      ((typeof reason === 'string' && (reason.includes('chrome-extension:') || reason.includes('fetch'))) ||
        (reason.stack && (reason.stack.includes('chrome-extension:') || reason.stack.includes('fetch'))) ||
        (reason.message && (reason.message.includes('fetch') || reason.message.includes('getter'))))
    ) {
      event.preventDefault();
      return;
    }
    if (import.meta.env.DEV) {
      console.error('[ARIA Unhandled Rejection]', event.reason);
    }
  });
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class AriaErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  declare props: Readonly<{ children: ReactNode }>;
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (import.meta.env.DEV) {
      console.error('[ARIA UI Recovery]', error, info);
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="min-h-screen text-zinc-100 flex flex-col items-center justify-center p-6 font-sans text-center"
          style={{ background: 'radial-gradient(circle at 50% 50%, #1a103d 0%, #050508 100%)' }}
        >
          <div className="max-w-md bg-white/[0.04] border border-white/10 rounded-3xl p-8 backdrop-blur-xl space-y-4">
            <h1 className="text-xl font-bold text-white">ARIA AI Assistant</h1>
            <p className="text-sm text-zinc-400">
              A temporary interface issue occurred. Reload to restore your session.
            </p>
            <button
              onClick={() => window.location.reload()}
              className="px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-mono uppercase tracking-wider cursor-pointer transition-colors"
            >
              Reload ARIA
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AriaErrorBoundary>
      <App />
    </AriaErrorBoundary>
  </StrictMode>,
);
