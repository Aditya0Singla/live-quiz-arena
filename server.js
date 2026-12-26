const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_PIN = String(process.env.ADMIN_PIN || '').trim(); // Optional: protects /api/admin/* & admin SSE
const QUESTION_DURATION_MS = 30000; // Strictly 30 seconds per question
const ANSWER_REVEAL_DURATION_MS = 5000; // 5s answer reveal before leaderboard
const LEADERBOARD_DURATION_MS = 10000; // 10s leaderboard on everyone's screen after every question
const BASE_POINTS = 500;
const SPEED_BONUS_MAX = 500;

const PUBLIC_DIR = path.join(__dirname, 'public');
const QUESTIONS_FILE = path.join(__dirname, 'questions.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function isAdminAuthorized(req, urlObj) {
  if (!ADMIN_PIN) return true;
  const headerPin = String(req.headers['x-admin-pin'] || '').trim();
  const queryPin = String(urlObj.searchParams.get('pin') || '').trim();
  const provided = headerPin || queryPin;
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(ADMIN_PIN);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Normalize and validate a question object without ever shuffling options or order.
function normalizeQuestion(raw, idx) {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Question ${idx + 1} must be an object.`);
  }
  const text = String(raw.question ?? '').trim();
  if (!text) {
    throw new Error(`Question ${idx + 1} is missing question text.`);
  }

  const rawType = raw.type ? String(raw.type).toLowerCase() : '';
  const hasOptions = Array.isArray(raw.options) && raw.options.length > 0;
  const isMulti =
    rawType === 'multi' || (hasOptions && Array.isArray(raw.answer) && raw.answer.length > 0);
  const type = isMulti ? 'multi' : rawType === 'text' || !hasOptions ? 'text' : 'mcq';

  const resolveOptionIndex = (val, options) => {
    if (typeof val === 'number' && Number.isInteger(val)) return val;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      const letterIdx = trimmed.length === 1 ? trimmed.toUpperCase().charCodeAt(0) - 65 : -1;
      if (/^\d+$/.test(trimmed)) return Number(trimmed);
      if (letterIdx >= 0 && letterIdx < options.length) return letterIdx;
      return options.findIndex((o) => o.toLowerCase() === trimmed.toLowerCase());
    }
    return -1;
  };

  if (type === 'mcq' || type === 'multi') {
    if (!Array.isArray(raw.options) || raw.options.length < 2 || raw.options.length > 6) {
      throw new Error(`Question ${idx + 1} must have between 2 and 6 options.`);
    }
    const options = raw.options.map((o) => String(o).trim());
    if (options.some((o) => !o)) {
      throw new Error(`Question ${idx + 1} contains an empty option.`);
    }

    if (type === 'multi') {
      const rawAnswers = Array.isArray(raw.answer) ? raw.answer : [raw.answer];
      const indices = Array.from(
        new Set(rawAnswers.map((a) => resolveOptionIndex(a, options)))
      ).sort((a, b) => a - b);
      if (indices.length === 0 || indices.some((i) => i < 0 || i >= options.length)) {
        throw new Error(`Question ${idx + 1} has invalid multi-select answers.`);
      }
      return {
        id: `q-${idx + 1}`,
        type: 'multi',
        question: text,
        options,
        answer: indices,
      };
    }

    const answerIndex = resolveOptionIndex(raw.answer, options);
    if (answerIndex < 0 || answerIndex >= options.length) {
      throw new Error(`Question ${idx + 1} has an invalid answer reference.`);
    }

    return {
      id: `q-${idx + 1}`,
      type: 'mcq',
      question: text,
      options,
      answer: answerIndex,
    };
  }

  // Short-answer text question
  const answerText = String(raw.answer ?? '').trim();
  if (!answerText) {
    throw new Error(`Question ${idx + 1} is missing its answer.`);
  }
  const acceptedAnswers = Array.isArray(raw.acceptedAnswers)
    ? raw.acceptedAnswers.map((a) => String(a).trim()).filter(Boolean)
    : [];
  if (!acceptedAnswers.some((a) => a.toLowerCase() === answerText.toLowerCase())) {
    acceptedAnswers.unshift(answerText);
  }

  return {
    id: `q-${idx + 1}`,
    type: 'text',
    question: text,
    answer: answerText,
    acceptedAnswers,
  };
}

function loadQuestions() {
  const raw = fs.readFileSync(QUESTIONS_FILE, 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('questions.json must be a non-empty array of questions.');
  }
  return parsed.map(normalizeQuestion);
}

function saveQuestions(list) {
  const normalized = list.map(normalizeQuestion);
  fs.writeFileSync(
    QUESTIONS_FILE,
    JSON.stringify(normalized.map(({ id, ...rest }) => rest), null, 2),
    'utf8'
  );
  return normalized;
}

// Single live game session — strict sequential order, NO SHUFFLING
let questions = loadQuestions();

const state = {
  phase: 'lobby', // 'lobby' | 'question' | 'answer_reveal' | 'leaderboard' | 'finished'
  currentIndex: -1,
  questionStartMs: null,
  questionEndMs: null,
  phaseEndMs: null, // Deadline for current timed phase (question / answer_reveal / leaderboard)
  autoAdvancePaused: false,
  roundEndedReason: null, // 'timeout' | 'all_answered' | 'admin'
  players: new Map(),
  previousRanks: new Map(),
  lastRoundResults: null,
  history: [],
};

let phaseTimer = null;
const adminClients = new Set();
const playerClients = new Set();

function clearPhaseTimer() {
  if (phaseTimer) {
    clearTimeout(phaseTimer);
    phaseTimer = null;
  }
}

function computeScore(isCorrect, elapsedMs) {
  if (!isCorrect) return 0;
  const clampedElapsed = Math.max(0, Math.min(QUESTION_DURATION_MS, elapsedMs));
  const remainingFraction = (QUESTION_DURATION_MS - clampedElapsed) / QUESTION_DURATION_MS;
  return BASE_POINTS + Math.round(SPEED_BONUS_MAX * remainingFraction);
}

function getRankedPlayers() {
  const list = Array.from(state.players.values());
  list.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
    if (a.totalCorrectTimeMs !== b.totalCorrectTimeMs) {
      return a.totalCorrectTimeMs - b.totalCorrectTimeMs;
    }
    return a.joinedAt - b.joinedAt;
  });

  return list.map((p, idx) => {
    const rank = idx + 1;
    const prevRank = state.previousRanks.get(p.id) ?? rank;
    const lastAnswer = state.currentIndex >= 0 ? p.answers[state.currentIndex] || null : null;
    return {
      id: p.id,
      name: p.name,
      score: p.score,
      correctCount: p.correctCount,
      answeredCount: Object.keys(p.answers).length,
      avgCorrectTimeSec:
        p.correctCount > 0 ? Number((p.totalCorrectTimeMs / p.correctCount / 1000).toFixed(2)) : null,
      rank,
      rankDelta: prevRank - rank,
      connected: p.connected,
      hasAnsweredCurrent: Boolean(lastAnswer),
      lastAnswer:
        state.phase === 'question'
          ? lastAnswer
            ? { submittedAt: lastAnswer.submittedAt, elapsedMs: lastAnswer.elapsedMs }
            : null
          : lastAnswer,
      lastAnswerAdmin: lastAnswer,
    };
  });
}

function getOptionCounts(questionIndex) {
  const q = questions[questionIndex];
  if (!q || (q.type !== 'mcq' && q.type !== 'multi')) return null;
  const counts = new Array(q.options.length).fill(0);
  for (const p of state.players.values()) {
    const ans = p.answers[questionIndex];
    if (!ans) continue;
    if (Array.isArray(ans.value)) {
      for (const idx of ans.value) {
        if (typeof idx === 'number' && counts[idx] !== undefined) counts[idx] += 1;
      }
    } else if (typeof ans.value === 'number' && counts[ans.value] !== undefined) {
      counts[ans.value] += 1;
    }
  }
  return counts;
}

function sanitizeQuestionForPlayer(q, revealAnswer) {
  if (!q) return null;
  const base = {
    id: q.id,
    type: q.type,
    question: q.question,
  };
  if (q.type === 'mcq' || q.type === 'multi') {
    base.options = q.options;
  }
  if (revealAnswer) {
    base.answer = q.answer;
    if (q.type === 'text') {
      base.acceptedAnswers = q.acceptedAnswers;
    }
  }
  return base;
}

function getLanUrls() {
  const urls = [`http://localhost:${PORT}`];
  try {
    const nets = os.networkInterfaces();
    for (const entries of Object.values(nets)) {
      if (!entries) continue;
      for (const info of entries) {
        if (info.family === 'IPv4' && !info.internal) {
          urls.push(`http://${info.address}:${PORT}`);
        }
      }
    }
  } catch {
    // Ignore interface errors
  }
  return Array.from(new Set(urls));
}

function buildAdminSnapshot() {
  const totalQuestions = questions.length;
  const q = state.currentIndex >= 0 ? questions[state.currentIndex] : null;
  const leaderboard = getRankedPlayers();
  const answeredCount =
    state.currentIndex >= 0 ? leaderboard.filter((p) => p.hasAnsweredCurrent).length : 0;

  return {
    role: 'admin',
    adminPinRequired: Boolean(ADMIN_PIN),
    serverTimeMs: Date.now(),
    durationMs: QUESTION_DURATION_MS,
    answerRevealDurationMs: ANSWER_REVEAL_DURATION_MS,
    leaderboardDurationMs: LEADERBOARD_DURATION_MS,
    scoring: { basePoints: BASE_POINTS, speedBonusMax: SPEED_BONUS_MAX },
    phase: state.phase,
    currentIndex: state.currentIndex,
    questionNumber: state.currentIndex >= 0 ? state.currentIndex + 1 : 0,
    totalQuestions,
    hasNextQuestion: state.currentIndex + 1 < totalQuestions,
    questionStartMs: state.questionStartMs,
    questionEndMs: state.questionEndMs,
    phaseEndMs: state.phaseEndMs,
    autoAdvancePaused: state.autoAdvancePaused,
    roundEndedReason: state.roundEndedReason,
    currentQuestion: q,
    optionCounts: state.currentIndex >= 0 ? getOptionCounts(state.currentIndex) : null,
    answeredCount,
    totalPlayers: leaderboard.length,
    leaderboard: leaderboard.map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      correctCount: p.correctCount,
      answeredCount: p.answeredCount,
      avgCorrectTimeSec: p.avgCorrectTimeSec,
      rank: p.rank,
      rankDelta: p.rankDelta,
      connected: p.connected,
      hasAnsweredCurrent: p.hasAnsweredCurrent,
      lastAnswer: p.lastAnswerAdmin,
    })),
    lastRoundResults: state.lastRoundResults,
    questionsCount: totalQuestions,
    lanUrls: getLanUrls(),
  };
}

