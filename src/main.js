import './style.css'
import {
  DEFAULT_ROLE_CATALOG,
  approveProposal,
  computePlayerMetrics,
  createSession,
  createEmptyStore,
  createRebalanceProposal,
  generateTeams,
  getActivePlayers,
  getLatestProposal,
  getPeerTargets,
  getPlayerAssessment,
  getRoundSummary,
  getSessionProgress,
  loadStore,
  recordRoundResult,
  saveStore,
  seedDemoPlayers,
  startRound,
  submitPlayerAssessment,
  updateSessionConfig,
  upsertPlayer,
} from './lib/teamBalancer.js'

const app = document.querySelector('#app')
let store = loadStore()

const uiState = {
  hostTabBySession: {},
  playerStepByKey: {},
  playerDraftByKey: {},
}

const ROLE_EMOJI = {
  Attack: '⚡',
  Defense: '🛡️',
  Playmaker: '⚙️',
  Anchor: '🧤',
  Wildcard: '🔧',
  Keeper: '🧤',
  Defender: '🛡️',
  Midfielder: '⚙️',
  Winger: '🏃',
  Forward: '⚡',
}

const PLAYER_FLOW_STEPS = ['name', 'roles', 'self', 'peers', 'done']

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function parseRoute() {
  const url = new URL(window.location.href)
  return {
    view: url.searchParams.get('view') ?? 'home',
    sessionId: url.searchParams.get('session') ?? '',
    playerId: url.searchParams.get('player') ?? '',
  }
}

function setRoute(nextRoute) {
  const url = new URL(window.location.href)
  Object.entries(nextRoute).forEach(([key, value]) => {
    if (value) {
      url.searchParams.set(key, value)
    } else {
      url.searchParams.delete(key)
    }
  })
  window.history.pushState({}, '', url)
  render()
}

function getSession(sessionId) {
  return store.sessions[sessionId] ?? null
}

function writeStore(nextStore) {
  store = nextStore
  saveStore(store)
  render()
}

function writeSession(session) {
  writeStore({
    ...store,
    sessions: {
      ...store.sessions,
      [session.id]: session,
    },
  })
}

function mutateSession(sessionId, updater) {
  const session = getSession(sessionId)
  if (!session) {
    return
  }

  writeSession(updater(session))
}

function describeStatus(status) {
  return {
    collecting: 'Collecting ratings',
    teams_ready: 'Teams ready',
    round_live: 'Round live',
    round_complete: 'Round complete',
  }[status] ?? status
}

function getJoinUrl(sessionId) {
  const url = new URL(window.location.href)
  url.search = ''
  url.searchParams.set('view', 'player')
  url.searchParams.set('session', sessionId)
  return url.toString()
}

function getHostUrl(sessionId) {
  const url = new URL(window.location.href)
  url.search = ''
  url.searchParams.set('view', 'host')
  url.searchParams.set('session', sessionId)
  return url.toString()
}

function getPlayerUrl(sessionId, playerId) {
  const url = new URL(window.location.href)
  url.search = ''
  url.searchParams.set('view', 'player')
  url.searchParams.set('session', sessionId)
  url.searchParams.set('player', playerId)
  return url.toString()
}

function getPlayerName(session, playerId) {
  return session.players[playerId]?.displayName ?? 'Unknown player'
}

