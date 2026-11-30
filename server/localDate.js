/**
 * Бизнес-даты в часовом поясе филиалов (по умолчанию Asia/Tashkent, env APP_TIMEZONE).
 * Сервер/контейнер обычно в UTC: new Date().toISOString().slice(0, 10) до 05:00 по Ташкенту
 * давал вчерашнюю дату. Для «сегодня» всегда использовать эти функции.
 */
export const BUSINESS_TIME_ZONE = process.env.APP_TIMEZONE || 'Asia/Tashkent';

/** YYYY-MM-DD для момента `date` в бизнес-часовом поясе. */
export function businessDateIso(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function todayIso() {
  return businessDateIso(new Date());
}

/** Сдвиг календарной даты YYYY-MM-DD на n дней. */
export function addDaysIso(iso, days) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(days || 0)));
  return dt.toISOString().slice(0, 10);
}
