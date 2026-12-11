(() => {
  if (window.RmitResetting) return;
  const $ = id => document.getElementById(id);
  const language = () => RmitText.isVietnamese() ? 'vi' : 'en';
  const local = pair => pair[Number(language() === 'vi')];
  const t = (key, values = {}) => local(PlanningCopy[key]).replace(/\{(\w+)\}/g, (_, name) => values[name]);
  const api = (path, options) => fetch(PlanningConfig.apiOrigin.replace(/\/$/, '') + '/api/planning/' + path, {
    ...options, credentials:'omit', redirect:'error', cache:'no-store', referrerPolicy:'no-referrer'
  });
  const read = async response => {
    if (!response.ok) throw Error('config');
    return response.json();
  };
  const post = (path, body) => api(path, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const form = $('reminder-form');
  const questionnaire = $('checklist-form');
  const email = $('reminder-email');
  const date = $('important-date');
  const submit = form.querySelector('[type=submit]');
  const complete = new Set();
  let categories, rules, service, answers, selection, pending, message, actionMessage;
  const show = (id, key) => { $(id).textContent = key ? t(key) : ''; };
  const option = (value, label) => new Option(label, value);

  function fields() {
    if (!categories) return;
    const journey = form.elements.journey.value;
    const config = categories[journey];
    const previous = $('category').value;
    const interval = form.elements.days?.value;
    $('journey-title').textContent = t(journey + 'Title');
    $('category').replaceChildren(option('', t('choose')),
      ...Object.entries(config.categories).map(([id,name]) => option(id,local(name))));
    $('category').value = journey === selection && Object.hasOwn(config.categories,previous) ? previous : '';
    $('intervals').replaceChildren(...config.days.map(days => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      Object.assign(input,{type:'radio',name:'days',value:String(days),checked:String(days) === interval || !config.days.includes(+interval) && days === config.days[0]});
      label.append(input,t('days',{n:days}));
      return label;
    }));
    selection = journey;
  }

  function preview() {
    const category = $('category').value;
    const important = date.value;
    const recipient = email.value.trim();
    const day = PlanningDates.today();
    date.min = day;
    const reminder = PlanningDates.subtract(important,Number(form.elements.days?.value || 0));
    const dateError = date.validity.badInput || (important && !reminder) ? 'badDate' :
      reminder && (reminder < day || reminder === day && service?.time &&
        new Date(reminder + 'T' + service.time + ':00+07:00') <= new Date()) ? 'past' : '';
    const emailError = recipient && !PlanningDates.emailValid(recipient) ? 'badEmail' : '';
    show('date-status',dateError);
    show('email-status',emailError);
    date.setAttribute('aria-invalid',String(Boolean(dateError)));
    email.setAttribute('aria-invalid',String(Boolean(emailError)));
    const label = categories?.[form.elements.journey.value]?.categories[category];
    $('preview-category').textContent = label ? local(label) : '—';
    $('preview-important').textContent = reminder ? PlanningDates.format(important,language()) : '—';
    $('preview-date').textContent = reminder ? PlanningDates.format(reminder,language()) : '—';
    $('preview-time').textContent = service?.time ? t('deliveryTime',{time:service.time}) : '';
    $('preview-email').textContent = recipient || '—';
    submit.disabled = !service?.enabled || pending || !label || !reminder || Boolean(dateError || emailError) || !recipient || !form.elements.consent.checked;
  }

  function progress() {
    const boxes = [...$('checklist-items').querySelectorAll('input')];
    const done = boxes.filter(box => box.checked).length;
    const percent = boxes.length ? Math.round(done / boxes.length * 100) : 0;
    $('checklist-progress').textContent = t('progress',{done,total:boxes.length,percent});
    $('checklist-bar').value = percent;
  }

  function checklist() {
    if (!answers || !rules) return;
    const items = [...new Map(rules[answers.journey]
      .filter(item => Object.entries(item.when || {}).every(([key,value]) => answers[key] === value))
      .map(item => [item.id,item])).values()];
    const applicable = new Set(items.map(item => item.id));
    for (const id of complete) if (!applicable.has(id)) complete.delete(id);
    $('checklist-items').replaceChildren();
    if (!items.length) {
      const notice = document.createElement('p');
      notice.textContent = t('provisional');
      $('checklist-items').append(notice);
    }
    for (const group of ['prepare','conditional']) {
      const members = items.filter(item => item.group === group);
      if (!members.length) continue;
      const section = document.createElement('section');
      section.className = 'planning-group';
      const title = document.createElement('h4');
      title.textContent = t(group);
      const list = document.createElement('ul');
      for (const item of members) {
        const li = document.createElement('li');
        const label = document.createElement('label');
        label.className = 'planning-check';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = complete.has(item.id);
        input.addEventListener('change',() => {
          if (input.checked) complete.add(item.id);
          else complete.delete(item.id);
          progress();
        });
        label.append(input,RmitText.get(item.id));
        const desc = document.createElement('p');
        desc.textContent = local(item.description);
        li.append(label,desc);
        if (item.guidanceKey) {
          const details = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = t('guidance');
          details.append(summary,RmitText.get(item.guidanceKey));
          li.append(details);
        }
        list.append(li);
      }
      section.append(title,list);
      $('checklist-items').append(section);
    }
    progress();
  }

  const fragment = new URLSearchParams(location.hash.slice(1));
  const kind = fragment.get('action');
  const token = fragment.get('token');
  const hasAction = ['verify','cancel'].includes(kind) && Boolean(token);
  if (hasAction) {
    history.replaceState(null,'',location.pathname + location.search);
    $('planning-action').hidden = false;
    document.querySelector('.planning-grid').hidden = true;
  }
  function translate() {
    document.querySelectorAll('[data-p]').forEach(el => {el.textContent = t(el.dataset.p);});
    email.placeholder = t('placeholder');
    fields();
    preview();
    if (!$('checklist-result').hidden) checklist();
    show('reminder-status',message || (service && !service.enabled ? 'unavailable' : ''));
    if (hasAction) {
      show('action-title',kind === 'verify' ? 'confirmation' : 'cancel');
      show('action-confirm',kind === 'verify' ? 'confirmation' : 'cancel');
      $('action-status').textContent = actionMessage ? t(actionMessage.key) +
        (actionMessage.date ? ' ' + PlanningDates.format(actionMessage.date,language()) + ' · ' + actionMessage.email : '') : '';
    }
  }

  form.addEventListener('input',event => {
    if (event.target.name === 'journey') fields();
    preview();
  });
  form.addEventListener('submit',async event => {
    event.preventDefault();
    preview();
    if (submit.disabled) return;
    pending = true;
    preview();
    show('reminder-status','busy');
    try {
      const data = Object.fromEntries(new FormData(form));
      const response = await post('request',{...data,email:data.email.trim(),days:Number(data.days),consent:true,language:language()});
      const result = await response.json();
      message = response.ok && result.status === 'pending' ? 'pending' : result.error || 'error';
      if (message === 'pending') { form.reset(); fields(); }
    } catch { message = 'error'; }
    finally { pending = false; translate(); }
  });

  $('action-confirm').addEventListener('click',async () => {
    const button = $('action-confirm');
    button.disabled = true;
    show('action-status','busy');
    try {
      const response = await post(kind,{token});
      const result = await response.json();
      actionMessage = response.ok ? {key:kind === 'verify' ? 'scheduled' : 'deleted',date:result.date,email:result.email} :
        {key:result.error || 'error'};
      if (response.ok) {
        button.hidden = true;
        document.querySelector('#planning-action a').dataset.p = 'again';
      }
    } catch { actionMessage = {key:'error'}; }
    finally { button.disabled = false; translate(); }
  });

  questionnaire.addEventListener('submit',event => {
    event.preventDefault();
    if (!rules) return;
    answers = Object.fromEntries(new FormData(questionnaire));
    questionnaire.hidden = true;
    $('checklist-result').hidden = false;
    checklist();
    show('checklist-status','');
    $('result-heading').focus();
  });
  $('edit').addEventListener('click',() => {
    questionnaire.hidden = false;
    $('checklist-result').hidden = true;
    questionnaire.querySelector('input:checked')?.focus();
  });
  $('reset').addEventListener('click',() => {
    complete.clear();
    answers = undefined;
    questionnaire.reset();
    $('edit').click();
    questionnaire.querySelector('input').focus();
    show('checklist-status','resetDone');
  });
  $('print').addEventListener('click',() => window.print());
  addEventListener('rmit-language',translate);
  translate();

  Promise.allSettled([
    fetch('planning-categories.json').then(read).then(data => {categories = data; fields(); preview();})
      .catch(() => {message = 'unavailable'; translate();}),
    fetch('planning-rules.json').then(read).then(data => {rules = data;})
      .catch(() => {questionnaire.querySelector('button').disabled = true; show('checklist-status','error');}),
    api('config',{signal:AbortSignal.timeout(5000)}).then(read).then(data => {service = data; translate();})
      .catch(() => {service = {enabled:false}; translate();})
  ]);
})();
