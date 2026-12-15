import { TIMEZONE, SHIFTS, ShiftCode } from './constants';

export const OPEN_CHECKLIST_GRACE_MINUTES = 30;

export const CHECKLIST_RULES = [
  'Đến đúng giờ và Check-in trên nhóm Zalo.',
  'Đi muộn báo Leader trước ít nhất 30 phút; nghỉ đột xuất báo trước ít nhất 6 tiếng.',
  'Mọi mục yêu cầu hình ảnh đều phải chụp thực tế tại ca làm việc.',
  'Báo cáo ĐẦU CA nộp trong vòng 30 phút kể từ giờ vào ca; quá 30 phút sẽ tự động báo Zalo & tính điểm trễ.',
];

export type ChecklistItemType = 'status' | 'text' | 'photo' | 'number' | 'multi';
export type ReportType = 'dau_ca' | 'cuoi_ca' | 'custom';

export interface ChecklistItemDef {
  id: string;
  group?: string;
  fieldKey?: string;
  label: string;
  helper?: string;
  placeholder?: string;
  type: ChecklistItemType;
  required: boolean;
  options?: string[];
  allowOther?: boolean;
}

export interface ChecklistTemplate {
  id: string;
  reportType: ReportType;
  dueMode: 'start+30m' | 'end';
  title: string;
  description: string;
  shifts: ShiftCode[];
  enabled: boolean;
  notifyZalo: boolean;
  items: ChecklistItemDef[];
}

export interface ChecklistAnswerValue {
  status?: string;
  note?: string;
  value?: string | number;
  dataUrl?: string;
  selected?: string[];
  otherText?: string;
}

export interface FormattedAnswer {
  label: string;
  type: string;
  value: string;
  selected?: string[];
  rows?: Array<{ label: string; value: string }>;
}

