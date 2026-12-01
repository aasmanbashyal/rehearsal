import { api } from './api.js';
import { feedbackContent, libraryFocuses, makeLibraryFeedbackPrompt, requestFeedback, reviewLibraryTranscripts, savedTranscripts } from './feedback.js';
import { libraryParams, libraryRoute } from './library.js';
import { feedbackModel, prefs } from './preferences.js';
import { state } from './state.js';
import { $, button, copyText, dialog, escape, heading, icon } from './ui.js';

const reportDate = new Intl.DateTimeFormat(undefined, { dateStyle:'medium', timeStyle:'short' });
const transcriptCount = count => `${count} transcript${count === 1 ? '' : 's'}`;
const focusName = focus => libraryFocuses[focus].label;

function patternsRoute(id) {
  const params = libraryParams();
  if (id) params.set('report', id); else params.delete('report');
  return `speaking-patterns${params.size ? `?${params}` : ''}`;
}

function sessionsRoute() {
  const params = libraryParams();
  params.delete('report');
  return libraryRoute(params.get('filter'), params);
}

function timeHTML(createdAt) {
  const date = new Date(createdAt);
  return Number.isNaN(date.valueOf()) ? '' : `<time datetime="${escape(createdAt)}">${escape(reportDate.format(date))}</time>`;
}

