// Release Control Tower: browser side. Polls /api/state and renders; every action posts to the local
// server, which performs the real GitHub action as the signed-in user.
const $ = (sel) => document.querySelector(sel);
const POLL_MS = 4000;
let current = null;      // last /api/state
let openPr = null;       // PR detail shown in the drawer
let openDeployment = null;

// Build DOM safely: strings become text nodes, never HTML.
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const ext = (href, ...kids) => h('a', { href, target: '_blank', rel: 'noopener' }, ...kids);
const ago = (iso) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
};

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

function toast(message, { url, actor, error } = {}) {
  const el = h('div', { class: `toast${error ? ' error' : ''}` }, message, url ? [' · ', ext(url, 'view in GitHub')] : null,
    actor ? h('span', { class: 'by' }, `Recorded in GitHub as ${actor}`) : null);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), error ? 9000 : 6500);
}

async function act(button, fn) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Working…';
  try {
    const r = await fn();
    toast(r.message, { url: r.url, actor: r.actor });
    await refresh(true);
    return r;
  } catch (e) {
    toast(e.message, { error: true });
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

// ---------- rendering ----------
const ICON = { passed: '✓', failed: '✕', waiting: '!', skipped: '–', cancelled: '–' };

function stageEl(s, i, stages) {
  const startsAgent = s.id === 'agent' || (s.id === 'review' && stages[i - 1]?.id !== 'rerun' && stages[i - 1]?.id !== 'agent');
  const node = h('span', { class: 'node' }, ICON[s.status] ?? '');
  const label = h('span', { class: 'label' }, s.label);
  const attrs = { class: `stage ${s.status}${startsAgent ? ' group-start' : ''}`, title: `${s.label}: ${s.status}` };
  return s.url ? h('a', { ...attrs, href: s.url, target: '_blank', rel: 'noopener' }, node, label) : h('div', attrs, node, label);
}

function journeyEl(j) {
  const kindLabel = { pr: 'Pull request', 'agent-pr': 'Agent fix', pipeline: 'Pipeline', release: 'Release' }[j.kind];
  const meta = [
    h('span', { class: `kind ${j.kind}` }, kindLabel),
    j.number ? h('span', {}, `#${j.number} by ${j.author}`) : h('span', {}, `${j.event === 'schedule' ? 'scheduled' : j.event} on ${j.branch}`),
    j.base ? h('span', { class: 'mono' }, `${j.branch} → ${j.base}`) : null,
    h('span', {}, ago(j.updatedAt)),
  ];
  const right = h('div', { class: 'j-meta' },
    j.decision ? h('span', { class: `decision-pill ${j.decision}` }, j.decision) : null,
    j.number && j.state === 'open' ? h('button', { class: 'btn sm', onclick: () => openDrawer(j.number) }, j.kind === 'agent-pr' ? 'Review fix' : 'Review') : null);
  return h('article', { class: `journey${['merged', 'closed'].includes(j.state) ? ' closed' : ''}` },
    h('div', { class: 'j-head' },
      h('div', {}, h('div', { class: 'j-title' }, ext(j.url, j.title)), h('div', { class: 'j-meta' }, meta)),
      right),
    h('div', { class: 'stages' }, j.stages.map(stageEl)));
}

function decisionEl(d) {
  if (d.type === 'wait') {
    return h('div', { class: 'decision wait' }, h('div', { class: 'what' }, d.text), h('div', { class: 'title' }, `#${d.pr} ${d.title}`));
  }
  const button = d.type === 'deployment'
    ? h('button', { class: 'btn go', onclick: () => openDeploymentDialog(d) }, 'Review promotion')
    : h('button', { class: `btn ${d.type === 'merge' ? 'go' : 'primary'}`, onclick: () => openDrawer(d.pr) }, d.type === 'merge' ? 'Review & merge' : 'Review');
  return h('div', { class: 'decision' },
    h('div', { class: 'what' }, d.text),
    h('div', { class: 'title' }, d.pr ? `#${d.pr} ${d.title}` : d.title),
    h('div', { class: 'row' },
      d.decision ? h('span', { class: `decision-pill ${d.decision}` }, `Readiness ${d.decision}`) : null,
      d.isAgent ? h('span', { class: 'badge bot' }, 'written by the agent') : null,
      h('span', { class: 'spacer' }), button));
}

function render(state) {
  current = state;
  $('#repo').textContent = state.repo;
  $('#repo').href = `https://github.com/${state.repo}/actions`;
  $('#llm').textContent = `Agent LLM: ${state.llm.provider}${state.llm.model ? ` · ${state.llm.model}` : ''}`;
  $('#me').replaceChildren(h('img', { src: state.me.avatar, alt: '' }), state.me.login);

  const actionable = state.decisions.filter((d) => d.type !== 'wait');
  $('#decision-count').textContent = actionable.length || '';
  $('#decisions').replaceChildren(...(state.decisions.length
    ? state.decisions.map(decisionEl)
    : [h('p', { class: 'empty' }, 'Nothing needs you right now. Agent fixes and production promotions that need a human appear here.')]));
  $('#journeys').replaceChildren(...(state.journeys.length ? state.journeys.map(journeyEl) : [h('p', { class: 'empty' }, 'No pipeline activity yet.')]),
    ...(state.since ? [h('p', { class: 'note' }, `Showing open pull requests, the latest release and activity since ${new Date(state.since).toLocaleTimeString()}. `, h('a', { href: '/?all=1' }, 'Show all'), ' · ', ext(`https://github.com/${state.repo}/actions`, 'Full history in GitHub Actions'))] : []));
}

async function refresh(fresh = false) {
  const live = $('#live');
  live.classList.add('busy');
  try {
    const q = [fresh && 'fresh=1', new URLSearchParams(location.search).has('all') && 'all=1'].filter(Boolean).join('&');
    render(await api(`/api/state${q ? `?${q}` : ''}`));
    live.classList.remove('stale');
    live.lastElementChild.textContent = 'Live';
  } catch (e) {
    live.classList.add('stale');
    live.lastElementChild.textContent = 'Offline';
    console.error(e);
  } finally {
    live.classList.remove('busy');
  }
}

// ---------- PR review drawer ----------
let tab = 'diagnosis';

function diffEl(file) {
  const lines = file.patch ? file.patch.split('\n').map((l) =>
    h('span', { class: l.startsWith('@@') ? 'l-hunk' : l.startsWith('+') ? 'l-add' : l.startsWith('-') ? 'l-del' : '' }, l || ' ')) : [h('span', {}, '(binary or too large to show)')];
  return h('div', { class: 'file' },
    h('div', { class: 'file-head' }, h('span', {}, file.name, file.status !== 'modified' ? ` (${file.status})` : ''),
      h('span', { class: 'stat' }, h('span', { class: 'add' }, `+${file.additions}`), ' ', h('span', { class: 'del' }, `−${file.deletions}`))),
    h('pre', { class: 'diff' }, lines));
}

function markdown(html, fallback) {
  const el = h('div', { class: 'md' });
  if (html) el.innerHTML = html; // rendered and sanitized by GitHub's markdown API
  else el.append(h('p', { class: 'note' }, fallback));
  el.querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
  return el;
}

function renderTab() {
  const pr = openPr;
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  const body = $('#pr-body');
  if (tab === 'diagnosis') body.replaceChildren(markdown(pr.bodyHtml, 'This pull request has no description.'));
  if (tab === 'changes') body.replaceChildren(...pr.files.map(diffEl));
  if (tab === 'readiness') body.replaceChildren(markdown(pr.readinessHtml, pr.readiness.url ? 'No readiness comment on this PR (gates ran from a dispatched workflow). Open the check in GitHub for the packet.' : 'Readiness has not been evaluated yet.'),
    pr.readiness.url ? h('p', {}, ext(pr.readiness.url, 'Open the required check in GitHub')) : null);
  if (tab === 'reviews') body.replaceChildren(...(pr.reviews.length ? pr.reviews.map((r) =>
    h('div', { class: 'review' }, h('div', {}, h('span', { class: 'who' }, r.user), ' ', h('span', { class: `badge ${r.state === 'APPROVED' ? 'ok' : r.state === 'CHANGES_REQUESTED' ? 'bad' : ''}` }, r.state.replace('_', ' ').toLowerCase()), ' ', h('span', { class: 'note' }, r.at ? ago(r.at) : '')),
      r.body ? h('p', {}, r.body) : null, ext(r.url, 'view in GitHub'))) : [h('p', { class: 'note' }, 'No reviews yet.')]));
}

function renderDrawer() {
  const pr = openPr;
  $('#pr-title').textContent = pr.title;
  $('#pr-meta').replaceChildren(ext(pr.url, `#${pr.number}`), ` · ${pr.head} → ${pr.base} · by ${pr.author}`);
  const r = pr.readiness;
  const approved = pr.reviews.some((x) => x.state === 'APPROVED');
  const approvedByMe = pr.reviews.some((x) => x.state === 'APPROVED' && x.user === pr.me);
  $('#pr-badges').replaceChildren(
    h('span', { class: `badge ${r.decision === 'GO' ? 'ok' : r.decision === 'NO-GO' ? 'bad' : 'warn'}` }, `Readiness: ${r.decision ?? r.status}`),
    pr.isAgent ? h('span', { class: 'badge bot' }, 'Proposed by the remediation agent') : null,
    h('span', { class: 'badge' }, `${pr.files.length} file${pr.files.length === 1 ? '' : 's'} · +${pr.additions} −${pr.deletions}`),
    approved ? h('span', { class: 'badge ok' }, `Approved by ${[...new Set(pr.reviews.filter((x) => x.state === 'APPROVED').map((x) => x.user))].join(', ')}`) : null,
    pr.state !== 'open' ? h('span', { class: 'badge' }, pr.state) : null);
  renderTab();

  const open = pr.state === 'open';
  $('#act-approve').disabled = !open || !pr.canReview || approvedByMe;
  $('#act-changes').disabled = !open || !pr.canReview;
  $('#act-close').disabled = !open;
  const mergeReady = open && r.decision === 'GO' && (!pr.isAgent || approved);
  $('#act-merge').disabled = !mergeReady;
  $('#act-merge').textContent = `Merge into ${pr.base}`;
  const notes = [];
  if (!open) notes.push(`This pull request is ${pr.state}.`);
  else {
    if (!pr.canReview) notes.push('GitHub does not let authors approve their own pull request.');
    if (r.decision !== 'GO') notes.push(`Merge stays locked until readiness is GO (now: ${r.decision ?? r.status}).`);
    else if (pr.isAgent && !approved) notes.push('Agent-written code needs a human approval before it can be merged.');
    else notes.push(`Ready: readiness is GO${approved ? ' and the change is approved' : ''}.`);
  }
  notes.push(`Actions are performed in GitHub as ${pr.me}.`);
  $('#foot-note').textContent = notes.join(' ');
}

async function openDrawer(n) {
  $('#drawer').hidden = false;
  $('#pr-title').textContent = 'Loading…';
  $('#pr-badges').replaceChildren();
  $('#pr-body').replaceChildren(h('p', { class: 'note' }, 'Loading from GitHub…'));
  $('#review-comment').value = '';
  tab = 'diagnosis';
  try {
    openPr = await api(`/api/pr/${n}`);
    renderDrawer();
  } catch (e) {
    $('#pr-body').replaceChildren(h('p', { class: 'note' }, e.message));
  }
}
const closeDrawer = () => { $('#drawer').hidden = true; openPr = null; };
async function reloadDrawer() { if (openPr) { openPr = await api(`/api/pr/${openPr.number}`); renderDrawer(); } }

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; renderTab(); }));
$('#drawer-close').addEventListener('click', closeDrawer);
$('#drawer').addEventListener('click', (e) => { if (e.target.id === 'drawer') closeDrawer(); });
$('#act-approve').addEventListener('click', (e) => act(e.currentTarget, () => api(`/api/pr/${openPr.number}/review`, { event: 'APPROVE', body: $('#review-comment').value })).then(reloadDrawer));
$('#act-changes').addEventListener('click', (e) => act(e.currentTarget, () => api(`/api/pr/${openPr.number}/review`, { event: 'REQUEST_CHANGES', body: $('#review-comment').value })).then(reloadDrawer));
$('#act-close').addEventListener('click', (e) => act(e.currentTarget, () => api(`/api/pr/${openPr.number}/close`, { body: $('#review-comment').value })).then(reloadDrawer));
$('#act-merge').addEventListener('click', (e) => act(e.currentTarget, () => api(`/api/pr/${openPr.number}/merge`, {})).then(reloadDrawer));

