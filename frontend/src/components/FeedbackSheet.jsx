import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  MessageCircle,
  X,
  Send,
  Bug,
  Zap,
  Palette,
  Lightbulb,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  GitPullRequest,
  Camera,
  Paperclip,
  Trash2,
  Maximize2,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';

const CATEGORIES = [
  { id: 'bug', label: 'Bug Report', icon: Bug },
  { id: 'performance', label: 'Slow / Lag', icon: Zap },
  { id: 'camera', label: 'Camera Tether', icon: Camera },
  { id: 'ui', label: 'Visual Issue', icon: Palette },
  { id: 'suggestion', label: 'Idea / Feature', icon: Lightbulb },
  { id: 'crash', label: 'Crash', icon: AlertTriangle },
];

const SEVERITIES = [
  { id: 'low', label: 'Low', dot: 'bg-[#38B2AC]' },
  { id: 'medium', label: 'Medium', dot: 'bg-[#E5A93C]' },
  { id: 'high', label: 'High', dot: 'bg-amber-500' },
  { id: 'critical', label: 'Critical', dot: 'bg-[#D93829]' },
];

export default function FeedbackSheet({ isCrimson, backendUrl }) {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('submit');

  const [category, setCategory] = useState('bug');
  const [severity, setSeverity] = useState('medium');
  const [message, setMessage] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submittedId, setSubmittedId] = useState(null);
  const [inlineNotice, setInlineNotice] = useState(null);
  const [submitError, setSubmitError] = useState(null);
  const [trackError, setTrackError] = useState(null);
  const fileInputRef = useRef(null);

  const [trackedReports, setTrackedReports] = useState([]);
  const [isLoadingReports, setIsLoadingReports] = useState(false);
  const [previewImage, setPreviewImage] = useState(null);

  const getStoredFeedbackIds = () => {
    try {
      const stored = localStorage.getItem('astrolink_feedback_ids');
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  };

  const saveFeedbackId = (id) => {
    try {
      const current = getStoredFeedbackIds();
      if (!current.includes(id)) {
        localStorage.setItem('astrolink_feedback_ids', JSON.stringify([id, ...current]));
      }
    } catch {
      // Ignore storage quota errors
    }
  };

  const snapViewportScreenshot = () => {
    soundEngine.playClick();
    const canvas = document.querySelector('canvas');
    if (!canvas) {
      setInlineNotice('No active viewport canvas available to snap.');
      return;
    }

    try {
      const dataUrl = canvas.toDataURL('image/png');
      setAttachments((prev) => [
        ...prev,
        {
          id: `snap_${Date.now()}`,
          name: `Viewport_${new Date().toLocaleTimeString().replace(/:/g, '-')}.png`,
          dataUrl,
        },
      ]);
      setInlineNotice(null);
    } catch {
      setInlineNotice('Could not capture canvas snapshot.');
    }
  };

  const handleFileUpload = (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    soundEngine.playClick();

    files.forEach((file) => {
      if (!file.type.startsWith('image/')) return;
      const reader = new FileReader();
      reader.onload = (event) => {
        setAttachments((prev) => [
          ...prev,
          {
            id: `file_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            name: file.name,
            dataUrl: event.target.result,
          },
        ]);
      };
      reader.readAsDataURL(file);
    });

    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  useEffect(() => {
    if (!isOpen) return undefined;

    const handlePaste = (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          const blob = items[i].getAsFile();
          if (blob) {
            soundEngine.playClick();
            const reader = new FileReader();
            reader.onload = (event) => {
              setAttachments((prev) => [
                ...prev,
                {
                  id: `paste_${Date.now()}`,
                  name: `Clipboard_${Date.now()}.png`,
                  dataUrl: event.target.result,
                },
              ]);
            };
            reader.readAsDataURL(blob);
          }
        }
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [isOpen]);

  const fetchTrackedReports = useCallback(async () => {
    const ids = getStoredFeedbackIds();
    if (!ids.length) {
      setTrackedReports([]);
      setTrackError(null);
      return;
    }

    setIsLoadingReports(true);
    setTrackError(null);
    try {
      const res = await fetch(`${backendUrl || ''}/api/feedback/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        setTrackedReports(data?.reports || []);
      } else {
        setTrackError(data?.detail || data?.reason || `Failed to load tracked tickets (HTTP ${res.status})`);
      }
    } catch (err) {
      setTrackError(err?.message || 'Station offline — unable to refresh tracked tickets.');
    } finally {
      setIsLoadingReports(false);
    }
  }, [backendUrl]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'track') return undefined;
    const ids = getStoredFeedbackIds();
    if (!ids.length) return undefined;
    let cancelled = false;
    fetch(`${backendUrl || ''}/api/feedback/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setTrackedReports(data.reports || []);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeTab, backendUrl]);

  const submitReport = async () => {
    if (!message.trim()) return;

    setIsSubmitting(true);
    setSubmitError(null);
    setInlineNotice(null);
    soundEngine.playClick();

    try {
      const res = await fetch(`${backendUrl || ''}/api/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          severity,
          message: message.trim(),
          device_info: navigator.userAgent,
          attachments: attachments.map((a) => a.dataUrl),
        }),
      });

      const data = await res.json().catch(() => null);
      if (res.ok) {
        saveFeedbackId(data?.feedback_id);
        setSubmittedId(data?.feedback_id);
        soundEngine.playFrameCaptured();
        setTimeout(() => {
          setSubmittedId(null);
          setMessage('');
          setAttachments([]);
          setCategory('bug');
          setSeverity('medium');
          setActiveTab('track');
          fetchTrackedReports();
        }, 1400);
      } else {
        setSubmitError(data?.detail || data?.reason || `Feedback submission failed (HTTP ${res.status}).`);
        soundEngine.playWarning();
      }
    } catch (err) {
      setSubmitError(err?.message || 'Failed to transmit feedback report. Check station connection.');
      soundEngine.playWarning();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    await submitReport();
  };

  const getStatusBadge = (report) => {
    const status = report.status || (report.resolved ? 'resolved' : 'pending');
    if (status === 'resolved') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-instrument text-[10px] bg-[#38B2AC]/15 text-[#38B2AC]">
          <CheckCircle2 className="w-3 h-3" /> Resolved
        </span>
      );
    }
    if (status === 'triaged' || status === 'in_progress' || report.jules_issue_number) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-instrument text-[10px] bg-[#E5A93C]/15 text-[#E5A93C]">
          <GitPullRequest className="w-3 h-3" /> Triaged {report.jules_issue_number ? `#${report.jules_issue_number}` : ''}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-instrument text-[10px] bg-white/10 opacity-75">
        <Clock className="w-3 h-3" /> Queued
      </span>
    );
  };

  return (
    <>
      <button
        id="studio-open-feedback"
        type="button"
        onClick={() => {
          soundEngine.playClick();
          setIsOpen(true);
        }}
        className={`fixed bottom-24 right-4 z-30 h-10 px-3.5 rounded-full border flex items-center justify-center gap-1.5 shadow-xl transition-all active:scale-95 ${
          isCrimson
            ? 'bg-black/90 border-red-800/50 text-red-400 hover:border-red-500'
            : 'instrument-panel text-[#8C9099] hover:text-[#F4F3EF]'
        }`}
        title="Diagnostics & Issue Feedback"
      >
        <MessageCircle className="w-4 h-4" />
        <span className="font-instrument text-[10px] uppercase tracking-wider hidden sm:inline">Report</span>
      </button>

      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
          <div
            className={`relative w-full max-w-lg rounded-2xl p-6 border shadow-2xl max-h-[90vh] flex flex-col ${
              isCrimson ? 'bg-black border-red-900/60 text-red-400' : 'instrument-panel text-[#F4F3EF]'
            }`}
          >
            <div className="flex items-center justify-between pb-4 border-b border-white/[0.08] flex-shrink-0">
              <div className="flex items-center gap-2.5">
                <MessageCircle className={`w-5 h-5 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
                <div>
                  <h2 className="text-sm font-semibold">Diagnostics & Bug Hub</h2>
                  <p className="font-instrument text-[10px] opacity-55">Telemetry Snapshot & Screenshot Triage</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  setIsOpen(false);
                }}
                className="p-1.5 rounded-lg hover:bg-white/10 opacity-65 hover:opacity-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex gap-2 my-4 p-1 rounded-xl bg-white/[0.03] border border-white/[0.07] flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  setActiveTab('submit');
                }}
                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-medium transition-all ${
                  activeTab === 'submit'
                    ? isCrimson
                      ? 'bg-red-600 text-black'
                      : 'bg-[#F4F3EF] text-black'
                    : 'opacity-60 hover:opacity-100'
                }`}
              >
                Submit Report
              </button>
              <button
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  setActiveTab('track');
                }}
                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-medium transition-all ${
                  activeTab === 'track'
                    ? isCrimson
                      ? 'bg-red-600 text-black'
                      : 'bg-[#F4F3EF] text-black'
                    : 'opacity-60 hover:opacity-100'
                }`}
              >
                Tracked ({getStoredFeedbackIds().length})
              </button>
            </div>

            {activeTab === 'submit' && (
              <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto space-y-4 pr-1">
                <div className="grid grid-cols-3 gap-2">
                  {CATEGORIES.map((c) => {
                    const Icon = c.icon;
                    const isSelected = category === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          soundEngine.playClick();
                          setCategory(c.id);
                        }}
                        className={`p-2.5 rounded-xl flex flex-col items-center justify-center gap-1 border text-xs transition-all ${
                          isSelected
                            ? isCrimson
                              ? 'bg-red-950/40 border-red-500 text-red-200'
                              : 'bg-[#E5A93C]/15 border-[#E5A93C]/50 text-[#F4F3EF]'
                            : 'bg-white/[0.02] border-white/[0.08] opacity-65 hover:opacity-100'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        <span className="text-[11px]">{c.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-4 gap-2">
                  {SEVERITIES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        soundEngine.playClick();
                        setSeverity(s.id);
                      }}
                      className={`p-2 rounded-xl flex items-center justify-center gap-1.5 border text-xs ${
                        severity === s.id
                          ? 'bg-white/10 border-white/30'
                          : 'bg-white/[0.02] border-white/[0.08] opacity-60 hover:opacity-100'
                      }`}
                    >
                      <span className={`w-2 h-2 rounded-full ${s.dot}`} />
                      <span>{s.label}</span>
                    </button>
                  ))}
                </div>

                <textarea
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Describe observation notes or camera behavior... Ctrl+V pastes a screenshot."
                  className="w-full p-3 rounded-xl bg-black/70 border border-white/15 text-xs focus:outline-none focus:border-[#E5A93C]/60 resize-none"
                  required
                />

                {inlineNotice && <p className="text-xs text-[#E5A93C] font-instrument">{inlineNotice}</p>}

                {submitError && (
                  <div
                    id="feedback-submit-error"
                    role="alert"
                    className={`p-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-instrument ${
                      isCrimson
                        ? 'bg-red-950/30 border-red-700/60 text-red-300'
                        : 'bg-[#D93829]/10 border-[#D93829]/40 text-[#fca5a5]'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{submitError}</span>
                    </span>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={submitReport}
                      className="px-2.5 py-1 rounded-lg border border-white/15 hover:bg-white/10 text-[10px] shrink-0"
                    >
                      Retry
                    </button>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={snapViewportScreenshot}
                    className="flex-1 h-9 px-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/15 flex items-center justify-center gap-2 text-xs font-medium"
                  >
                    <Camera className="w-3.5 h-3.5 text-[#38B2AC]" />
                    <span>Snap Viewport</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-1 h-9 px-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/15 flex items-center justify-center gap-2 text-xs font-medium"
                  >
                    <Paperclip className="w-3.5 h-3.5 text-[#E5A93C]" />
                    <span>Attach Image</span>
                  </button>

                  <input ref={fileInputRef} type="file" accept="image/*" multiple onChange={handleFileUpload} className="hidden" />
                </div>

                {attachments.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    {attachments.map((att) => (
                      <div key={att.id} className="relative group rounded-lg overflow-hidden border border-white/20 aspect-video bg-black">
                        <img src={att.dataUrl} alt={att.name} className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                          className="absolute top-1 right-1 p-1 rounded-full bg-black/80 text-white opacity-80 hover:opacity-100"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isSubmitting || !message.trim()}
                  className={`w-full h-11 rounded-full flex items-center justify-center gap-2 font-semibold text-xs uppercase tracking-wider disabled:opacity-40 ${
                    submittedId
                      ? 'bg-[#38B2AC] text-black'
                      : isCrimson
                        ? 'bg-red-600 text-black'
                        : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
                  }`}
                >
                  {submittedId ? (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Logged #{submittedId}</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      <span>{isSubmitting ? 'Sending...' : 'Submit Report'}</span>
                    </>
                  )}
                </button>
              </form>
            )}

            {activeTab === 'track' && (
              <div className="flex-1 overflow-y-auto space-y-3 pr-1">
                <div className="flex items-center justify-between pb-1">
                  <span className="label-micro opacity-60">SUBMITTED TICKETS</span>
                  <button
                    type="button"
                    onClick={fetchTrackedReports}
                    disabled={isLoadingReports}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] bg-white/5 hover:bg-white/10 border border-white/10"
                  >
                    <RefreshCw className={`w-3 h-3 ${isLoadingReports ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>

                {trackError && (
                  <div
                    role="alert"
                    className={`p-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-instrument ${
                      isCrimson
                        ? 'bg-red-950/30 border-red-700/60 text-red-300'
                        : 'bg-[#D93829]/10 border-[#D93829]/40 text-[#fca5a5]'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{trackError}</span>
                    </span>
                    <button
                      type="button"
                      disabled={isLoadingReports}
                      onClick={fetchTrackedReports}
                      className="px-2.5 py-1 rounded-lg border border-white/15 hover:bg-white/10 text-[10px] shrink-0"
                    >
                      Retry
                    </button>
                  </div>
                )}

                {trackedReports.length > 0 ? (
                  trackedReports.map((report) => (
                    <div key={report.id} className="p-3.5 rounded-xl bg-white/[0.02] border border-white/[0.08] space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-instrument text-[11px] font-semibold">#{report.id}</span>
                        {getStatusBadge(report)}
                      </div>
                      <p className="text-xs opacity-85 line-clamp-2">{report.message}</p>
                      {report.attachments?.length > 0 && (
                        <div className="flex gap-2 overflow-x-auto">
                          {report.attachments.map((attUrl, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setPreviewImage(`${backendUrl || ''}${attUrl}`)}
                              className="relative rounded-lg overflow-hidden border border-white/20 w-16 h-10 flex-shrink-0 group"
                            >
                              <img src={`${backendUrl || ''}${attUrl}`} alt="Attachment" className="w-full h-full object-cover" />
                              <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center">
                                <Maximize2 className="w-3 h-3 text-white" />
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                      {report.jules_issue_url && (
                        <a
                          href={report.jules_issue_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-[#38B2AC] hover:underline"
                        >
                          <span>View Issue / PR</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="p-8 text-center opacity-55 text-xs">No tickets tracked yet.</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {previewImage && (
        <div
          onClick={() => setPreviewImage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 backdrop-blur-lg"
        >
          <div className="relative max-w-4xl max-h-[90vh] rounded-2xl overflow-hidden border border-white/20">
            <img src={previewImage} alt="Diagnostic Screenshot" className="max-w-full max-h-[85vh] object-contain" />
            <button
              type="button"
              onClick={() => setPreviewImage(null)}
              className="absolute top-3 right-3 p-2 rounded-full bg-black/70 text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
