import { validDate } from './validation.mjs';

const daysFrom = (date, days) => {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const monthStart = (year, month) => {
  const value = new Date('2000-01-01T00:00:00Z');
  value.setUTCFullYear(year, month, 1);
  return value.toISOString().slice(0, 10);
};
const months = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const dateBR = (date) => date.split('-').reverse().join('/');

export function resolveReadPeriod(text, today) {
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const [year, month] = today.split('-').map(Number);
  const dates = [...normalized.matchAll(/\b(?:(\d{2})\/(\d{2})\/(\d{4})|(\d{4}-\d{2}-\d{2}))\b/g)]
    .map((match) => match[4] || [match[3], match[2], match[1]].join('-'));
  if (dates.length) {
    if (!dates.every(validDate) || dates.length > 2 || (dates[1] && dates[1] < dates[0])) {
      return { invalid: true };
    }
    return { start: dates[0], end: daysFrom(dates.at(-1), 1) };
  }
  if (/\bultimos\s+30\s+dias\b/.test(normalized)) return { start: daysFrom(today, -29), end: daysFrom(today, 1) };
  const week = normalized.match(/\b(semana passada|proxima semana|esta semana|nessa semana|nesta semana)\b/);
  if (week) {
    const weekday = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;
    const offset = week[0] === 'semana passada' ? -7 : week[0] === 'proxima semana' ? 7 : 0;
    return { start: daysFrom(today, offset - weekday), end: daysFrom(today, offset - weekday + 7) };
  }
  const namedMonth = normalized.match(new RegExp('\\b(' + months.join('|') + ')(?:\\s*(?:de|/)\\s*(\\d{4})|\\s+(\\d{4}))?\\b'));
  if (namedMonth) {
    const selectedMonth = months.indexOf(namedMonth[1]);
    const selectedYear = Number(namedMonth[2] || namedMonth[3] || year);
    if (selectedYear < 1000 || selectedYear > 9998) return { invalid: true };
    return { start: monthStart(selectedYear, selectedMonth), end: monthStart(selectedYear, selectedMonth + 1) };
  }
  if (/\b(?:mes passado|este mes|nesse mes|neste mes|mes atual)\b/.test(normalized)) {
    const selectedMonth = /\bmes passado\b/.test(normalized) ? month - 2 : month - 1;
    return { start: monthStart(year, selectedMonth), end: monthStart(year, selectedMonth + 1) };
  }
  if (/\b(?:ano passado|este ano|nesse ano|neste ano|ano atual)\b/.test(normalized)) {
    const selectedYear = /\bano passado\b/.test(normalized) ? year - 1 : year;
    return { start: monthStart(selectedYear, 0), end: monthStart(selectedYear + 1, 0) };
  }
  const relativeDays = [...normalized.matchAll(/\b(ontem|hoje|amanha)\b/g)];
  if (relativeDays.length === 1) {
    const shift = { ontem: -1, hoje: 0, amanha: 1 }[relativeDays[0][0]];
    return { start: daysFrom(today, shift), end: daysFrom(today, shift + 1) };
  }
  return null;
}

export const periodLabel = ({ start, end }) => {
  const last = daysFrom(end, -1);
  return start === last ? dateBR(start) : dateBR(start) + ' a ' + dateBR(last);
};

export function currentMonth(today) {
  const [year, month] = today.split('-').map(Number);
  return { start: monthStart(year, month - 1), end: monthStart(year, month) };
}

export function financialTotals(rows) {
  let received = 0, receivables = 0, expenses = 0, payables = 0;
  for (const row of rows) {
    const amount = Math.round(Number(row.amount) * 100);
    if (row.type === 'receita') {
      if (row.status === 'pago') received += amount;
      else receivables += amount;
    } else if (row.type === 'despesa') {
      if (row.status === 'pago') expenses += amount;
      else payables += amount;
    }
  }
  return { billed: (received + receivables) / 100, received: received / 100,
    receivables: receivables / 100, expenses: expenses / 100, payables: payables / 100,
    balance: (received - expenses) / 100 };
}
