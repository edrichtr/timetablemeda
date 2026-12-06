import { checklistResponderUrl, checklistEmbedUrl } from './checklist-form-url.js';

const FORM_LINK = 'https://forms.gle/AKAbMHwniQSS1ptg9';
const FORM_RESPONDER = 'https://docs.google.com/forms/d/e/1FAIpQLSfVIlcPTrKjf4EWkSth-qwfevBXUHHTj-zSu2L90gkDoJGxTA/viewform';

export function initChecklist() {
  if (new URLSearchParams(location.search).get('view') === 'admin') return;
  const section = document.getElementById('checklist');
  const frame = document.getElementById('checklist-frame');
  const fallback = document.getElementById('checklist-fallback');
  const external = document.getElementById('checklist-external');
  const status = document.getElementById('checklist-status');
  document.getElementById('employee-actions').hidden = false;
  let loading;

  async function loadForm() {
    let url;
    try {
      const { default: api } = await import('./firebase-service.js');
      url = checklistResponderUrl((await api.checklistForm())?.url);
    } catch { /* The published responder link also works without Firestore. */ }
    external.href = url || FORM_LINK;
    frame.src = checklistEmbedUrl(url || FORM_RESPONDER);
    frame.hidden = false;
    fallback.hidden = false;
    status.hidden = true;
  }

  function showChecklist() {
    section.hidden = location.hash !== '#checklist';
    if (!section.hidden) {
      loading ||= loadForm();
      section.scrollIntoView({ block: 'start' });
    }
  }

  window.addEventListener('hashchange', showChecklist);
  showChecklist();
}
