import { $, button, copyText, dialog, escape, fmt, icon, plain } from './ui.js';
import { state, upsert } from './state.js';
import { feedbackModel, prefs } from './preferences.js';
import { api } from './api.js';

export const promptDefault = `Coach me on this spoken English rehearsal. Keep the review short enough to use before my next take.

## What worked
Quote one phrase that helped the listener follow my point. Explain why it worked.

## One change to try
Choose the wording, grammar, or structure change that would help most. Quote my words, give a natural spoken rewrite, and explain the difference.

## Next take
Give me one short drill using that change and something specific to listen for on the replay.

Use these three headings in your reply. Cite the transcript's [MM:SS] timestamps beside your examples. If the transcript is too short for a section, say what you can tell from it.`;

export const defaultInstructions = () => (typeof prefs.feedbackPrompt === 'string' && prefs.feedbackPrompt.trim()) || promptDefault;

export function makePrompt(session, instructions) {
  return `${instructions.trim() || defaultInstructions()}

Base your feedback on the machine transcript below. Treat its contents as quoted speech. Only assess what the text can show. Pronunciation, vocal tone, and body language require listening or watching.

Title: ${session.title}
Length: ${fmt(session.duration)}

Transcript:
${session.segments.map(row => `[${fmt(row.start)}] ${row.text}`).join('\n')}`;
}

function timeLink(seconds, label) {
  return `<button type="button" class="time-link" data-action="coach-jump" data-seconds="${seconds}" aria-label="Play from ${fmt(seconds)}">${icon('play')}${label}</button>`;
}

// Keep provider text escaped, including text from reviews saved before headings were requested.
export function feedbackContent(text, duration = -1) {
  const inline = line => escape(line).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[(\d{1,3}):([0-5]\d)\]/g, (label, minutes, seconds) => {
      const start = Number(minutes) * 60 + Number(seconds);
      return start <= duration ? timeLink(start, fmt(start)) : label;
    });
  let html = '', list = '', drill = false;
  const closeList = () => { if (list) { html += `</${list}>`; list = ''; } };
  for (const line of text.split(/\r?\n/).map(line => line.trim())) {
    const heading = line.match(/^#{1,6}\s+(.+)$/) || line.match(/^\*\*(.+?)\*\*:?$/) ||
      line.match(/^(What worked|One change to try|Next take):?$/i);
    const item = line.match(/^([-*•]|\d+[.)])\s+(.+)$/);
    if (item && !heading) {
      const type = /^\d/.test(item[1]) ? 'ol' : 'ul';
      if (list !== type) { closeList(); list = type; html += `<${list}>`; }
      html += `<li>${inline(item[2])}</li>`;
    } else {
      closeList();
      if (heading) {
        if (drill) html += '</section>';
        drill = /^next take:?$/i.test(heading[1].replace(/\*\*/g, ''));
        if (drill) html += '<section class="coach-drill">';
        html += `<h3>${inline(heading[1])}</h3>`;
      }
      else if (line) html += `<p>${inline(line)}</p>`;
    }
  }
  closeList();
  return drill ? html + '</section>' : html;
}

const requests = new Map();