export const DEFAULT_CHECKLIST_TEMPLATES: ChecklistTemplate[] = [
  {
    id: 'dau_ca',
    reportType: 'dau_ca',
    dueMode: 'start+30m',
    title: 'Báo cáo ĐẦU CA (Check-in, Phòng học, Nhà xe & Set up)',
    description: 'Hoàn thành trong 30 phút đầu ca làm. Nộp muộn quá 30 phút hệ thống tự cảnh báo Zalo và trừ điểm hiệu suất.',
    shifts: ['C', 'T1', 'T2'],
    enabled: true,
    notifyZalo: true,
    items: [
      { id: 'dc_1', group: '5. Xác nhận hoàn thành các đầu việc đầu ca', fieldKey: 'openCheckin', label: 'Đã đến đúng giờ và Check-in lên nhóm Zalo', type: 'status', required: true },
      { id: 'dc_2', group: '5. Xác nhận hoàn thành các đầu việc đầu ca', fieldKey: 'openLights', label: 'Đã mở cửa và bật hệ thống điện chiếu sáng chung', type: 'status', required: true },
      { id: 'dc_3', group: '5. Xác nhận hoàn thành các đầu việc đầu ca', fieldKey: 'openClassrooms', label: 'Đã kiểm tra, dọn dẹp vệ sinh và xếp lại bàn ghế các phòng học', type: 'status', required: true },
      { id: 'dc_4', group: '5. Xác nhận hoàn thành các đầu việc đầu ca', fieldKey: 'openAc', label: 'Đã bật điện và bật điều hòa tại các phòng học', type: 'status', required: true },
      { id: 'dc_5', group: '5. Xác nhận hoàn thành các đầu việc đầu ca', fieldKey: 'openParking', label: 'Đã ra trông và hướng dẫn sắp xếp xe cho học sinh (khi bác bảo vệ chưa đến)', type: 'status', required: true },
      { id: 'dc_6', group: '5. Xác nhận hoàn thành các đầu việc đầu ca', fieldKey: 'openCounter', label: 'Đã xuống kiểm tra và set up đầy đủ quầy đồ Mê Đá', type: 'status', required: true },
      { id: 'dc_photo_room', group: 'Hình ảnh nghiệm thu đầu ca', fieldKey: 'photoClassrooms', label: '6. Chụp ảnh các Phòng học sau khi dọn dẹp', helper: 'Yêu cầu chụp rõ bàn ghế ngay ngắn, đèn và điều hòa đã bật.', type: 'photo', required: true },
      { id: 'dc_photo_counter', group: 'Hình ảnh nghiệm thu đầu ca', fieldKey: 'photoCounter', label: '7. Chụp ảnh Quầy Mê Đá sau khi Set up xong', helper: 'Chụp toàn cảnh quầy pha chế, bánh Karo, xúc xích, cốc, dụng cụ đã sẵn sàng.', type: 'photo', required: true },
      { id: 'dc_photo_parking', group: 'Hình ảnh nghiệm thu đầu ca', fieldKey: 'photoParking', label: '8. Chụp ảnh khu vực để xe đầu giờ', helper: 'Chụp tình trạng xe của học sinh đã được hướng dẫn xếp gọn gàng.', type: 'photo', required: true },
    ],
  },
  {
    id: 'cuoi_ca',
    reportType: 'cuoi_ca',
    dueMode: 'end',
    title: 'Báo cáo CUỐI CA (Vệ sinh, Kiểm kê nguyên liệu & Seeding)',
    description: 'Kiểm tra công việc cuối ca, tồn kho nước/siro/đồ khô, cảnh báo hàng sắp hết và báo cáo bài Seeding.',
    shifts: ['C', 'T1', 'T2'],
    enabled: true,
    notifyZalo: true,
    items: [
      { id: 'cc_1', group: '10. Xác nhận công việc trong ca và cuối ca', fieldKey: 'closeGreet', label: 'Đã chủ động giao tiếp, bắt chuyện và mời khách khéo léo', type: 'status', required: true },
      { id: 'cc_2', group: '10. Xác nhận công việc trong ca và cuối ca', fieldKey: 'closeCleanShift', label: 'Đã chủ động dọn dẹp vệ sinh xung quanh trong thời gian vắng khách', type: 'status', required: true },
      { id: 'cc_3', group: '10. Xác nhận công việc trong ca và cuối ca', fieldKey: 'closeNewDrink', label: 'Đã thử nghiệm món mới (nếu có confirm từ Leader)', type: 'status', required: false },
      { id: 'cc_4', group: '10. Xác nhận công việc trong ca và cuối ca', fieldKey: 'closeWashCounter', label: 'Đã rửa sạch dụng cụ, lau dọn quầy kệ và bảo quản nguyên liệu cuối ca', type: 'status', required: true },
      { id: 'cc_5', group: '10. Xác nhận công việc trong ca và cuối ca', fieldKey: 'closeTrashPower', label: 'Đã thu gom rác và kiểm tra tắt điện, nước, điều hòa trước khi về', type: 'status', required: true },
      {
        id: 'cc_water',
        group: 'Kiểm kê nguyên liệu & Vận hành cuối ca',
        fieldKey: 'waterStock',
        label: '11. Tồn kho cuối ca - NGUYÊN LIỆU NƯỚC còn những gì & số lượng bao nhiêu?',
        helper: 'Liệt kê rõ số lượng/dung tích còn lại của từng loại.',
        placeholder: '- Soda (số lon):\n- Nước cốt thái xanh:\n- Sữa tươi (số hộp/lít):\n- Sữa đặc (số hộp/lon):\n- Nước Tam Cốc (cốt/cam/chanh):\n- Trà Ô Long TEA+ (số chai):\n- Các nguyên liệu nước khác (nếu có):',
        type: 'text',
        required: true,
      },
      {
        id: 'cc_syrup',
        group: 'Kiểm kê nguyên liệu & Vận hành cuối ca',
        fieldKey: 'syrupStock',
        label: '12. Tồn kho cuối ca - CÁC LOẠI SIRO còn những vị nào & lượng còn lại?',
        helper: 'Ghi rõ từng vị siro hiện có và ước lượng còn lại.',
        placeholder: 'VD: Siro đào còn 1/2 chai, Siro dâu còn 1 chai nguyên, Đường nước còn...',
        type: 'text',
        required: true,
      },
      {
        id: 'cc_dry',
        group: 'Kiểm kê nguyên liệu & Vận hành cuối ca',
        fieldKey: 'dryStock',
        label: '13. Tồn kho cuối ca - NGUYÊN LIỆU KHÔ, ĐỒ ĂN & VẬT DỤNG còn những gì?',
        helper: 'Liệt kê rõ số lượng còn lại từng nhóm.',
        placeholder: '- Trà khô / Bột pha chế / Đường / Topping khô:\n- Bánh Karo (số chiếc/bịch):\n- Xúc xích CP RED & CP GOLD:\n- Cốc nhựa, nắp, ống hút, túi đựng, đá viên:',
        type: 'text',
        required: true,
      },
      {
        id: 'cc_alert',
        group: 'Kiểm kê nguyên liệu & Vận hành cuối ca',
        fieldKey: 'lowStockAlert',
        label: '14. ⚠️ CẢNH BÁO: Những nguyên liệu nào SẮP HẾT số lượng hoặc ĐÃ HẾT?',
        helper: 'Liệt kê tên nguyên liệu cần nhập gấp. Nếu tất cả đều đủ, ghi "Đầy đủ".',
        placeholder: 'VD: Sữa đặc còn 1/3 hộp, Soda còn 2 lon... (hoặc ghi "Đầy đủ")',
        type: 'text',
        required: true,
      },
      {
        id: 'cc_photo_clean',
        group: 'Kiểm kê nguyên liệu & Vận hành cuối ca',
        fieldKey: 'photoCloseClean',
        label: '15. Chụp ảnh Quầy đã dọn sạch sẽ & Kho nguyên liệu cuối ca',
        helper: 'Chụp mặt quầy sau vệ sinh, ảnh nguyên liệu tồn kho và thùng rác.',
        type: 'photo',
        required: true,
      },
      {
        id: 'cc_orders',
        group: 'Kiểm kê nguyên liệu & Vận hành cuối ca',
        fieldKey: 'dailyOrders',
        label: 'Số đơn hàng bán được trong ngày (đã order và gửi bill lên Zalo chưa?)',
        placeholder: 'VD: 12 đơn (4 trà đào, 5 soda, 3 bánh Karo) - Đã gửi bill lên Zalo',
        type: 'text',
        required: true,
      },
      {
        id: 'cc_seed_count',
        group: 'CHECKLIST BÁO CÁO SEEDING',
        fieldKey: 'seedingCount',
        label: '16. Tổng số bài Seeding đã đăng trong ca',
        helper: 'Nhập số nguyên (nếu không có nhập 0).',
        placeholder: '0',
        type: 'number',
        required: true,
      },
      {
        id: 'cc_seed_channels',
        group: 'CHECKLIST BÁO CÁO SEEDING',
        fieldKey: 'seedingChannels',
        label: '17. Kênh / Nền tảng đã đăng bài Seeding',
        type: 'multi',
        required: true,
        allowOther: true,
        options: ['Group Facebook', 'Fanpage / Facebook cá nhân', 'TikTok', 'Threads / Instagram', 'Zalo'],
      },
      {
        id: 'cc_seed_links',
        group: 'CHECKLIST BÁO CÁO SEEDING',
        fieldKey: 'seedingLinks',
        label: '18. Danh sách LINK minh chứng các bài Seeding đã đăng',
        helper: 'Mỗi link xuống 1 dòng. Nếu số bài là 0 thì ghi "Không có".',
        placeholder: 'Dán mỗi link xuống 1 dòng hoặc ghi "Không có"',
        type: 'text',
        required: true,
      },
      {
        id: 'cc_notes',
        group: 'CHECKLIST BÁO CÁO SEEDING',
        fieldKey: 'extraNotes',
        label: '19. Ghi chú phát sinh / Đề xuất nhập hàng / Thử món mới (nếu có)',
        placeholder: 'Ghi chú thêm (không bắt buộc)...',
        type: 'text',
        required: false,
      },
    ],
  },
];

