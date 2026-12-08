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
    function addFeed(kind, text) {
      const item = el('article', undefined, `study-entry ${kind}`);
      item.append(el('h3', {hint: '힌트', submit: '채점', giveup: '포기 · 해설', load: '출제'}[kind] || kind), el('pre', text));
      $('study-feed').append(item); item.scrollIntoView({block: 'nearest'});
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
      for (const f of c.feed) addFeed(f.kind, f.text);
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
      return call('hint', 'studyHint', `힌트 ${Math.min(level, 4)}단계를 받는 중`);
    };
    $('study-submit').onclick = () => call('submit', 'studySubmit', '채점하는 중 (시뮬레이션 검토 포함, 1~2분)');
    $('study-giveup').onclick = () => {
      if (!window.confirm('포기하고 모범 답안 · 해설을 볼까요? 오답 노트에 남습니다.')) return;
      return call('giveup', 'studyGiveup', '해설을 준비하는 중');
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
};