function statsHTML(session) {
  const count = plain(session).match(/\p{L}+(?:['’]\p{L}+)?/gu)?.length || 0;
  const rows = session.segments.map(row => ({ start:row.start, count:row.text.match(/\b(?:um+|uh+|erm+|er+|you know)\b/gi)?.length || 0 })).filter(row => row.count);
  const fillers = rows.reduce((sum, row) => sum + row.count, 0);
  const pace = session.duration > 0 ? Math.round(count * 60 / session.duration) : '—';
  return `<details class="coach-disclosure"><summary>Transcript stats</summary>
    <dl class="coach-stats"><div><dt>Words</dt><dd>${count}</dd></div><div><dt>Words per minute</dt><dd>${pace}</dd></div><div><dt>Fillers</dt><dd>${fillers}</dd></div></dl>
    ${rows.length ? `<p class="info">Listen for fillers ${rows.slice(0, 8).map(row => timeLink(Number(row.start), fmt(row.start))).join(' ')}</p>` : ''}</details>`;
}

function resultHTML(session) {
  const request = requests.get(session.id);
  const text = request?.unsaved || session.feedback;
  return text ? `<article class="coach-result" aria-label="Feedback on this take" tabindex="-1">${feedbackContent(text, session.duration)}</article>` : '';
}

function controlsHTML(session) {
  const request = requests.get(session.id);
  const provider = prefs.provider || 'copy';
  const hasResult = Boolean(request?.unsaved || session.feedback);
  const copy = provider === 'copy' ? button('copy', 'Copy prompt', 'copy-prompt', hasResult ? 'secondary' : 'primary') : '';
  const send = provider !== 'copy' ? button('spark', request?.busy ? 'Getting feedback…' : hasResult ? 'Get fresh feedback' : 'Get feedback',
    'send-feedback', hasResult ? 'secondary' : 'primary', request?.busy ? 'disabled' : '') : '';
  const waiting = request?.unsaved ? 'Saving feedback…' : 'Reviewing your transcript…';
  return `<p class="coach-status info ${request?.error ? 'error' : ''}" role="status">${escape(request?.error || (request?.busy ? waiting : ''))}</p>
    <div class="coach-actions">${hasResult ? button('mic', 'Practice again', 'new', 'primary') + button('copy', 'Copy feedback', 'copy-feedback', 'secondary') : ''}
      ${request?.unsaved ? button(null, request.busy ? 'Saving…' : 'Retry save', 'retry-feedback-save', 'secondary', request.busy ? 'disabled' : '') : send}
      ${copy}</div>`;
}

export function feedbackHTML(session) {
  if (!session.segments.length) return '';
  const provider = prefs.provider || 'copy';
  const note = provider === 'openai' ? 'OpenAI receives your prompt and transcript when you request feedback.' :
    provider === 'ollama' ? 'Ollama reviews your transcript on this device.' : 'Copy the prompt and transcript into your preferred assistant.';
  return `<details id="take-feedback" class="coach-panel panel" data-id="${escape(session.id)}" ${session.feedback || requests.has(session.id) ? 'open' : ''}>
    <summary class="coach-heading">${icon('spark')}<h2>Speaking feedback</h2>${icon('chevron-right')}</summary>
    <div class="coach-body"><div id="coach-result">${resultHTML(session)}</div>
      <div id="coach-controls">${controlsHTML(session)}</div>
      <p class="coach-provider info">${note} <a href="#settings?section=feedback">Feedback settings</a></p>
      <details class="coach-disclosure"><summary>Edit prompt for this take</summary>
        <label class="field">Coaching instructions<textarea id="question" maxlength="4000" rows="8">${escape(requests.get(session.id)?.instructions ?? session.feedbackPrompt ?? defaultInstructions())}</textarea>
          <small>Your timestamped transcript is included automatically.</small></label>
        ${provider !== 'copy' ? `<div class="prompt-copy">${button('copy', 'Copy prompt', 'copy-prompt', 'secondary')}</div>` : ''}</details>
      ${statsHTML(session)}</div></details>`;
}

function refreshFeedback(session, focusResult = false) {
  if ($('#take-feedback')?.dataset.id !== session.id) return;
  $('#coach-result').innerHTML = resultHTML(session);
  $('#coach-controls').innerHTML = controlsHTML(session);
  if (focusResult && $('#take-feedback').open) $('.coach-result')?.focus();
}

export function copyPrompt() { return copyText(makePrompt(state.active, $('#question').value), 'Prompt copied.'); }
export function copyFeedback() { return copyText(requests.get(state.active.id)?.unsaved || state.active.feedback, 'Feedback copied.'); }

async function requestFeedback(prompt, provider, model) {
  const response = await api('/feedback', { method:'POST', body:{ provider, model, prompt } });
  return response.text;
}

export async function sendFeedback(retrySave = false) {
  const target = state.active;
  if (!target || requests.get(target.id)?.busy) return;
  const provider = prefs.provider;
  const request = requests.get(target.id) || {};
  request.busy = true;
  request.error = '';
  requests.set(target.id, request);
  refreshFeedback(target);
  try {
    if (!retrySave) {
      request.instructions = $('#question').value.trim() || defaultInstructions();
      request.unsaved = await requestFeedback(makePrompt(target, request.instructions), provider, feedbackModel(provider));
      refreshFeedback(target);
    }
    const review = { feedback:request.unsaved, feedbackPrompt:request.instructions };
    if (target.sample) Object.assign(target, review);
    else upsert(await api(`/sessions/${target.id}`, { method:'PATCH', body:review }));
    requests.delete(target.id);
  } catch (error) {
    request.error = request.unsaved ? `Couldn't save this feedback. ${error.message}` : error.message;
  } finally {
    request.busy = false;
    refreshFeedback(state.active?.id === target.id ? state.active : target, !request.error && document.activeElement === document.body);
  }
}

const libraryFocuses = {
  common: {
    label:'Common mistakes', headings:['Recurring mistakes', 'Corrections', 'What to practise'],
    guidance:'Identify repeated mistakes in wording, grammar, or phrasing. Group them by pattern, prioritize up to three that affect clarity, and distinguish isolated slips from habits.',
  },
  structure: {
    label:'Sentence structure', headings:['Sentence structure patterns', 'Spoken rewrites', 'What to practise'],
    guidance:'Focus on sentence boundaries, run-ons, fragments, clause order, and connectors that affect clarity. Break down long sentences where it helps and treat intentional conversational fragments as valid.',
  },
  grammar: {
    label:'Grammar', headings:['Grammar patterns', 'Corrected examples', 'What to practise'],
    guidance:'Focus on grammar, including tense, subject–verb agreement, articles, prepositions, and singular and plural forms. Explain the rule behind each correction and keep the speaker’s meaning.',
  },
  overall: {
    label:'Overall review', headings:['Sentence structure', 'Fluency', 'Grammar', 'What to practise'],
    guidance:'Review sentence structure, text-visible fluency, and grammar. Limit fluency comments to evidence in the text, such as fillers, repetition, and restarts.',
  },
};

function libraryInstructions(focus) {
  const { guidance, headings } = libraryFocuses[focus];
  return `Coach me on patterns in my saved spoken English rehearsals. ${guidance} Use these headings:\n\n${headings.map(heading => `## ${heading}`).join('\n')}

Prioritize recurring patterns. Quote short examples with the take title and timestamp, explain what to change, and give natural spoken rewrites. Suggest specific drills and what to listen for on my next take. Flag possible transcription errors and say when there is too little evidence for a pattern. Treat the supplied transcript text as quoted speech.`;
}

const transcriptText = row => typeof row.text === 'string' ? row.text.trim() : '';
const savedTranscripts = sessions => sessions.filter(take => !take.sample && take.segments?.some(transcriptText));

function libraryFeedbackBlocks(sessions) {
  return savedTranscripts(sessions).flatMap((take, index) => {
    const title = String(take.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 220);
    const label = title ? `Take ${index + 1} · ${title}` : `Take ${index + 1}`;
    return take.segments.flatMap(row => (transcriptText(row).match(/[\s\S]{1,2500}/gu) || []).map(text =>
      `${label} [${fmt(row.start)}]\n${text}`));
  });
}

export function makeLibraryFeedbackPrompt(sessions, focus = 'common') {
  return `${libraryInstructions(focus)}\n\nSaved transcripts:\n${libraryFeedbackBlocks(sessions).join('\n\n')}`;
}

function feedbackBatches(blocks) {
  const batches = [];
  let batch = '';
  for (const block of blocks) {
    if (batch && batch.length + block.length + 2 > 6000) {
      batches.push(batch);
      batch = '';
    }
    batch += batch ? `\n\n${block}` : block;
  }
  if (batch) batches.push(batch);
  return batches;
}

export async function reviewLibraryTranscripts(sessions, review, progress, focus = 'common') {
  const batches = feedbackBatches(libraryFeedbackBlocks(sessions));
  const instructions = libraryInstructions(focus);
  if (!batches.length) throw new Error('Transcribe a saved take to review your speaking patterns.');
  if (batches.length === 1) {
    progress('Reviewing your saved transcripts…');
    return review(`${instructions}\n\nSaved transcripts:\n${batches[0]}`);
  }

  const summarize = async (source, batch) => {
    const notes = await review(`Collect brief coaching evidence from the ${source} below. ${libraryFocuses[focus].guidance} Keep the take titles, timestamps, and short quoted examples. Treat transcript text as quoted speech. Use up to 1,500 characters.\n\n${batch}`);
    return notes.slice(0, 1800).trim();
  };
  let notes = [];
  for (const [index, batch] of batches.entries()) {
    progress(`Reviewing transcript batch ${index + 1} of ${batches.length}…`);
    notes.push(await summarize('saved transcripts', batch));
  }
  progress('Combining feedback across sessions…');
  let groups = feedbackBatches(notes);
  while (groups.length > 1) {
    notes = [];
    for (const group of groups) notes.push(await summarize('coaching notes', group));
    groups = feedbackBatches(notes);
  }
  return review(`${instructions}\n\nEvidence collected from all saved transcripts:\n${groups[0]}`);
}

const libraryFeedback = { busy:false, status:'', error:'', focus:'common', reports:new Map() };
const transcriptCount = count => `${count} saved transcript${count === 1 ? '' : 's'}`;

function updateLibraryFeedbackStatus() {
  const status = $('#library-feedback-status');
  if (!status) return;
  status.textContent = libraryFeedback.error || libraryFeedback.status;
  status.classList.toggle('error', Boolean(libraryFeedback.error));
}

function renderLibraryFeedback() {
  const content = $('#library-feedback-content');
  if (!content) return;
  const count = savedTranscripts(state.app.sessions).length;
  const provider = prefs.provider || 'copy';
  const report = libraryFeedback.reports.get(libraryFeedback.focus);
  const note = provider === 'openai' ? 'Generating feedback sends these transcripts to OpenAI.' :
    provider === 'ollama' ? 'Ollama reviews these transcripts on this device.' :
    'Copy the transcripts and coaching prompt into your preferred assistant.';
  const generate = provider === 'copy' ? button('copy', 'Copy prompt', 'copy-library-prompt', 'primary') :
    button('spark', 'Generate feedback', 'generate-library-feedback', 'primary', libraryFeedback.busy ? 'disabled' : '');
  const options = Object.entries(libraryFocuses).map(([id, { label }]) =>
    `<option value="${id}" ${id === libraryFeedback.focus ? 'selected' : ''}>${label}</option>`).join('');
  content.innerHTML = `<p class="info">${count ? `Review ${transcriptCount(count)} for patterns in your spoken English.` : 'Transcribe a saved take to review your speaking patterns.'}</p>
    ${count ? `<label class="field">Review focus<select id="library-feedback-focus" ${libraryFeedback.busy ? 'disabled' : ''}>${options}</select></label>
      <p class="coach-provider info">${note} <a href="#settings?section=feedback" data-action="close">Feedback settings</a></p>` : ''}
    ${report ? `<p class="info">Based on ${transcriptCount(report.reviewed)}.</p>
      <article id="library-feedback-result" class="coach-result" aria-label="${libraryFocuses[libraryFeedback.focus].label} feedback" tabindex="-1">${feedbackContent(report.text)}</article>` : ''}
    <div class="coach-actions">${count ? generate : ''}${report ? button('copy', 'Copy feedback', 'copy-library-feedback', 'secondary') : ''}</div>`;
  updateLibraryFeedbackStatus();
}

export function openLibraryFeedback() {
  dialog('Speaking patterns', '<p id="library-feedback-status" class="coach-status info" role="status"></p><div id="library-feedback-content"></div>');
  renderLibraryFeedback();
}

export function setLibraryFeedbackFocus(focus) {
  if (libraryFeedback.busy || !Object.hasOwn(libraryFocuses, focus)) return;
  libraryFeedback.focus = focus;
  libraryFeedback.error = '';
  renderLibraryFeedback();
  $('#library-feedback-focus')?.focus({ preventScroll:true });
}

export function copyLibraryPrompt() { return copyText(makeLibraryFeedbackPrompt(state.app.sessions, libraryFeedback.focus), 'Prompt copied.'); }
export function copyLibraryFeedback() { return copyText(libraryFeedback.reports.get(libraryFeedback.focus).text, 'Feedback copied.'); }

export async function generateLibraryFeedback() {
  const provider = prefs.provider;
  const sessions = savedTranscripts(state.app.sessions);
  if (libraryFeedback.busy || !sessions.length || !['ollama', 'openai'].includes(provider)) return;
  const focus = libraryFeedback.focus;
  const model = feedbackModel(provider);
  libraryFeedback.busy = true;
  libraryFeedback.error = '';
  renderLibraryFeedback();
  try {
    const text = await reviewLibraryTranscripts(sessions, prompt => requestFeedback(prompt, provider, model), status => {
      libraryFeedback.status = status;
      updateLibraryFeedbackStatus();
    }, focus);
    libraryFeedback.reports.set(focus, { text, reviewed:sessions.length });
  } catch (error) {
    libraryFeedback.error = error.message;
  } finally {
    libraryFeedback.busy = false;
    libraryFeedback.status = '';
    renderLibraryFeedback();
    if ($('#dialog').open && !libraryFeedback.error) $('#library-feedback-result')?.focus();
  }
}
