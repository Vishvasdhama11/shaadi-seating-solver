import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import './index.css';

class RootErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, errorMessage: error?.message || 'Unexpected UI rendering error.' };
  }

  componentDidCatch(error, info) {
    console.error('[Shaadi UI ErrorBoundary]', error, info?.componentStack || '');
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#11151c] p-6 text-[#ece8e1]">
          <div className="max-w-lg rounded-2xl border border-rose-500/40 bg-[#1b212c] p-6 shadow-xl">
            <h1 className="font-display text-2xl font-bold text-rose-400">Application Error</h1>
            <p className="mt-2 text-sm text-[#a1a9b8]">{this.state.errorMessage}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-xl bg-[#d8b26e] px-4 py-2 text-xs font-bold text-[#13171f]"
            >
              Reload Dashboard
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>
);
