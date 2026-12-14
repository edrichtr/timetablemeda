import { DAY_NAMES, SHIFTS, TIMEZONE, assetPath } from './constants';
import { WeekConfig } from './cycle';
import { RegistrationRecord } from './scheduling';
import { dayDate, fmtDayMonth } from './utils';

let assets: Promise<[typeof import('jspdf'), string]> | undefined;

async function loadAssets() {
  if (!assets) {
    assets = Promise.all([
      import('jspdf'),
      fetch(assetPath('/DejaVuSans.ttf')).then(async response => {
        if (!response.ok) throw new Error('font');
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x4000) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
        }
        return btoa(binary);
      }),
    ]).catch(() => {
      assets = undefined;
      throw new Error('Không tải được bộ tạo PDF hoặc phông chữ. Vui lòng thử lại.');
    });
  }
  return assets;
}

export async function exportSchedulePDF({
  cells,
  config,
  title = 'Mê Đá · Lịch làm việc',
  registrations = [],
}: {
  cells: Record<string, string[]>;
  config: WeekConfig;
  title?: string;
  registrations?: RegistrationRecord[];
}) {
  const [{ jsPDF }, font] = await loadAssets();
  const autoTableMod = await import('jspdf-autotable');
  const autoTable = autoTableMod.default || autoTableMod.autoTable;

  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true, putOnlyUsedFonts: true });
  pdf.addFileToVFS('DejaVuSans.ttf', font);
  pdf.addFont('DejaVuSans.ttf', 'Meda', 'normal');
  pdf.setFont('Meda', 'normal');
  pdf.setProperties({ title: title + ' · ' + config.week });

  const width = pdf.internal.pageSize.getWidth();
  const height = pdf.internal.pageSize.getHeight();
  const date = (i: number) => dayDate(config.week, i).toLocaleDateString('vi-VN', { timeZone: TIMEZONE });
  const range = date(0) + ' – ' + date(DAY_NAMES.length - 1);

  const base = {
    theme: 'grid' as const,
    startY: 29,
    margin: { top: 29, bottom: 15, left: 12, right: 12 },
    styles: { font: 'Meda', fontStyle: 'normal' as const, fontSize: 9, cellPadding: 2.2, overflow: 'linebreak' as const, valign: 'middle' as const },
    headStyles: { font: 'Meda', fontStyle: 'normal' as const, fillColor: [47, 93, 80] as [number, number, number] },
    alternateRowStyles: { fillColor: [249, 246, 241] as [number, number, number] },
    showHead: 'everyPage' as const,
    rowPageBreak: 'avoid' as const,
  };

  const shifts = SHIFTS.map(([, label, time]) => label + '  ' + time);
  const body = DAY_NAMES.flatMap((label, i) => {
    const day = label + ' · ' + fmtDayMonth(dayDate(config.week, i));
    const groups = SHIFTS.map(([code]) => cells[i + code] || []);
    return Array.from({ length: Math.max(1, ...groups.map(g => g.length)) }, (_, row) => [
      day,
      ...groups.map(names => String(names[row] ?? (names.length || row ? '' : '—')).normalize('NFC')),
    ]);
  });

  autoTable(pdf, {
    ...base,
    head: [['Ngày', ...shifts]],
    body,
    columnStyles: { 0: { cellWidth: 36 }, 1: { cellWidth: 79 }, 2: { cellWidth: 79 }, 3: { cellWidth: 79 } },
  });

  const schedulePages = pdf.getNumberOfPages();
  if (registrations.length) {
    pdf.addPage();
    const rows = [...registrations].sort((a, b) => a.name.localeCompare(b.name, 'vi')).map((reg, i) => {
      const slots = DAY_NAMES.flatMap((day, d) => SHIFTS.filter(([code]) => reg.slots?.[d + code]).map(([, shift]) => day + ' ' + shift));
      return [String(i + 1), reg.name.normalize('NFC'), String(slots.length), slots.join(', ')];
    });
    autoTable(pdf, {
      ...base,
      head: [['STT', 'Nhân viên', 'Số ca', 'Ca đăng ký']],
      body: rows,
      columnStyles: { 0: { cellWidth: 16 }, 1: { cellWidth: 65 }, 2: { cellWidth: 18 } },
    });
  }

  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    pdf.setPage(i);
    pdf.setFont('Meda', 'normal');
    pdf.setFontSize(16);
    pdf.setTextColor(55, 41, 31);
    pdf.text(i <= schedulePages ? title : 'Mê Đá · Danh sách đăng ký', 12, 13);
    pdf.setFontSize(10);
    pdf.text(range, 12, 21);
    pdf.setFontSize(8);
    pdf.text('Trang ' + i + ' / ' + pages, width - 12, height - 7, { align: 'right' });
  }
  await pdf.save('MeDa_Lich_' + config.week + '.pdf', { returnPromise: true });
}