function getInitials(name) {
  const parts = String(name).trim().split(/\s+/).filter(Boolean)
  if (!parts.length) {
    return '??'
  }

  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

function hashColor(seed) {
  const palette = ['#EA580C', '#0EA5E9', '#7C3AED', '#15803D', '#E11D48', '#D97706', '#2563EB', '#0D9488']
  const total = [...seed].reduce((sum, char) => sum + char.charCodeAt(0), 0)
  return palette[total % palette.length]
}

function roleBadge(role) {
  return `<span class="role-pill">${ROLE_EMOJI[role] ?? '•'} ${escapeHtml(role)}</span>`
}

function playerAvatar(player, size = 'md') {
  const initials = getInitials(player.displayName)
  const color = hashColor(player.id || player.displayName)
  return `
    <span class="avatar avatar-${size}" style="--avatar-color: ${color}">
      ${escapeHtml(initials)}
    </span>
  `
}

function formatRoleList(roles) {
  if (!roles.length) {
    return '<span class="muted-text">No roles chosen</span>'
  }

  return roles.map((role) => roleBadge(role)).join('')
}

function getHostTab(sessionId) {
  return uiState.hostTabBySession[sessionId] ?? 'overview'
}

function setHostTab(sessionId, tab) {
  uiState.hostTabBySession[sessionId] = tab
  render()
}

function getPlayerKey(sessionId, playerId = 'new') {
  return `${sessionId}:${playerId}`
}

function getPlayerStep(sessionId, playerId) {
  return uiState.playerStepByKey[getPlayerKey(sessionId, playerId)] ?? 0
}

function setPlayerStep(sessionId, playerId, step) {
  uiState.playerStepByKey[getPlayerKey(sessionId, playerId)] = step
  render()
}

function getDraft(session, playerId) {
  const draftKey = getPlayerKey(session.id, playerId)
  if (!uiState.playerDraftByKey[draftKey]) {
    const savedAssessment = playerId ? getPlayerAssessment(session, playerId) : null
    uiState.playerDraftByKey[draftKey] = {
      displayName: savedAssessment?.displayName ?? '',
      selectedRoles: [...(savedAssessment?.selectedRoles ?? [])],
      selfScore: savedAssessment?.selfScore ?? 3,
      allowRebalance: savedAssessment?.allowRebalance ?? true,
      peerRatings: { ...(savedAssessment?.peerRatings ?? {}) },
    }
  }

  return uiState.playerDraftByKey[draftKey]
}

function setDraft(sessionId, playerId, patch) {
  const draftKey = getPlayerKey(sessionId, playerId)
  uiState.playerDraftByKey[draftKey] = {
    ...uiState.playerDraftByKey[draftKey],
    ...patch,
  }
}

function resetDraft(sessionId, playerId) {
  delete uiState.playerDraftByKey[getPlayerKey(sessionId, playerId)]
  delete uiState.playerStepByKey[getPlayerKey(sessionId, playerId)]
}

function buildDesktopChrome(content, modeLabel = 'host') {
  return `
    <main class="site-shell">
      <header class="site-header">
        <div class="brand-lockup">
          <span class="brand-mark">⚽</span>
          <div>
            <p class="brand-name">Cornwall Soccer</p>
            <p class="brand-subtitle">fair sides in 60 seconds</p>
          </div>
        </div>
        <span class="mode-chip">${escapeHtml(modeLabel)}</span>
      </header>
      ${content}
    </main>
  `
}

function buildPhoneFrame(content) {
  return `
    <section class="phone-stage">
      <div class="phone-shell">
        <div class="phone-notch"></div>
        ${content}
      </div>
    </section>
  `
}

function appNav(sessionId, active) {
  return `
    <nav class="app-nav">
      ${[
        ['overview', 'Dashboard'],
        ['teams', 'Teams'],
        ['results', 'Result'],
      ]
        .map(
          ([id, label]) => `
            <button
              type="button"
              class="nav-pill ${active === id ? 'active' : ''}"
              data-host-tab="${id}"
              data-session-id="${escapeHtml(sessionId)}"
            >
              ${escapeHtml(label)}
            </button>
          `,
        )
        .join('')}
    </nav>
  `
}

function renderHome() {
  const sessions = Object.values(store.sessions).sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt),
  )

  app.innerHTML = buildDesktopChrome(`
    <section class="poster-hero">
      <div class="poster-copy">
        <p class="eyebrow">Pickup organizer</p>
        <h1>Fair sides. Less drama. More football.</h1>
        <p class="hero-body">
          Players join from their phones, rate themselves and a few teammates anonymously, and you get two balanced
          teams with a calmer between-round rebalance flow.
        </p>

        <div class="hero-steps">
          <article>
            <span>01</span>
            <div>
              <strong>Share a code</strong>
              <p>Invite everyone in seconds with one host link.</p>
            </div>
          </article>
          <article>
            <span>02</span>
            <div>
              <strong>Collect private reads</strong>
              <p>No public rankings, only anonymous self and peer signals.</p>
            </div>
          </article>
          <article>
            <span>03</span>
            <div>
              <strong>Reveal two credible teams</strong>
              <p>Balance skill and role mix, then suggest minimal swaps later.</p>
            </div>
          </article>
        </div>
      </div>

      <div class="poster-side">
        <form id="create-session-form" class="setup-panel">
          <div class="panel-intro">
            <p class="eyebrow">Create session</p>
            <h2>Start tonight’s group</h2>
            <p>This is the improved mobile-first prototype. It runs entirely in-browser for now.</p>
          </div>

          <label class="field">
            <span>Session name</span>
            <input name="name" type="text" maxlength="40" value="Tuesday Pickup" />
          </label>

          <label class="field">
            <span>Roles available</span>
            <input name="roles" type="text" value="${escapeHtml(DEFAULT_ROLE_CATALOG.join(', '))}" />
            <small>Players can select up to 2.</small>
          </label>

          <button class="cta-button" type="submit">Create host session</button>
          <p class="micro-note">Prototype note: cross-device sync still needs a backend before this works for a real hosted match.</p>
        </form>

        <section class="saved-sessions">
          <div class="saved-head">
            <h3>Local sessions</h3>
            <p>${sessions.length ? 'Resume a previous browser-stored session.' : 'No local sessions yet.'}</p>
          </div>
          <div class="saved-list">
            ${
              sessions.length
                ? sessions
                    .map((session) => {
                      const progress = getSessionProgress(session)
                      return `
                        <article class="saved-row">
                          <div>
                            <strong>${escapeHtml(session.name)}</strong>
                            <p>${escapeHtml(session.id)} · ${progress.playerCount} players · ${describeStatus(session.status)}</p>
                          </div>
                          <div class="inline-actions">
                            <a class="ghost-link" href="${escapeHtml(getHostUrl(session.id))}">Host</a>
                            <a class="ghost-link" href="${escapeHtml(getJoinUrl(session.id))}">Join</a>
                          </div>
                        </article>
                      `
                    })
                    .join('')
                : '<p class="muted-text">Create a session to get started.</p>'
            }
          </div>
        </section>
      </div>
    </section>
  `, 'home')

  document.querySelector('#create-session-form')?.addEventListener('submit', (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const roleCatalog = String(form.get('roles') ?? '')
      .split(',')
      .map((role) => role.trim())
      .filter(Boolean)

    const session = createSession({
      name: String(form.get('name') ?? ''),
      roleCatalog,
    })

    writeStore({
      ...store,
      sessions: {
        ...store.sessions,
        [session.id]: session,
      },
    })

    setRoute({ view: 'host', session: session.id, player: '' })
  })
}

