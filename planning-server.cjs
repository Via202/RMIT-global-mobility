const {createHash, createHmac, randomBytes, timingSafeEqual} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {resolve} = require('node:path');
const {mkdirSync} = require('node:fs');
const categories = require('./planning-categories.json');
const dates = require('./planning-dates.js');
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');
const isHex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const contact = 'mobility@rmit.edu.vn';
const schema = `
  PRAGMA journal_mode=WAL;
  PRAGMA busy_timeout=5000;
  PRAGMA secure_delete=ON;
  CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL, email TEXT NOT NULL,
    journey TEXT NOT NULL, category TEXT NOT NULL, label TEXT NOT NULL,
    important TEXT NOT NULL, lead INTEGER NOT NULL, language TEXT NOT NULL,
    reminder_date TEXT NOT NULL, due INTEGER NOT NULL, created INTEGER NOT NULL,
    verification TEXT UNIQUE, verification_expiry INTEGER NOT NULL, verified_at INTEGER,
    status TEXT NOT NULL CHECK(status IN ('pending','scheduled','accepted','delivered','failed')),
    next_attempt INTEGER NOT NULL, first_attempt INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
    lease INTEGER NOT NULL DEFAULT 0, provider_id TEXT, updated INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reminders_queue ON reminders(status,next_attempt);
  CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, expires INTEGER NOT NULL, count INTEGER NOT NULL);
`;

function settings(env = process.env) {
  const {PLANNING_DB, PLANNING_SECRET, PLANNING_SITE_URL, PLANNING_RESEND_KEY, PLANNING_FROM,
    PLANNING_TIME = '09:00', PLANNING_REPLY_TO, PLANNING_TRUST_PROXY} = env;
  if (![PLANNING_DB,PLANNING_SECRET,PLANNING_SITE_URL,PLANNING_RESEND_KEY,PLANNING_FROM].every(Boolean) ||
      PLANNING_SECRET.length < 32 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(PLANNING_TIME) ||
      (PLANNING_REPLY_TO && PLANNING_REPLY_TO !== contact)) return null;
  try {
    const site = new URL(PLANNING_SITE_URL);
    if (!(site.protocol === 'https:' || site.origin.startsWith('http://127.0.0.1:')) ||
      site.username || site.password || site.search || site.hash || !site.pathname.endsWith('/')) return null;
    return {dbPath:PLANNING_DB,secret:PLANNING_SECRET,site,key:PLANNING_RESEND_KEY,
      from:PLANNING_FROM,time:PLANNING_TIME,replyTo:PLANNING_REPLY_TO,trustProxy:PLANNING_TRUST_PROXY === '1'};
  } catch { return null; }
}

