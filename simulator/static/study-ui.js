/* 스터디 모드: 시험 파일의 문항 하나를 시간 제한 없이 풀고, 힌트(1~4단계) · 바로 채점 · 포기를 쓴다.
 * 화면은 모의고사의 #exam(문제 · 터미널 · Firefox)을 그대로 쓰고, 타이머 · 문항 이동 · 메모 대신 스터디 도구를 보인다.
 * 서버 API: GET /api/study, POST /api/study/{start,leave,hint,submit,giveup} (mock-api.js 에 같은 이름의 목업).
 * 풀이 · answer-key 는 받지 않는다. 힌트 4단계 · 포기 · 정답일 때만 grader 반환값에 모범 답안이 들어 있다.
 */
window.StudyUI = {
  init({api, terminals, desktop, screen, notice}) {
    const $ = id => document.getElementById(id);
    const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
    let data = null, busy = false, ended = false, ticker = null;
    const examParts = [$('time-progress'), document.querySelector('.question-nav')];
    const examBody = [...document.querySelectorAll('#exam .question .panel-body > :not(#question-heading):not(#metadata):not(#problem)')];

    function setMode(study) {
      $('mode-exam').setAttribute('aria-pressed', !study); $('mode-study').setAttribute('aria-pressed', study);
      $('exam-mode').hidden = study; $('study-mode').hidden = !study;
      try { localStorage.setItem('k12s-mode', study ? 'study' : 'exam'); } catch { /* 저장 못 해도 동작은 같다 */ }
      if (study) refresh();
    }
    $('mode-exam').onclick = () => setMode(false);
    $('mode-study').onclick = () => setMode(true);

    function recordText(p) {
      if (p.status) return p.status;
      if (!p.record) return '안 풂';
      return `${p.record.last} · ${p.record.done}회${p.record.hint_level ? ` · 힌트 ${p.record.hint_level}` : ''}`;
    }
    async function refresh() {
      const box = $('study-list');
      box.textContent = '문항 목록을 읽고 있습니다…';
      try { data = await api.study(); } catch (error) { box.textContent = error.message; return; }
      box.replaceChildren();
      if (data.exam_running) box.append(el('p', '진행 중인 모의고사가 있습니다. 스터디 문항을 열면 그 모의고사는 그대로 두고 열 수 없습니다. 모의고사를 끝내거나 버린 뒤 여세요.', 'study-warning'));
      if (data.current) {
        const c = data.current, card = el('section', undefined, 'resume-card');
        const go = el('button', '이어서 풀기', 'primary'); go.onclick = () => open(c.file, c.n);
        card.append(el('h3', `풀던 문제 · ${c.file} Q${c.n}`), el('p', `${c.domain || ''} · 힌트 ${c.hint_level}/4 · 채점 ${c.attempts}회`), go);
        box.append(card);
      }
      if (!data.exams.length) box.append(el('p', '연습 폴더 exams/ 에 시험 파일이 없습니다.'));
      for (const exam of data.exams) {
        const fold = el('details'), summary = el('summary'), list = el('ol', undefined, 'study-problems');
        const done = exam.problems.filter(p => p.record).length, doing = exam.problems.filter(p => p.status).length;
        summary.textContent = `${exam.file} · ${exam.problems.length}문항 · 끝냄 ${done} · 풀이 중 ${doing}`;
        fold.open = data.exams.length === 1 || !!doing || data.current?.file === exam.file;
        for (const p of exam.problems) {
          const item = el('li'), go = el('button', p.status ? '이어서' : p.record ? '다시 풀기' : '풀기');
          go.onclick = () => open(exam.file, p.n);
          go.disabled = data.exam_running;
          const state = el('span', recordText(p), 'study-record'); state.dataset.state = p.status ? 'doing' : p.record?.last || 'none';
          item.append(el('strong', `Q${p.n}`), el('span', ` ${p.domain} · ${p.title}`, 'study-title'), state, go);
          list.append(item);
        }
        fold.append(summary, list); box.append(fold);
      }
    }

    function wait(message) {
      busy = true; const began = Date.now();
      for (const id of ['study-hint', 'study-submit', 'study-giveup', 'study-leave', 'study-next']) $(id).disabled = true;
      terminals.lock(true);
      const show = () => { $('study-status').textContent = `${message} · ${Math.round((Date.now() - began) / 1000)}초`; };
      show(); clearInterval(ticker); ticker = setInterval(show, 1000);
      $('study-status').classList.add('loading');
    }
    function done(message = '') {
      busy = false; clearInterval(ticker); $('study-status').classList.remove('loading');
      $('study-status').textContent = message;
      const c = data?.current;
      $('study-hint').disabled = $('study-submit').disabled = $('study-giveup').disabled = ended || !c;
      $('study-leave').disabled = false; $('study-next').disabled = false;
      $('study-next').hidden = !ended; $('study-hint').hidden = $('study-submit').hidden = $('study-giveup').hidden = ended;
      $('study-hint').textContent = c ? `다음 힌트 (${Math.min(c.hint_level + 1, 4)}/4)` : '다음 힌트';
      terminals.lock(ended);
    }
    // grader 반환값(마크다운) 한 건: 맨 위 한 줄 요약(결과 · 점수 · 힌트 단계), 자세한 내용은 접어 둔다. 최신이 맨 위.
    function addFeed(kind, text, latest = true) {
      const {verdict, body, extras} = window.StudyUI.parse(text);
      const hint = (text.match(/\(힌트 (\d)\/4\)/) || [])[1];
      const score = (text.match(/(\d+)\s*\/\s*(\d+)\s*점/) || text.match(/점수[^\d]{0,8}(\d+)\s*\/\s*(\d+)/) || []).slice(1, 3);
      const passed = kind === 'submit' && /정답입니다|문제를 종료/.test(text);
      const item = el('details', undefined, `study-entry ${kind}${passed ? ' pass' : ''}`);
      const summary = el('summary');
      summary.append(el('span', {hint: '힌트', submit: passed ? '정답' : '채점', giveup: '해설'}[kind] || kind, 'study-tag'));
      if (score.length) summary.append(el('span', `${score[0]}/${score[1]}`, 'study-score'));
      if (hint) summary.append(el('span', `힌트 ${hint}/4`, 'study-score'));
      summary.append(el('span', verdict, 'study-verdict'));
      const content = el('div', undefined, 'study-md'); content.innerHTML = body;
      item.append(summary, content);
      for (const x of extras) {
        const sub = el('details', undefined, 'study-sub'), head = el('summary', x.title);
        const box = el('div', undefined, 'study-md'); box.innerHTML = x.html;
        sub.append(head, box); item.append(sub);
      }
      if (latest) for (const other of $('study-feed').children) other.open = false;
      item.open = latest;
      $('study-feed').prepend(item);
      if (latest) item.scrollIntoView({block: 'nearest'});
    }

    function studyLayout(on) {
      for (const node of [...examParts, ...examBody]) node.hidden = on;
      $('study-tools').hidden = $('study-feed').hidden = !on;
      $('exam-menus').hidden = true;
    }
    let opened = null; // {file, n}
    async function open(file, n) {
      if (busy) return;
      const progress = $('study-progress');
      progress.hidden = false; progress.classList.remove('error');
      const began = Date.now(), show = () => { progress.textContent = `Q${n} 문제를 여는 중 · ${Math.round((Date.now() - began) / 1000)}초 (처음 여는 문항은 1~2분)`; };
      show(); const t = setInterval(show, 1000); busy = true;
      try { data = await api.studyStart({file, n}); }
      catch (error) { progress.textContent = error.message; progress.classList.add('error'); return; }
      finally { clearInterval(t); busy = false; }
      progress.hidden = true;
      const c = data.current; opened = {file, n}; ended = false;
      screen('exam'); studyLayout(true); desktop.closeFirefox();
      $('question-heading').textContent = `${file} · Q${c.n}`;
      $('metadata').textContent = `${c.domain} · 배점 ${c.weight}% · 스터디 모드 (시간 제한 없음)`;
      $('problem').textContent = c.text;
      $('study-feed').replaceChildren();
      c.feed.forEach((f, i) => addFeed(f.kind, f.text, i === c.feed.length - 1));
      terminals.reset(); terminals.show({n: c.n, host: c.host, context: c.context, contexts: c.contexts});
      done(''); terminals.focus();
      notice('스터디 모드 · 시간 제한 없음. 막히면 「다음 힌트」, 다 풀면 「채점」.');
    }
    async function call(kind, method, message) {
      if (busy || terminals.pending) { notice('명령이 끝난 뒤 다시 누르세요.'); return; }
      wait(message);
      try {
        const result = await api[method]();
        data = result.study; ended = result.ended;
        addFeed(kind, result.text);
        done(ended ? '문제를 끝냈습니다. 해설을 확인하고 다음 문항으로 가세요.' : '');
      } catch (error) { done(error.message); }
    }
    $('study-hint').onclick = () => {
      const level = (data?.current?.hint_level || 0) + 1;
      if (level >= 4 && !window.confirm('4단계 힌트는 정답(모범 답안)을 공개하고 문제를 끝냅니다. 열까요?')) return;
      return call('hint', 'studyHint', `힌트 ${Math.min(level, 4)}단계 생성 중`);
    };
    $('study-submit').onclick = () => call('submit', 'studySubmit', '채점 중 (시뮬레이션 검토 포함, 1~2분)');
    $('study-giveup').onclick = () => {
      if (!window.confirm('포기하고 모범 답안 · 해설을 볼까요? 오답 노트에 남습니다.')) return;
      return call('giveup', 'studyGiveup', '해설 생성 중');
    };
    async function backToList() {
      if (busy) return;
      if (!ended && data?.current) {
        wait('풀던 문제를 옮겨 두는 중');
        try { await api.studyLeave(); } catch (error) { done(error.message); return; }
        done();
      }
      studyLayout(false); terminals.reset(); screen('start'); setMode(true);
    }
    $('study-leave').onclick = backToList;
    $('study-next').onclick = async () => {
      const exam = data?.exams.find(e => e.file === opened?.file);
      const next = exam?.problems.find(p => p.n > opened.n);
      if (next) return open(opened.file, next.n);
      notice('마지막 문항입니다.'); return backToList();
    };

    let saved = null;
    try { saved = localStorage.getItem('k12s-mode'); } catch { /* 기본은 모의고사 */ }
    setMode(saved === 'study');
  },
  parse(text) {
    const esc = t => t.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
    const inline = t => esc(t)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    const plain = t => t.replace(/\*\*|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim();
    const sections = [[]];  // --- 로 나눈 덩어리마다 블록 목록
    const lines = text.replace(/\r/g, '').split('\n');
    let para = null, list = null;
    const blocks = () => sections[sections.length - 1];
    const close = () => { para = null; list = null; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i], fence = line.match(/^(`{3,})/);
      if (fence) {
        const code = [];
        for (i++; i < lines.length && !lines[i].startsWith(fence[1]); i++) code.push(lines[i]);
        close(); blocks().push({html: `<pre><code>${esc(code.join('\n'))}</code></pre>`}); continue;
      }
      if (/^\s*-{3,}\s*$/.test(line)) { close(); sections.push([]); continue; }
      if (!line.trim()) { close(); continue; }
      const head = line.match(/^#{1,6}\s+(.*)/);
      if (head) { close(); blocks().push({html: `<h4>${inline(head[1])}</h4>`, title: plain(head[1])}); continue; }
      const item = line.match(/^\s*(?:[-*]|(\d+)\.)\s+(.*)/);
      if (item) {
        const tag = item[1] ? 'ol' : 'ul';
        if (!list || list.tag !== tag) { list = {tag, items: []}; para = null; blocks().push(list); }
        list.items.push(item[2]); continue;
      }
      if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += ' ' + line.trim(); continue; }
      if (para) para.lines.push(line.trim());
      else { list = null; para = {lines: [line.trim()]}; blocks().push(para); }
    }
    const html = b => b.html || (b.tag ? `<${b.tag}>${b.items.map(x => `<li>${inline(x)}</li>`).join('')}</${b.tag}>` : `<p>${b.lines.map(inline).join('<br>')}</p>`);
    const first = sections[0], lead = first.findIndex(b => b.lines);
    const verdict = lead >= 0 ? plain(first[lead].lines.join(' ')).slice(0, 140) : '';
    // 제목(#) 앞은 바로 보이고, 제목마다 그 아래를 접는 묶음으로 만든다
    let body = '', group = null;
    const flush = () => { if (group) body += `<details class="study-sub"><summary>${esc(group.title)}</summary>${group.parts.join('')}</details>`; group = null; };
    first.forEach((b, i) => {
      if (i === lead) return;
      if (b.title !== undefined && b.html.startsWith('<h4>')) { flush(); group = {title: b.title, parts: []}; return; }
      if (group) group.parts.push(html(b)); else body += html(b);
    });
    flush();
    const extras = sections.slice(1).filter(sec => sec.length).map(sec => {
      const t = sec.find(b => b.title) || sec.find(b => b.lines);
      return {title: t ? (t.title || plain(t.lines[0])).slice(0, 80) : '추가 내용', html: sec.map(html).join('')};
    });
    return {verdict, body, extras};
  },
};