function renderSessionStatus(session, progress) {
  return `
    <section class="session-banner">
      <div>
        <p class="eyebrow">Live session</p>
        <h1>${escapeHtml(session.name)}</h1>
        <p class="hero-body">${escapeHtml(session.id)} · ${describeStatus(session.status)} · rebalance threshold ${session.skillGapThreshold}%</p>
      </div>
      <div class="privacy-pill">🔒 Only team-level summaries are shown</div>
    </section>
  `
}

function renderRosterStrip(session) {
  const players = getActivePlayers(session)
  return `
    <div class="avatar-strip">
      ${
        players.length
          ? players
              .map((player) => {
                const submitted = Boolean(session.selfAssessments[player.id])
                return `
                  <div class="avatar-with-status ${submitted ? 'submitted' : 'pending'}">
                    ${playerAvatar(player, 'sm')}
                    <span class="avatar-status">${submitted ? '✓' : '·'}</span>
                  </div>
                `
              })
              .join('')
          : '<p class="muted-text">No players have joined yet.</p>'
      }
    </div>
  `
}

function renderOverviewTab(session) {
  const progress = getSessionProgress(session)
  const metrics = Object.values(computePlayerMetrics(session))
  const averageCoverage = metrics.length
    ? metrics.reduce((sum, metric) => sum + metric.peerCoverage, 0) / metrics.length
    : 0

  return `
    <section class="stacked-surface">
      <article class="share-card">
        <div>
          <p class="eyebrow on-dark">Session code</p>
          <h2 class="code-display">${escapeHtml(session.id)}</h2>
          <p class="on-dark-copy">Share the player link to start collecting anonymous reads.</p>
        </div>
        <div class="inline-actions">
          <button class="pill-button on-dark" data-action="copy-join" data-session-id="${escapeHtml(session.id)}">Copy link</button>
          <a class="pill-button accent" href="${escapeHtml(getJoinUrl(session.id))}">Open player view</a>
        </div>
      </article>

      <article class="surface-card">
        <div class="stat-grid">
          <div class="big-stat">
            <span>Players</span>
            <strong>${progress.playerCount}</strong>
          </div>
          <div class="big-stat">
            <span>Submitted</span>
            <strong>${progress.submittedCount}</strong>
          </div>
          <div class="big-stat">
            <span>Peer coverage</span>
            <strong>${averageCoverage.toFixed(1)}</strong>
          </div>
          <div class="big-stat">
            <span>Round</span>
            <strong>${session.currentRound || 1}</strong>
          </div>
        </div>
        ${renderRosterStrip(session)}
      </article>

      <article class="surface-card">
        <div class="card-head">
          <div>
            <p class="eyebrow">Session controls</p>
            <h3>Operate the next checkpoint</h3>
          </div>
        </div>
        <div class="control-grid">
          <button class="pill-button" data-action="seed-demo" data-session-id="${escapeHtml(session.id)}">Seed demo 16</button>
          <button
            class="pill-button"
            data-action="generate-teams"
            data-session-id="${escapeHtml(session.id)}"
            ${progress.playerCount < 2 || session.status === 'round_live' ? 'disabled' : ''}
          >
            ${session.currentRound ? `Generate round ${session.currentRound + 1}` : 'Generate round 1'}
          </button>
          <button
            class="pill-button accent"
            data-action="start-round"
            data-session-id="${escapeHtml(session.id)}"
            ${session.status !== 'teams_ready' ? 'disabled' : ''}
          >
            Start round
          </button>
          <button
            class="pill-button"
            data-action="rebalance"
            data-session-id="${escapeHtml(session.id)}"
            ${session.status !== 'round_complete' ? 'disabled' : ''}
          >
            Suggest rebalance
          </button>
        </div>
        <p class="micro-note">Generate after enough players submit. Once a round starts, teams stay locked until the next checkpoint.</p>
      </article>

      <article class="surface-card">
        <div class="card-head">
          <div>
            <p class="eyebrow">Settings</p>
            <h3>Adjust session rules</h3>
          </div>
        </div>

        <form id="session-config-form" class="config-grid">
          <label class="field">
            <span>Session name</span>
            <input name="name" type="text" maxlength="40" value="${escapeHtml(session.name)}" />
          </label>
          <label class="field">
            <span>Threshold (%)</span>
            <input name="skillGapThreshold" type="number" min="5" max="40" value="${session.skillGapThreshold}" />
          </label>
          <label class="field span-all">
            <span>Role catalog</span>
            <input name="roles" type="text" value="${escapeHtml(session.roleCatalog.join(', '))}" />
          </label>
          <button class="cta-button compact" type="submit">Save settings</button>
        </form>
      </article>
    </section>
  `
}