const VALID_TYPES = new Set<ChecklistItemType>(['status', 'text', 'photo', 'number', 'multi']);
const VALID_SHIFTS = new Set<string>(SHIFTS.map(([code]) => code));
const SAFE_IMAGE_URL = /^(?:data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+|https:\/\/drive\.google\.com\/open\?id=[A-Za-z0-9_-]+|https:\/\/(?:firebasestorage\.googleapis\.com|storage\.googleapis\.com)\/[^\s"'<>]+)$/;

export function isSafePhotoUrl(url: unknown): url is string {
  return typeof url === 'string' && SAFE_IMAGE_URL.test(url);
}

export function cloneDefaultTemplates(): ChecklistTemplate[] {
  return DEFAULT_CHECKLIST_TEMPLATES.map(tpl => ({
    ...tpl,
    shifts: [...tpl.shifts],
    items: tpl.items.map(item => ({
      ...item,
      ...(item.options ? { options: [...item.options] } : {}),
    })),
  }));
}

export function normalizeTemplates(raw: unknown): ChecklistTemplate[] {
  if (!Array.isArray(raw) || !raw.length) return cloneDefaultTemplates();
  const list: ChecklistTemplate[] = raw.map((rawTpl, idx) => {
    const tpl = (rawTpl || {}) as Record<string, unknown>;
    const id = typeof tpl.id === 'string' && tpl.id.trim()
      ? tpl.id.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
      : 'checklist_' + (idx + 1);
    const reportType: ReportType = tpl.reportType === 'dau_ca' || id === 'dau_ca'
      ? 'dau_ca'
      : tpl.reportType === 'cuoi_ca' || id === 'cuoi_ca'
        ? 'cuoi_ca'
        : 'custom';
    const dueMode: 'start+30m' | 'end' = tpl.dueMode === 'start+30m' || reportType === 'dau_ca' ? 'start+30m' : 'end';
    const title = typeof tpl.title === 'string' && tpl.title.trim() ? tpl.title.trim().slice(0, 120) : 'Checklist ' + (idx + 1);
    const description = typeof tpl.description === 'string' ? tpl.description.trim().slice(0, 260) : '';
    const shifts: ShiftCode[] = Array.isArray(tpl.shifts) && tpl.shifts.some(s => VALID_SHIFTS.has(String(s)))
      ? (tpl.shifts.filter(s => VALID_SHIFTS.has(String(s))) as ShiftCode[])
      : ['C', 'T1', 'T2'];
    const items: ChecklistItemDef[] = Array.isArray(tpl.items)
      ? tpl.items.map((rawItem, j): ChecklistItemDef => {
        const item = (rawItem || {}) as Record<string, unknown>;
        const type: ChecklistItemType = VALID_TYPES.has(item.type as ChecklistItemType) ? (item.type as ChecklistItemType) : 'status';
        const clean: ChecklistItemDef = {
          id: typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 48) : id + '_' + (j + 1),
          label: typeof item.label === 'string' ? item.label.trim().slice(0, 200) : '',
          type,
          required: item.required !== false,
        };
        if (typeof item.group === 'string' && item.group.trim()) clean.group = item.group.trim().slice(0, 100);
        if (typeof item.fieldKey === 'string' && item.fieldKey.trim()) clean.fieldKey = item.fieldKey.trim().slice(0, 48);
        if (typeof item.helper === 'string' && item.helper.trim()) clean.helper = item.helper.trim().slice(0, 320);
        if (typeof item.placeholder === 'string' && item.placeholder.trim()) clean.placeholder = item.placeholder.trim().slice(0, 500);
        if (type === 'multi') {
          clean.options = Array.isArray(item.options) && item.options.length
            ? item.options.map(o => String(o).trim()).filter(Boolean).slice(0, 15)
            : ['Group Facebook', 'Fanpage / Facebook cá nhân', 'TikTok', 'Threads / Instagram', 'Zalo'];
          clean.allowOther = item.allowOther !== false;
        }
        return clean;
      }).filter(item => item.label)
      : [];
    return {
      id,
      reportType,
      dueMode,
      title,
      description,
      shifts,
      enabled: tpl.enabled !== false,
      notifyZalo: tpl.notifyZalo !== false,
      items,
    };
  }).filter(tpl => tpl.items.length > 0);
  return list.length ? list : cloneDefaultTemplates();
}

export function todayVietnam(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE }).format(now);
}