function createService(config, provider = resend(config)) {
  let filename = config.dbPath;
  if (filename !== ':memory:') {
    filename = resolve(filename);
    if (filename.startsWith(__dirname + require('node:path').sep)) throw Error('Use a database path outside the web root.');
    mkdirSync(require('node:path').dirname(filename),{recursive:true,mode:0o700});
  }
  const db = new DatabaseSync(filename);
  db.exec(schema);
  const stmt = sql => db.prepare(sql);
  const sign = value => createHmac('sha256',config.secret).update(value).digest('hex');
  const link = (action,token) => {
    const url = new URL('planning.html',config.site);
    url.hash = new URLSearchParams({action,token});
    return url.href;
  };
  const cancelLink = id => link('cancel',id + '.' + sign('cancel:' + id));
  const result = (status, error) => [status,{error}];
  function limit(key, max, duration, now) {
    const windowStart = Math.floor(now / duration) * duration;
    const row = stmt(`INSERT INTO rate_limits VALUES (?,?,1) ON CONFLICT(key)
      DO UPDATE SET count=count+1 WHERE count < ? RETURNING count`)
      .get(sign(key + ':' + windowStart), windowStart + duration,max);
    return Boolean(row);
  }
  function cleanup(now) {
    stmt(`DELETE FROM reminders WHERE (status='pending' AND verification_expiry<=?)
      OR (status IN ('accepted','delivered','failed') AND updated<?)`).run(now,now-30*day);
    stmt('DELETE FROM rate_limits WHERE expires<=?').run(now);
  }

  async function request(body,ip,now) {
    if (typeof body.journey !== 'string' || !Object.hasOwn(categories,body.journey)) return result(422,'invalid');
    const choice = categories[body.journey];
    if (typeof body.category !== 'string' || !Object.hasOwn(choice.categories,body.category) ||
        !choice.days.includes(body.days) || !['en','vi'].includes(body.language) ||
        typeof body.important !== 'string' || !dates.emailValid(body.email) || body.consent !== true) return result(422,'invalid');
    const email = body.email.trim();
    const reminder = dates.subtract(body.important,body.days);
    const due = +new Date(reminder + 'T' + config.time + ':00+07:00');
    if (!reminder || !Number.isFinite(due)) return result(422,'invalid');
    if (due <= now) return result(422,'past');
    if (due > now + 3*366*day) return result(422,'invalid');
    const {journey,category,important,days,language} = body;
    if (!limit('request-ip:' + ip,12,hour,now) || !limit('request-email:' + email.toLowerCase(),3,hour,now) ||
        !limit('request-global',90,hour,now)) return result(429,'limited');
    const fingerprint = sign(JSON.stringify([email.toLowerCase(),journey,category,important,days]));
    stmt("DELETE FROM reminders WHERE fingerprint=? AND status='pending' AND verification_expiry<=?").run(fingerprint,now);
    const row = {id:random(),email,journey,category,important,lead:days,language,reminder_date:reminder,
      label:choice.categories[category][Number(language === 'vi')]};
    const token = random();
    const inserted = stmt(`INSERT OR IGNORE INTO reminders
      (id,fingerprint,email,journey,category,label,important,lead,language,reminder_date,due,created,verification,verification_expiry,status,next_attempt,updated)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`)
      .run(row.id,fingerprint,email,journey,category,row.label,important,days,language,reminder,due,now,hash(token),Math.min(now+hour,due),due,now);
    // Use the same response for repeat requests to avoid disclosing whether a recipient has a reminder.
    if (inserted.changes === 0) return [202,{status:'pending'}];
    try {
      await provider.send(row,'verify',link('verify',token),cancelLink(row.id));
      return [202,{status:'pending'}];
    } catch (error) {
      // A timed-out provider may still have delivered the link. Leave it usable until it expires.
      if (!error.temporary) stmt("DELETE FROM reminders WHERE id=? AND status='pending'").run(row.id);
      return result(503,'error');
    }
  }

  function verify(token, now) {
    if (!isHex(token)) return result(400,'expired');
    const row = stmt(`UPDATE reminders SET verified_at=?,status='scheduled',verification=NULL,updated=?
      WHERE verification=? AND status='pending' AND verification_expiry>? AND due>?
      RETURNING reminder_date,email`).get(now,now,hash(token),now,now);
    return row ? [200,{date:row.reminder_date,email:row.email}] : result(410,'expired');
  }

  function cancel(token, now) {
    if (typeof token !== 'string') return result(400,'expired');
    const [id,secret,extra] = token.split('.');
    if (extra !== undefined || !isHex(id) || !isHex(secret) ||
      !timingSafeEqual(Buffer.from(secret),Buffer.from(sign('cancel:' + id)))) return result(400,'expired');
    if (stmt('DELETE FROM reminders WHERE id=? AND lease<=?').run(id,now).changes) return [200,{status:'deleted'}];
    return stmt('SELECT 1 FROM reminders WHERE id=?').get(id) ? result(409,'inFlight') : result(410,'expired');
  }

  async function handle(req, res, action) {
    const origin = req.headers.origin;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Vary','Origin');
    if (origin && origin !== config.site.origin) return res.writeHead(403).end();
    if (origin) res.setHeader('Access-Control-Allow-Origin',origin);
    if (req.method === 'OPTIONS') return res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST','Access-Control-Allow-Headers':'Content-Type'}).end();
    const respond = ([status,data]) => res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
    if (req.method === 'GET' && action === 'config') return respond([200,{enabled:true,time:config.time}]);
    if (req.method !== 'POST' || !['request','verify','cancel'].includes(action)) return respond(result(405,'invalid'));
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return respond(result(415,'invalid'));
    const ip = (config.trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1)?.trim()) || req.socket.remoteAddress;
    const now = Date.now();
    if (!limit('api-ip:' + ip,40,minute,now)) return respond(result(429,'limited'));
    let body;
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        if ((bytes += chunk.length) > 2048) {
          res.setHeader('Connection','close');
          return respond(result(413,'invalid'));
        }
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks));
      if (!body || typeof body !== 'object' || Array.isArray(body)) return respond(result(400,'invalid'));
    } catch { return respond(result(400,'invalid')); }
    if (action === 'request') return respond(await request(body,ip,now));
    return respond(action === 'verify' ? verify(body.token,now) : cancel(body.token,now));
  }

  async function run(clock = Date.now) {
    const started = clock();
    cleanup(started);
    stmt(`UPDATE reminders SET status='failed',lease=0,updated=?
      WHERE status='scheduled' AND lease<=? AND ((first_attempt IS NOT NULL AND first_attempt<=?) OR due<=?)`)
      .run(started,started,started-20*hour,started-day);
    const ids = stmt(`SELECT id FROM reminders WHERE status IN ('scheduled','accepted') AND next_attempt<=? AND lease<=?
      ORDER BY next_attempt LIMIT 20`).all(started,started);
    for (const {id} of ids) {
      const now = clock();
      const lease = now + 2*minute;
      const row = stmt(`UPDATE reminders SET lease=?, first_attempt=coalesce(first_attempt,?),attempts=attempts+1
        WHERE id=? AND status IN ('scheduled','accepted') AND next_attempt<=? AND lease<=? RETURNING *`)
        .get(lease,now,id,now,now);
      if (!row) continue;
      let status = row.status;
      let providerId = row.provider_id;
      let next = now + Math.min(60, 2 ** Math.min(row.attempts,6)) * minute;
      try {
        if (status === 'scheduled') {
          providerId = await provider.send(row,'reminder',null,cancelLink(row.id));
          status = 'accepted';
          next = now + 5*minute;
        } else {
          const event = await provider.status(providerId);
          if (event === 'delivered') status = 'delivered';
          else if (['bounced','failed','complained','suppressed','canceled'].includes(event) || now > row.due + 7*day) status = 'failed';
        }
      } catch (error) {
        if (!error.temporary || status === 'accepted' && now > row.due + 7*day) status = 'failed';
      }
      stmt('UPDATE reminders SET status=?,provider_id=?,updated=?,next_attempt=?,lease=0 WHERE id=? AND lease=?')
        .run(status,providerId,now,next,id,lease);
    }
  }
  return {handle, run, close:() => db.close()};
}

