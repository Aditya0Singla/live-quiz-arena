(() => {
  const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  const COLORS = ['#3f67ff', '#10b28e', '#e09114', '#e14270', '#8252ea', '#0b9bc0'];

  let state = null;
  let adminPin = sessionStorage.getItem('quizAdminPin') || '';
  let clockOffsetMs = 0;
  let timerRaf = null;
  let revealAnswerDuringRound = false;
  let toastTimer = null;
  let es = null;

  const els = {
    statusPill: document.getElementById('statusPill'),
    statusText: document.getElementById('statusText'),
    adminHudQ: document.getElementById('adminHudQ'),
    openQuestionsBtn: document.getElementById('openQuestionsBtn'),

    btnStart: document.getElementById('btnStart'),
    btnEndQuestion: document.getElementById('btnEndQuestion'),
    btnShowLbNow: document.getElementById('btnShowLbNow'),
    btnTogglePause: document.getElementById('btnTogglePause'),
    btnNext: document.getElementById('btnNext'),
    btnFinish: document.getElementById('btnFinish'),
    btnPlayAgain: document.getElementById('btnPlayAgain'),
    btnReset: document.getElementById('btnReset'),

    playerJoinUrl: document.getElementById('playerJoinUrl'),
    playersEmptyUrl: document.getElementById('playersEmptyUrl'),
    copyUrlBtn: document.getElementById('copyUrlBtn'),
    qrBox: document.getElementById('qrBox'),
    qrImg: document.getElementById('qrImg'),

    restartModal: document.getElementById('restartModal'),
    closeRestartBtn: document.getElementById('closeRestartBtn'),
    confirmFullRestartBtn: document.getElementById('confirmFullRestartBtn'),
    confirmKeepPlayersRestartBtn: document.getElementById('confirmKeepPlayersRestartBtn'),

    statPlayers: document.getElementById('statPlayers'),
    statAnswered: document.getElementById('statAnswered'),
    statProgress: document.getElementById('statProgress'),
    statTimer: document.getElementById('statTimer'),

    answerRevealSpotlight: document.getElementById('answerRevealSpotlight'),
    adminRevQNum: document.getElementById('adminRevQNum'),
    adminRevMeta: document.getElementById('adminRevMeta'),
    adminRevCountdownLabel: document.getElementById('adminRevCountdownLabel'),
    adminRevCountdownFill: document.getElementById('adminRevCountdownFill'),
    adminRevCorrectHero: document.getElementById('adminRevCorrectHero'),
    adminRevLbNowBtn: document.getElementById('adminRevLbNowBtn'),

    leaderboardSpotlight: document.getElementById('leaderboardSpotlight'),
    spotQNum: document.getElementById('spotQNum'),
    spotMeta: document.getElementById('spotMeta'),
    spotCountdownLabel: document.getElementById('spotCountdownLabel'),
    spotCountdownFill: document.getElementById('spotCountdownFill'),
    spotNextBtn: document.getElementById('spotNextBtn'),
    spotCorrectBanner: document.getElementById('spotCorrectBanner'),
    spotTableBody: document.getElementById('spotTableBody'),

    finishedPanel: document.getElementById('finishedPanel'),
    adminPodium: document.getElementById('adminPodium'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    finishPlayAgainBtn: document.getElementById('finishPlayAgainBtn'),

    toggleAnswerBtn: document.getElementById('toggleAnswerBtn'),
    qEmptyState: document.getElementById('qEmptyState'),
    lobbyQTotalChip: document.getElementById('lobbyQTotalChip'),
    qActiveContent: document.getElementById('qActiveContent'),
    adminQBadge: document.getElementById('adminQBadge'),
    adminTimerDisplay: document.getElementById('adminTimerDisplay'),
    adminTimerFill: document.getElementById('adminTimerFill'),
    adminQText: document.getElementById('adminQText'),
    adminDistList: document.getElementById('adminDistList'),
    adminTextAnswerBox: document.getElementById('adminTextAnswerBox'),
    adminTextAnswerVal: document.getElementById('adminTextAnswerVal'),

    rosterCountChip: document.getElementById('rosterCountChip'),
    playersEmpty: document.getElementById('playersEmpty'),
    playersTableWrap: document.getElementById('playersTableWrap'),
    adminPlayersBody: document.getElementById('adminPlayersBody'),

    pinModal: document.getElementById('pinModal'),
    pinForm: document.getElementById('pinForm'),
    pinInput: document.getElementById('pinInput'),
    pinError: document.getElementById('pinError'),

    questionsModal: document.getElementById('questionsModal'),
    questionsJsonInput: document.getElementById('questionsJsonInput'),
    importJsonFile: document.getElementById('importJsonFile'),
    questionsError: document.getElementById('questionsError'),
    closeQuestionsBtn: document.getElementById('closeQuestionsBtn'),
    cancelQuestionsBtn: document.getElementById('cancelQuestionsBtn'),
    saveQuestionsBtn: document.getElementById('saveQuestionsBtn'),

    toast: document.getElementById('toast'),
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2600);
  }

  function authHeaders(extra = {}) {
    const headers = { ...extra };
    if (adminPin) headers['x-admin-pin'] = adminPin;
    return headers;
  }

  async function postJson(url, body = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.adminPinRequired) {
      els.pinModal.classList.remove('hidden');
      throw new Error('Admin PIN required.');
    }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function formatReason(reason) {
    if (reason === 'all_answered') return 'All players answered early';
    if (reason === 'admin') return 'Round ended by Admin';
    return '30-second timer ended';
  }

  // Always show public hosted domain when deployed; only substitute LAN IP when opened on localhost.
  function getPreferredJoinUrl(next) {
    const host = window.location.hostname;
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (!isLocal) {
      return `${window.location.origin}/`;
    }
    const lan = Array.isArray(next.lanUrls) ? next.lanUrls : [];
    const nonLocal = lan.find((u) => !u.includes('localhost') && !u.includes('127.0.0.1'));
    return `${nonLocal || window.location.origin}/`;
  }

  function formatCorrectAnswerText(q) {
    if (!q) return '';
    if (q.type === 'multi' && Array.isArray(q.answer)) {
      return q.answer.map((i) => `${LETTERS[i]}: ${q.options[i]}`).join('  &  ');
    }
    if (q.type === 'mcq') {
      return `${LETTERS[q.answer]}: ${q.options[q.answer]}`;
    }
    return String(q.answer);
  }

  function updateTimerLoop() {
    if (timerRaf) cancelAnimationFrame(timerRaf);
    if (!state) return;

    if (state.phase === 'question' && state.questionEndMs) {
      const tick = () => {
        if (!state || state.phase !== 'question') return;
        const nowServer = Date.now() + clockOffsetMs;
        const remainingMs = Math.max(0, state.questionEndMs - nowServer);
        const sec = Math.ceil(remainingMs / 1000);
        const pct = Math.max(0, Math.min(100, (remainingMs / state.durationMs) * 100));

        els.statTimer.textContent = `${sec}s`;
        els.adminTimerDisplay.textContent = `${sec}s`;
        els.adminTimerFill.style.width = `${pct}%`;
        els.adminTimerDisplay.classList.toggle('warn', sec <= 10 && sec > 5);
        els.adminTimerDisplay.classList.toggle('danger', sec <= 5);
        els.adminTimerFill.classList.toggle('warn', sec <= 10 && sec > 5);
        els.adminTimerFill.classList.toggle('danger', sec <= 5);

        if (remainingMs > 0) timerRaf = requestAnimationFrame(tick);
      };
      tick();
      return;
    }

    if (state.phase === 'answer_reveal') {
      if (state.autoAdvancePaused || !state.phaseEndMs) {
        els.statTimer.textContent = 'PAUSED';
        els.adminRevCountdownLabel.textContent = 'Paused';
        els.adminRevCountdownFill.style.width = '100%';
        return;
      }
      const totalMs = state.answerRevealDurationMs || 5000;
      const tick = () => {
        if (!state || state.phase !== 'answer_reveal') return;
        const remainingMs = Math.max(0, state.phaseEndMs - (Date.now() + clockOffsetMs));
        const sec = Math.ceil(remainingMs / 1000);
        const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
        els.statTimer.textContent = `${sec}s`;
        els.adminRevCountdownLabel.textContent = `Leaderboard in ${sec}s`;
        els.adminRevCountdownFill.style.width = `${pct}%`;
        if (remainingMs > 0) timerRaf = requestAnimationFrame(tick);
      };
      tick();
      return;
    }

    if (state.phase === 'leaderboard') {
      if (state.autoAdvancePaused || !state.phaseEndMs) {
        els.statTimer.textContent = 'PAUSED';
        els.spotCountdownLabel.textContent = 'Paused';
        els.spotCountdownFill.style.width = '100%';
        return;
      }
      const totalMs = state.leaderboardDurationMs || 10000;
      const labelPrefix = state.hasNextQuestion ? 'Next Q in' : 'Winners in';
      const tick = () => {
        if (!state || state.phase !== 'leaderboard') return;
        const remainingMs = Math.max(0, state.phaseEndMs - (Date.now() + clockOffsetMs));
        const sec = Math.ceil(remainingMs / 1000);
        const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
        els.statTimer.textContent = `${sec}s`;
        els.spotCountdownLabel.textContent = `${labelPrefix} ${sec}s`;
        els.spotCountdownFill.style.width = `${pct}%`;
        if (remainingMs > 0) timerRaf = requestAnimationFrame(tick);
      };
      tick();
      return;
    }

    els.statTimer.textContent = state.phase === 'lobby' ? '30s' : '0s';
    els.adminTimerDisplay.textContent = '0s';
    els.adminTimerFill.style.width = '0%';
    els.adminTimerDisplay.classList.remove('warn', 'danger');
    els.adminTimerFill.classList.remove('warn', 'danger');
  }

  function renderPodium(container, list) {
    const top3 = list.slice(0, 3);
    if (top3.length === 0) {
      container.innerHTML = '<div class="empty-state">No players participated.</div>';
      return;
    }
    const medals = ['🥇', '🥈', '🥉'];
    const labels = ['1st Place', '2nd Place', '3rd Place'];
    container.innerHTML = top3
      .map(
        (p, i) => `
      <div class="podium-slot place-${i + 1}">
        <div class="podium-medal">${medals[i]}</div>
        <div class="podium-rank-label">${labels[i]}</div>
        <div class="podium-name">${escapeHtml(p.name)}</div>
        <div class="podium-score tabular">${p.score.toLocaleString()} pts</div>
        <div class="card-subtitle tabular">${p.correctCount} / ${state.totalQuestions} correct${p.avgCorrectTimeSec != null ? ` · avg ${p.avgCorrectTimeSec}s` : ''}</div>
      </div>`
      )
      .join('');
  }

  function renderQuestionPanel(next) {
    const q = next.currentQuestion;
    if (!q || next.phase === 'lobby') {
      els.qEmptyState.classList.remove('hidden');
      els.qActiveContent.classList.add('hidden');
      els.lobbyQTotalChip.textContent = `${next.totalQuestions} questions loaded`;
      els.toggleAnswerBtn.classList.add('hidden');
      return;
    }

    els.qEmptyState.classList.add('hidden');
    els.qActiveContent.classList.remove('hidden');
    els.toggleAnswerBtn.classList.remove('hidden');

    const showAnswer = next.phase !== 'question' || revealAnswerDuringRound;
    els.toggleAnswerBtn.textContent = revealAnswerDuringRound ? 'Hide Answer' : 'Show Answer';
    els.toggleAnswerBtn.disabled = next.phase !== 'question';

    els.adminQBadge.textContent =
      q.type === 'multi'
        ? `Question ${next.questionNumber} of ${next.totalQuestions} · Multi-select`
        : `Question ${next.questionNumber} of ${next.totalQuestions}`;
    els.adminQText.textContent = q.question;

    if (q.type === 'mcq' || q.type === 'multi') {
      els.adminTextAnswerBox.classList.add('hidden');
      els.adminDistList.classList.remove('hidden');
      const counts = Array.isArray(next.optionCounts) ? next.optionCounts : [];
      const totalVotes = counts.reduce((a, b) => a + b, 0);
      const correctSet = new Set(Array.isArray(q.answer) ? q.answer : [q.answer]);

      els.adminDistList.innerHTML = q.options
        .map((opt, idx) => {
          const count = counts[idx] || 0;
          const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
          const isCorrect = correctSet.has(idx);
          return `
          <div class="dist-item ${showAnswer && isCorrect ? 'is-correct' : ''}">
            <div class="dist-bar" style="width:${pct}%;background:${COLORS[idx % COLORS.length]};"></div>
            <div class="dist-content">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <span class="chip wait" style="background:rgba(0,0,0,0.3);color:#fff;">${LETTERS[idx]}</span>
                <span>${escapeHtml(opt)}</span>
                ${showAnswer && isCorrect ? '<span class="correct-badge">Correct</span>' : ''}
              </div>
              <span class="tabular" style="white-space:nowrap;">${count} (${pct}%)</span>
            </div>
          </div>`;
        })
        .join('');
    } else {
      els.adminDistList.classList.add('hidden');
      els.adminTextAnswerBox.classList.remove('hidden');
      els.adminTextAnswerVal.textContent = (q.acceptedAnswers || [q.answer]).join(' / ');
      els.adminTextAnswerVal.classList.toggle('answer-blur', !showAnswer);
    }
  }

  function renderPlayersRoster(next) {
    const list = next.leaderboard || [];
    els.rosterCountChip.textContent = `${list.length} ${list.length === 1 ? 'player' : 'players'}`;
    els.playersEmpty.classList.toggle('hidden', list.length > 0);
    els.playersTableWrap.classList.toggle('hidden', list.length === 0);

    els.adminPlayersBody.innerHTML = list
      .map((p) => {
        let statusHtml = '<span class="chip wait">Ready</span>';
        if (next.phase === 'question') {
          statusHtml = p.hasAnsweredCurrent
            ? '<span class="chip ok">Answered</span>'
            : '<span class="chip warn">Thinking…</span>';
        } else if (next.phase === 'answer_reveal' || next.phase === 'leaderboard') {
          if (!p.lastAnswer) statusHtml = '<span class="chip warn">No ans</span>';
          else if (p.lastAnswer.isCorrect) statusHtml = `<span class="chip ok tabular">+${p.lastAnswer.points}</span>`;
          else statusHtml = '<span class="chip bad">Wrong</span>';
        } else if (next.phase === 'finished') {
          statusHtml = `<span class="chip wait tabular">${p.correctCount}/${next.totalQuestions} right</span>`;
        }

        const deltaHtml =
          next.phase !== 'lobby' && p.rankDelta > 0
            ? `<span class="rank-delta up">▲${p.rankDelta}</span>`
            : next.phase !== 'lobby' && p.rankDelta < 0
            ? `<span class="rank-delta down">▼${Math.abs(p.rankDelta)}</span>`
            : '';

        return `
        <tr class="${p.rank <= 3 && next.phase !== 'lobby' ? `is-top-${p.rank}` : ''}">
          <td class="rank-num tabular">#${p.rank}${deltaHtml}</td>
          <td>
            <span class="offline-dot ${p.connected ? '' : 'off'}" title="${p.connected ? 'Online' : 'Offline'}"></span>
            <strong>${escapeHtml(p.name)}</strong>
          </td>
          <td>${statusHtml}</td>
          <td style="text-align:right;" class="tabular"><strong>${p.score.toLocaleString()}</strong></td>
          <td style="text-align:right;">
            <button type="button" class="btn btn-sm btn-danger" style="padding:3px 7px;font-size:0.72rem;" data-remove="${escapeHtml(p.id)}" title="Remove player">✕</button>
          </td>
        </tr>`;
      })
      .join('');

    els.adminPlayersBody.querySelectorAll('[data-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await postJson('/api/admin/remove-player', { playerId: btn.dataset.remove });
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  function renderAnswerRevealSpotlight(next) {
    const show = next.phase === 'answer_reveal';
    els.answerRevealSpotlight.classList.toggle('hidden', !show);
    if (!show) return;

    const q = next.currentQuestion;
    const summary = next.lastRoundResults;
    els.adminRevQNum.textContent = String(next.questionNumber);
    els.adminRevMeta.textContent = summary
      ? `${formatReason(summary.reason)} · ${summary.correctPlayers} of ${summary.totalPlayers} answered correctly`
      : '';
    els.adminRevCorrectHero.textContent = `✓ Correct Answer: ${formatCorrectAnswerText(q)}`;
  }

  function renderLeaderboardSpotlight(next) {
    const show = next.phase === 'leaderboard';
    els.leaderboardSpotlight.classList.toggle('hidden', !show);
    if (!show) return;

    const q = next.currentQuestion;
    const summary = next.lastRoundResults;
    els.spotQNum.textContent = String(next.questionNumber);
    els.spotMeta.textContent = summary
      ? `${formatReason(summary.reason)} · ${summary.correctPlayers} of ${summary.totalPlayers} correct`
      : '';

    els.spotCorrectBanner.innerHTML = `Correct Answer: <strong>${escapeHtml(formatCorrectAnswerText(q))}</strong>`;
    els.spotNextBtn.textContent = next.hasNextQuestion ? 'Next Question Now →' : 'Show Top 3 Winners →';

    const list = next.leaderboard || [];
    els.spotTableBody.innerHTML = list
      .map((p) => {
        const deltaHtml =
          p.rankDelta > 0
            ? `<span class="rank-delta up">▲${p.rankDelta}</span>`
            : p.rankDelta < 0
            ? `<span class="rank-delta down">▼${Math.abs(p.rankDelta)}</span>`
            : '';
        const ans = p.lastAnswer;
        const resultHtml = !ans
          ? '<span class="chip warn">No Answer</span>'
          : ans.isCorrect
          ? '<span class="chip ok">Correct</span>'
          : '<span class="chip bad">Incorrect</span>';
        const timeStr = ans ? `${(ans.elapsedMs / 1000).toFixed(1)}s` : '—';
        const ptsStr = ans ? `+${ans.points}` : '+0';

        return `
        <tr class="${p.rank <= 3 ? `is-top-${p.rank}` : ''}">
          <td class="rank-num tabular">#${p.rank}${deltaHtml}</td>
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td>${resultHtml}</td>
          <td class="tabular">${timeStr}</td>
          <td style="text-align:right;" class="tabular">${ptsStr}</td>
          <td style="text-align:right;" class="tabular"><strong>${p.score.toLocaleString()} pts</strong></td>
        </tr>`;
      })
      .join('');
  }

  function applyState(next) {
    state = next;
    clockOffsetMs = next.serverTimeMs - Date.now();

    els.statusPill.className = `status-pill ${next.phase}`;
    const phaseLabel = {
      lobby: 'Lobby',
      question: 'Live Question',
      answer_reveal: 'Answer Reveal',
      leaderboard: 'Leaderboard (10s)',
      finished: 'Top 3 Winners',
    };
    els.statusText.textContent = phaseLabel[next.phase] || next.phase;

    const qText =
      next.phase === 'lobby'
        ? `0 / ${next.totalQuestions}`
        : `${next.questionNumber} / ${next.totalQuestions}`;
    els.adminHudQ.textContent = qText;
    els.statPlayers.textContent = String(next.totalPlayers);
    els.statAnswered.textContent = `${next.answeredCount} / ${next.totalPlayers}`;
    els.statProgress.textContent = qText;

    const joinUrl = getPreferredJoinUrl(next);
    if (els.playerJoinUrl.textContent !== joinUrl) {
      els.playerJoinUrl.textContent = joinUrl;
      els.playersEmptyUrl.textContent = joinUrl;
      els.qrImg.onload = () => els.qrBox.classList.remove('hidden');
      els.qrImg.onerror = () => els.qrBox.classList.add('hidden');
      els.qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&margin=4&data=${encodeURIComponent(joinUrl)}`;
    }

    els.btnStart.classList.toggle('hidden', next.phase !== 'lobby');
    els.btnEndQuestion.classList.toggle('hidden', next.phase !== 'question');
    els.btnShowLbNow.classList.toggle('hidden', next.phase !== 'answer_reveal');
    const pausable = next.phase === 'answer_reveal' || next.phase === 'leaderboard';
    els.btnTogglePause.classList.toggle('hidden', !pausable);
    els.btnTogglePause.textContent = next.autoAdvancePaused ? 'Resume Timer' : 'Pause Timer';
    els.btnNext.classList.toggle('hidden', !(next.phase === 'leaderboard' && next.hasNextQuestion));
    els.btnFinish.classList.toggle('hidden', !(next.phase === 'leaderboard' && !next.hasNextQuestion));
    els.btnPlayAgain.classList.toggle('hidden', next.phase !== 'finished');

    els.finishedPanel.classList.toggle('hidden', next.phase !== 'finished');
    if (next.phase === 'finished') {
      renderPodium(els.adminPodium, next.leaderboard || []);
    }

    renderAnswerRevealSpotlight(next);
    renderLeaderboardSpotlight(next);
    renderQuestionPanel(next);
    renderPlayersRoster(next);
    updateTimerLoop();
  }

  function exportCsv() {
    if (!state || !state.leaderboard) return;
    const rows = [['Rank', 'Player', 'Total Score', 'Correct Answers', 'Total Questions', 'Avg Correct Time (s)']];
    for (const p of state.leaderboard) {
      rows.push([p.rank, p.name, p.score, p.correctCount, state.totalQuestions, p.avgCorrectTimeSec ?? '']);
    }
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'quiz-results.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  function connectAdminStream() {
    if (es) {
      es.close();
      es = null;
    }
    const qs = new URLSearchParams({ role: 'admin' });
    if (adminPin) qs.set('pin', adminPin);
    es = new EventSource(`/api/stream?${qs.toString()}`);
    es.addEventListener('state', (evt) => {
      try {
        applyState(JSON.parse(evt.data));
      } catch (err) {
        console.error('Failed to parse admin state', err);
      }
    });
  }

  async function initAdmin() {
    try {
      const qs = adminPin ? `?pin=${encodeURIComponent(adminPin)}` : '';
      const res = await fetch(`/api/admin/auth-status${qs}`);
      const info = await res.json();
      if (info.adminPinRequired && !info.authorized) {
        els.pinModal.classList.remove('hidden');
        return;
      }
      els.pinModal.classList.add('hidden');
      connectAdminStream();
    } catch {
      connectAdminStream();
    }
  }

  els.pinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.pinError.classList.add('hidden');
    const candidate = els.pinInput.value.trim();
    try {
      const res = await fetch(`/api/admin/auth-status?pin=${encodeURIComponent(candidate)}`);
      const info = await res.json();
      if (!info.authorized) {
        els.pinError.textContent = 'Incorrect PIN. Please try again.';
        els.pinError.classList.remove('hidden');
        return;
      }
      adminPin = candidate;
      sessionStorage.setItem('quizAdminPin', adminPin);
      els.pinModal.classList.add('hidden');
      connectAdminStream();
    } catch (err) {
      els.pinError.textContent = err.message;
      els.pinError.classList.remove('hidden');
    }
  });

  els.btnStart.addEventListener('click', async () => {
    try {
      revealAnswerDuringRound = false;
      await postJson('/api/admin/start');
    } catch (err) {
      showToast(err.message);
    }
  });

  els.btnEndQuestion.addEventListener('click', async () => {
    try {
      await postJson('/api/admin/end-question');
    } catch (err) {
      showToast(err.message);
    }
  });

  const handleShowLbNow = async () => {
    try {
      await postJson('/api/admin/show-leaderboard');
    } catch (err) {
      showToast(err.message);
    }
  };
  els.btnShowLbNow.addEventListener('click', handleShowLbNow);
  els.adminRevLbNowBtn.addEventListener('click', handleShowLbNow);

  els.btnTogglePause.addEventListener('click', async () => {
    try {
      await postJson('/api/admin/toggle-pause');
    } catch (err) {
      showToast(err.message);
    }
  });

  const handleNext = async () => {
    try {
      revealAnswerDuringRound = false;
      await postJson('/api/admin/next');
    } catch (err) {
      showToast(err.message);
    }
  };
  els.btnNext.addEventListener('click', handleNext);
  els.spotNextBtn.addEventListener('click', handleNext);

  els.btnFinish.addEventListener('click', async () => {
    try {
      await postJson('/api/admin/finish');
    } catch (err) {
      showToast(err.message);
    }
  });

  const handlePlayAgain = async () => {
    try {
      await postJson('/api/admin/reset', { keepPlayers: true });
      showToast('Scores reset. Same players ready in lobby!');
    } catch (err) {
      showToast(err.message);
    }
  };
  els.btnPlayAgain.addEventListener('click', handlePlayAgain);
  els.finishPlayAgainBtn.addEventListener('click', handlePlayAgain);

  els.btnReset.addEventListener('click', () => {
    els.restartModal.classList.remove('hidden');
  });

  els.closeRestartBtn.addEventListener('click', () => {
    els.restartModal.classList.add('hidden');
  });

  els.confirmFullRestartBtn.addEventListener('click', async () => {
    try {
      await postJson('/api/admin/reset', { keepPlayers: false });
      revealAnswerDuringRound = false;
      els.restartModal.classList.add('hidden');
      showToast('Game restarted from scratch! All players & scores cleared.');
    } catch (err) {
      showToast(err.message);
    }
  });

  els.confirmKeepPlayersRestartBtn.addEventListener('click', async () => {
    try {
      await postJson('/api/admin/reset', { keepPlayers: true });
      revealAnswerDuringRound = false;
      els.restartModal.classList.add('hidden');
      showToast('Scores reset to 0. Same players ready for Question 1!');
    } catch (err) {
      showToast(err.message);
    }
  });

  els.toggleAnswerBtn.addEventListener('click', () => {
    revealAnswerDuringRound = !revealAnswerDuringRound;
    if (state) renderQuestionPanel(state);
  });

  els.copyUrlBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.playerJoinUrl.textContent);
      showToast('Player link copied!');
    } catch {
      showToast('Copy failed — select the URL manually.');
    }
  });

  els.exportCsvBtn.addEventListener('click', exportCsv);

  async function openQuestionsModal() {
    els.questionsError.classList.add('hidden');
    try {
      const res = await fetch('/api/admin/questions', { headers: authHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load questions.');
      els.questionsJsonInput.value = JSON.stringify(data.questions, null, 2);
      els.questionsModal.classList.remove('hidden');
    } catch (err) {
      showToast(err.message || 'Could not load questions.');
    }
  }

  function closeQuestionsModal() {
    els.questionsModal.classList.add('hidden');
  }

  els.openQuestionsBtn.addEventListener('click', openQuestionsModal);
  els.closeQuestionsBtn.addEventListener('click', closeQuestionsModal);
  els.cancelQuestionsBtn.addEventListener('click', closeQuestionsModal);

  els.importJsonFile.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      JSON.parse(text);
      els.questionsJsonInput.value = text;
      els.questionsError.classList.add('hidden');
      showToast(`Loaded ${file.name} — click Save Questions to apply.`);
    } catch (err) {
      els.questionsError.textContent = `Could not read JSON file: ${err.message}`;
      els.questionsError.classList.remove('hidden');
    } finally {
      e.target.value = '';
    }
  });

  els.saveQuestionsBtn.addEventListener('click', async () => {
    els.questionsError.classList.add('hidden');
    let parsed;
    try {
      parsed = JSON.parse(els.questionsJsonInput.value);
    } catch (err) {
      els.questionsError.textContent = `Invalid JSON: ${err.message}`;
      els.questionsError.classList.remove('hidden');
      return;
    }

    try {
      const res = await postJson('/api/admin/questions', { questions: parsed });
      showToast(`Saved ${res.count} questions in exact order!`);
      closeQuestionsModal();
    } catch (err) {
      els.questionsError.textContent = err.message;
      els.questionsError.classList.remove('hidden');
    }
  });

  initAdmin();
})();