function getPlayerPrimaryRole(player) {
  return player.selectedRoles[0] ?? 'Wildcard'
}

function formationForPlayers(players) {
  const slots = {
    Anchor: [
      { x: 50, y: 88 },
      { x: 50, y: 80 },
    ],
    Defense: [
      { x: 22, y: 70 },
      { x: 50, y: 72 },
      { x: 78, y: 70 },
      { x: 34, y: 62 },
      { x: 66, y: 62 },
    ],
    Playmaker: [
      { x: 30, y: 48 },
      { x: 50, y: 44 },
      { x: 70, y: 48 },
    ],
    Attack: [
      { x: 25, y: 25 },
      { x: 50, y: 18 },
      { x: 75, y: 25 },
    ],
    Wildcard: [
      { x: 16, y: 54 },
      { x: 84, y: 54 },
      { x: 50, y: 56 },
    ],
  }

  const filled = new Set()
  return players.map((player) => {
    const role = getPlayerPrimaryRole(player)
    const positions = slots[role] ?? slots.Wildcard
    const position = positions.find((candidate) => {
      const key = `${candidate.x}-${candidate.y}`
      if (filled.has(key)) {
        return false
      }
      filled.add(key)
      return true
    }) ?? { x: 50, y: 50 }

    return {
      ...player,
      position,
    }
  })
}

function renderPitchTeam(teamName, teamPlayers, teamSummary, accentClass) {
  const placedPlayers = formationForPlayers(teamPlayers)
  return `
    <article class="pitch-team-card ${accentClass}">
      <div class="pitch-team-head">
        <div>
          <p class="eyebrow">${escapeHtml(teamName)}</p>
          <h3>${teamName === 'Team A' ? 'Sky Blues' : 'Sunset'}</h3>
        </div>
        <div class="team-meta">
          <span>Strength ${teamSummary.projectedStrength.toFixed(2)}</span>
          <span>Avg ${teamSummary.averageStrength.toFixed(2)}</span>
        </div>
      </div>

      <div class="pitch-surface">
        <div class="pitch-lines"></div>
        ${placedPlayers
          .map(
            (player) => `
              <div
                class="pitch-player"
                style="left:${player.position.x}%; top:${player.position.y}%; --avatar-color:${hashColor(player.id)}"
              >
                <span>${escapeHtml(getInitials(player.displayName))}</span>
                <small>${escapeHtml(player.displayName.split(' ')[0])}</small>
              </div>
            `,
          )
          .join('')}
      </div>

      <div class="role-row">
        ${Object.entries(teamSummary.roleCounts)
          .map(
            ([role, count]) => `
              <span class="role-meter">${ROLE_EMOJI[role] ?? '•'} ${escapeHtml(role)} <strong>${count}</strong></span>
            `,
          )
          .join('')}
      </div>
    </article>
  `
}

function renderTeamsTab(session) {
  const roundSummary = getRoundSummary(session)
  if (!roundSummary) {
    return `
      <article class="surface-card centered-empty">
        <p class="eyebrow">No teams yet</p>
        <h3>Generate a round to reveal the sides</h3>
        <p class="muted-text">This view turns the balanced assignments into a pitch-style reveal once the host runs the balancer.</p>
      </article>
    `
  }

  const { roundNumber, teams, summary } = roundSummary

  return `
    <section class="stacked-surface">
      <article class="headline-strip">
        <div>
          <p class="eyebrow">Round ${roundNumber}</p>
          <h2>The sides are set</h2>
          <p class="muted-text">Projected fairness ${Math.max(0, 100 - summary.projectedGapPercent).toFixed(0)}% · role imbalance score ${summary.rolePenalty}</p>
        </div>
        <button class="pill-button" data-host-tab="results" data-session-id="${escapeHtml(session.id)}">Log result</button>
      </article>

      ${renderPitchTeam('Team A', teams['Team A'], summary.teamA, 'blue')}

      <div class="fairness-divider">
        <span>${summary.projectedGapPercent.toFixed(1)}% projected gap</span>
      </div>

      ${renderPitchTeam('Team B', teams['Team B'], summary.teamB, 'orange')}

      ${
        teams.Bench.length
          ? `
            <article class="surface-card">
              <div class="card-head">
                <div>
                  <p class="eyebrow">Bench</p>
                  <h3>Rotation pool</h3>
                </div>
              </div>
              <div class="roster-compact">
                ${teams.Bench
                  .map(
                    (player) => `
                      <div class="roster-line">
                        ${playerAvatar(player, 'sm')}
                        <div>
                          <strong>${escapeHtml(player.displayName)}</strong>
                          <div class="role-inline">${formatRoleList(player.selectedRoles)}</div>
                        </div>
                      </div>
                    `,
                  )
                  .join('')}
              </div>
            </article>
          `
          : ''
      }
    </section>
  `
}