function resend(config) {
  async function call(path, options={}) {
    let response;
    try {
      response = await fetch('https://api.resend.com' + path,{...options,headers:{
        Authorization:'Bearer ' + config.key,'Content-Type':'application/json',...options.headers
      },signal:AbortSignal.timeout(10000),redirect:'error'});
    } catch { throw Object.assign(Error('Email provider unavailable'),{temporary:true}); }
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw Object.assign(Error('Email provider rejected request'),{
        temporary:response.status === 429 || response.status >= 500 || error.name === 'concurrent_idempotent_requests'
      });
    }
    return response.json();
  }
  return {
    async send(row, kind, confirmation, cancellation) {
      const message = template(row,kind,confirmation,cancellation,config);
      const data = await call('/emails',{method:'POST',headers:{'Idempotency-Key':'planning/' + kind + '/' + row.id},
        body:JSON.stringify({from:config.from,to:[row.email],...(config.replyTo && {reply_to:config.replyTo}),...message})});
      if (!data.id) throw Object.assign(Error('Missing provider reference'),{temporary:true});
      return data.id;
    },
    async status(id) {
      const message = await call('/emails/' + encodeURIComponent(id));
      return message.last_event;
    }
  };
}

function template(row,kind,confirmation,cancellation,config) {
  const vi = row.language === 'vi';
  const date = dates.format(row.important,row.language);
  const scheduled = dates.format(row.reminder_date,row.language);
  const guide = new URL(row.journey === 'renewal' ? 'renewal.html' : 'planning.html',config.site).href;
  const subject = kind === 'verify'
    ? (vi ? 'Xác minh lời nhắc của bạn' : 'Verify your reminder')
    : (vi ? 'Nhắc lịch: ' : 'Reminder: ') + row.label;
  const lines = vi ? ['Xin chào,','Mốc bạn đã chọn: ' + row.label + ' — ' + date + '.',
    'Bạn đã chọn nhắc trước ' + row.lead + ' ngày, vào ' + scheduled + ' (giờ Việt Nam).',
    ...(confirmation ? ['Xác nhận trước khi liên kết hết hạn (tối đa 1 giờ): ' + confirmation] : []),
    'Xem hướng dẫn: ' + guide,'Hủy và xóa lời nhắc: ' + cancellation]
    : ['Hello,','Your selected event: ' + row.label + ' — ' + date + '.',
      'You requested a reminder ' + row.lead + ' days in advance, on ' + scheduled + ' (Vietnam time).',
      ...(confirmation ? ['Confirm before this link expires (within one hour): ' + confirmation] : []),
      'Open the guide: ' + guide,'Cancel and delete this reminder: ' + cancellation];
  lines.push('Global Mobility | RMIT University Vietnam',contact);
  const escape = value => value.replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const paragraphs = lines.map(line => {
    const url = [confirmation,guide,cancellation].find(link => link && line.endsWith(link));
    return url
      ? '<p><a style="color:#000054" href="' + escape(url) + '">' + escape(line.slice(0,-url.length).trim().replace(/:$/,'')) + '</a></p>'
      : '<p>' + escape(line) + '</p>';
  });
  return {subject,text:lines.join('\n\n'),html:'<div style="font:16px/1.55 Arial,sans-serif;color:#000054;max-width:620px;border-top:6px solid #E61E2A;padding:20px"><h1 style="font-size:24px">' + escape(subject) + '</h1>' + paragraphs.join('') + '</div>'};
}
module.exports = {settings,createService,template};
