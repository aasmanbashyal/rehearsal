import { selectedModel, state } from './state.js';
import { button, dialog, escape, formatStorage, iconButton } from './ui.js';
import { prefs, savePrefs } from './preferences.js';

function modelRow(model, choice, current) {
  const name = escape(model.name), id = escape(model.id);
  const ready = model.installed && state.app.engineReady;
  const downloading = current?.id === model.id && current.stage !== 'error';
  const actionLabel = model.installed ? `Set up engine for ${name}` : `Download ${name}`;
  const busy = current && current.stage !== 'error';
  const download = ready ? '' : iconButton('download', actionLabel, 'install', `data-id="${id}"${busy || !state.app.canInstall ? ' disabled' : ''}`);
  const remove = model.installed ? iconButton('trash', `Remove ${name}`, 'remove-model', `data-id="${id}"${busy ? ' disabled' : ''}`) : '';
  return `<li class="model-row">
    ${ready ? `<label class="model-name"><input type="radio" name="asr" value="${id}" ${model.id === choice ? 'checked' : ''}><strong>${name}</strong></label>` :
      `<span class="model-name"><strong>${name}</strong></span>`}
    <div class="model-meta"><span>${formatStorage(model.size)}</span>
      ${Number.isFinite(model.wordErrorRate) ? `<span title="Handy’s English word error rate on FLEURS">${model.wordErrorRate.toFixed(2)}% word error</span>` : ''}
      ${model.recommended ? '<span class="model-recommended">Recommended</span>' : ''}</div>
    <div class="model-action">${downloading ?
      `<progress ${current.total ? `value="${current.loaded}" max="${current.total}"` : ''} aria-label="Download progress"></progress><span>${current.stage === 'engine' ? 'Downloading engine' : current.stage === 'model' ? `Downloading · ${formatStorage(current.loaded)}` : 'Starting download'}</span>` :
      download + remove}</div>
    ${current?.id === model.id && current.stage === 'error' ? `<p class="model-error">${escape(current.message)} Check your connection and retry.</p>` : ''}
  </li>`;
}

function modelsHTML() {
  if (!state.app.models.length) return '<p class="info">Checking installed models…</p>';
  const current = state.app.download;
  const choice = selectedModel();
  const downloaded = state.app.models.filter(model => model.installed);
  const available = state.app.models.filter(model => !model.installed);
  const downloadedSize = formatStorage(downloaded.reduce((size, model) => size + model.size, 0));
  const group = (id, title, models, note = '') => models.length ? `<section class="model-group" aria-labelledby="${id}">
    <div class="model-group-heading"><h3 id="${id}">${title}</h3>${note ? `<span>${note}</span>` : ''}</div>
    <ul>${models.map(model => modelRow(model, choice, current)).join('')}</ul>
  </section>` : '';
  const catalogNotice = state.catalogRequest ? 'Checking Handy…' : state.app.catalogCurrent === false ? 'Handy is unavailable. Showing the models already listed.' : state.app.catalogCurrent ? 'Model list is up to date.' : '';
  return `${!(state.app.mediaReady ?? state.app.ffmpegReady) ? '<p class="warning">Install FFmpeg and add it to PATH to save and transcribe recordings.</p>' : ''}${!state.app.canInstall ? '<p class="warning">This platform needs a manually installed transcribe.cpp library. See README.</p>' : ''}
  ${downloaded.length ? '' : '<p class="info model-intro">Download a model to transcribe and jump to lines in your recordings offline.</p>'}
  <div id="model-options" role="group" aria-label="English transcription models">
    ${group('downloaded-models', 'Downloaded', downloaded, `${downloadedSize} total`)}
    ${group('available-models', 'Available for download', available)}
  </div>
  <div class="catalog-footer">${button('restart', 'Refresh model list', 'refresh-models', 'secondary', 'aria-controls="model-options"')}
    <p class="info">English benchmark · Lower word error is better. <a href="https://github.com/cjpais/Handy/blob/main/src-tauri/src/catalog/catalog.json" target="_blank" rel="noreferrer">Handy catalog</a></p><p class="info" role="status">${catalogNotice}</p>
  </div>`;
}

function offerTranscriptionSetup() {
  const model = state.app.models.find(entry => entry.recommended);
  if (!state.app.desktop || !state.app.canInstall || !model || state.app.download ||
      state.app.models.some(entry => entry.installed) || prefs.transcriptionSetupSeen) return;
  const modal = dialog('Set up transcription',
    `<p class="info">Download a speech model to transcribe your takes offline. You can record and play back takes without it.</p>
    <div class="dialog-actions">${button(null, 'Skip for now', 'close', 'secondary')}
    ${button('download', `Download model (${formatStorage(model.size)})`, 'install', 'primary', `data-id="${model.id}" data-first-run`)}</div>`);
  modal.addEventListener('close', () => {
    prefs.transcriptionSetupSeen = true;
    savePrefs();
  }, { once: true });
}

export { modelsHTML, offerTranscriptionSetup };