function renderProposal(session, proposal) {
  if (!proposal || proposal.roundNumber !== session.currentRound) {
    return '<p class="muted-text">No rebalance proposal yet. Log the round, then ask for a suggestion.</p>'
  }

  return `
    <article class="proposal-card">
      <div class="card-head">
        <div>
          <p class="eyebrow">Suggested swap</p>
          <h3>Keep the next round tighter</h3>
        </div>
      </div>

      <p class="proposal-copy">
        Predicted gap improves from ${proposal.predictedGapBefore.toFixed(1)}% to ${proposal.predictedGapAfter.toFixed(1)}%.
      </p>

      <div class="swap-list">
        ${proposal.moves
          .map(
            (move) => `
              <div class="swap-row">
                <span>${escapeHtml(getPlayerName(session, move.playerId))}</span>
                <strong>${escapeHtml(move.from)} → ${escapeHtml(move.to)}</strong>
              </div>
            `,
          )
          .join('')}
      </div>

      <button
        class="cta-button compact"
        data-action="approve-proposal"
        data-session-id="${escapeHtml(session.id)}"
        data-proposal-id="${escapeHtml(proposal.id)}"
        ${proposal.approved ? 'disabled' : ''}
      >
        ${proposal.approved ? 'Proposal applied' : 'Approve for next round'}
      </button>
    </article>
  `
}

function renderResultsTab(session) {
  const latestProposal = getLatestProposal(session)
  const results = [...session.roundResults].sort((left, right) => right.roundNumber - left.roundNumber)

  return `
    <section class="stacked-surface">
      <article class="surface-card">
        <div class="card-head">
          <div>
            <p class="eyebrow">Round checkpoint</p>
            <h3>Save the result and decide whether to rebalance</h3>
          </div>
        </div>

        <form id="round-result-form" class="result-form">
          <label class="field">
            <span>Winner</span>
            <select name="winnerTeam">
              <option value="Team A">Team A</option>
              <option value="Team B">Team B</option>
              <option value="Draw">Draw</option>
            </select>
          </label>

          <label class="field">
            <span>Score delta</span>
            <input name="scoreDelta" type="number" min="0" max="20" value="3" />
          </label>

          <label class="field span-all">
            <span>Host notes</span>
            <textarea name="hostNotes" rows="4" placeholder="Was it close? Did one role cluster feel too strong?"></textarea>
          </label>

          <button class="cta-button compact" type="submit" ${session.status !== 'round_live' ? 'disabled' : ''}>Save round result</button>
          <button
            class="pill-button"
            type="button"
            data-action="rebalance"
            data-session-id="${escapeHtml(session.id)}"
            ${session.status !== 'round_complete' ? 'disabled' : ''}
          >
            Suggest rebalance
          </button>
        </form>
      </article>

      ${renderProposal(session, latestProposal)}

      <article class="surface-card">
        <div class="card-head">
          <div>
            <p class="eyebrow">Round history</p>
            <h3>Recent checkpoints</h3>
          </div>
        </div>
        <div class="history-stack">
          ${
            results.length
              ? results
                  .map(
                    (result) => `
                      <article class="history-item">
                        <strong>Round ${result.roundNumber}</strong>
                        <p>${escapeHtml(result.winnerTeam)} by ${result.scoreDelta}</p>
                        <small>${result.hostNotes ? escapeHtml(result.hostNotes) : 'No notes added.'}</small>
                      </article>
                    `,
                  )
                  .join('')
              : '<p class="muted-text">No round results recorded yet.</p>'
          }
        </div>
      </article>
    </section>
  `
}

function renderRosterPanel(session) {
  const progress = getSessionProgress(session)
  const players = getActivePlayers(session)

  return `
    <aside class="roster-panel">
      <div class="card-head">
        <div>
          <p class="eyebrow">Roster</p>
          <h3>${progress.submittedCount}/${progress.playerCount} submitted</h3>
        </div>
      </div>
      <div class="roster-stack">
        ${
          players.length
            ? players
                .map((player) => {
                  const submitted = Boolean(session.selfAssessments[player.id])
                  return `
                    <article class="roster-line">
                      ${playerAvatar(player, 'sm')}
                      <div class="roster-text">
                        <strong>${escapeHtml(player.displayName)}</strong>
                        <div class="role-inline">${formatRoleList(player.selectedRoles)}</div>
                      </div>
                      <span class="status-pill ${submitted ? 'success' : 'pending'}">${submitted ? 'Ready' : 'Waiting'}</span>
                    </article>
                  `
                })
                .join('')
            : '<p class="muted-text">Share the player link or seed demo players.</p>'
        }
      </div>
    </aside>
  `
}

