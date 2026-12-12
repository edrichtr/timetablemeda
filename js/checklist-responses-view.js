import { SHIFTS } from './vendor/scheduling.js';
import { h, fmtDateTime } from './utils.js';
import { isSafePhotoUrl } from './checklist-templates.js';

const statuses = { 'on-time': 'Đúng hạn', late: 'Nộp muộn', unmatched: 'Chưa ghép ca', submitted: 'Đã nộp' };
const driveFile = /^https:\/\/drive\.google\.com\/open\?id=[A-Za-z0-9_-]+$/;

function answerContent(answer) {
  if (answer.rows?.length) {
    return h('dl', {}, answer.rows.flatMap(({ label, value }) => [
      h('dt', {}, label), h('dd', {}, value || 'Bỏ trống'),
    ]));
  }
  const filenames = answer.value?.split('\n');
  if (answer.type === 'FILE_UPLOAD' && filenames?.length && filenames.every(url => driveFile.test(url))) {
    return h('ul', {}, filenames.map((url, index) => h('li', {}, h('a', {
      href: url, target: '_blank', rel: 'noopener noreferrer',
    }, 'Tệp đính kèm ' + (index + 1)))));
  }
  return answer.value || 'Bỏ trống';
}

function responseDetails(response) {
  const name = response.employee || response.matchedCode || 'Chưa xác định nhân viên';
  const who = response.matchedCode && response.matchedCode !== name ? name + ' (' + response.matchedCode + ')' : name;
  const shift = SHIFTS.find(([code]) => code === response.shift)?.[1] || response.shift;
  const completed = response.assessment?.completed ?? 0;
  const incomplete = response.assessment?.incomplete ?? 0;
  const titlePrefix = response.templateTitle ? response.templateTitle + ' · ' : '';
  const statusText = response.reportType === 'dau_ca' && response.status === 'late'
    ? 'Muộn quá 30p (+' + (response.lateMinutes || 1) + 'p)'
    : (statuses[response.status] || 'Đã nhận');
  const photos = Array.isArray(response.photos) ? response.photos.filter(p => isSafePhotoUrl(p?.dataUrl)) : [];
  return h('details', { class: 'checklist-response' },
    h('summary', {}, titlePrefix + who + ' · ' + fmtDateTime(response.submittedAt) + ' · ' + statusText),
    h('p', { class: 'text-secondary' }, [response.date, shift && 'Ca ' + shift, 'Giờ Việt Nam'].filter(Boolean).join(' · ')),
    completed + incomplete > 0 && h('p', {}, completed + ' mục đạt · ' + incomplete + ' mục chưa đạt'),
    photos.length > 0 && h('div', { class: 'photo-thumbs' }, photos.map(p =>
      h('figure', { class: 'photo-thumb' },
        h('img', { src: p.dataUrl, alt: p.label || 'Ảnh checklist', loading: 'lazy' }),
        h('figcaption', {}, p.label || 'Ảnh chụp'),
      )
    )),
    h('dl', { class: 'checklist-answers' }, (response.answers || []).flatMap(answer => [
      h('dt', {}, answer.label), h('dd', {}, answerContent(answer)),
    ])),
  );
}

export function checklistResponsesView(api, range, open) {
  let cursor;
  let loaded = false;
  const list = h('div', { 'aria-live': 'polite' });
  const status = h('p', { role: 'status', class: 'text-sm text-muted' });
  const more = h('button', { type: 'button', class: 'btn btn-outline btn-sm', hidden: true, onclick: load }, 'Tải thêm');
  const panel = h('details', { class: 'checklist-responses', open },
    h('summary', {}, 'Câu trả lời checklist theo ngày nộp'), status, list, more);

  async function load() {
    if (more.disabled) return;
    more.disabled = true;
    status.textContent = 'Đang tải câu trả lời…';
    try {
      const { responses, next } = await api.checklistResponses(range, cursor);
      list.append(...responses.map(responseDetails));
      status.textContent = !loaded && !responses.length ? 'Chưa có câu trả lời trong tháng này.' : '';
      cursor = next;
      loaded = true;
      more.textContent = 'Tải thêm';
      more.hidden = !cursor;
    } catch {
      status.textContent = 'Chưa tải được câu trả lời.';
      more.textContent = 'Thử lại';
      more.hidden = false;
    } finally {
      more.disabled = false;
    }
  }
  panel.ontoggle = () => { if (panel.open && !loaded) load(); };
  if (open) load();
  return panel;
}