export function guessCurrentShift(now = new Date()): ShiftCode {
  const vnTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(now);
  const [h, m] = vnTime.split(':').map(Number);
  const minutes = h * 60 + m;
  if (minutes < 17 * 60) return 'C';
  if (minutes < 20 * 60) return 'T1';
  return 'T2';
}

export function shiftStartMs(date: string, shiftCode: string): number | null {
  const shift = SHIFTS.find(([code]) => code === shiftCode);
  if (!shift || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const start = shift[2].split('–')[0];
  const ms = Date.parse(date + 'T' + start + ':00+07:00');
  return Number.isFinite(ms) ? ms : null;
}

export function shiftOpenDeadlineMs(date: string, shiftCode: string, graceMinutes = OPEN_CHECKLIST_GRACE_MINUTES): number | null {
  const start = shiftStartMs(date, shiftCode);
  return start !== null ? start + graceMinutes * 60000 : null;
}

export function shiftDeadlineMs(date: string, shiftCode: string): number | null {
  const shift = SHIFTS.find(([code]) => code === shiftCode);
  if (!shift || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const end = shift[2].split('–')[1];
  const ms = Date.parse(date + 'T' + end + ':00+07:00');
  return Number.isFinite(ms) ? ms : null;
}

export function guessPreferredReportType(now = new Date(), shiftCode: string = guessCurrentShift(now)): 'dau_ca' | 'cuoi_ca' {
  const today = todayVietnam(now);
  const start = shiftStartMs(today, shiftCode);
  if (!start) return 'dau_ca';
  const elapsedMin = (now.getTime() - start) / 60000;
  return elapsedMin <= 75 ? 'dau_ca' : 'cuoi_ca';
}

export function evaluateSubmissionTimeliness({ reportType, date, shift, submittedAt = Date.now() }: {
  reportType: string;
  date: string;
  shift: string;
  submittedAt?: number;
}) {
  const dueAtMs = reportType === 'dau_ca'
    ? shiftOpenDeadlineMs(date, shift, OPEN_CHECKLIST_GRACE_MINUTES)
    : shiftDeadlineMs(date, shift);
  if (!dueAtMs) return { dueAtMs: null, status: 'submitted' as const, lateMinutes: 0 };
  if (submittedAt <= dueAtMs) return { dueAtMs, status: 'on-time' as const, lateMinutes: 0 };
  const lateMinutes = Math.max(1, Math.ceil((submittedAt - dueAtMs) / 60000));
  return { dueAtMs, status: 'late' as const, lateMinutes };
}

export function assessWebAnswers(items: ChecklistItemDef[], values: Record<string, ChecklistAnswerValue> = {}) {
  let completed = 0;
  let incomplete = 0;
  for (const item of items || []) {
    const entry = values[item.id] || {};
    if (item.type === 'status') {
      if (entry.status === 'Đạt') completed++;
      else if (entry.status === 'Chưa hoàn thành') incomplete++;
    } else if (item.type === 'photo' && item.required) {
      const hasPhoto = isSafePhotoUrl(entry.dataUrl) || Boolean(String(entry.note || '').trim());
      if (hasPhoto) completed++;
      else incomplete++;
    }
  }
  return { completed, incomplete };
}

export interface PhotoEvidence {
  label: string;
  fieldKey?: string;
  dataUrl?: string;
  note?: string;
}

export function extractStructuredFields(template: ChecklistTemplate | null, values: Record<string, ChecklistAnswerValue> = {}) {
  const structured: Record<string, unknown> = {};
  const photos: PhotoEvidence[] = [];
  for (const item of template?.items || []) {
    const entry = values[item.id] || {};
    if (item.type === 'photo') {
      const hasImage = isSafePhotoUrl(entry.dataUrl);
      const note = String(entry.note || '').trim().slice(0, 240);
      if (hasImage || note) {
        photos.push({
          label: item.label,
          ...(item.fieldKey ? { fieldKey: item.fieldKey } : {}),
          ...(hasImage ? { dataUrl: entry.dataUrl } : {}),
          ...(note ? { note } : {}),
        });
      }
      if (item.fieldKey) {
        structured[item.fieldKey] = hasImage ? (note ? 'Đã chụp ảnh (' + note + ')' : 'Đã chụp ảnh') : (note || '');
      }
      continue;
    }
    if (!item.fieldKey) continue;
    if (item.type === 'status') {
      const st = entry.status || '';
      const note = String(entry.note || '').trim();
      structured[item.fieldKey] = note ? st + ' (' + note + ')' : st;
    } else if (item.type === 'number') {
      const raw = String(entry.value ?? '').trim();
      const parsed = raw === '' ? 0 : Number.parseInt(raw, 10);
      structured[item.fieldKey] = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    } else if (item.type === 'multi') {
      const selected = Array.isArray(entry.selected) ? [...entry.selected] : [];
      const otherText = String(entry.otherText || '').trim();
      if (otherText) selected.push('Khác: ' + otherText);
      structured[item.fieldKey] = selected;
    } else {
      structured[item.fieldKey] = String(entry.value || '').trim().slice(0, 1200);
    }
  }
  const seedingCount = Number.isFinite(Number(structured.seedingCount)) ? Number(structured.seedingCount) : 0;
  const lowStockAlert = typeof structured.lowStockAlert === 'string' ? structured.lowStockAlert.slice(0, 500) : '';
  return { structured, photos: photos.slice(0, 5), seedingCount, lowStockAlert };
}

export function isLowStockWarning(alertText: unknown): boolean {
  if (!alertText || typeof alertText !== 'string') return false;
  const normalized = alertText.trim().normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return false;
  return !['đầy đủ', 'day du', 'đủ', 'không có', 'khong co', 'không', 'ổn', 'ok', 'bình thường'].includes(normalized);
}

export function buildAnswersList(template: ChecklistTemplate, values: Record<string, ChecklistAnswerValue> = {}, generalNote = ''): FormattedAnswer[] {
  const answers: FormattedAnswer[] = (template.items || []).map(item => {
    const entry = values[item.id] || {};
    if (item.type === 'text' || item.type === 'number') {
      return {
        label: item.label,
        type: item.type === 'number' ? 'NUMBER' : 'TEXT',
        value: String(entry.value ?? '').trim(),
      };
    }
    if (item.type === 'multi') {
      const selected = Array.isArray(entry.selected) ? [...entry.selected] : [];
      const otherText = String(entry.otherText || '').trim();
      if (otherText) selected.push('Mục khác: ' + otherText);
      return {
        label: item.label,
        type: 'CHECKBOX',
        selected,
        value: selected.length ? selected.join(', ') : 'Không có',
      };
    }
    if (item.type === 'photo') {
      const hasImg = isSafePhotoUrl(entry.dataUrl);
      const note = String(entry.note || '').trim();
      return {
        label: item.label,
        type: 'PHOTO',
        value: hasImg ? (note ? 'Đã đính kèm ảnh (' + note + ')' : 'Đã đính kèm ảnh chụp thực tế') : (note || 'Chưa đính kèm'),
      };
    }
    const status = entry.status || '';
    const extraNote = String(entry.note || '').trim();
    return {
      label: item.label,
      type: 'MULTIPLE_CHOICE',
      value: extraNote ? status + ' (' + extraNote + ')' : status,
    };
  });
  if (generalNote && String(generalNote).trim()) {
    answers.push({ label: 'Ghi chú chung cuối phiếu', type: 'PARAGRAPH_TEXT', value: String(generalNote).trim() });
  }
  return answers;
}
