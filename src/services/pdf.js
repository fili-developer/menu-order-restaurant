import { appName } from '../config/appName';

function pdfText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '-')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

const statusLabels = {
  submitted: 'New order',
  preparing: 'Preparing',
  ready: 'Ready for pickup',
  served: 'Served',
  closed: 'Paid & closed',
  cancelled: 'Cancelled',
};

function billLines(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  const status = statusLabels[order.status] || order.status || 'Unknown';
  const lines = [
    appName,
    `Status: ${status}`,
    '',
    `Bill #${order.id}`,
    `Table ${order.table_number ?? '-'}`,
    `Date: ${order.created_at ? new Date(order.created_at).toLocaleDateString() : '-'}`,
    '',
  ];

  if (items.length === 0) lines.push('No items.');
  items.forEach((item) => {
    lines.push(`${item.quantity || 1} x ${item.item_name || 'Item'} - $${((item.total_cents || 0) / 100).toFixed(2)}`);
  });

  lines.push('', `Total: $${((order.totalCents || 0) / 100).toFixed(2)}`);
  lines.push(`Paid: $${((order.paidCents || 0) / 100).toFixed(2)}`);
  lines.push(`Due: $${((order.dueCents || 0) / 100).toFixed(2)}`);
  return lines;
}

function createBillPdf(order) {
  const lines = billLines(order);
  const pageCount = 1;
  const fontObject = 3;
  const firstPageObject = 4;
  const contentObject = firstPageObject + pageCount;

  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${firstPageObject + index} 0 R`).join(' ')}] /Count ${pageCount} >>`;
  objects[fontObject] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

  objects[firstPageObject] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObject} 0 R >> >> /Contents ${contentObject} 0 R >>`;

  const streamLines = ['BT', '/F1 12 Tf', '50 760 Td', '14 TL'];
  lines.forEach((line) => streamLines.push(`(${pdfText(line)}) Tj`, 'T*'));
  streamLines.push('ET');
  const stream = streamLines.join('\n');
  objects[contentObject] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let objectNumber = 1; objectNumber < objects.length; objectNumber += 1) {
    if (!objects[objectNumber]) continue;
    offsets[objectNumber] = pdf.length;
    pdf += `${objectNumber} 0 obj\n${objects[objectNumber]}\nendobj\n`;
  }

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length}\n`;
  pdf += '0000000000 65535 f \n';
  for (let objectNumber = 1; objectNumber < objects.length; objectNumber += 1) {
    if (objects[objectNumber]) {
      pdf += `${String(offsets[objectNumber]).padStart(10, '0')} 00000 n \n`;
    } else {
      pdf += '0000000000 00000 f \n';
    }
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return pdf;
}

export function downloadBillsPdf(orders) {
  const bills = orders && orders.length ? orders : [];
  if (bills.length === 0) return;

  bills.forEach((order) => {
    const blob = new Blob([createBillPdf(order)], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `bill-${order.id}-${new Date().toISOString().slice(0, 10)}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  });
}