function buildPlayerSnapshot(playerId) {
  const totalQuestions = questions.length;
  const q = state.currentIndex >= 0 ? questions[state.currentIndex] : null;
  const revealAnswer =
    state.phase === 'answer_reveal' || state.phase === 'leaderboard' || state.phase === 'finished';
  const ranked = getRankedPlayers();
  const me = playerId ? ranked.find((p) => p.id === playerId) || null : null;

  return {
    role: 'player',
    serverTimeMs: Date.now(),
    durationMs: QUESTION_DURATION_MS,
    answerRevealDurationMs: ANSWER_REVEAL_DURATION_MS,
    leaderboardDurationMs: LEADERBOARD_DURATION_MS,
    scoring: { basePoints: BASE_POINTS, speedBonusMax: SPEED_BONUS_MAX },
    phase: state.phase,
    currentIndex: state.currentIndex,
    questionNumber: state.currentIndex >= 0 ? state.currentIndex + 1 : 0,
    totalQuestions,
    hasNextQuestion: state.currentIndex + 1 < totalQuestions,
    questionStartMs: state.questionStartMs,
    questionEndMs: state.questionEndMs,
    phaseEndMs: state.phaseEndMs,
    autoAdvancePaused: state.autoAdvancePaused,
    roundEndedReason: state.roundEndedReason,
    currentQuestion: sanitizeQuestionForPlayer(q, revealAnswer),
    optionCounts:
      revealAnswer && state.currentIndex >= 0 ? getOptionCounts(state.currentIndex) : null,
    answeredCount:
      state.currentIndex >= 0 ? ranked.filter((p) => p.hasAnsweredCurrent).length : 0,
    totalPlayers: ranked.length,
    me: me
      ? {
          id: me.id,
          name: me.name,
          score: me.score,
          correctCount: me.correctCount,
          rank: me.rank,
          rankDelta: me.rankDelta,
          hasAnsweredCurrent: me.hasAnsweredCurrent,
          lastAnswer: me.lastAnswer,
        }
      : null,
    leaderboard:
      state.phase === 'leaderboard' || state.phase === 'finished' || state.phase === 'lobby'
        ? ranked.map((p) => ({
            id: p.id,
            name: p.name,
            score: p.score,
            correctCount: p.correctCount,
            rank: p.rank,
            rankDelta: p.rankDelta,
            roundPoints:
              state.phase === 'leaderboard' && p.lastAnswerAdmin
                ? p.lastAnswerAdmin.points
                : 0,
            wasCorrect:
              state.phase === 'leaderboard' && p.lastAnswerAdmin
                ? p.lastAnswerAdmin.isCorrect
                : null,
          }))
        : [],
    lastRoundResults: revealAnswer ? state.lastRoundResults : null,
  };
}

