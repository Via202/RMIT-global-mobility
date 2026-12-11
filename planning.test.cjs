const assert = require('node:assert/strict');
const test = require('node:test');
const {Readable} = require('node:stream');
const {createService,template} = require('./planning-server.cjs');
const dates = require('./planning-dates.js');

const config = {dbPath:':memory:',secret:'local-test-secret-only-00000000000',
  site:new URL('https://example.test/project/'),time:'09:00'};

function fixture(send) {
  const verification = [];
  const attempts = [];
  const service = createService(config,{
    async send(row,kind,verify,cancel) {
      if (kind === 'verify') verification.push({row,verify,cancel});
      else {
        attempts.push({row,cancel});
        if (send) await send();
      }
      return 'test-id';
    },
    async status() {return 'delivered';}
  });
  async function post(action,body,origin=config.site.origin) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.method = 'POST';
    req.headers = {'content-type':'application/json',origin};
    req.socket = {remoteAddress:'192.0.2.1'};
    let status;
    let json;
    const res = {
      setHeader(){},
      writeHead(value) {status=value;return this;},
      end(value) {json=value ? JSON.parse(value) : {};}
    };
    await service.handle(req,res,action);
    return {...json,status};
  }
  return {service,verification,attempts,post};
}

const valid = () => ({
  journey:'renewal',category:'work-permit',days:60,email:'employee@example.test',consent:true,language:'vi',
  important:dates.subtract(dates.today(),-100)
});
const token = url => new URLSearchParams(new URL(url).hash.slice(1)).get('token');

test('Vietnam calendar dates, required interval arithmetic and email validation',() => {
  assert.equal(dates.subtract('2027-03-20',60),'2027-01-19');
  assert.equal(dates.subtract('2027-02-29',30),'');
  assert.equal(dates.today(new Date('2027-03-19T17:00:00Z')),'2027-03-20');
  assert(dates.emailValid('employee+test@example.test'));
  assert(!dates.emailValid('employee@example..test'));
  assert(!dates.emailValid('.employee@example.test'));
});

test('request, verify, scheduled worker, safe retry, receipt check and deletion',async t => {
  let fail = true;
  const {service,post,verification,attempts} = fixture(() => {
    if (fail) {fail = false; throw Object.assign(Error('timeout'),{temporary:true});}
  });
  t.after(()=>service.close());
  assert.equal((await post('request',{...valid(),days:7})).status,422);
  assert.equal((await post('request',{...valid(),important:dates.today()})).error,'past');
  assert.equal((await post('request',{...valid(),consent:false})).status,422);
  assert.equal((await post('request',valid(),'https://unrelated.test')).status,403);
  assert.equal((await post('request',valid())).status,202);
  assert.equal((await post('request',valid())).status,202);
  assert.equal(verification.length,1);
  const {row,verify,cancel} = verification[0];
  const due = +new Date(row.reminder_date + 'T09:00:00+07:00');
  await service.run(()=>Date.now());
  assert.equal(attempts.length,0);
  assert.equal((await post('verify',{token:'fake'})).status,400);
  assert.deepEqual(await post('verify',{token:token(verify)}),{status:200,date:row.reminder_date,email:row.email});
  assert.equal((await post('verify',{token:token(verify)})).status,410);
  await service.run(()=>due-1);
  assert.equal(attempts.length,0);
  await Promise.all([service.run(()=>due),service.run(()=>due)]);
  assert.equal(attempts.length,1);
  await service.run(()=>due+3*60_000);
  assert.equal(attempts.length,2);
  assert.equal(attempts[0].row.id,attempts[1].row.id);
  await service.run(()=>due+10*60_000);
  await service.run(()=>due+15*60_000);
  assert.equal(attempts.length,2);
  assert.match(template(row,'reminder',null,cancel,config).text,/Bạn đã chọn nhắc trước 60 ngày/);
  assert.equal((await post('cancel',{token:token(cancel)})).status,200);
  assert.equal((await post('cancel',{token:token(cancel)})).status,410);
});

test('cancellation before due date, separate journey and abuse limits',async t => {
  const {service,post,verification,attempts} = fixture();
  t.after(()=>service.close());
  const data = {...valid(),journey:'repatriation',category:'flight',days:14,language:'en'};
  await post('request',data);
  const {row,verify,cancel} = verification[0];
  await post('verify',{token:token(verify)});
  assert.equal((await post('cancel',{token:token(cancel)})).status,200);
  await post('request',data);
  await post('request',data);
  assert.equal((await post('request',data)).status,429);
  await service.run(()=>+new Date(row.reminder_date + 'T09:00:00+07:00'));
  assert.equal(attempts.length,0);
  assert.match(template(row,'verify',verify,cancel,config).text,/Confirm before/);
});
