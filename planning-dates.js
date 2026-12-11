(() => {
  const zone = 'Asia/Ho_Chi_Minh';
  const day = 86400000;
  const today = (now = new Date()) => new Intl.DateTimeFormat('sv-SE', {timeZone:zone, year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  function subtract(date, days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
    const start = new Date(date + 'T00:00:00Z');
    if (!Number.isFinite(+start) || start.toISOString().slice(0,10) !== date) return '';
    return new Date(+start - days * day).toISOString().slice(0,10);
  }
  const format = (date, lang) => new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-GB', {
    dateStyle:'long', timeZone:zone
  }).format(new Date(date + 'T00:00:00+07:00'));
  const emailValid = email => typeof email === 'string' && email.length <= 254 &&
    /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(email) &&
    !email.startsWith('.') && !email.includes('..') && !email.includes('.@');
  const api = {today, subtract, format, emailValid};
  if (typeof module !== 'undefined') module.exports = api;
  else window.PlanningDates = api;
})();
