(() => {
  const SHAPES = ['▲', '◆', '●', '■', '★', '⬢'];
  const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  const DIST_COLORS = ['#3f67ff', '#10b28e', '#e09114', '#e14270', '#8252ea', '#0b9bc0'];

  let playerId = sessionStorage.getItem('quizPlayerId') || '';
  let state = null;
  let clockOffsetMs = 0;
  let eventSource = null;
  let timerRaf = null;
  let lastRenderedQuestionKey = '';
  let multiPicked = new Set();

  const els = {
    hudNamePill: document.getElementById('hudNamePill'),
    hudName: document.getElementById('hudName'),
    hudQuestion: document.getElementById('hudQuestion'),
    hudScorePill: document.getElementById('hudScorePill'),
    hudScore: document.getElementById('hudScore'),

    viewJoin: document.getElementById('viewJoin'),
    viewLobby: document.getElementById('viewLobby'),
    viewQuestion: document.getElementById('viewQuestion'),
    viewAnswerReveal: document.getElementById('viewAnswerReveal'),
    viewLeaderboard: document.getElementById('viewLeaderboard'),
    viewFinished: document.getElementById('viewFinished'),

    joinForm: document.getElementById('joinForm'),
    playerNameInput: document.getElementById('playerNameInput'),
    joinBtn: document.getElementById('joinBtn'),
    joinError: document.getElementById('joinError'),
    joinQCount: document.getElementById('joinQCount'),

    lobbyPlayerName: document.getElementById('lobbyPlayerName'),
    lobbyTotalQ: document.getElementById('lobbyTotalQ'),
    lobbyPlayerCount: document.getElementById('lobbyPlayerCount'),

    qProgressBadge: document.getElementById('qProgressBadge'),
    timerDisplay: document.getElementById('timerDisplay'),
    timerFill: document.getElementById('timerFill'),
    questionText: document.getElementById('questionText'),
    multiHint: document.getElementById('multiHint'),
    mcqContainer: document.getElementById('mcqContainer'),
    multiSubmitBar: document.getElementById('multiSubmitBar'),
    multiSelectedCount: document.getElementById('multiSelectedCount'),
    multiSubmitBtn: document.getElementById('multiSubmitBtn'),
    textAnswerForm: document.getElementById('textAnswerForm'),
    textAnswerInput: document.getElementById('textAnswerInput'),
    textSubmitBtn: document.getElementById('textSubmitBtn'),
    answerError: document.getElementById('answerError'),
    lockedBanner: document.getElementById('lockedBanner'),
    lockedMeta: document.getElementById('lockedMeta'),
    answeredProgressChip: document.getElementById('answeredProgressChip'),

    revQNum: document.getElementById('revQNum'),
    revCountdownLabel: document.getElementById('revCountdownLabel'),
    revCountdownFill: document.getElementById('revCountdownFill'),
    revResultBanner: document.getElementById('revResultBanner'),
    revResultTitle: document.getElementById('revResultTitle'),
    revTimeText: document.getElementById('revTimeText'),
    revPointsText: document.getElementById('revPointsText'),
    revQuestionText: document.getElementById('revQuestionText'),
    revCorrectHero: document.getElementById('revCorrectHero'),
    revDistList: document.getElementById('revDistList'),

    roundCorrectAnswerText: document.getElementById('roundCorrectAnswerText'),
    lbQuestionNum: document.getElementById('lbQuestionNum'),
    lbNextLabel: document.getElementById('lbNextLabel'),
    lbCountdownLabel: document.getElementById('lbCountdownLabel'),
    lbCountdownFill: document.getElementById('lbCountdownFill'),
    playerLbBody: document.getElementById('playerLbBody'),

    finalPersonalSummary: document.getElementById('finalPersonalSummary'),
    playerPodium: document.getElementById('playerPodium'),
    finalLbBody: document.getElementById('finalLbBody'),
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showOnly(targetEl) {
    [
      els.viewJoin,
      els.viewLobby,
      els.viewQuestion,
      els.viewAnswerReveal,
      els.viewLeaderboard,
      els.viewFinished,
    ].forEach((el) => el.classList.toggle('hidden', el !== targetEl));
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

  function connectStream() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    const qs = new URLSearchParams({ role: 'player' });
    if (playerId) qs.set('playerId', playerId);
    eventSource = new EventSource(`/api/stream?${qs.toString()}`);
    eventSource.addEventListener('state', (evt) => {
      try {
        applyState(JSON.parse(evt.data));
      } catch (err) {
        console.error('Failed to parse state event', err);
      }
    });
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

        els.timerDisplay.textContent = `${sec}s`;
        els.timerFill.style.width = `${pct}%`;
        els.timerDisplay.classList.toggle('warn', sec <= 15 && sec > 7);
        els.timerDisplay.classList.toggle('danger', sec <= 7);
        els.timerFill.classList.toggle('warn', sec <= 15 && sec > 7);
        els.timerFill.classList.toggle('danger', sec <= 7);

        if (remainingMs > 0) timerRaf = requestAnimationFrame(tick);
      };
      tick();
      return;
    }

    if (state.phase === 'answer_reveal') {
      if (state.autoAdvancePaused || !state.phaseEndMs) {
        els.revCountdownLabel.textContent = 'Paused by Admin';
        els.revCountdownFill.style.width = '100%';
        return;
      }
      const totalMs = state.answerRevealDurationMs || 5000;
      const tick = () => {
        if (!state || state.phase !== 'answer_reveal') return;
        const remainingMs = Math.max(0, state.phaseEndMs - (Date.now() + clockOffsetMs));
        const sec = Math.ceil(remainingMs / 1000);
        const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
        els.revCountdownLabel.textContent = `Leaderboard in ${sec}s`;
        els.revCountdownFill.style.width = `${pct}%`;
        if (remainingMs > 0) timerRaf = requestAnimationFrame(tick);
      };
      tick();
      return;
    }

    if (state.phase === 'leaderboard') {
      if (state.autoAdvancePaused || !state.phaseEndMs) {
        els.lbCountdownLabel.textContent = 'Paused';
        els.lbNextLabel.textContent = 'Paused by Admin — waiting...';
        els.lbCountdownFill.style.width = '100%';
        return;
      }
      const totalMs = state.leaderboardDurationMs || 10000;
      const nextText = state.hasNextQuestion ? 'Next question' : 'Top 3 Winners';
      const tick = () => {
        if (!state || state.phase !== 'leaderboard') return;
        const remainingMs = Math.max(0, state.phaseEndMs - (Date.now() + clockOffsetMs));
        const sec = Math.ceil(remainingMs / 1000);
        const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
        els.lbCountdownLabel.textContent = `${sec}s`;
        els.lbNextLabel.textContent = `${nextText} in ${sec}s...`;
        els.lbCountdownFill.style.width = `${pct}%`;
        if (remainingMs > 0) timerRaf = requestAnimationFrame(tick);
      };
      tick();
    }
  }

  async function submitAnswer(value, selectedBtn = null) {
    if (!state || state.phase !== 'question' || !playerId) return;
    els.answerError.classList.add('hidden');

    els.mcqContainer.querySelectorAll('button').forEach((btn) => {
      btn.disabled = true;
      if (btn === selectedBtn) btn.classList.add('selected');
    });
    els.textAnswerInput.disabled = true;
    els.textSubmitBtn.disabled = true;
    els.multiSubmitBtn.disabled = true;

    try {
      const res = await fetch('/api/player/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerId, answer: value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not submit answer.');
      if (data.snapshot) applyState(data.snapshot);
    } catch (err) {
      els.answerError.textContent = err.message;
      els.answerError.classList.remove('hidden');
      if (state && state.phase === 'question' && (!state.me || !state.me.hasAnsweredCurrent)) {
        els.mcqContainer.querySelectorAll('button').forEach((btn) => {
          btn.disabled = false;
          if (state.currentQuestion.type !== 'multi') btn.classList.remove('selected');
        });
        els.textAnswerInput.disabled = false;
        els.textSubmitBtn.disabled = false;
        els.multiSubmitBtn.disabled = false;
      }
    }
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
        <div class="card-subtitle tabular">${p.correctCount} / ${state.totalQuestions} correct</div>
      </div>`
      )
      .join('');
  }

  function applyState(next) {
    state = next;
    clockOffsetMs = next.serverTimeMs - Date.now();

    els.joinQCount.textContent = `${next.totalQuestions} questions (in order)`;
    els.hudQuestion.textContent =
      next.phase === 'lobby'
        ? `0 / ${next.totalQuestions}`
        : `${next.questionNumber} / ${next.totalQuestions}`;

    if (playerId && !next.me) {
      playerId = '';
      sessionStorage.removeItem('quizPlayerId');
    }

    if (next.me) {
      els.hudNamePill.classList.remove('hidden');
      els.hudScorePill.classList.remove('hidden');
      els.hudName.textContent = next.me.name;
      els.hudScore.textContent = `${next.me.score.toLocaleString()} pts`;
    } else {
      els.hudNamePill.classList.add('hidden');
      els.hudScorePill.classList.add('hidden');
      showOnly(els.viewJoin);
      return;
    }

    if (next.phase === 'lobby') {
      lastRenderedQuestionKey = '';
      els.lobbyPlayerName.textContent = next.me.name;
      els.lobbyTotalQ.textContent = String(next.totalQuestions);
      els.lobbyPlayerCount.textContent = String(next.totalPlayers);
      showOnly(els.viewLobby);
      return;
    }

    if (next.phase === 'question' && next.currentQuestion) {
      showOnly(els.viewQuestion);
      const q = next.currentQuestion;
      const qKey = `${next.currentIndex}-${q.id}`;
      els.qProgressBadge.textContent = `Question ${next.questionNumber} of ${next.totalQuestions}`;
      els.questionText.textContent = q.question;
      els.answeredProgressChip.textContent = `${next.answeredCount} / ${next.totalPlayers} answered`;

      const alreadyAnswered = Boolean(next.me.hasAnsweredCurrent);
      if (qKey !== lastRenderedQuestionKey) {
        lastRenderedQuestionKey = qKey;
        multiPicked = new Set();
        els.answerError.classList.add('hidden');

        if (q.type === 'mcq' || q.type === 'multi') {
          const isMulti = q.type === 'multi';
          els.textAnswerForm.classList.add('hidden');
          els.mcqContainer.classList.remove('hidden');
          els.multiHint.classList.toggle('hidden', !isMulti);
          els.multiSubmitBar.classList.toggle('hidden', !isMulti || alreadyAnswered);
          els.multiSelectedCount.textContent = '0 selected';
          els.multiSubmitBtn.disabled = alreadyAnswered;

          els.mcqContainer.innerHTML = q.options
            .map(
              (opt, idx) => `
            <button type="button" class="option-btn" data-idx="${idx}" ${alreadyAnswered ? 'disabled' : ''}>
              <span class="opt-shape">${SHAPES[idx] || LETTERS[idx]}</span>
              <span>${escapeHtml(opt)}</span>
            </button>`
            )
            .join('');
          els.mcqContainer.querySelectorAll('button').forEach((btn) => {
            btn.addEventListener('click', () => {
              const idx = Number(btn.dataset.idx);
              if (isMulti) {
                if (multiPicked.has(idx)) {
                  multiPicked.delete(idx);
                  btn.classList.remove('multi-picked', 'selected');
                } else {
                  multiPicked.add(idx);
                  btn.classList.add('multi-picked', 'selected');
                }
                els.multiSelectedCount.textContent = `${multiPicked.size} selected`;
              } else {
                submitAnswer(idx, btn);
              }
            });
          });
        } else {
          els.mcqContainer.classList.add('hidden');
          els.multiHint.classList.add('hidden');
          els.multiSubmitBar.classList.add('hidden');
          els.textAnswerForm.classList.remove('hidden');
          els.textAnswerInput.value = '';
          els.textAnswerInput.disabled = alreadyAnswered;
          els.textSubmitBtn.disabled = alreadyAnswered;
          if (!alreadyAnswered) els.textAnswerInput.focus();
        }
      } else if (alreadyAnswered) {
        els.mcqContainer.querySelectorAll('button').forEach((btn) => (btn.disabled = true));
        els.textAnswerInput.disabled = true;
        els.textSubmitBtn.disabled = true;
        els.multiSubmitBar.classList.add('hidden');
      }

      if (alreadyAnswered) {
        els.lockedBanner.classList.remove('hidden');
        const elapsedSec = next.me.lastAnswer
          ? (next.me.lastAnswer.elapsedMs / 1000).toFixed(1)
          : null;
        els.lockedMeta.textContent = elapsedSec
          ? `Recorded in ${elapsedSec}s — waiting for round to finish...`
          : 'Waiting for round to finish...';
      } else {
        els.lockedBanner.classList.add('hidden');
      }

      updateTimerLoop();
      return;
    }

    if (next.phase === 'answer_reveal' && next.currentQuestion) {
      showOnly(els.viewAnswerReveal);
      const q = next.currentQuestion;
      const myAns = next.me.lastAnswer;
      els.revQNum.textContent = String(next.questionNumber);
      els.revQuestionText.textContent = q.question;
      els.revCorrectHero.textContent = `✓ Correct Answer: ${formatCorrectAnswerText(q)}`;

      els.revResultBanner.classList.remove('correct', 'wrong', 'timeout');
      if (!myAns) {
        els.revResultBanner.classList.add('timeout');
        els.revResultTitle.textContent = "Time's up — No answer";
        els.revPointsText.textContent = '+0 pts';
        els.revTimeText.textContent = '';
      } else if (myAns.isCorrect) {
        els.revResultBanner.classList.add('correct');
        els.revResultTitle.textContent = 'Correct!';
        els.revPointsText.textContent = `+${myAns.points} pts`;
        els.revTimeText.textContent = `Answered in ${(myAns.elapsedMs / 1000).toFixed(1)}s`;
      } else {
        els.revResultBanner.classList.add('wrong');
        els.revResultTitle.textContent = 'Incorrect';
        els.revPointsText.textContent = '+0 pts';
        els.revTimeText.textContent = `Answered in ${(myAns.elapsedMs / 1000).toFixed(1)}s`;
      }

      if (q.type === 'mcq' || q.type === 'multi') {
        const counts = Array.isArray(next.optionCounts) ? next.optionCounts : [];
        const totalVotes = counts.reduce((a, b) => a + b, 0);
        const correctSet = new Set(Array.isArray(q.answer) ? q.answer : [q.answer]);
        els.revDistList.classList.remove('hidden');
        els.revDistList.innerHTML = q.options
          .map((opt, idx) => {
            const count = counts[idx] || 0;
            const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
            const isCorrect = correctSet.has(idx);
            return `
            <div class="dist-item ${isCorrect ? 'is-correct' : ''}">
              <div class="dist-bar" style="width:${pct}%;background:${DIST_COLORS[idx % DIST_COLORS.length]};"></div>
              <div class="dist-content">
                <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                  <span class="chip wait" style="background:rgba(0,0,0,0.3);color:#fff;">${LETTERS[idx]}</span>
                  <span>${escapeHtml(opt)}</span>
                  ${isCorrect ? '<span class="correct-badge">Correct</span>' : ''}
                </div>
                <span class="tabular" style="white-space:nowrap;">${count} (${pct}%)</span>
              </div>
            </div>`;
          })
          .join('');
      } else {
        els.revDistList.classList.add('hidden');
      }

      updateTimerLoop();
      return;
    }

    if (next.phase === 'leaderboard') {
      showOnly(els.viewLeaderboard);
      const q = next.currentQuestion;
      els.lbQuestionNum.textContent = String(next.questionNumber);
      els.roundCorrectAnswerText.innerHTML = `Correct Answer: <strong>${escapeHtml(formatCorrectAnswerText(q))}</strong>`;

      els.playerLbBody.innerHTML = next.leaderboard
        .map((p) => {
          const deltaHtml =
            p.rankDelta > 0
              ? `<span class="rank-delta up">▲${p.rankDelta}</span>`
              : p.rankDelta < 0
              ? `<span class="rank-delta down">▼${Math.abs(p.rankDelta)}</span>`
              : '';
          const roundBadge =
            p.wasCorrect === true
              ? `<span class="chip ok tabular">+${p.roundPoints}</span>`
              : p.wasCorrect === false
              ? `<span class="chip bad">0</span>`
              : `<span class="chip warn">No ans</span>`;
          return `
          <tr class="${p.id === next.me.id ? 'is-me' : ''} ${p.rank <= 3 ? `is-top-${p.rank}` : ''}">
            <td class="rank-num tabular">#${p.rank}${deltaHtml}</td>
            <td><strong>${escapeHtml(p.name)}</strong>${p.id === next.me.id ? ' <span class="badge-role">You</span>' : ''}</td>
            <td>${roundBadge}</td>
            <td style="text-align:right;" class="tabular"><strong>${p.score.toLocaleString()}</strong> pts</td>
          </tr>`;
        })
        .join('');
      updateTimerLoop();
      return;
    }

    if (next.phase === 'finished') {
      showOnly(els.viewFinished);
      els.finalPersonalSummary.textContent = `You finished #${next.me.rank} out of ${next.totalPlayers} with ${next.me.score.toLocaleString()} pts (${next.me.correctCount}/${next.totalQuestions} correct).`;
      renderPodium(els.playerPodium, next.leaderboard);
      els.finalLbBody.innerHTML = next.leaderboard
        .map(
          (p) => `
        <tr class="${p.id === next.me.id ? 'is-me' : ''} ${p.rank <= 3 ? `is-top-${p.rank}` : ''}">
          <td class="rank-num tabular">#${p.rank}</td>
          <td><strong>${escapeHtml(p.name)}</strong>${p.id === next.me.id ? ' <span class="badge-role">You</span>' : ''}</td>
          <td class="tabular">${p.correctCount} / ${next.totalQuestions}</td>
          <td style="text-align:right;" class="tabular"><strong>${p.score.toLocaleString()}</strong> pts</td>
        </tr>`
        )
        .join('');
    }
  }

  els.joinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.joinError.classList.add('hidden');
    const name = els.playerNameInput.value.trim();
    if (!name) return;
    els.joinBtn.disabled = true;

    try {
      const res = await fetch('/api/player/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, playerId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not join quiz.');
      playerId = data.playerId;
      sessionStorage.setItem('quizPlayerId', playerId);
      connectStream();
      if (data.snapshot) applyState(data.snapshot);
    } catch (err) {
      els.joinError.textContent = err.message;
      els.joinError.classList.remove('hidden');
    } finally {
      els.joinBtn.disabled = false;
    }
  });

  els.multiSubmitBtn.addEventListener('click', () => {
    if (multiPicked.size === 0) {
      els.answerError.textContent = 'Please select at least one answer before submitting.';
      els.answerError.classList.remove('hidden');
      return;
    }
    submitAnswer(Array.from(multiPicked).sort((a, b) => a - b));
  });

  els.textAnswerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = els.textAnswerInput.value.trim();
    if (!val) return;
    submitAnswer(val);
  });

  connectStream();
})();