function sendSse(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Cleanup handled on 'close'
  }
}

function broadcastState() {
  const adminPayload = buildAdminSnapshot();
  for (const res of adminClients) {
    sendSse(res, 'state', adminPayload);
  }
  for (const client of playerClients) {
    sendSse(client.res, 'state', buildPlayerSnapshot(client.playerId));
  }
}

function showLeaderboard() {
  clearPhaseTimer();
  state.phase = 'leaderboard';
  state.autoAdvancePaused = false;
  state.phaseEndMs = Date.now() + LEADERBOARD_DURATION_MS;

  // Automatically advance after 10 seconds to the next question or Final Top 3 Winners
  phaseTimer = setTimeout(() => {
    if (state.phase !== 'leaderboard' || state.autoAdvancePaused) return;
    if (state.currentIndex + 1 < questions.length) {
      startQuestionAt(state.currentIndex + 1);
    } else {
      finishGame();
    }
  }, LEADERBOARD_DURATION_MS);

  broadcastState();
}

function finishGame() {
  clearPhaseTimer();
  state.phase = 'finished';
  state.phaseEndMs = null;
  state.autoAdvancePaused = false;
  broadcastState();
}

function endCurrentQuestion(reason) {
  if (state.phase !== 'question') return;
  clearPhaseTimer();

  const qIndex = state.currentIndex;
  const q = questions[qIndex];
  const optionCounts = getOptionCounts(qIndex);
  let correctPlayers = 0;
  let answeredPlayers = 0;

  for (const p of state.players.values()) {
    const ans = p.answers[qIndex];
    if (ans) {
      answeredPlayers += 1;
      if (ans.isCorrect) correctPlayers += 1;
    }
  }

  state.roundEndedReason = reason;
  state.questionEndMs = Math.min(state.questionEndMs || Date.now(), Date.now());
  state.autoAdvancePaused = false;

  const summary = {
    questionIndex: qIndex,
    questionNumber: qIndex + 1,
    question: q.question,
    type: q.type,
    options: q.type === 'mcq' || q.type === 'multi' ? q.options : undefined,
    answer: q.answer,
    optionCounts,
    answeredPlayers,
    correctPlayers,
    totalPlayers: state.players.size,
    reason,
    endedAtMs: Date.now(),
  };

  state.lastRoundResults = summary;
  state.history[qIndex] = summary;

  // Phase 1 after question ends: reveal correct answer to BOTH Admin and Players before leaderboard
  state.phase = 'answer_reveal';
  state.phaseEndMs = Date.now() + ANSWER_REVEAL_DURATION_MS;
  phaseTimer = setTimeout(() => {
    if (state.phase !== 'answer_reveal' || state.autoAdvancePaused) return;
    showLeaderboard();
  }, ANSWER_REVEAL_DURATION_MS);

  broadcastState();
}