function renderHost(session) {
  const progress = getSessionProgress(session)
  const tab = getHostTab(session.id)
  let tabContent = ''

  if (tab === 'teams') {
    tabContent = renderTeamsTab(session)
  } else if (tab === 'results') {
    tabContent = renderResultsTab(session)
  } else {
    tabContent = renderOverviewTab(session, progress)
  }

  app.innerHTML = buildDesktopChrome(`
    ${renderSessionStatus(session, progress)}
    ${appNav(session.id, tab)}
    <section class="host-layout">
      ${buildPhoneFrame(`<div class="phone-scroll">${tabContent}</div>`)}
      ${renderRosterPanel(session)}
    </section>
  `)

  document.querySelector('#session-config-form')?.addEventListener('submit', (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    mutateSession(session.id, (currentSession) =>
      updateSessionConfig(currentSession, {
        name: String(form.get('name') ?? ''),
        skillGapThreshold: Number(form.get('skillGapThreshold') ?? 12),
        roleCatalog: String(form.get('roles') ?? '')
          .split(',')
          .map((role) => role.trim())
          .filter(Boolean),
      }),
    )
  })

  document.querySelector('#round-result-form')?.addEventListener('submit', (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    mutateSession(session.id, (currentSession) =>
      recordRoundResult(currentSession, {
        winnerTeam: String(form.get('winnerTeam') ?? 'Team A'),
        scoreDelta: Number(form.get('scoreDelta') ?? 0),
        hostNotes: String(form.get('hostNotes') ?? ''),
      }),
    )
  })

  document.querySelectorAll('[data-host-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      setHostTab(session.id, button.dataset.hostTab)
    })
  })

  document.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.action

      if (action === 'copy-join') {
        navigator.clipboard?.writeText(getJoinUrl(session.id))
        return
      }

      if (action === 'seed-demo') {
        mutateSession(session.id, (currentSession) => seedDemoPlayers(currentSession))
        return
      }

      if (action === 'generate-teams') {
        mutateSession(session.id, (currentSession) => generateTeams(currentSession))
        setHostTab(session.id, 'teams')
        return
      }

      if (action === 'start-round') {
        mutateSession(session.id, (currentSession) => startRound(currentSession))
        setHostTab(session.id, 'results')
        return
      }

      if (action === 'rebalance') {
        mutateSession(session.id, (currentSession) => createRebalanceProposal(currentSession))
        return
      }

      if (action === 'approve-proposal') {
        mutateSession(session.id, (currentSession) =>
          approveProposal(currentSession, button.dataset.proposalId),
        )
      }
    })
  })
}

function renderJoinPage(session) {
  app.innerHTML = buildDesktopChrome(`
    <section class="player-layout solo">
      ${buildPhoneFrame(`
        <div class="phone-scroll">
          <section class="player-surface hero-player">
            <p class="eyebrow">Join session</p>
            <h1>${escapeHtml(session.name)}</h1>
            <p class="hero-body">You’ll get a personal link after this step. Ratings stay anonymous and only team-level summaries are revealed.</p>
          </section>

          <form id="join-session-form" class="player-surface">
            <div class="card-head">
              <div>
                <p class="eyebrow">Step 1</p>
                <h3>What should we call you?</h3>
              </div>
            </div>

            <label class="field">
              <span>Display name</span>
              <input name="displayName" type="text" maxlength="24" required />
            </label>

            <button class="cta-button" type="submit">Join and continue</button>
            <p class="micro-note">Shared link note: the deployed version still needs a backend before this syncs live across devices.</p>
          </form>
        </div>
      `)}
    </section>
  `, 'player')

  document.querySelector('#join-session-form')?.addEventListener('submit', (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const joinResult = upsertPlayer(session, {
      displayName: String(form.get('displayName') ?? ''),
      selectedRoles: [],
      allowRebalance: true,
    })
    writeSession(joinResult.session)
    setRoute({ view: 'player', session: session.id, player: joinResult.playerId })
  })
}

function renderPlayerStepHeader(stepIndex) {
  return `
    <div class="step-header">
      <div class="step-bar">
        <div class="step-fill" style="width:${(Math.min(stepIndex, 4) / 4) * 100}%"></div>
      </div>
      <p>Step ${Math.min(stepIndex + 1, 4)} of 4</p>
    </div>
  `
}

function renderRoleSelector(session, draft) {
  return `
    <div class="role-picker">
      ${session.roleCatalog
        .map(
          (role) => `
            <button
              type="button"
              class="role-choice ${draft.selectedRoles.includes(role) ? 'active' : ''}"
              data-role-choice="${escapeHtml(role)}"
            >
              <span>${ROLE_EMOJI[role] ?? '•'}</span>
              ${escapeHtml(role)}
            </button>
          `,
        )
        .join('')}
    </div>
  `
}

function renderSelfRating(draft) {
  return `
    <div class="star-band">
      ${[1, 2, 3, 4, 5]
        .map(
          (score) => `
            <button
              type="button"
              class="star-choice ${draft.selfScore === score ? 'active' : ''}"
              data-self-score="${score}"
            >
              <span>★</span>
              <small>${score}</small>
            </button>
          `,
        )
        .join('')}
    </div>
  `
}

function renderPeerCards(peerTargets, draft) {
  if (!peerTargets.length) {
    return '<p class="muted-text">More players need to join before your short peer assignment appears.</p>'
  }

  return peerTargets
    .map(
      (target) => `
        <label class="peer-card">
          <div class="peer-summary">
            <div class="peer-avatar-wrap">
              ${playerAvatar(target, 'sm')}
              <div class="role-inline">${formatRoleList(target.selectedRoles)}</div>
            </div>
            <strong>${escapeHtml(target.displayName)}</strong>
          </div>
          <select name="peer-${escapeHtml(target.id)}">
            ${[1, 2, 3, 4, 5]
              .map(
                (score) => `
                  <option value="${score}" ${draft.peerRatings[target.id] === score ? 'selected' : ''}>${score}</option>
                `,
              )
              .join('')}
          </select>
        </label>
      `,
    )
    .join('')
}