// ---------- production promotion dialog ----------
function openDeploymentDialog(d) {
  openDeployment = d;
  $('#dlg-title').textContent = 'Approve production promotion?';
  const run = current.journeys.find((j) => j.run?.id === d.runId);
  $('#dlg-body').replaceChildren(h('dl', { class: 'kv' },
    h('dt', {}, 'Release'), h('dd', {}, run ? ext(run.url, run.title) : d.title),
    h('dt', {}, 'Commit'), h('dd', { class: 'mono' }, run?.sha?.slice(0, 7) ?? '—'),
    h('dt', {}, 'Readiness'), h('dd', {}, h('span', { class: `decision-pill ${d.decision ?? ''}` }, d.decision ?? 'unknown')),
    h('dt', {}, 'Environment'), h('dd', {}, d.environment),
    h('dt', {}, 'What happens'), h('dd', {}, 'The exact bundle that earned GO (verified by its SHA-256 digest) is deployed. Your approval is recorded on the run.')),
    d.canApprove ? null : h('p', { class: 'note' }, 'You are not a required reviewer for this environment.'));
  $('#dlg-comment').value = '';
  $('#dlg-approve').disabled = !d.canApprove || d.decision !== 'GO';
  $('#dlg-reject').disabled = !d.canApprove;
  $('#dialog').hidden = false;
}
const closeDialog = () => { $('#dialog').hidden = true; openDeployment = null; };
$('#dlg-cancel').addEventListener('click', closeDialog);
$('#dlg-approve').addEventListener('click', (e) => act(e.currentTarget, () => api(`/api/runs/${openDeployment.runId}/deployment`, { state: 'approved', comment: $('#dlg-comment').value })).then(closeDialog));
$('#dlg-reject').addEventListener('click', (e) => act(e.currentTarget, () => api(`/api/runs/${openDeployment.runId}/deployment`, { state: 'rejected', comment: $('#dlg-comment').value })).then(closeDialog));

$('#nightly').addEventListener('click', (e) => act(e.currentTarget, () => api('/api/nightly', {})));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeDrawer(); closeDialog(); } });

// Deep link: #pr=12 opens that pull request's review panel; &tab=changes|readiness|reviews picks the tab.
function openFromHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  const n = Number(params.get('pr'));
  if (n > 0) openDrawer(n).then(() => { const t = params.get('tab'); if (openPr && ['diagnosis', 'changes', 'readiness', 'reviews'].includes(t)) { tab = t; renderTab(); } });
}
window.addEventListener('hashchange', openFromHash);
openFromHash();

refresh();
setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