export function createSpeakingPatterns(go) {
  let archive = null, pending = null, readVersion = 0, saveVersion = 0;
  let focus = 'common', busy = false, status = '', workError = '', readError = '';
  const reports = new Map();
  const selectedId = () => libraryParams().get('report') || pending?.id || archive?.[0]?.id;
  const shownReport = () => selectedId() === pending?.id ? pending : reports.get(selectedId());
  const visible = () => state.view === 'speaking-patterns';
  const reportUrl = id => `/feedback/reports/${encodeURIComponent(id)}`;

  function composerHTML() {
    const count = savedTranscripts(state.app.sessions).length;
    const provider = prefs.provider || 'copy';
    const disabled = busy || pending || !count || !archive ? 'disabled' : '';
    const options = Object.entries(libraryFocuses).map(([id, { label }]) =>
      `<option value="${id}" ${id === focus ? 'selected' : ''}>${label}</option>`).join('');
    const actions = provider === 'copy' ? button('copy', 'Copy prompt', 'copy-pattern-prompt', 'secondary', disabled) +
      button('plus', 'Paste feedback', 'paste-pattern-feedback', 'primary', busy || pending || !archive ? 'disabled' : '') :
      button('spark', 'Generate review', 'generate-pattern-review', 'primary', disabled);
    const providerNote = provider === 'openai' ? 'Generating a review sends the transcripts to OpenAI.' :
      provider === 'ollama' ? 'Ollama reviews the transcripts on this device.' : '';
    return `<section class="pattern-composer" aria-labelledby="new-pattern-review">
      <div><h2 id="new-pattern-review">New review</h2><p class="info">${count ? `${transcriptCount(count)} available for review` : 'Transcribe a saved take to generate a review.'}</p></div>
      <label class="field">Review focus<select id="pattern-review-focus" ${busy ? 'disabled' : ''}>${options}</select></label>
      <div class="pattern-actions">${actions}</div>
      <div class="pattern-composer-note info">${providerNote ? `${providerNote} ` : ''}<a href="#settings?section=feedback">Feedback settings</a></div>
      <p id="pattern-work-status" class="coach-status info${workError ? ' error' : ''}" role="status">${escape(workError || status)}</p>
    </section>`;
  }

  function historyHTML() {
    const entries = pending ? [pending, ...(archive || [])] : archive || [];
    return `<aside class="pattern-history" aria-labelledby="pattern-history-title">
      <h2 id="pattern-history-title">Review history</h2>
      ${entries.length ? `<ul>${entries.map(entry => `<li><a href="#${escape(patternsRoute(entry.id))}" ${entry.id === selectedId() ? 'aria-current="true"' : ''}>
        <strong>${focusName(entry.focus)}</strong><span>${entry === pending ? 'Unsaved' : timeHTML(entry.createdAt)}</span></a></li>`).join('')}</ul>` :
        `<p class="info">${archive ? 'Saved reviews will appear here.' : readError ? 'History is unavailable.' : 'Loading history…'}</p>`}
    </aside>`;
  }

  function readerHTML() {
    const report = shownReport();
    if (!report) {
      if (readError) return `<section class="pattern-reader panel"><p class="info error" role="status">${escape(readError)}</p>${button('restart', 'Retry', 'retry-pattern-history', 'secondary')}
        ${archive?.length ? `<a class="pattern-return" href="#${escape(patternsRoute())}">Open latest review</a>` : ''}</section>`;
      return `<section class="pattern-reader pattern-empty panel"><h2>${!archive || selectedId() ? 'Loading review…' : 'No reviews yet'}</h2>
        ${archive && !selectedId() ? '<p class="info">Generate a review or save pasted feedback to read it here.</p>' : ''}</section>`;
    }
    const metadata = [report === pending ? 'Unsaved review' : timeHTML(report.createdAt), report.transcriptCount ? transcriptCount(report.transcriptCount) : 'Pasted feedback'].filter(Boolean);
    return `<article class="pattern-reader panel" aria-labelledby="pattern-report-title">
      <header class="pattern-report-header"><div><h2 id="pattern-report-title" tabindex="-1">${focusName(report.focus)}</h2><p class="info">${metadata.join(' · ')}</p></div>
      <div class="pattern-actions">${report === pending ? button('restart', 'Retry save', 'retry-pattern-save', 'secondary', busy ? 'disabled' : '') : ''}
        ${button('copy', 'Copy report', 'copy-pattern-report', 'secondary')}</div></header>
      <div class="coach-result pattern-report-body">${feedbackContent(report.text)}</div>
    </article>`;
  }

  const contentHTML = () => `<div class="pattern-layout">
    <div class="pattern-sidebar panel">${composerHTML()}${historyHTML()}</div>${readerHTML()}</div>`;
  const html = () => `<a class="back-link" href="#${escape(sessionsRoute())}">${icon('back')}Back to sessions</a>
    ${heading('Speaking patterns', '')}<div id="speaking-patterns-content">${contentHTML()}</div>`;

  function refresh() {
    const content = $('#speaking-patterns-content');
    if (content) content.innerHTML = contentHTML();
  }

  async function open(revalidate = false) {
    const version = ++readVersion;
    readError = '';
    try {
      if (revalidate || !archive) {
        const lastSave = saveVersion;
        const result = await api('/feedback/reports');
        if (version !== readVersion) return;
        if (lastSave === saveVersion) archive = result.reports;
        refresh();
      }
      const id = selectedId();
      if (id && !shownReport()) reports.set(id, await api(reportUrl(id)));
    } catch (error) {
      if (version === readVersion) readError = error.message;
    } finally {
      if (version === readVersion) refresh();
    }
  }

  function updateStatus(message) {
    status = message;
    const element = $('#pattern-work-status');
    if (element) element.textContent = status;
  }

  async function saveDraft() {
    updateStatus('Saving review…');
    const { id, focus, text, transcriptCount } = pending;
    const report = await api(reportUrl(id), { method:'PUT', body:{ focus, text, transcriptCount } });
    saveVersion++;
    archive = [report, ...archive.filter(entry => entry.id !== id)];
    reports.set(id, report);
    pending = null;
    return id;
  }

  async function run(work) {
    if (busy || !archive) return;
    const origin = location.hash;
    let id;
    busy = true;
    workError = '';
    refresh();
    try { id = await work(); }
    catch (error) {
      workError = pending ? `Couldn’t save this review. ${error.message}` : error.message;
      id = pending?.id;
    } finally {
      status = '';
      busy = false;
      if (id && visible() && location.hash === origin) {
        const route = patternsRoute(id);
        if (location.hash === `#${route}`) refresh(); else go(route);
        $('#pattern-report-title')?.focus({ preventScroll:true });
      } else refresh();
    }
  }

  function generate() {
    const provider = prefs.provider;
    const sessions = savedTranscripts(state.app.sessions);
    if (pending || !sessions.length || !['openai', 'ollama'].includes(provider)) return;
    const model = feedbackModel(provider), selectedFocus = focus;
    return run(async () => {
      const text = await reviewLibraryTranscripts(sessions, prompt => requestFeedback(prompt, provider, model), updateStatus, selectedFocus);
      pending = { id:crypto.randomUUID(), focus:selectedFocus, text, transcriptCount:sessions.length };
      return saveDraft();
    });
  }

  function paste() {
    if (busy || pending || !archive) return;
    dialog('Save pasted feedback', `<form id="paste-pattern-form" data-focus="${focus}">
      <p class="info">Save this feedback under ${focusName(focus)}.</p>
      <label class="field">Feedback<textarea name="feedback" maxlength="50000" rows="10" required></textarea></label>
      <div class="dialog-actions">${button(null, 'Cancel', 'close', 'secondary')}<button class="button primary" type="submit">Save review</button></div></form>`);
    $('#paste-pattern-form textarea').focus();
  }

  function savePasted(form) {
    const text = form.elements.feedback.value.trim();
    const selectedFocus = form.dataset.focus;
    if (busy || pending || !text || !Object.hasOwn(libraryFocuses, selectedFocus)) return;
    $('#dialog').close();
    return run(() => {
      pending = { id:crypto.randomUUID(), focus:selectedFocus, text, transcriptCount:null };
      return saveDraft();
    });
  }

  return {
    html, open, generate, paste, savePasted,
    fromSessions:() => go(patternsRoute()),
    setFocus:value => { if (!busy && Object.hasOwn(libraryFocuses, value)) focus = value; },
    copyPrompt:() => copyText(makeLibraryFeedbackPrompt(state.app.sessions, focus), 'Prompt copied.'),
    copyReport:() => { const report = shownReport(); if (report) return copyText(report.text, 'Report copied.'); },
    retrySave:() => { if (pending) return run(saveDraft); },
  };
}