function startQuestionAt(index) {
  if (index < 0 || index >= questions.length) return false;
  clearPhaseTimer();

  const currentRanked = getRankedPlayers();
  state.previousRanks = new Map();
  for (const p of currentRanked) {
    state.previousRanks.set(p.id, p.rank);
  }

  state.currentIndex = index;
  state.phase = 'question';
  state.questionStartMs = Date.now();
  state.questionEndMs = state.questionStartMs + QUESTION_DURATION_MS;
  state.phaseEndMs = state.questionEndMs;
  state.autoAdvancePaused = false;
  state.roundEndedReason = null;
  state.lastRoundResults = null;

  phaseTimer = setTimeout(() => {
    endCurrentQuestion('timeout');
  }, QUESTION_DURATION_MS);

  broadcastState();
  return true;
}

function resetGame({ keepPlayers = false } = {}) {
  clearPhaseTimer();
  state.phase = 'lobby';
  state.currentIndex = -1;
  state.questionStartMs = null;
  state.questionEndMs = null;
  state.phaseEndMs = null;
  state.autoAdvancePaused = false;
  state.roundEndedReason = null;
  state.lastRoundResults = null;
  state.history = [];
  state.previousRanks = new Map();

  if (keepPlayers) {
    for (const p of state.players.values()) {
      p.score = 0;
      p.correctCount = 0;
      p.totalCorrectTimeMs = 0;
      p.answers = {};
    }
  } else {
    state.players.clear();
  }

  broadcastState();
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, filePath) {
  const resolved = path.normalize(filePath);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(content);
  });
}

