import React from 'react';
import { AlertTriangle, RotateCcw, RefreshCw } from 'lucide-react';

function resolveCrimsonFallback(propCrimson) {
  if (typeof propCrimson === 'boolean') return propCrimson;
  try {
    return typeof window !== 'undefined' && window.localStorage?.getItem('astrolink_crimson') === 'true';
  } catch {
    return false;
  }
}

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected rendering exception occurred.',
    };
  }

  componentDidCatch(error, errorInfo) {
    if (typeof console !== 'undefined' && console.error) {
      console.error(`[AstroLink ErrorBoundary:${this.props.regionName || 'App'}]`, error, errorInfo);
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (typeof this.props.onReset === 'function') {
      this.props.onReset();
    }
  };

  handleReload = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isCrimson = resolveCrimsonFallback(this.props.isCrimson);
    const variant = this.props.variant || 'fullscreen';
    const regionName = this.props.regionName || 'Observatory Studio';

    const containerClass =
      variant === 'panel'
        ? `fixed inset-0 z-40 pointer-events-none flex items-center justify-center p-6 ${
            isCrimson ? 'theme-crimson text-red-400' : 'text-[#F4F3EF]'
          }`
        : `fixed inset-0 z-[100] flex items-center justify-center p-6 ${
            isCrimson ? 'theme-crimson bg-black text-red-400' : 'bg-black text-[#F4F3EF]'
          }`;

    return (
      <div role="alert" data-error-boundary={regionName} className={containerClass}>
        <div
          className={`pointer-events-auto w-full max-w-md rounded-2xl border p-6 text-center shadow-2xl space-y-4 ${
            isCrimson
              ? 'bg-[#080101]/95 border-red-800/60 text-red-400 backdrop-blur-xl'
              : 'bg-[#111216]/95 border-white/10 text-[#F4F3EF] backdrop-blur-xl'
          }`}
        >
          <div
            className={`mx-auto w-11 h-11 rounded-full flex items-center justify-center border ${
              isCrimson
                ? 'bg-red-950/60 border-red-800/60 text-red-400'
                : 'bg-[#E5A93C]/10 border-[#E5A93C]/30 text-[#E5A93C]'
            }`}
          >
            <AlertTriangle className="w-5 h-5" />
          </div>

          <div className="space-y-1.5">
            <div className="font-instrument text-[10px] uppercase tracking-[0.16em] opacity-60">
              {regionName} Recovery
            </div>
            <h2 className="font-serif-display text-2xl tracking-tight">
              Display interrupted by a runtime error.
            </h2>
            <p className="text-xs opacity-70 leading-relaxed break-words">
              {this.state.errorMessage}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className={`h-10 px-4 rounded-full border text-xs font-medium flex items-center gap-1.5 transition-all active:scale-95 ${
                isCrimson
                  ? 'border-red-700/60 bg-red-950/40 text-red-300 hover:bg-red-950/70'
                  : 'border-white/15 bg-white/[0.04] text-[#F4F3EF] hover:bg-white/[0.1]'
              }`}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset View</span>
            </button>

            <button
              type="button"
              onClick={this.handleReload}
              className={`h-10 px-5 rounded-full text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 transition-all active:scale-95 ${
                isCrimson
                  ? 'bg-red-600 text-black hover:bg-red-500'
                  : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Reload Studio</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
