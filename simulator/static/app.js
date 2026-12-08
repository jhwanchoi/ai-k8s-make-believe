/* All transport is in mock-api.js. DOM content is always written as text. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const api = window.MockAPI;
  const MOCK = !window.SIM_SERVER; // server.py 로 열면 Claude 가 실제로 시뮬레이션하고 채점한다
  let exam, selectedFile, selectedAnswers = null, answerCount = 0, readingAnswers = false, busy = false, expired = false, timer;
  let preferences = {}, eventLog = null, ownershipLost = false;
  const conflictMessage = '다른 탭에서 이 시험을 이어 풀고 있습니다. 이 탭은 닫으세요';
  function loseOwnership() { ownershipLost = true; setBusy(false); $('exam').inert = $('exam-menus').inert = true; notice(conflictMessage); }
  let fileToken = 0, answersToken = 0;
  let elapsedInterval, waitStarted;
  let storageWarning = '';
  const notice = text => { $('notice').textContent = [ownershipLost ? conflictMessage : text, storageWarning].filter(Boolean).join(' · '); };
  const storageNotice = text => { storageWarning = text; notice(''); };
  function screen(id) {
    for (const name of ['start', 'exam', 'report']) $(name).hidden = name !== id;
    $('exam-menus').hidden = id !== 'exam';
    document.querySelectorAll('.menu').forEach(menu => { menu.open = false; });
  }
  const current = () => exam.problems[exam.current - 1];
  const terminals = new window.TerminalWorkspace({
    api, container: $('terminal-workspace'), addButton: $('add-terminal'),
    onPending: () => { setBusy(busy); tick(); if (expired) $('confirm-end').disabled = busy || terminals.pending || ownershipLost; },
    onError: notice, onEvent: (type, data) => eventLog?.append(type, data),
    isExpired: () => expired || ownershipLost
  });
  const desktop = new window.DesktopUI({terminals});
  terminals.onWindows = () => desktop.syncTerminals();
  const occupied = () => busy || terminals.pending || ownershipLost;
  function setBusy(value, message = '') {
    busy = value;
    for (const id of ['prev', 'next', 'jump', 'submit-question']) $(id).disabled = occupied() || expired;
    $('prev').disabled ||= exam?.current === 1;
    $('next').disabled ||= exam?.current === exam?.problems.length;
    $('end').disabled = occupied();
    terminals.lock(busy || ownershipLost);
    $('notes').disabled = $('flag').disabled = ownershipLost;
    $('confirm-end').disabled ||= ownershipLost;
    $('discard-end').disabled = occupied();
    if (terminals.state) desktop.syncTerminals();
    $('command-status').textContent = message || (expired ? '시간 만료' : terminals.pending ? '명령 처리 중' : '가상 환경');
    clearInterval(elapsedInterval);
    $('command-status').classList.toggle('loading', value); // 기다리는 동안 돌아가는 아이콘
    if (value) {
      waitStarted = Date.now();
      elapsedInterval = setInterval(() => { $('command-status').textContent = `${message} · ${Math.floor((Date.now() - waitStarted) / 1000)}초 경과`; }, 1000);
    }
  }
  function savePreferences(kind) {
    preferences[exam.current] = {note: $('notes').value, flag: $('flag').checked};
    if (kind === 'memo') eventLog?.memo(exam.current, $('notes').value);
    else eventLog?.append('flag', {n: exam.current, value: $('flag').checked});
    updateFlags();
  }
  $('direct-attempts').append(document.querySelector('.attempts-card'));
  let catalogSelection = null, catalogToken = 0, catalogBusy = false;
  let serverExam = null; // server mode: the exam the server currently holds (null if none)
  function savedFor(entry) {
    return window.ExamLog.saved(notice).find(saved => saved.key === window.ExamLog.findKey(entry.text));
  }
  function showCatalogSelection(entry) {
    catalogSelection = entry;
    $('exam-selection').hidden = false;
    $('selected-exam-name').textContent = entry.file.name;
    if (entry.attempts.length) {
      // 접힌 한 줄 요약만 보이고, 누르면 문항별 표가 펼쳐진다
      const last = entry.attempts.at(-1), fold = document.createElement('details'), line = document.createElement('summary'), table = document.createElement('div');
      fold.className = 'attempts-fold';
      line.textContent = `지난 차시 ${entry.attempts.length}회 · 최근 ${last.total}% ${last.passed ? '합격' : '불합격'}`;
      window.AttemptsUI.renderAttempts(table, {groups: [{exam: entry.file.name, attempts: entry.attempts}], skipped: 0});
      fold.append(line, table);
      // 서버 모드: 기록을 지우고 1차시부터 다시 (지운 기록은 서버 .cka/backup/ 에 보관)
      if (window.SIM_SERVER && api.resetAttempts) {
        const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'quiet danger';
        reset.textContent = '기록 지우고 1차시부터';
        reset.onclick = async () => {
          if (!window.confirm(`${entry.file.name} 의 지난 차시 ${entry.attempts.length}회 기록을 지우고 1차시부터 시작할까요? 지운 기록은 연습 폴더 .cka/backup/ 에 보관됩니다.`)) return;
          // 시작 진행 표시(돌아가는 아이콘)를 재사용한다. 목록을 다시 읽는 동안에도 보이도록 선택 영역 밖에 있다
          const progress = $('start-progress'); let failed = '';
          reset.disabled = $('catalog-start').disabled = $('catalog-resume').disabled = true;
          progress.classList.remove('error'); progress.textContent = '기록을 지우고 1차시를 준비하는 중…'; progress.hidden = false;
          try {
            await api.resetAttempts({exam: entry.file.name});
            await refreshCatalog(() => api.serverCatalog());
            [...document.querySelectorAll('#exam-list input')].find(r => r.parentElement.textContent.startsWith(`${entry.file.name} `))?.click();
            notice('차시 기록을 지웠습니다. 1차시부터 시작합니다.');
          } catch (error) { failed = error.message; }
          finally {
            progress.hidden = true;
            if (failed) { if (catalogSelection === entry) showCatalogSelection(entry); startError(failed); }
          }
        };
        fold.append(reset);
      }
      $('exam-attempts').replaceChildren(fold);
    }
    else $('exam-attempts').textContent = '첫 차시입니다';
    $('solution-note').textContent = hasSolution(entry) ? '' : '풀이 파일이 없어 종료 후 풀이를 볼 수 없습니다';
    const saved = savedFor(entry), next = entry.attempts.length + 1;
    // Server mode: a browser log can be resumed only while the server still holds the same exam.
    // 브라우저 기록이 없어도 서버에 같은 시험이 진행 중이면 서버 상태로 이어 푼다
    const resumable = (saved && (!window.SIM_SERVER || serverHolds(entry, saved.events?.[0]?.title))) || serverHolds(entry);
    $('catalog-resume').hidden = !resumable;
    $('catalog-resume').textContent = `${next}차시 이어서 풀기`;
    $('catalog-start').textContent = `${saved || serverBusy() ? '버리고 ' : ''}${next}차시 새로 시작`;
    // 주 동작 하나만 크게: 이어 풀 수 있으면 이어 풀기, 아니면 새로 시작. 기록을 버리는 동작은 작은 빨간 글자 버튼
    $('catalog-start').className = resumable ? 'quiet danger' : 'primary';
    $('catalog-start').disabled = $('catalog-resume').disabled = !!entry.error || catalogBusy;
  }
  const hasSolution = entry => !!(entry.solution || entry.serverSolution);
  const serverBusy = () => !!(window.SIM_SERVER && serverExam && !serverExam.ended);
  const serverHolds = (entry, title) => {
    if (!serverBusy()) return false;
    try { return serverExam.title === (title || api.parseFile(entry.text).title); } catch { return false; }
  };
  // 시작 실패를 버튼 바로 아래에 보여 준다 (맨 위 안내 줄만으로는 안 보인다)
  function startError(message) {
    notice(message);
    const p = $('start-progress'); p.textContent = message; p.classList.add('error'); p.hidden = false;
  }
  async function refreshCatalog(load) {
    const token = ++catalogToken;
    catalogSelection = null; $('exam-selection').hidden = true;
    $('exam-list').textContent = '시험 목록을 읽고 있습니다…';
    try {
      let result = await load();
      // 서버 모드: 차시 기록은 서버 연습 폴더의 것을 쓴다 (exams/ 만 골라도 지난 차시가 보이게)
      if (window.SIM_SERVER && api.attempts) {
        const history = window.AttemptsUI.parseAttempts(await api.attempts().catch(() => ''));
        result = {exams: window.ExamCatalog.assemble(result.exams, history.groups, api.parseFile), skipped: history.skipped};
      }
      if (window.SIM_SERVER) serverExam = await api.getExam().catch(() => null);
      if (token !== catalogToken) return;
      $('exam-list').replaceChildren();
      if (!result.exams.length) $('exam-list').textContent = '시험 파일이 없습니다.';
      for (const entry of result.exams) {
        const label = document.createElement('label'), radio = document.createElement('input');
        radio.type = 'radio'; radio.name = 'catalog-exam';
        radio.onchange = () => showCatalogSelection(entry);
        label.append(radio, document.createTextNode(`${entry.file.name} · ${entry.error || entry.count + '문항'} · 풀이 ${hasSolution(entry) ? '있음' : '없음'} · 지난 차시 ${entry.attempts.length}회`));
        $('exam-list').append(label);
      }
      notice(result.skipped ? `${result.skipped}줄을 읽지 못했습니다` : '시험을 선택하세요.');
    } catch (error) { if (token === catalogToken) $('exam-list').textContent = error.message; }
  }
  $('practice-folder').onchange = () => refreshCatalog(() => window.ExamCatalog.load($('practice-folder').files, api.parseFile, window.AttemptsUI.parseAttempts));
  // 서버 모드: 연습 폴더는 서버가 안다(--practice). 고르지 않아도 열 때마다 바로 목록을 읽는다
  if (window.SIM_SERVER && api.serverCatalog) {
    $('practice-folder').hidden = true;
    const folderLabel = document.querySelector('label[for="practice-folder"]'), folderHelp = $('practice-folder').nextElementSibling;
    folderLabel.textContent = '연습 폴더';
    folderHelp.textContent = `${window.SIM_PRACTICE || '서버 연습 폴더'} · 서버를 띄울 때 --practice 로 바꿀 수 있습니다.`;
    refreshCatalog(() => api.serverCatalog());
  }
  async function beginCatalog(resuming) {
    if (catalogBusy || busy || readingAnswers || !catalogSelection || catalogSelection.error) return;
    if (!resuming && !$('minutes').reportValidity()) return;
    const entry = catalogSelection, saved = savedFor(entry);
    if (!resuming && (saved || serverBusy()) && !window.confirm(serverBusy()
      ? `서버에 진행 중인 시험(${serverExam.title})이 있습니다. 버리고 새 차시를 시작할까요? 진행 중인 문제는 연습 폴더 .cka/backup/ 에 보관됩니다.`
      : '진행 중인 로그를 버리고 새 차시를 시작할까요?')) return;
    catalogBusy = true;
    $('practice-folder').disabled = true;
    $('exam-list').inert = $('direct-files').inert = true;
    $('start-example').disabled = true;
    showCatalogSelection(entry);
    try {
      ++answersToken; selectedAnswers = null; answerCount = 0;
      if (entry.solution) {
        if (entry.solution.size > 1024 * 1024) throw Error('풀이 파일은 1MiB 이하로 선택하세요.');
        const text = await entry.solution.text();
        answerCount = api.parseAnswers(text).length;
        selectedAnswers = {name: entry.solution.name, text};
      }
      selectedFile = {name: entry.file.name, text: entry.text};
      if (resuming) {
        if (saved && (!window.SIM_SERVER || serverHolds(entry, saved.events?.[0]?.title))) await resumeSaved(saved);
        else if (serverHolds(entry)) await adoptServerExam(selectedFile);
        else throw Error('이어 풀 기록이 없습니다.');
      } else {
        if (serverBusy()) { await api.abortExam(); serverExam = null; }
        if (saved) {
          if (localStorage.getItem(saved.key) !== saved.log) throw Error('로그가 변경되었습니다. 다시 선택하세요.');
          localStorage.removeItem(saved.key);
        }
        await start(selectedFile, selectedAnswers);
      }
    } catch (error) { startError(error.message); }
    finally {
      catalogBusy = false; $('practice-folder').disabled = false;
      $('exam-list').inert = $('direct-files').inert = false;
      $('start-example').disabled = false; showCatalogSelection(entry);
    }
  }
  $('catalog-start').onclick = () => beginCatalog(false);
  $('catalog-resume').onclick = () => beginCatalog(true);
  const resumeUI = new window.ResumeUI({container: $('resume-cards'), onResume: resumeSaved, onError: notice});
  // 서버에 진행 중인 시험을 브라우저 기록 없이 이어 푼다. 남은 시간은 서버 종료 시각 기준, 이전 터미널 화면은 없다
  async function adoptServerExam(file) {
    const current = await api.getExam();
    if (!current || current.ended) throw Error('서버에 진행 중인 시험이 없습니다.');
    const key = window.ExamLog.findKey(file.text);
    let storageDisabled = false;
    try { window.ExamLog.archive(key); } catch { storageDisabled = true; }
    const expected = localStorage.getItem(key), minutes = current.ends_at == null ? 0 : Math.max(1, Math.ceil((current.ends_at - Date.now() / 1000) / 60));
    exam = current; ownershipLost = false;
    eventLog = new window.ExamLog({onError: storageNotice, storageDisabled, key, expected, onConflict: loseOwnership});
    eventLog.append('start', {title: exam.title, problemText: file.text, minutes});
    installExam();
    notice('서버에서 진행 중인 시험을 이어서 풉니다. 이전 터미널 화면은 복원되지 않습니다.');
  }
  function installExam(restored = null) {
    terminals.reset(); desktop.closeFirefox(); expired = false;
    $('exam').inert = $('exam-menus').inert = ownershipLost;
    preferences = restored?.preferences || {};
    if (restored) terminals.questions = restored.questions;
    api.bindLog(eventLog);
    $('jump').replaceChildren(...exam.problems.map(p => new Option(`Q${p.n}`, p.n)));
    screen('exam'); renderQuestion(); tick(); clearInterval(timer); timer = setInterval(tick, 250); terminals.focus();
  }
  async function resumeSaved(saved) {
    if (readingAnswers || busy) { notice('파일 읽기 또는 요청이 끝난 뒤 이어 풀어 주세요.'); return; }
    busy = true;
    try {
      resumeUI.refresh(saved.events[0].problemText);
      const raw = localStorage.getItem(saved.key);
      if (raw === null) throw Error('시험 로그가 삭제되었습니다.');
      const recovered = new window.ExamLog({log: raw});
      if (!window.ExamLog.timing(recovered.events).paused) recovered.append('pause', {at: recovered.events.at(-1).t}, false);
      const restored = await api.resumeExam({log: recovered.text, answers: selectedAnswers});
      exam = restored.exam; selectedFile = {name: 'resumed.md', text: saved.events[0].problemText};
      ownershipLost = false;
      eventLog = new window.ExamLog({log: recovered.text, key: saved.key, expected: raw, onError: storageNotice, onConflict: loseOwnership}); eventLog.resume();
      $('report-rows').replaceChildren(); installExam(restored);
      previewAnswers();
      notice('진행 기록을 복원했습니다. 나간 동안의 시간은 제외합니다.' + (selectedAnswers && answerCount !== exam.problems.length ? ` 경고: 문제 ${exam.problems.length}문항과 풀이 개수가 다릅니다. 시작은 가능합니다.` : ''));
    } catch (error) { notice(error.message); }
    finally { busy = false; if (exam) setBusy(false); }
  }
  function updateFlags() {
    for (const p of exam.problems) {
      const flag = preferences[p.n]?.flag;
      const status = p.meta.submitted ? '제출함' : p.visited ? '풀이 중' : '미방문';
      $('jump').options[p.n - 1].textContent = `Q${p.n} · ${status}${flag ? ' · 🚩 나중에 보기' : ''}`;
    }
  }
  function renderQuestion() {
    const p = current();
    $('submit-status').textContent = p.meta.submitted ? '제출 기록됨' : '';
    $('question-heading').textContent = `Question ${p.n}`;
    $('metadata').textContent = `${p.domain} · 배점 ${p.weight}%`;
    $('problem').textContent = p.text;
    $('jump').value = p.n;
    $('notes').value = preferences[p.n]?.note || '';
    $('flag').checked = !!preferences[p.n]?.flag;
    terminals.show(p); updateFlags(); setBusy(false);
  }
  async function start(file, answers = null) {
    if (answers && readingAnswers) return;
    if (!$('minutes').reportValidity()) return;
    const key = window.ExamLog.findKey(file.text);
    const existing = window.ExamLog.saved(notice).find(saved => saved.key === key);
    if (existing) { resumeUI.refresh(file.text); notice('진행 중인 시험이 있습니다. 이어 풀거나 버리고 새로 시작하세요.'); return; }
    let storageDisabled = false;
    try { window.ExamLog.archive(key); } catch { storageDisabled = true; storageNotice('이전 로그를 보존하기 위해 이번 시험은 메모리에만 기록합니다. [로그 내려받기]로 보관하세요.'); }
    const expected = localStorage.getItem(key);
    $('start-file').disabled = $('start-example').disabled = $('file').disabled = $('answers-file').disabled = true;
    $('report-rows').replaceChildren();
    notice(MOCK ? '가상 시험 환경을 준비하고 있습니다. 약 1~3초 걸립니다.' : 'Claude 가 1번 문제 환경을 만들고 있습니다. 몇 분 걸릴 수 있습니다.');
    // 버튼 바로 아래에 경과 시간을 보여 준다 (서버 모드는 1~2분 걸린다)
    const began = Date.now(), progress = $('start-progress'); let failed = '';
    const showProgress = () => { progress.textContent = `${MOCK ? '시험을 준비하는 중' : 'Claude 가 1번 문제 환경을 만드는 중'} · ${Math.round((Date.now() - began) / 1000)}초${MOCK ? '' : ' (보통 1~2분)'}`; };
    progress.classList.remove('error'); progress.hidden = false; showProgress();
    const progressTimer = setInterval(showProgress, 1000);
    try {
      exam = await api.startExam({file, answers, minutes: Number($('minutes').value)});
      ownershipLost = false;
      eventLog = new window.ExamLog({onError: storageNotice, storageDisabled, key, expected, onConflict: loseOwnership});
      eventLog.append('start', {title: exam.title, problemText: file.text, minutes: Number($('minutes').value)});
      installExam();
      notice(MOCK ? '목업 모드 · 응답과 점수는 고정 예시입니다. 실제 명령을 실행하지 않습니다.' : 'Claude 시뮬레이션 · 명령 하나에 수십 초 걸릴 수 있습니다. 실제 명령은 실행하지 않습니다.');
      terminals.focus();
    } catch (error) { failed = error.message; }
    finally { clearInterval(progressTimer); progress.hidden = true; if (failed) startError(failed); $('start-file').disabled = !selectedFile; $('start-example').disabled = $('file').disabled = $('answers-file').disabled = false; }
  }
  function tick() {
    if (!exam || exam.ended) return;
    const clock = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    if (!eventLog.events[0].minutes) {  // 시간 제한 없음: 누적 풀이 시간만 보이고 잠그지 않는다
      const spent = Math.floor(window.ExamLog.timing(eventLog.events).elapsed);
      $('time-fill').style.width = '100%'; $('time-progress').className = 'time-progress';
      $('time-progress').setAttribute('aria-valuenow', 100);
      $('timer').textContent = `시간 제한 없음 · 누적 ${clock(spent)}`;
      return;
    }
    const seconds = Math.ceil(eventLog.remaining());
    const ratio = Math.max(0, Math.min(100, seconds / (eventLog.events[0].minutes * 60) * 100));
    $('time-fill').style.width = `${ratio}%`;
    $('time-progress').setAttribute('aria-valuenow', Math.round(ratio));
    $('timer').textContent = `${Math.ceil(seconds / 60)} minutes · ${clock(seconds)}`;
    $('time-progress').className = 'time-progress ' + (seconds <= 300 ? 'critical' : seconds <= 600 ? 'warn' : '');
    if (!seconds && !expired) {
      expired = true; eventLog.pause(); clearInterval(timer); setBusy(busy, occupied() ? '진행 중 응답을 마무리하고 있습니다.' : '');
      showEnd(true);
    }
  }
  async function goto(n) {
    if (occupied() || expired || n < 1 || n > exam.problems.length || n === exam.current) return;
    setBusy(true, `Q${n} 문항으로 넘어가는 중`);
    try { exam = await api.gotoExam({n}); eventLog.append('goto', {n}); renderQuestion(); $('question-heading').tabIndex = -1; $('question-heading').focus(); }
    catch (error) { notice(error.message); $('jump').value = exam.current; }
    finally { setBusy(false); tick(); if (expired) $('confirm-end').disabled = false; }
  }
  function showEnd(timedOut = false) {
    $('end-title').textContent = timedOut ? '시험 시간이 만료되었습니다' : '시험을 종료할까요?';
    const flags = Object.values(preferences).filter(p => p?.flag).length;
    $('end-description').textContent = timedOut ? '입력이 잠겼습니다. 진행 중 응답이 끝나면 리포트를 확인하세요.' : `나중에 보기 ${flags}문항이 있습니다. 종료 후 풀이로 돌아갈 수 없습니다.`;
    $('cancel-end').hidden = timedOut; $('discard-end').hidden = !timedOut; $('confirm-end').disabled = $('discard-end').disabled = occupied();
    $('end-status').textContent = '';
    if (!$('end-dialog').open) $('end-dialog').showModal();
  }
  async function end() {
    if (occupied()) return;
    setBusy(true, MOCK ? '목업 리포트를 준비하고 있습니다' : '채점하고 리포트를 만들고 있습니다');
    $('confirm-end').disabled = $('cancel-end').disabled = true;
    $('end-status').textContent = MOCK ? '채점 중… 약 1~3초 걸립니다.' : '채점 중… 문제 수에 따라 몇 분 걸릴 수 있습니다.';
    try {
      const result = await api.endExam(); exam.ended = true; eventLog.append('end'); clearInterval(timer);
      const elapsed = window.ExamLog.timing(eventLog.events).elapsed;
      $('actual-time').textContent = `실제 사용 시간: ${Math.floor(elapsed / 60)}분 ${Math.floor(elapsed % 60)}초 (자리 비운 시간 제외)`;
      $('score').textContent = `${result.total}%`;
      $('result').textContent = (result.passed ? '합격' : '불합격') + (MOCK ? ' (목업)' : '');
      $('report-rows').replaceChildren();
      const domains = new Map();
      for (const p of result.problems) {
        const row = document.createElement('tr');
        for (const value of [`Q${p.n}`, p.domain, `${p.score} / ${p.weight}`]) { const cell = document.createElement('td'); cell.textContent = value; row.append(cell); }
        appendAnswer(row, p, result.hasAnswers);
        $('report-rows').append(row);
        const d = domains.get(p.domain) || {score: 0, weight: 0}; d.score += p.score; d.weight += p.weight; domains.set(p.domain, d);
      }
      $('weaknesses').replaceChildren();
      for (const [name, d] of domains) {
        const line = document.createElement('p'); const ratio = Math.round(d.score / d.weight * 100);
        line.textContent = `${name} · ${ratio}% — ${ratio < 66 ? '추가 연습이 필요한 도메인입니다.' : (MOCK ? '예시 기준으로 안정적인 도메인입니다.' : '안정적인 도메인입니다.')}`;
        $('weaknesses').append(line);
      }
      renderDocs(result.docs);
      $('retro-section').hidden = !api.retro; $('retro').replaceChildren();
      $('retro-start').hidden = $('retro-start').disabled = false; $('retro-progress').hidden = true;
      $('end-dialog').close(); screen('report'); notice(MOCK ? '목업 데이터 · 실제 채점 결과가 아닙니다.' : `리포트: ${result.path || '.cka/exam-report-*.md'}`);
      $('report').tabIndex = -1; $('report').focus();
    } catch (error) { $('end-status').textContent = `${error.message} 다시 시도하세요.`; }
    finally { setBusy(false); $('confirm-end').disabled = $('cancel-end').disabled = false; }
  }
  // 만료된 시험을 채점 없이 버린다. 차시 기록이 늘지 않아 같은 차시를 새로 시작할 수 있다
  async function discard() {
    if (occupied() || !window.confirm(`채점하지 않고 이 시험을 버릴까요? 차시 기록에 남지 않습니다.${MOCK ? '' : ' 진행 중인 문제는 연습 폴더 .cka/backup/ 에 보관됩니다.'}`)) return;
    setBusy(true, '시험을 버리고 있습니다');
    $('confirm-end').disabled = true;
    $('end-status').textContent = '시험을 버리고 있습니다…';
    try {
      await api.abortExam(); serverExam = null; exam.ended = true; clearInterval(timer);
      try { if (localStorage.getItem(eventLog.key) === eventLog.expected) localStorage.removeItem(eventLog.key); } catch { /* 저장소를 못 쓰면 지울 로그도 없다 */ }
      const name = catalogSelection?.file.name;
      $('end-dialog').close(); backToStart();
      if (window.SIM_SERVER) {
        await refreshCatalog(() => api.serverCatalog());
        [...document.querySelectorAll('#exam-list input')].find(r => r.parentElement.textContent.startsWith(`${name} `))?.click();
      }
      notice('채점하지 않고 시험을 버렸습니다.');
    } catch (error) { $('end-status').textContent = `${error.message} 다시 시도하세요.`; }
    finally { setBusy(false); $('confirm-end').disabled = false; }
  }
  // 서버가 진짜 Firefox 방문 기록으로 판정한 결과. 목업 · iframe 모드는 docs 가 없어 숨긴다
  function renderDocs(docs) {
    $('doc-usage').hidden = !docs; $('doc-rows').replaceChildren(); $('doc-verdict').className = '';
    if (!docs) return;
    $('doc-table').hidden = !!docs.error;
    if (docs.error) { $('doc-verdict').textContent = docs.error; return; }
    $('doc-verdict').textContent = `판정: ${docs.verdict} · 허용 밖 방문 ${docs.violations}회 (새로고침 제외). 기준: kubernetes.io/docs · blog · search, helm.sh/docs, gateway-api.sigs.k8s.io(번역판 포함) 밖 방문이 1~2회면 경고, 3회 이상이면 실제 시험은 종료`;
    if (docs.violations) $('doc-verdict').className = docs.violations > 2 ? 'doc-fail' : 'doc-warn';
    for (const v of docs.visits) {
      const row = document.createElement('tr');
      for (const value of [new Date(v.at * 1000).toLocaleTimeString('ko-KR'), v.url, (v.allowed ? '허용' : '위반') + (v.reload ? ' (새로고침)' : '')]) {
        const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
      }
      $('doc-rows').append(row);
    }
    if (!docs.visits.length) { const row = document.createElement('tr'), cell = document.createElement('td'); cell.colSpan = 3; cell.textContent = '연 문서가 없습니다.'; row.append(cell); $('doc-rows').append(row); }
  }
  // 행동 회고: 누를 때만 서버가 Claude 를 한 번 부른다(서버 모드만, 결과는 서버에 남아 다시 누르면 그대로)
  $('retro-start').onclick = async () => {
    const progress = $('retro-progress'), began = Date.now();
    const show = () => { progress.textContent = `Claude 가 명령 기록과 문서 방문을 돌아보는 중 · ${Math.round((Date.now() - began) / 1000)}초`; };
    $('retro-start').disabled = true; progress.classList.remove('error'); progress.hidden = false; show();
    const ticker = setInterval(show, 1000);
    try { renderRetro(await api.retro()); $('retro-start').hidden = true; progress.hidden = true; }
    catch (error) { progress.textContent = error.message; progress.classList.add('error'); $('retro-start').disabled = false; }
    finally { clearInterval(ticker); }
  };
  function renderRetro(retro) {
    const box = $('retro'), el = (tag, text) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; return node; };
    box.replaceChildren();
    if (!retro.problems.length) { box.append(el('p', '손댄 문항이 없습니다.')); return; }
    for (const p of retro.problems) {
      const table = el('table'), head = el('tr'), body = el('tbody');
      for (const name of ['기준', '평가', '근거']) head.append(el('th', name));
      for (const a of p.axes) {
        const row = el('tr'), grade = el('td', a.grade); grade.dataset.grade = a.grade;
        row.append(el('td', a.axis), grade, el('td', a.evidence)); body.append(row);
      }
      const thead = el('thead'); thead.append(head); table.append(thead, body);
      box.append(el('h3', `Q${p.n} ${p.title || ''} · 명령 ${p.commands ?? '?'}개, ${p.minutes ?? '?'}분`), table);
    }
    const list = el('ol'); for (const h of retro.habits) list.append(el('li', h));
    box.append(el('h3', '다음 시험에서'), list);
  }
  function appendAnswer(row, problem, hasAnswers) {
    const cell = document.createElement('td'); row.append(cell);
    if (!problem.answer) {
      const note = document.createElement('span'); note.className = 'answer-unavailable';
      note.textContent = hasAnswers ? '이 문항의 풀이가 없습니다' : '풀이 파일을 고르지 않았습니다'; cell.append(note); return;
    }
    const button = document.createElement('button'); button.textContent = '풀이 보기';
    button.setAttribute('aria-expanded', 'false'); button.setAttribute('aria-controls', `answer-q${problem.n}`);
    cell.append(button);
    let detail;
    button.onclick = () => {
      if (!detail) {
        detail = document.createElement('tr'); detail.id = `answer-q${problem.n}`; detail.className = 'answer-row';
        const content = document.createElement('td'); content.colSpan = 4;
        const pre = document.createElement('pre'), code = document.createElement('code'); code.textContent = problem.answer.bash; pre.append(code);
        const source = document.createElement('a'); source.textContent = `원본: ${problem.answer.source.label}`;
        source.href = problem.answer.source.url; source.target = '_blank'; source.rel = 'noopener noreferrer';
        content.append(pre, source); detail.append(content); row.after(detail);
      } else detail.hidden = !detail.hidden;
      button.setAttribute('aria-expanded', !detail.hidden); button.textContent = detail.hidden ? '풀이 보기' : '풀이 닫기';
    };
  }
  function previewAnswers() {
    if (!selectedAnswers) return;
    let count;
    if (selectedFile) count = api.parseFile(selectedFile.text).problems.length;
    $('answers-preview').textContent = `풀이 ${answerCount}문항 · 내용은 시험 종료 후에만 공개됩니다.` +
      (count !== undefined && count !== answerCount ? ` 경고: 문제 ${count}문항과 풀이 개수가 다릅니다. 시작은 가능합니다.` : '');
    $('answers-preview').classList.toggle('warning', count !== undefined && count !== answerCount);
  }
  $('answers-file').onchange = async () => {
    const token = ++answersToken;
    const file = $('answers-file').files[0]; selectedAnswers = null; answerCount = 0;
    $('answers-preview').classList.remove('warning');
    readingAnswers = false;
    if (!file) { $('answers-preview').textContent = '선택하지 않아도 시작할 수 있습니다. 풀이는 종료 후에만 표시됩니다.'; return; }
    readingAnswers = true; $('answers-preview').textContent = '풀이 파일 형식을 확인하고 있습니다…';
    try {
      if (/\.setup\.md$/.test(file.name) || (file.webkitRelativePath || '').split('/').includes('.cka')) throw Error('환경 및 내부 파일은 읽지 않습니다.');
      if (file.size > 1024 * 1024) throw Error('풀이 파일은 1MiB 이하로 선택하세요.');
      const text = await file.text();
      if (token !== answersToken) return;
      answerCount = api.parseAnswers(text).length; selectedAnswers = {name: file.name, text}; previewAnswers();
    } catch (error) { if (token !== answersToken) return; $('answers-preview').textContent = `${error.message} 풀이 없이 시작할 수 있습니다.`; }
    finally { if (token === answersToken) readingAnswers = false; }
  };
  async function submitQuestion() {
    tick();
    if (occupied() || expired) return;
    setBusy(true, '문항 제출을 기록하고 있습니다');
    $('submit-status').textContent = '제출 기록 중…';
    try {
      const result = await api.submit();
      exam = result.exam; eventLog.append('submit', {n: exam.current});
      $('submit-status').textContent = result.message;
      notice(result.message); updateFlags();
    } catch (error) { $('submit-status').textContent = error.message; }
    finally {
      setBusy(false); tick();
      if (expired) $('confirm-end').disabled = false;
    }
  }
  $('submit-question').onclick = () => { $('controls-menu').open = false; return submitQuestion(); };
  $('file').onchange = async () => {
    const token = ++fileToken;
    const file = $('file').files[0]; selectedFile = null; $('start-file').disabled = true;
    if (!file) { previewAnswers(); return; }
    try {
      if (/\.setup\.md$/.test(file.name) || (file.webkitRelativePath || '').split('/').includes('.cka')) throw Error('환경 및 내부 파일은 읽지 않습니다.');
      if (file.size > 1024 * 1024) throw Error('문제 파일은 1MiB 이하로 선택하세요.');
      const text = await file.text();
      if (token !== fileToken) return;
      const parsed = api.parseFile(text);
      selectedFile = {name: file.name, text};
      $('preview').textContent = `${parsed.title}\n${parsed.problems.length}문항 · 총 배점 100%\n` + parsed.problems.map(p => `Q${p.n} · ${p.domain} · ${p.weight}%`).join('\n');
      $('start-file').disabled = false; notice('문제 파일을 확인했습니다.'); previewAnswers(); resumeUI.refresh(text);
    } catch (error) { if (token !== fileToken) return; $('preview').textContent = error.message; notice(error.message); previewAnswers(); }
  };
  $('start-file').onclick = () => { if (readingAnswers) { notice('풀이 파일 확인이 끝난 뒤 시작하세요.'); return; } return start(selectedFile, selectedAnswers); };
  $('start-example').onclick = () => start(api.exampleFile());
  $('notes').oninput = () => savePreferences('memo');
  $('flag').onchange = () => savePreferences('flag');
  $('prev').onclick = () => goto(exam.current - 1); $('next').onclick = () => goto(exam.current + 1);
  $('jump').onchange = () => goto(Number($('jump').value));
  document.addEventListener('keydown', e => {
    if (e.altKey && e.shiftKey && e.code === 'KeyT' && !$('exam').hidden && !$('end-dialog').open) { e.preventDefault(); terminals.switchTerminal(); return; }
    if (!exam || !e.altKey || !['ArrowLeft', 'ArrowRight'].includes(e.key) || $('exam').hidden || $('end-dialog').open) return; // 스터디 모드는 exam 이 없다
    if (['TEXTAREA', 'INPUT', 'SELECT'].includes(e.target?.tagName)) return;
    e.preventDefault(); goto(exam.current + (e.key === 'ArrowRight' ? 1 : -1));
  });
  $('end').onclick = () => { $('controls-menu').open = false; showEnd(expired); }; $('cancel-end').onclick = () => { $('end-dialog').close(); $('end').focus(); };
  $('confirm-end').onclick = end;
  $('discard-end').onclick = discard;
  $('end-dialog').addEventListener('close', () => { if (expired && exam && !exam.ended) notice('시간 만료 — Exam Controls ▸ 시험 종료로 리포트를 보세요.'); }); // Chrome 은 Esc 로 닫은 모달을 다시 띄워 가두는 것을 막는다. 출구는 #end
  function backToStart() { screen('start'); exam = null; $('report-rows').replaceChildren(); notice(''); resumeUI.refresh(); if (catalogSelection) showCatalogSelection(catalogSelection); $('start-example').focus(); }
  $('restart').onclick = backToStart;
  function resize(id, property, initial, min, max, sign) {
    let value = initial;
    function apply(next) { value = Math.max(min, Math.min(max, next)); $('workspace').style.setProperty(property, `${value}%`); $(id).setAttribute('aria-valuenow', Math.round(value)); }
    $(id).onpointerdown = e => {
      const x = e.clientX, origin = value; $(id).setPointerCapture(e.pointerId);
      $(id).onpointermove = event => apply(origin + sign * (event.clientX - x) / $('workspace').clientWidth * 100);
      $(id).onpointerup = $(id).onpointercancel = () => { $(id).onpointermove = null; };
    };
    $(id).onkeydown = e => { if (['ArrowLeft', 'ArrowRight'].includes(e.key)) { e.preventDefault(); apply(value + sign * (e.key === 'ArrowRight' ? 2 : -2)); } };
  }
  resize('split-one', '--q', 28, 18, 50, 1);
  const pause = () => { if (exam && !exam.ended && eventLog) { eventLog.flushMemos(); eventLog.pause(); } };
  const resume = () => { if (exam && !exam.ended && eventLog && !expired) { eventLog.resume(); tick(); } };
  window.addEventListener('pagehide', pause);
  window.addEventListener('pageshow', resume);
  window.addEventListener('storage', e => { if (eventLog && (e.key === eventLog.key || e.key === null)) eventLog.checkOwner(); });
  $('download-exam-log').onclick = $('download-report-log').onclick = () => eventLog?.download();
  resumeUI.refresh();
  if (window.StudyUI && api.study) window.StudyUI.init({api, terminals, desktop, screen, notice});
})();