function handleSse(req, res, urlObj) {
  const role = urlObj.searchParams.get('role') || 'player';
  const playerId = urlObj.searchParams.get('playerId') || '';

  if (role === 'admin' && !isAdminAuthorized(req, urlObj)) {
    return sendJson(res, 401, { error: 'Admin PIN required', adminPinRequired: true });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
    }
  }, 15000);

  if (role === 'admin') {
    adminClients.add(res);
    sendSse(res, 'state', buildAdminSnapshot());
    req.on('close', () => {
      clearInterval(keepAlive);
      adminClients.delete(res);
    });
  } else {
    const client = { res, playerId };
    playerClients.add(client);
    if (playerId && state.players.has(playerId)) {
      state.players.get(playerId).connected = true;
      broadcastState();
    } else {
      sendSse(res, 'state', buildPlayerSnapshot(playerId));
    }
    req.on('close', () => {
      clearInterval(keepAlive);
      playerClients.delete(client);
      if (playerId && state.players.has(playerId)) {
        const stillOpen = Array.from(playerClients).some((c) => c.playerId === playerId);
        if (!stillOpen) {
          state.players.get(playerId).connected = false;
          broadcastState();
        }
      }
    });
  }
}

const server = http.createServer(async (req, res) => {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
  const urlObj = new URL(req.url, `${proto}://${host}`);
  const pathname = urlObj.pathname;

  try {
    // Health check for Render / Railway / Fly.io / Docker / Nginx
    if (req.method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        phase: state.phase,
        questions: questions.length,
        players: state.players.size,
      });
    }

    // Check if Admin PIN is enabled (so the Admin page knows whether to prompt)
    if (req.method === 'GET' && pathname === '/api/admin/auth-status') {
      return sendJson(res, 200, {
        adminPinRequired: Boolean(ADMIN_PIN),
        authorized: isAdminAuthorized(req, urlObj),
      });
    }

    // Live SSE stream
    if (req.method === 'GET' && pathname === '/api/stream') {
      return handleSse(req, res, urlObj);
    }

    // State snapshot
    if (req.method === 'GET' && pathname === '/api/state') {
      const role = urlObj.searchParams.get('role') || 'player';
      const playerId = urlObj.searchParams.get('playerId') || '';
      if (role === 'admin') {
        if (!isAdminAuthorized(req, urlObj)) {
          return sendJson(res, 401, { error: 'Admin PIN required', adminPinRequired: true });
        }
        return sendJson(res, 200, buildAdminSnapshot());
      }
      return sendJson(res, 200, buildPlayerSnapshot(playerId));
    }

    // Player join
    if (req.method === 'POST' && pathname === '/api/player/join') {
      const body = await readJsonBody(req);
      const rawName = String(body.name ?? '').trim().replace(/\s+/g, ' ');
      if (!rawName || rawName.length < 1 || rawName.length > 28) {
        return sendJson(res, 400, { error: 'Please enter a name between 1 and 28 characters.' });
      }

      const existingId = String(body.playerId ?? '');
      if (existingId && state.players.has(existingId)) {
        const existing = state.players.get(existingId);
        existing.name = rawName;
        existing.connected = true;
        broadcastState();
        return sendJson(res, 200, {
          playerId: existing.id,
          snapshot: buildPlayerSnapshot(existing.id),
        });
      }

      for (const p of state.players.values()) {
        if (p.name.toLowerCase() === rawName.toLowerCase()) {
          return sendJson(res, 409, {
            error: 'That name is already taken. Please pick another name.',
          });
        }
      }

      const playerId = crypto.randomBytes(8).toString('hex');
      state.players.set(playerId, {
        id: playerId,
        name: rawName,
        score: 0,
        correctCount: 0,
        totalCorrectTimeMs: 0,
        answers: {},
        joinedAt: Date.now(),
        connected: true,
      });
      broadcastState();
      return sendJson(res, 201, { playerId, snapshot: buildPlayerSnapshot(playerId) });
    }

    // Player submit answer
    if (req.method === 'POST' && pathname === '/api/player/answer') {
      const body = await readJsonBody(req);
      const playerId = String(body.playerId ?? '');
      const player = state.players.get(playerId);
      if (!player) {
        return sendJson(res, 404, { error: 'Player session not found. Please rejoin the quiz.' });
      }
      if (state.phase !== 'question' || state.currentIndex < 0) {
        return sendJson(res, 409, { error: 'No active question is accepting answers right now.' });
      }

      const qIndex = state.currentIndex;
      if (player.answers[qIndex]) {
        return sendJson(res, 409, { error: 'You have already answered this question.' });
      }

      const now = Date.now();
      const elapsedMs = Math.max(0, Math.min(QUESTION_DURATION_MS, now - state.questionStartMs));
      if (now > state.questionEndMs + 250) {
        return sendJson(res, 409, { error: 'Time is up for this question.' });
      }

      const q = questions[qIndex];
      let submittedValue;
      let isCorrect = false;

      if (q.type === 'mcq') {
        const optionIndex = Number(body.answer);
        if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= q.options.length) {
          return sendJson(res, 400, { error: 'Invalid option selected.' });
        }
        submittedValue = optionIndex;
        isCorrect = optionIndex === q.answer;
      } else if (q.type === 'multi') {
        const rawList = Array.isArray(body.answer) ? body.answer : [];
        const picked = Array.from(new Set(rawList.map((v) => Number(v)))).sort((a, b) => a - b);
        if (
          picked.length === 0 ||
          picked.some((idx) => !Number.isInteger(idx) || idx < 0 || idx >= q.options.length)
        ) {
          return sendJson(res, 400, { error: 'Please select at least one option before submitting.' });
        }
        submittedValue = picked;
        isCorrect =
          picked.length === q.answer.length && picked.every((v, i) => v === q.answer[i]);
      } else {
        const text = String(body.answer ?? '').trim();
        if (!text) {
          return sendJson(res, 400, { error: 'Please type an answer before submitting.' });
        }
        submittedValue = text;
        const normalized = text.toLowerCase().replace(/\s+/g, ' ');
        isCorrect = q.acceptedAnswers.some(
          (a) => a.toLowerCase().replace(/\s+/g, ' ') === normalized
        );
      }

      const points = computeScore(isCorrect, elapsedMs);
      player.answers[qIndex] = {
        value: submittedValue,
        isCorrect,
        elapsedMs,
        points,
        submittedAt: now,
      };
      player.score += points;
      if (isCorrect) {
        player.correctCount += 1;
        player.totalCorrectTimeMs += elapsedMs;
      }

      const allPlayers = Array.from(state.players.values());
      const activePlayers = allPlayers.filter((p) => p.connected);
      const everyoneAnswered =
        activePlayers.length > 0 && activePlayers.every((p) => Boolean(p.answers[qIndex]));

      if (everyoneAnswered) {
        endCurrentQuestion('all_answered');
      } else {
        broadcastState();
      }

      return sendJson(res, 200, { ok: true, elapsedMs, snapshot: buildPlayerSnapshot(playerId) });
    }

    // Admin endpoints (protected by optional ADMIN_PIN env var)
    if (pathname.startsWith('/api/admin/')) {
      if (!isAdminAuthorized(req, urlObj)) {
        return sendJson(res, 401, { error: 'Invalid Admin PIN.', adminPinRequired: true });
      }
    }

    if (req.method === 'POST' && pathname === '/api/admin/start') {
      if (questions.length === 0) {
        return sendJson(res, 400, { error: 'Add at least one question before starting.' });
      }
      resetGame({ keepPlayers: true });
      startQuestionAt(0);
      return sendJson(res, 200, buildAdminSnapshot());
    }

    if (req.method === 'POST' && pathname === '/api/admin/end-question') {
      if (state.phase !== 'question') {
        return sendJson(res, 409, { error: 'No question is currently running.' });
      }
      endCurrentQuestion('admin');
      return sendJson(res, 200, buildAdminSnapshot());
    }

    if (req.method === 'POST' && pathname === '/api/admin/show-leaderboard') {
      if (state.phase !== 'answer_reveal') {
        return sendJson(res, 409, { error: 'Answer reveal is not currently active.' });
      }
      showLeaderboard();
      return sendJson(res, 200, buildAdminSnapshot());
    }

    if (req.method === 'POST' && pathname === '/api/admin/toggle-pause') {
      if (state.phase !== 'answer_reveal' && state.phase !== 'leaderboard') {
        return sendJson(res, 409, { error: 'Pause is only available during reveal or leaderboard.' });
      }
      if (!state.autoAdvancePaused) {
        clearPhaseTimer();
        state.autoAdvancePaused = true;
        state.phaseEndMs = null;
      } else {
        state.autoAdvancePaused = false;
        const remaining =
          state.phase === 'answer_reveal' ? ANSWER_REVEAL_DURATION_MS : LEADERBOARD_DURATION_MS;
        state.phaseEndMs = Date.now() + remaining;
        phaseTimer = setTimeout(() => {
          if (state.autoAdvancePaused) return;
          if (state.phase === 'answer_reveal') showLeaderboard();
          else if (state.phase === 'leaderboard') {
            if (state.currentIndex + 1 < questions.length) startQuestionAt(state.currentIndex + 1);
            else finishGame();
          }
        }, remaining);
      }
      broadcastState();
      return sendJson(res, 200, buildAdminSnapshot());
    }

    if (req.method === 'POST' && pathname === '/api/admin/next') {
      if (state.phase === 'lobby') {
        startQuestionAt(0);
      } else if (state.phase === 'answer_reveal') {
        showLeaderboard();
      } else if (state.currentIndex + 1 < questions.length) {
        startQuestionAt(state.currentIndex + 1);
      } else {
        finishGame();
      }
      return sendJson(res, 200, buildAdminSnapshot());
    }

    if (req.method === 'POST' && pathname === '/api/admin/finish') {
      finishGame();
      return sendJson(res, 200, buildAdminSnapshot());
    }

    if (req.method === 'POST' && pathname === '/api/admin/reset') {
      const body = await readJsonBody(req);
      resetGame({ keepPlayers: Boolean(body.keepPlayers) });
      return sendJson(res, 200, buildAdminSnapshot());
    }

    if (req.method === 'POST' && pathname === '/api/admin/remove-player') {
      const body = await readJsonBody(req);
      const id = String(body.playerId ?? '');
      if (state.players.delete(id)) {
        broadcastState();
      }
      return sendJson(res, 200, buildAdminSnapshot());
    }

    if (req.method === 'GET' && pathname === '/api/admin/questions') {
      return sendJson(res, 200, {
        questions: questions.map(({ id, ...rest }) => rest),
        durationSeconds: QUESTION_DURATION_MS / 1000,
      });
    }

    if (req.method === 'POST' && pathname === '/api/admin/questions') {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.questions) || body.questions.length === 0) {
        return sendJson(res, 400, { error: 'Questions must be a non-empty JSON array.' });
      }
      const saved = saveQuestions(body.questions);
      questions = saved;
      resetGame({ keepPlayers: true });
      return sendJson(res, 200, {
        ok: true,
        count: questions.length,
        questions: questions.map(({ id, ...rest }) => rest),
        snapshot: buildAdminSnapshot(),
      });
    }

    // Portal routes
    if (
      req.method === 'GET' &&
      (pathname === '/' || pathname === '/player' || pathname === '/player/')
    ) {
      return serveStatic(req, res, path.join(PUBLIC_DIR, 'player.html'));
    }
    if (req.method === 'GET' && (pathname === '/admin' || pathname === '/admin/')) {
      return serveStatic(req, res, path.join(PUBLIC_DIR, 'admin.html'));
    }

    // Static assets
    if (req.method === 'GET') {
      const safeRel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
      return serveStatic(req, res, path.join(PUBLIC_DIR, safeRel));
    }

    res.writeHead(404);
    res.end('Not Found');
  } catch (err) {
    console.error('[server error]', err);
    sendJson(res, 400, { error: err.message || 'Unexpected server error.' });
  }
});

// Graceful shutdown for cloud hosts / Docker / Ctrl+C
function shutdown() {
  clearPhaseTimer();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  const urls = getLanUrls();
  console.log('\n========================================');
  console.log('  Live Quiz Arena Server is Running!    ');
  console.log(`  Questions loaded (in order): ${questions.length}`);
  console.log(`  Time per question: ${QUESTION_DURATION_MS / 1000}s`);
  console.log(`  Admin PIN protection: ${ADMIN_PIN ? 'ENABLED' : 'OFF (set ADMIN_PIN to enable)'}`);
  console.log('----------------------------------------');
  console.log(`  Player Portal: ${urls[0]}/`);
  console.log(`  Admin Portal:  ${urls[0]}/admin`);
  console.log(`  Health Check:  ${urls[0]}/health`);
  if (urls.length > 1) {
    console.log('  Same Wi-Fi / LAN Player Links:');
    urls.slice(1).forEach((u) => console.log(`    ${u}/`));
  }
  console.log('========================================\n');
});
