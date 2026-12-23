import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import './App.css';
import registerServiceWorker from './registerServiceWorker';

const API_URL = process.env.REACT_APP_API_URL || '';

function App() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [backendHealth, setBackendHealth] = useState('checking');
  const [showSourceExcerpts, setShowSourceExcerpts] = useState(true);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [installDismissed, setInstallDismissed] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isAppleMobile, setIsAppleMobile] = useState(false);
  const [isMobileDevice, setIsMobileDevice] = useState(false);
  const [waitingUpdate, setWaitingUpdate] = useState(null);
  const messagesEndRef = useRef(null);
  const messageSequence = useRef(0);

  const suggestedQuestions = [
    'What is the first-line treatment for uncomplicated malaria?',
    'How should severe malaria be managed?',
    'What malaria prevention is recommended during pregnancy?',
  ];

  const policyDocuments = [
    { title: 'Annual Malaria Report to SWAp', detail: '2021' },
    { title: 'Final Stratification Workshop', detail: '2026' },
    { title: 'Malaria Communication Strategy', detail: 'Malawi' },
    { title: 'Malaria Entomological Profile', detail: '2017–2021' },
    { title: 'Malaria Indicator Survey', detail: 'Malawi · 2021' },
    { title: 'Malaria Standard Treatment Guidelines', detail: '6th Edition · 2023 draft' },
    { title: 'Revised Malaria Treatment Guidelines', detail: '5th Edition · 2019' },
  ];

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  // Check the backennd health
  useEffect(() => {
    const checkHealth = async () => {
      try {
        await axios.get(`${API_URL}/health`, { timeout: 5000 });
        setBackendHealth('connected');
      } catch (error) {
        setBackendHealth('disconnected');
      }
    };

    checkHealth();
    const interval = setInterval(checkHealth, 30000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches
      || window.navigator.standalone === true;
    const appleMobile = /iphone|ipad|ipod/i.test(window.navigator.userAgent)
      || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
    const mobileDevice = appleMobile || /android/i.test(window.navigator.userAgent);
    setIsInstalled(standalone);
    setIsAppleMobile(appleMobile);
    setIsMobileDevice(mobileDevice);

    const onInstallAvailable = (event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setInstallPrompt(null);
      setShowInstallHelp(false);
    };

    window.addEventListener('beforeinstallprompt', onInstallAvailable);
    window.addEventListener('appinstalled', onInstalled);
    const unregisterListeners = registerServiceWorker(setWaitingUpdate);

    return () => {
      window.removeEventListener('beforeinstallprompt', onInstallAvailable);
      window.removeEventListener('appinstalled', onInstalled);
      unregisterListeners();
    };
  }, []);

  const handleInstall = async () => {
    if (!installPrompt) {
      setShowInstallHelp((visible) => !visible);
      return;
    }

    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') setIsInstalled(true);
    setInstallPrompt(null);
  };

  const applyUpdate = () => {
    if (!waitingUpdate?.waiting) return;
    navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
    waitingUpdate.waiting.postMessage({ type: 'SKIP_WAITING' });
  };

  const handleSendMessage = async (e) => {
    e.preventDefault();
    const question = input.trim();
    if (!question || loading || backendHealth !== 'connected') return;

    const userMessage = { role: 'user', content: question };
    const assistantId = `stream-${Date.now()}-${messageSequence.current++}`;
    setMessages((prev) => [...prev, userMessage]);
    setMessages((prev) => [...prev, {
      id: assistantId,
      role: 'assistant',
      content: '',
      sources: [],
      snippets: [],
      streaming: true,
      status: 'Searching reference documents',
    }]);
    setInput('');
    setLoading(true);

    const updateAssistant = (update) => {
      setMessages((prev) => prev.map((message) => (
        message.id === assistantId
          ? { ...message, ...(typeof update === 'function' ? update(message) : update) }
          : message
      )));
    };

    try {
      const response = await fetch(`${API_URL}/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.detail || error.error || 'The service could not complete this request.');
      }
      if (!response.body) throw new Error('Streaming is not supported by this browser.');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamFinished = false;

      const processEvent = (line) => {
        if (!line.trim()) return;
        const event = JSON.parse(line);

        if (event.type === 'status') {
          updateAssistant({ status: event.message });
        } else if (event.type === 'token') {
          updateAssistant((current) => ({ content: `${current.content}${event.text || ''}`, status: '' }));
        } else if (event.type === 'done') {
          updateAssistant({
            content: event.answer || '',
            sources: event.sources || [],
            snippets: event.snippets || [],
            latencyMs: event.latency_ms,
            streaming: false,
            status: '',
          });
          streamFinished = true;
        } else if (event.type === 'error') {
          updateAssistant({
            isError: true,
            streamError: event.message || 'The response could not be completed.',
            sources: event.sources || [],
            snippets: event.snippets || [],
            streaming: false,
            status: '',
          });
          streamFinished = true;
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        lines.forEach(processEvent);
        if (done) break;
      }
      if (buffer.trim()) processEvent(buffer);
      if (!streamFinished) throw new Error('The response stream ended unexpectedly. Please try again.');
    } catch (error) {
      updateAssistant({
        isError: true,
        streamError: error.message || 'The service could not complete this request. Please try again shortly.',
        streaming: false,
        status: '',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleClear = () => {
    setMessages([]);
    setInput('');
  };

  const statusLabels = {
    connected: 'Service available',
    checking: 'Checking service',
    disconnected: 'Service unavailable',
  };

  return (
    <div className="app-shell">
      <div className="flag-stripe" aria-hidden="true"><span /><span /></div>
      <header className="institution-header">
        <div className="header-left-brand">
          <img
            className="ministry-logo"
            src="https://images.squarespace-cdn.com/content/v1/6400c6d5b210144c542bf21d/47d1a5e4-4dcb-4581-b0c2-656947485ee4/Malawi+MOH+logo.png"
            alt="Malawi Ministry of Health"
          />
        </div>
        <div className="institution-lockup">
          <p className="institution-kicker">Government of Malawi · Ministry of Health</p>
          <p className="institution-name">National Malaria Control Programme</p>
        </div>
        <div className="header-right-brand">
          <div className={`service-status status-${backendHealth}`} role="status" aria-live="polite">
            <span className="status-indicator" aria-hidden="true" />
            <span>{statusLabels[backendHealth]}</span>
          </div>
          <img
            className="zero-malaria-logo"
            src="https://tse3.mm.bing.net/th/id/OIP.U5Ey-MSaB0sVlipQerMqFQHaHX?r=0&rs=1&pid=ImgDetMain&o=7&rm=3"
            alt="Zero Malaria Starts with Me"
          />
        </div>
      </header>

      {!isInstalled && !installDismissed && (installPrompt || isMobileDevice) && (
        <div className="device-banner" role="status">
          <span className="device-banner-mark" aria-hidden="true">+</span>
          <div className="device-banner-copy">
            <strong>Keep malaria guidance close at hand</strong>
            <span>Install this reference on your device for quick access.</span>
            {showInstallHelp && isAppleMobile && (
              <span className="install-help">In Safari, tap Share, then choose “Add to Home Screen”.</span>
            )}
            {showInstallHelp && !isAppleMobile && isMobileDevice && (
              <span className="install-help">Open the browser menu and choose “Install app” or “Add to Home screen”.</span>
            )}
          </div>
          <button className="device-banner-action" type="button" onClick={handleInstall}>
            {installPrompt ? 'Install' : showInstallHelp ? 'Hide steps' : 'How to add'}
          </button>
          <button
            className="device-banner-dismiss"
            type="button"
            onClick={() => setInstallDismissed(true)}
            aria-label="Dismiss install suggestion"
            title="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {waitingUpdate && (
        <div className="update-banner" role="status">
          <span>A newer version of the reference is ready.</span>
          <button type="button" onClick={applyUpdate}>Update now</button>
        </div>
      )}

      <main className="workspace">
        <aside className="library-panel" aria-label="Malaria policy document collection">
          <div className="library-heading">
            <p className="section-kicker">REFERENCE COLLECTION</p>
            <h2>Malaria documents</h2>
            <p>Policy and programme materials used for responses.</p>
          </div>
          <ul className="document-list">
            {policyDocuments.map((document) => (
              <li className="document-entry" key={`${document.title}-${document.detail}`}>
                <span className="document-marker" aria-hidden="true">D</span>
                <span className="document-copy">
                  <span className="document-title">{document.title}</span>
                  <span className="document-detail">{document.detail}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="library-footnote">Responses cite the available reference documents.</p>
        </aside>

        <section className="reference-panel" aria-label="Malaria policy reference">
          <div className="panel-heading">
            <div className="panel-heading-copy">
              <p className="section-kicker">MALARIA POLICY REFERENCE</p>
              <h1>AI - Powered Digital Policy Dissemination</h1>
              <p className="panel-description">Find malaria guidance on treatment, prevention, diagnosis, and programme policy.</p>
            </div>
            <button className="new-question-button" type="button" onClick={handleClear} disabled={!messages.length && !input}>
              <span aria-hidden="true">+</span>
              <span>New question</span>
            </button>
          </div>

          <div className="conversation-toolbar">
            <span>{messages.length ? 'REFERENCE NOTES' : 'START A REFERENCE SEARCH'}</span>
            {messages.some((message) => message.sources?.length) && (
              <label className="excerpt-toggle">
                <input
                  type="checkbox"
                  checked={showSourceExcerpts}
                  onChange={(event) => setShowSourceExcerpts(event.target.checked)}
                />
                Show source excerpts
              </label>
            )}
          </div>

          <div className="conversation" aria-live="polite">
            {!messages.length ? (
              <div className="welcome-state">
                <div className="welcome-rule" aria-hidden="true"><span /></div>
                <p className="welcome-eyebrow">MALAWI MALARIA POLICY LIBRARY</p>
                <h2>What guidance are you looking for?</h2>
                <p className="welcome-copy">Ask a question and review the cited policy documents alongside the response.</p>
                <div className="suggestion-list" aria-label="Suggested questions">
                  {suggestedQuestions.map((question) => (
                    <button className="suggestion-button" key={question} type="button" onClick={() => setInput(question)}>
                      <span>{question}</span>
                      <span className="suggestion-arrow" aria-hidden="true">↗</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="message-list">
                {messages.map((message, index) => (
                  <article key={`${message.role}-${index}`} className={`message-row message-${message.role}`}>
                    <div className="message-ident">
                      <span className={`message-mark ${message.role === 'user' ? 'person-mark' : 'reference-mark'}`} aria-hidden="true">
                        {message.role === 'user' ? 'Y' : 'MC'}
                      </span>
                      <span>{message.role === 'user' ? 'You' : 'Policy reference'}</span>
                    </div>
                    <div className={`message-body${message.isError && !message.content ? ' message-error' : ''}`}>
                      {(message.content || message.streaming) && (
                        <p>
                          {message.content || message.status}
                          {message.streaming && message.content && <span className="stream-caret" aria-hidden="true" />}
                        </p>
                      )}
                    </div>
                    {message.streamError && <p className="stream-error" role="alert">{message.streamError}</p>}
                    {message.sources?.length > 0 && (
                      <div className="source-section">
                        <div className="source-section-title">
                          <span>Sources consulted</span>
                          <span className="source-count">{message.sources.length}</span>
                        </div>
                        <ol className="source-list">
                          {message.sources.map((source, sourceIndex) => (
                            <li className="source-entry" key={`${source.id || sourceIndex}-${source.document || source.source}`}>
                              <div className="source-entry-heading">
                                <span className="source-number">{source.id || sourceIndex + 1}</span>
                                <span className="source-entry-name">{source.citation || source.document || `Reference ${sourceIndex + 1}`}</span>
                                {source.page_number != null && <span className="page-label">Page {source.page_number}</span>}
                              </div>
                              {showSourceExcerpts && message.snippets?.[sourceIndex] && (
                                <p className="source-excerpt">{message.snippets[sourceIndex]}</p>
                              )}
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </article>
                ))}
                <div ref={messagesEndRef} />
              </div>
            )}
          </div>

          <div className="composer-area">
            {backendHealth === 'disconnected' && (
              <p className="service-notice" role="alert">The reference service is temporarily unavailable. Please try again shortly.</p>
            )}
            <form onSubmit={handleSendMessage} className="question-form">
              <label className="visually-hidden" htmlFor="policy-question">Ask a malaria policy question</label>
              <input
                id="policy-question"
                type="text"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="Ask a question about malaria policy..."
                disabled={loading || backendHealth !== 'connected'}
              />
              <button
                className="submit-question"
                type="submit"
                disabled={loading || !input.trim() || backendHealth !== 'connected'}
                aria-label="Submit question"
                title="Submit question"
              >
                <span aria-hidden="true">↑</span>
              </button>
            </form>
            <p className="guidance-note">For clinical decisions, consult the current official guidance and applicable protocols.</p>
          </div>
        </section>
      </main>
      <footer className="page-footer">
        <span>Malawi · Ministry of Health</span>
        <span>Malaria policy and programme reference</span>
      </footer>
    </div>
  );
}

export default App;