function renderPlayerFlow(session, player) {
  const draft = getDraft(session, player.id)
  const savedAssessment = getPlayerAssessment(session, player.id)
  const progress = getSessionProgress(session)
  const peerTargets = getPeerTargets(session, player.id, 5)
  const roundSummary = getRoundSummary(session)
  let step = getPlayerStep(session.id, player.id)

  if (savedAssessment && step === 0) {
    step = 4
    uiState.playerStepByKey[getPlayerKey(session.id, player.id)] = 4
  }

  let body = ''

  if (step === 0) {
    body = `
      ${renderPlayerStepHeader(step)}
      <section class="player-surface">
        <div class="card-head">
          <div>
            <p class="eyebrow">Step 1</p>
            <h3>Check your name</h3>
          </div>
        </div>
        <label class="field">
          <span>Display name</span>
          <input id="draft-display-name" type="text" maxlength="24" value="${escapeHtml(draft.displayName || player.displayName)}" />
        </label>
        <button class="cta-button" type="button" id="player-next-name">Continue</button>
      </section>
    `
  } else if (step === 1) {
    body = `
      ${renderPlayerStepHeader(step)}
      <section class="player-surface">
        <div class="card-head">
          <div>
            <p class="eyebrow">Step 2</p>
            <h3>Pick up to 2 roles</h3>
          </div>
        </div>
        <p class="micro-note">This helps the team generator avoid lopsided role clusters.</p>
        ${renderRoleSelector(session, draft)}
        <div class="step-actions">
          <button class="pill-button" type="button" id="player-prev-roles">Back</button>
          <button class="cta-button compact" type="button" id="player-next-roles">Continue</button>
        </div>
      </section>
    `
  } else if (step === 2) {
    body = `
      ${renderPlayerStepHeader(step)}
      <section class="player-surface">
        <div class="card-head">
          <div>
            <p class="eyebrow">Step 3</p>
            <h3>How sharp do you feel today?</h3>
          </div>
        </div>
        <p class="micro-note">Rate your expected impact for this session, not your all-time ceiling.</p>
        ${renderSelfRating(draft)}
        <label class="checkbox-card">
          <input type="checkbox" id="allow-rebalance" ${draft.allowRebalance ? 'checked' : ''} />
          <span>I’m okay switching teams later if the host approves a rebalance.</span>
        </label>
        <div class="step-actions">
          <button class="pill-button" type="button" id="player-prev-self">Back</button>
          <button class="cta-button compact" type="button" id="player-next-self">Continue</button>
        </div>
      </section>
    `
  } else if (step === 3) {
    body = `
      ${renderPlayerStepHeader(step)}
      <form id="player-assessment-form" class="player-surface">
        <div class="card-head">
          <div>
            <p class="eyebrow">Step 4</p>
            <h3>Anonymous peer reads</h3>
          </div>
        </div>
        <p class="micro-note">Rate only this short assigned subset. The host never sees who rated whom.</p>
        <div class="peer-stack">
          ${renderPeerCards(peerTargets, draft)}
        </div>
        <div class="step-actions">
          <button class="pill-button" type="button" id="player-prev-peers">Back</button>
          <button class="cta-button compact" type="submit">Submit anonymous assessment</button>
        </div>
      </form>
    `
  } else {
    body = `
      <section class="player-surface success-surface">
        <div class="success-badge">✓</div>
        <p class="eyebrow">Submitted</p>
        <h3>You’re in</h3>
        <p class="hero-body">The host sees completion state and team summaries only. You can update your answers before the next round if needed.</p>
        <div class="step-actions">
          <button class="pill-button" type="button" id="player-edit">Edit answers</button>
          <button class="cta-button compact" type="button" id="copy-player-link">Copy my link</button>
        </div>
      </section>
    `
  }

  app.innerHTML = buildDesktopChrome(`
    <section class="player-layout">
      ${buildPhoneFrame(`
        <div class="phone-scroll">
          <section class="player-surface hero-player">
            <p class="eyebrow">Player view</p>
            <h1>${escapeHtml(player.displayName)}</h1>
            <p class="hero-body">${describeStatus(session.status)} · ${progress.submittedCount}/${progress.playerCount} submitted · session ${escapeHtml(session.id)}</p>
          </section>
          ${body}
        </div>
      `)}

      <aside class="player-side">
        <section class="surface-card">
          <div class="card-head">
            <div>
              <p class="eyebrow">Privacy</p>
              <h3>Your ballot stays private</h3>
            </div>
          </div>
          <ul class="side-list">
            <li>No public rankings</li>
            <li>No per-player reveal to the host</li>
            <li>Teams only change between rounds</li>
          </ul>
        </section>

        ${
          roundSummary
            ? `
              <section class="surface-card">
                <div class="card-head">
                  <div>
                    <p class="eyebrow">Visible summary</p>
                    <h3>Current team counts</h3>
                  </div>
                </div>
                <div class="summary-mini-grid">
                  <div><span>Team A</span><strong>${roundSummary.teams['Team A'].length}</strong></div>
                  <div><span>Team B</span><strong>${roundSummary.teams['Team B'].length}</strong></div>
                </div>
              </section>
            `
            : ''
        }

        <section class="surface-card">
          <div class="card-head">
            <div>
              <p class="eyebrow">Links</p>
              <h3>Open host or save yours</h3>
            </div>
          </div>
          <div class="inline-actions stacked">
            <a class="ghost-link block" href="${escapeHtml(getHostUrl(session.id))}">Open host dashboard</a>
            <a class="ghost-link block" href="${escapeHtml(getPlayerUrl(session.id, player.id))}">Open my saved link</a>
          </div>
        </section>
      </aside>
    </section>
  `, 'player')

  document.querySelector('#player-next-name')?.addEventListener('click', () => {
    const value = document.querySelector('#draft-display-name')?.value.trim() ?? ''
    if (!value) {
      return
    }
    setDraft(session.id, player.id, { displayName: value })
    setPlayerStep(session.id, player.id, 1)
  })

  document.querySelectorAll('[data-role-choice]').forEach((button) => {
    button.addEventListener('click', () => {
      const role = button.dataset.roleChoice
      const nextRoles = [...draft.selectedRoles]
      const roleIndex = nextRoles.indexOf(role)
      if (roleIndex >= 0) {
        nextRoles.splice(roleIndex, 1)
      } else if (nextRoles.length < 2) {
        nextRoles.push(role)
      }
      setDraft(session.id, player.id, { selectedRoles: nextRoles })
      renderPlayerFlow(session, player)
    })
  })

  document.querySelector('#player-prev-roles')?.addEventListener('click', () => setPlayerStep(session.id, player.id, 0))
  document.querySelector('#player-next-roles')?.addEventListener('click', () => setPlayerStep(session.id, player.id, 2))

  document.querySelectorAll('[data-self-score]').forEach((button) => {
    button.addEventListener('click', () => {
      setDraft(session.id, player.id, { selfScore: Number(button.dataset.selfScore) })
      renderPlayerFlow(session, player)
    })
  })

  document.querySelector('#player-prev-self')?.addEventListener('click', () => setPlayerStep(session.id, player.id, 1))
  document.querySelector('#player-next-self')?.addEventListener('click', () => {
    setDraft(session.id, player.id, {
      allowRebalance: document.querySelector('#allow-rebalance')?.checked ?? true,
    })
    setPlayerStep(session.id, player.id, 3)
  })

  document.querySelector('#player-prev-peers')?.addEventListener('click', () => setPlayerStep(session.id, player.id, 2))

  document.querySelector('#player-assessment-form')?.addEventListener('submit', (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const peerRatings = Object.fromEntries(
      peerTargets.map((target) => [target.id, Number(form.get(`peer-${target.id}`) ?? 3)]),
    )

    setDraft(session.id, player.id, { peerRatings })
    const nextDraft = getDraft(session, player.id)

    mutateSession(session.id, (currentSession) =>
      submitPlayerAssessment(currentSession, player.id, {
        displayName: nextDraft.displayName || player.displayName,
        selectedRoles: nextDraft.selectedRoles.slice(0, 2),
        allowRebalance: nextDraft.allowRebalance,
        selfScore: nextDraft.selfScore,
        peerRatings: nextDraft.peerRatings,
      }),
    )

    uiState.playerStepByKey[getPlayerKey(session.id, player.id)] = 4
  })

  document.querySelector('#player-edit')?.addEventListener('click', () => setPlayerStep(session.id, player.id, 0))
  document.querySelector('#copy-player-link')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(getPlayerUrl(session.id, player.id))
  })
}

