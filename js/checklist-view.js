const FORM_LINK = 'https://forms.gle/bcHCH4hJnaB5nGZ36';
const FORM_EMBED = 'https://docs.google.com/forms/d/e/1FAIpQLSf8r9NwqZBpeWgEZVCI3kgqkvFCwSakblc0xR34JfTPB9bYtQ/viewform?embedded=true';

export function initChecklist() {
  if (new URLSearchParams(location.search).get('view') === 'admin') return;
  const section = document.getElementById('checklist');
  const frame = document.getElementById('checklist-frame');
  document.getElementById('employee-actions').hidden = false;
  document.getElementById('checklist-external').href = FORM_LINK;

  function showChecklist() {
    section.hidden = location.hash !== '#checklist';
    if (!section.hidden) {
      if (!frame.hasAttribute('src')) frame.src = FORM_EMBED;
      section.scrollIntoView({ block: 'start' });
    }
  }

  window.addEventListener('hashchange', showChecklist);
  showChecklist();
}