function renderPlayer(session, playerId) {
  const player = session.players[playerId]
  if (!player) {
    renderJoinPage(session)
    return
  }

  renderPlayerFlow(session, player)
}

function renderMissingSession() {
  app.innerHTML = buildDesktopChrome(`
    <section class="missing-wrap">
      <article class="surface-card centered-empty">
        <p class="eyebrow">Session not found</p>
        <h2>This browser does not have that local session.</h2>
        <p class="muted-text">The current prototype stores sessions locally, so another device or a cleared browser won’t see the same data yet.</p>
        <a class="cta-button inline" href="${escapeHtml(new URL(window.location.origin + window.location.pathname).toString())}">Back home</a>
      </article>
    </section>
  `)
}

function render() {
  if (!store || !store.sessions) {
    store = createEmptyStore()
  }

  const route = parseRoute()
  const session = route.sessionId ? getSession(route.sessionId) : null

  if (route.view === 'home') {
    renderHome()
    return
  }

  if (!session) {
    renderMissingSession()
    return
  }

  if (route.view === 'host') {
    renderHost(session)
    return
  }

  if (route.view === 'player') {
    renderPlayer(session, route.playerId)
    return
  }

  renderHome()
}

window.addEventListener('storage', () => {
  store = loadStore()
  render()
})

window.addEventListener('popstate', render)

render()
