export const STORAGE_KEY = 'team-balancer-store-v1'
export const TEAM_LABELS = ['Team A', 'Team B']
export const DEFAULT_ROLE_CATALOG = ['Attack', 'Defense', 'Playmaker', 'Anchor', 'Wildcard']
export const DEFAULT_SESSION_NAME = 'Game Night'

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function average(values, fallback = 0) {
  if (!values.length) {
    return fallback
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function randomToken(length) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let token = ''

  while (token.length < length) {
    token += alphabet[Math.floor(Math.random() * alphabet.length)]
  }

  return token
}

function createId(prefix) {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`
  }

  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`
}

function normalizeRoleCatalog(roleCatalog = DEFAULT_ROLE_CATALOG) {
  const cleaned = roleCatalog
    .map((role) => role.trim())
    .filter(Boolean)
    .slice(0, 8)

  return cleaned.length ? cleaned : DEFAULT_ROLE_CATALOG
}

function clone(value) {
  return structuredClone(value)
}

function getBenchCount(player) {
  return player.timesBenched ?? 0
}

function byJoinedAt(a, b) {
  return new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime()
}

function getAssignmentRounds(session) {
  const rounds = new Set(session.teamAssignments.map((assignment) => assignment.roundNumber))
  return [...rounds].sort((a, b) => a - b)
}

function getAssignmentsForRound(session, roundNumber) {
  return session.teamAssignments.filter((assignment) => assignment.roundNumber === roundNumber)
}

function getLatestAssignmentRound(session) {
  const rounds = getAssignmentRounds(session)
  return rounds.at(-1) ?? 0
}

function buildTeamsFromAssignments(assignments) {
  const teams = {
    'Team A': [],
    'Team B': [],
    Bench: [],
  }

  for (const assignment of assignments) {
    if (!teams[assignment.team]) {
      teams[assignment.team] = []
    }

    teams[assignment.team].push(assignment.playerId)
  }

  return teams
}

function countRoleImbalance(teamAPlayers, teamBPlayers, roleCatalog) {
  let penalty = 0

  for (const role of roleCatalog) {
    const countA = teamAPlayers.filter((player) => player.selectedRoles.includes(role)).length
    const countB = teamBPlayers.filter((player) => player.selectedRoles.includes(role)).length
    penalty += Math.abs(countA - countB)
  }

  return penalty
}

function buildPlayerLookup(players) {
  return Object.fromEntries(players.map((player) => [player.id, player]))
}

function getNeutralSkill(player) {
  const selfScore = player.selfScore ?? 3
  return (selfScore - 1) / 4
}

function calculateTeamSummaryFromPlayers(teamPlayers, metricsByPlayerId, roleCatalog) {
  const strength = teamPlayers.reduce(
    (sum, player) => sum + (metricsByPlayerId[player.id]?.effectiveSkill ?? getNeutralSkill(player)),
    0,
  )
  const roleCounts = Object.fromEntries(
    roleCatalog.map((role) => [
      role,
      teamPlayers.filter((player) => player.selectedRoles.includes(role)).length,
    ]),
  )

  return {
    size: teamPlayers.length,
    projectedStrength: strength,
    averageStrength: teamPlayers.length ? strength / teamPlayers.length : 0,
    roleCounts,
  }
}

function calculateGapPercent(teamASummary, teamBSummary) {
  const total = teamASummary.projectedStrength + teamBSummary.projectedStrength
  if (total === 0) {
    return 0
  }

  return (Math.abs(teamASummary.projectedStrength - teamBSummary.projectedStrength) / total) * 100
}

function evaluateSplit(teamAIds, allPlayers, metricsByPlayerId, roleCatalog) {
  const playerLookup = buildPlayerLookup(allPlayers)
  const teamAPlayers = teamAIds.map((playerId) => playerLookup[playerId])
  const teamBPlayers = allPlayers.filter((player) => !teamAIds.includes(player.id))
  const teamASummary = calculateTeamSummaryFromPlayers(teamAPlayers, metricsByPlayerId, roleCatalog)
  const teamBSummary = calculateTeamSummaryFromPlayers(teamBPlayers, metricsByPlayerId, roleCatalog)
  const skillGap = Math.abs(teamASummary.projectedStrength - teamBSummary.projectedStrength)
  const rolePenalty = countRoleImbalance(teamAPlayers, teamBPlayers, roleCatalog)

  return {
    objective: skillGap * 50 + rolePenalty,
    skillGap,
    rolePenalty,
    gapPercent: calculateGapPercent(teamASummary, teamBSummary),
    teamAPlayers,
    teamBPlayers,
    teamASummary,
    teamBSummary,
  }
}

function getTargetAssignments(players, teamSize, metricsByPlayerId, roleCatalog) {
  if (!players.length) {
    return {
      assignments: [],
      summary: null,
    }
  }

  const playerIds = players.map((player) => player.id)
  const anchor = playerIds[0]
  let best = null

  function choose(startIndex, chosenIds) {
    if (chosenIds.length === teamSize) {
      const evaluation = evaluateSplit(chosenIds, players, metricsByPlayerId, roleCatalog)
      if (!best || evaluation.objective < best.objective) {
        best = {
          ...evaluation,
          teamAIds: [...chosenIds],
        }
      }
      return
    }

    const remainingNeeded = teamSize - chosenIds.length
    for (let index = startIndex; index <= playerIds.length - remainingNeeded; index += 1) {
      chosenIds.push(playerIds[index])
      choose(index + 1, chosenIds)
      chosenIds.pop()
    }
  }

  choose(1, [anchor])

  if (!best) {
    return {
      assignments: [],
      summary: null,
    }
  }

  const teamASet = new Set(best.teamAIds)
  const assignments = players.map((player) => ({
    playerId: player.id,
    team: teamASet.has(player.id) ? 'Team A' : 'Team B',
  }))

  return {
    assignments,
    summary: {
      teamA: best.teamASummary,
      teamB: best.teamBSummary,
      projectedGapPercent: best.gapPercent,
      skillGap: best.skillGap,
      rolePenalty: best.rolePenalty,
    },
  }
}

function getBenchPlayers(players, roundNumber, benchCount) {
  if (benchCount <= 0) {
    return []
  }

  const rotated = [...players].sort((left, right) => {
    const benchDiff = getBenchCount(left) - getBenchCount(right)
    if (benchDiff !== 0) {
      return benchDiff
    }

    const joinedDiff = byJoinedAt(left, right)
    if (joinedDiff !== 0) {
      return joinedDiff
    }

    return left.id.localeCompare(right.id)
  })

  const offset = rotated.length ? (roundNumber - 1) % rotated.length : 0
  return rotated.slice(offset).concat(rotated.slice(0, offset)).slice(0, benchCount)
}

function getCurrentRoundResult(session) {
  return session.roundResults.find((result) => result.roundNumber === session.currentRound) ?? null
}

function hasLopsidedRun(session) {
  const sortedResults = [...session.roundResults].sort((left, right) => left.roundNumber - right.roundNumber)
  const recent = sortedResults.slice(-2)

  if (recent.length < 2) {
    return false
  }

  return (
    recent[0].winnerTeam !== 'Draw' &&
    recent[0].winnerTeam === recent[1].winnerTeam &&
    recent[0].scoreDelta >= 3 &&
    recent[1].scoreDelta >= 3
  )
}

function buildOutcomeAdjustedMetrics(metricsByPlayerId, teamAPlayers, teamBPlayers, lastResult) {
  const adjusted = clone(metricsByPlayerId)
  if (!lastResult || lastResult.winnerTeam === 'Draw' || lastResult.scoreDelta <= 0) {
    return adjusted
  }

  const swing = clamp(lastResult.scoreDelta * 0.015, 0.02, 0.1)
  const winnerIds = new Set(
    (lastResult.winnerTeam === 'Team A' ? teamAPlayers : teamBPlayers).map((player) => player.id),
  )
  const loserIds = new Set(
    (lastResult.winnerTeam === 'Team A' ? teamBPlayers : teamAPlayers).map((player) => player.id),
  )

  for (const playerId of winnerIds) {
    adjusted[playerId] = {
      ...adjusted[playerId],
      effectiveSkill: clamp((adjusted[playerId]?.effectiveSkill ?? 0.5) + swing, 0, 1),
    }
  }

  for (const playerId of loserIds) {
    adjusted[playerId] = {
      ...adjusted[playerId],
      effectiveSkill: clamp((adjusted[playerId]?.effectiveSkill ?? 0.5) - swing, 0, 1),
    }
  }

  return adjusted
}

export function createEmptyStore() {
  return {
    sessions: {},
  }
}

export function loadStore() {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) {
      return createEmptyStore()
    }

    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || !parsed.sessions) {
      return createEmptyStore()
    }

    return parsed
  } catch {
    return createEmptyStore()
  }
}

export function saveStore(store) {
  globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(store))
}

export function createSession({ name = DEFAULT_SESSION_NAME, roleCatalog = DEFAULT_ROLE_CATALOG } = {}) {
  const sessionId = randomToken(6)

  return {
    id: sessionId,
    name: name.trim() || DEFAULT_SESSION_NAME,
    status: 'collecting',
    playerLimit: 16,
    currentRound: 0,
    rebalanceMode: 'between_rounds',
    skillGapThreshold: 12,
    roleCatalog: normalizeRoleCatalog(roleCatalog),
    createdAt: new Date().toISOString(),
    players: {},
    selfAssessments: {},
    peerAssessments: [],
    teamAssignments: [],
    roundResults: [],
    rebalanceProposals: [],
  }
}

export function getSessionPlayers(session) {
  return Object.values(session.players).sort(byJoinedAt)
}

export function getActivePlayers(session) {
  return getSessionPlayers(session).filter((player) => player.active !== false)
}

export function upsertPlayer(session, playerInput) {
  const nextSession = clone(session)
  const playerId = playerInput.id ?? createId('player')
  const existing = nextSession.players[playerId]

  nextSession.players[playerId] = {
    id: playerId,
    sessionId: nextSession.id,
    displayName: playerInput.displayName.trim(),
    selectedRoles: (playerInput.selectedRoles ?? existing?.selectedRoles ?? []).slice(0, 2),
    active: playerInput.active ?? existing?.active ?? true,
    allowRebalance: playerInput.allowRebalance ?? existing?.allowRebalance ?? true,
    joinedAt: existing?.joinedAt ?? new Date().toISOString(),
    timesBenched: existing?.timesBenched ?? 0,
    selfScore: playerInput.selfScore ?? existing?.selfScore ?? null,
  }

  return {
    session: nextSession,
    playerId,
  }
}

export function submitPlayerAssessment(session, playerId, assessment) {
  const nextSession = clone(session)
  const player = nextSession.players[playerId]
  if (!player) {
    return nextSession
  }

  player.displayName = assessment.displayName.trim()
  player.selectedRoles = assessment.selectedRoles.slice(0, 2)
  player.allowRebalance = assessment.allowRebalance
  player.selfScore = assessment.selfScore

  nextSession.selfAssessments[playerId] = {
    sessionId: session.id,
    playerId,
    score: assessment.selfScore,
    submittedAt: new Date().toISOString(),
  }

  nextSession.peerAssessments = nextSession.peerAssessments.filter(
    (entry) => entry.raterPlayerId !== playerId,
  )

  for (const [targetPlayerId, score] of Object.entries(assessment.peerRatings)) {
    if (!nextSession.players[targetPlayerId] || targetPlayerId === playerId) {
      continue
    }

    nextSession.peerAssessments.push({
      sessionId: session.id,
      raterPlayerId: playerId,
      targetPlayerId,
      score,
      submittedAt: new Date().toISOString(),
    })
  }

  return nextSession
}

export function getPlayerAssessment(session, playerId) {
  const player = session.players[playerId]
  if (!player) {
    return null
  }

  const peerRatings = {}
  for (const rating of session.peerAssessments.filter((entry) => entry.raterPlayerId === playerId)) {
    peerRatings[rating.targetPlayerId] = rating.score
  }

  return {
    displayName: player.displayName,
    selectedRoles: player.selectedRoles,
    allowRebalance: player.allowRebalance,
    selfScore: player.selfScore ?? session.selfAssessments[playerId]?.score ?? 3,
    peerRatings,
  }
}

export function getPeerTargets(session, playerId, limit = 5) {
  const players = getActivePlayers(session)
  const currentIndex = players.findIndex((player) => player.id === playerId)
  if (currentIndex === -1) {
    return []
  }

  const others = players.filter((player) => player.id !== playerId)
  if (others.length <= limit) {
    return others
  }

  const targets = []
  let pointer = currentIndex + 1

  while (targets.length < limit && others.length) {
    const candidate = players[pointer % players.length]
    pointer += 1
    if (!candidate || candidate.id === playerId || targets.some((player) => player.id === candidate.id)) {
      continue
    }
    targets.push(candidate)
  }

  return targets
}

export function getSessionProgress(session) {
  const activePlayers = getActivePlayers(session)
  const submittedPlayers = activePlayers.filter((player) => Boolean(session.selfAssessments[player.id]))

  return {
    playerCount: activePlayers.length,
    submittedCount: submittedPlayers.length,
    readyPercent: activePlayers.length
      ? Math.round((submittedPlayers.length / activePlayers.length) * 100)
      : 0,
  }
}

export function computePlayerMetrics(session) {
  const players = getActivePlayers(session)
  const peerGroups = new Map()

  for (const entry of session.peerAssessments) {
    if (!session.players[entry.raterPlayerId] || !session.players[entry.targetPlayerId]) {
      continue
    }

    if (!peerGroups.has(entry.raterPlayerId)) {
      peerGroups.set(entry.raterPlayerId, [])
    }

    peerGroups.get(entry.raterPlayerId).push(entry)
  }

  const normalizedPeerEntries = []
  for (const entries of peerGroups.values()) {
    const scores = entries.map((entry) => entry.score)
    const mean = average(scores, 3)
    const variance = average(scores.map((score) => (score - mean) ** 2), 0)
    const deviation = Math.sqrt(variance)

    for (const entry of entries) {
      let normalized = 0.5
      if (deviation > 0) {
        const zScore = clamp((entry.score - mean) / deviation, -1.5, 1.5)
        normalized = 0.5 + zScore / 3
      }

      normalizedPeerEntries.push({
        targetPlayerId: entry.targetPlayerId,
        normalized: clamp(normalized, 0, 1),
      })
    }
  }

  const metrics = {}
  for (const player of players) {
    const selfScore = session.selfAssessments[player.id]?.score ?? player.selfScore ?? 3
    const normalizedSelf = clamp((selfScore - 1) / 4, 0, 1)
    const peerEntries = normalizedPeerEntries.filter((entry) => entry.targetPlayerId === player.id)
    const normalizedPeer = average(
      peerEntries.map((entry) => entry.normalized),
      0.5,
    )
    const peerCoverage = peerEntries.length
    const coverageWeight = Math.min(peerCoverage / 3, 1)
    const blendedPeer = coverageWeight * normalizedPeer + (1 - coverageWeight) * 0.5
    const effectiveSkill = clamp(normalizedSelf * 0.35 + blendedPeer * 0.65, 0, 1)

    metrics[player.id] = {
      playerId: player.id,
      normalizedSelf,
      normalizedPeer,
      peerCoverage,
      effectiveSkill,
    }
  }

  return metrics
}

export function generateTeams(session) {
  const nextSession = clone(session)
  const activePlayers = getActivePlayers(nextSession)
  if (activePlayers.length < 2) {
    return nextSession
  }

  const metricsByPlayerId = computePlayerMetrics(nextSession)
  const roundNumber = nextSession.currentRound + 1
  const hardCap = Math.min(activePlayers.length, nextSession.playerLimit)
  const desiredBenchCount = activePlayers.length - hardCap + (hardCap % 2)
  const benchPlayers = getBenchPlayers(activePlayers, roundNumber, Math.max(0, desiredBenchCount))
  const benchIds = new Set(benchPlayers.map((player) => player.id))
  const rotationPool = activePlayers.filter((player) => !benchIds.has(player.id))
  const teamSize = rotationPool.length / 2

  const { assignments, summary } = getTargetAssignments(
    rotationPool,
    teamSize,
    metricsByPlayerId,
    nextSession.roleCatalog,
  )

  nextSession.teamAssignments = nextSession.teamAssignments.filter(
    (assignment) => assignment.roundNumber !== roundNumber,
  )

  for (const assignment of assignments) {
    nextSession.teamAssignments.push({
      sessionId: nextSession.id,
      roundNumber,
      playerId: assignment.playerId,
      team: assignment.team,
    })
  }

  for (const benchPlayer of benchPlayers) {
    nextSession.teamAssignments.push({
      sessionId: nextSession.id,
      roundNumber,
      playerId: benchPlayer.id,
      team: 'Bench',
    })
    nextSession.players[benchPlayer.id].timesBenched =
      (nextSession.players[benchPlayer.id].timesBenched ?? 0) + 1
  }

  nextSession.rebalanceProposals = nextSession.rebalanceProposals.filter(
    (proposal) => proposal.roundNumber !== roundNumber,
  )
  nextSession.status = 'teams_ready'
  nextSession.lastSummary = summary

  return nextSession
}

export function startRound(session) {
  if (session.status !== 'teams_ready') {
    return session
  }

  const nextSession = clone(session)
  nextSession.currentRound += 1
  nextSession.status = 'round_live'
  return nextSession
}

export function recordRoundResult(session, resultInput) {
  if (session.currentRound === 0) {
    return session
  }

  const nextSession = clone(session)
  nextSession.roundResults = nextSession.roundResults.filter(
    (result) => result.roundNumber !== nextSession.currentRound,
  )

  nextSession.roundResults.push({
    sessionId: nextSession.id,
    roundNumber: nextSession.currentRound,
    winnerTeam: resultInput.winnerTeam,
    scoreDelta: Number(resultInput.scoreDelta) || 0,
    hostNotes: resultInput.hostNotes?.trim() ?? '',
  })
  nextSession.status = 'round_complete'

  return nextSession
}

export function getRoundAssignments(session, roundNumber = getLatestAssignmentRound(session)) {
  return getAssignmentsForRound(session, roundNumber)
}

export function getVisibleRoundNumber(session) {
  if (session.status === 'teams_ready') {
    return session.currentRound + 1
  }

  return session.currentRound || getLatestAssignmentRound(session)
}

export function getRoundSummary(session, roundNumber = getVisibleRoundNumber(session)) {
  const assignments = getRoundAssignments(session, roundNumber)
  if (!assignments.length) {
    return null
  }

  const metricsByPlayerId = computePlayerMetrics(session)
  const playerLookup = session.players
  const teams = buildTeamsFromAssignments(assignments)
  const teamAPlayers = teams['Team A'].map((playerId) => playerLookup[playerId]).filter(Boolean)
  const teamBPlayers = teams['Team B'].map((playerId) => playerLookup[playerId]).filter(Boolean)
  const benchPlayers = teams.Bench.map((playerId) => playerLookup[playerId]).filter(Boolean)

  const teamA = calculateTeamSummaryFromPlayers(teamAPlayers, metricsByPlayerId, session.roleCatalog)
  const teamB = calculateTeamSummaryFromPlayers(teamBPlayers, metricsByPlayerId, session.roleCatalog)

  return {
    roundNumber,
    teams: {
      'Team A': teamAPlayers,
      'Team B': teamBPlayers,
      Bench: benchPlayers,
    },
    metricsByPlayerId,
    summary: {
      teamA,
      teamB,
      projectedGapPercent: calculateGapPercent(teamA, teamB),
      rolePenalty: countRoleImbalance(teamAPlayers, teamBPlayers, session.roleCatalog),
    },
  }
}

export function createRebalanceProposal(session) {
  if (session.status !== 'round_complete' || session.currentRound === 0) {
    return session
  }

  const visibleRound = getRoundSummary(session, session.currentRound)
  if (!visibleRound) {
    return session
  }

  const lastResult = getCurrentRoundResult(session)
  const currentGap = visibleRound.summary.projectedGapPercent
  const lopsidedRun = hasLopsidedRun(session)
  const shouldEvaluate =
    currentGap >= session.skillGapThreshold ||
    (lastResult && lastResult.scoreDelta >= 4) ||
    lopsidedRun

  if (!shouldEvaluate) {
    return session
  }

  const metricsByPlayerId = buildOutcomeAdjustedMetrics(
    visibleRound.metricsByPlayerId,
    visibleRound.teams['Team A'],
    visibleRound.teams['Team B'],
    lastResult,
  )
  const teamAPlayers = visibleRound.teams['Team A']
  const teamBPlayers = visibleRound.teams['Team B']
  const currentEvaluation = evaluateSplit(
    teamAPlayers.map((player) => player.id),
    [...teamAPlayers, ...teamBPlayers],
    metricsByPlayerId,
    session.roleCatalog,
  )
  let bestSwap = null

  for (const playerA of teamAPlayers) {
    if (!playerA.allowRebalance) {
      continue
    }

    for (const playerB of teamBPlayers) {
      if (!playerB.allowRebalance) {
        continue
      }

      const swappedTeamAIds = teamAPlayers
        .map((player) => player.id)
        .filter((playerId) => playerId !== playerA.id)
      swappedTeamAIds.push(playerB.id)

      const evaluation = evaluateSplit(
        swappedTeamAIds,
        [...teamAPlayers, ...teamBPlayers],
        metricsByPlayerId,
        session.roleCatalog,
      )

      if (
        evaluation.objective >= currentEvaluation.objective ||
        evaluation.gapPercent > currentEvaluation.gapPercent
      ) {
        continue
      }

      if (!bestSwap || evaluation.objective < bestSwap.evaluation.objective) {
        bestSwap = {
          playerA,
          playerB,
          evaluation,
        }
      }
    }
  }

  if (!bestSwap) {
    return session
  }

  const nextSession = clone(session)
  const proposalId = createId('proposal')
  const nextRoundNumber = nextSession.currentRound + 1
  const previousAssignments = getRoundAssignments(nextSession, nextSession.currentRound)
  const nextAssignments = previousAssignments.map((assignment) => {
    if (assignment.playerId === bestSwap.playerA.id) {
      return { ...assignment, roundNumber: nextRoundNumber, team: 'Team B' }
    }

    if (assignment.playerId === bestSwap.playerB.id) {
      return { ...assignment, roundNumber: nextRoundNumber, team: 'Team A' }
    }

    return {
      ...assignment,
      roundNumber: nextRoundNumber,
    }
  })

  nextSession.rebalanceProposals = nextSession.rebalanceProposals.filter(
    (proposal) => proposal.roundNumber !== nextSession.currentRound,
  )
  nextSession.rebalanceProposals.push({
    id: proposalId,
    sessionId: nextSession.id,
    roundNumber: nextSession.currentRound,
    predictedGapBefore: currentEvaluation.gapPercent,
    predictedGapAfter: bestSwap.evaluation.gapPercent,
    moves: [
      { playerId: bestSwap.playerA.id, from: 'Team A', to: 'Team B' },
      { playerId: bestSwap.playerB.id, from: 'Team B', to: 'Team A' },
    ],
    nextAssignments,
    approved: false,
  })

  return nextSession
}

export function getLatestProposal(session) {
  return [...session.rebalanceProposals].sort((left, right) => right.roundNumber - left.roundNumber)[0] ?? null
}

export function approveProposal(session, proposalId) {
  const proposal = session.rebalanceProposals.find((entry) => entry.id === proposalId)
  if (!proposal) {
    return session
  }

  const nextSession = clone(session)
  nextSession.teamAssignments = nextSession.teamAssignments.filter(
    (assignment) => assignment.roundNumber !== nextSession.currentRound + 1,
  )
  nextSession.teamAssignments.push(...proposal.nextAssignments)
  nextSession.status = 'teams_ready'
  nextSession.rebalanceProposals = nextSession.rebalanceProposals.map((entry) =>
    entry.id === proposalId ? { ...entry, approved: true } : entry,
  )

  return nextSession
}

export function updateSessionConfig(session, updates) {
  const nextSession = clone(session)

  if (updates.name !== undefined) {
    nextSession.name = updates.name.trim() || nextSession.name
  }

  if (updates.skillGapThreshold !== undefined) {
    nextSession.skillGapThreshold = clamp(Number(updates.skillGapThreshold) || 12, 5, 40)
  }

  if (updates.roleCatalog !== undefined) {
    nextSession.roleCatalog = normalizeRoleCatalog(updates.roleCatalog)
  }

  return nextSession
}

export function seedDemoPlayers(session) {
  const names = [
    'Amina',
    'Noah',
    'Lina',
    'Omar',
    'Yasmin',
    'Karim',
    'Sofia',
    'Ethan',
    'Maya',
    'Sam',
    'Nadia',
    'Zayn',
    'Leila',
    'Jonah',
    'Rami',
    'Tara',
  ]
  const roles = [
    ['Attack', 'Playmaker'],
    ['Defense'],
    ['Anchor'],
    ['Attack'],
    ['Wildcard', 'Defense'],
    ['Playmaker'],
    ['Attack', 'Wildcard'],
    ['Defense', 'Anchor'],
    ['Playmaker', 'Attack'],
    ['Anchor', 'Defense'],
    ['Wildcard'],
    ['Attack'],
    ['Defense', 'Playmaker'],
    ['Anchor'],
    ['Attack', 'Defense'],
    ['Wildcard', 'Playmaker'],
  ]
  const selfScores = [5, 3, 4, 4, 2, 5, 4, 3, 5, 2, 4, 3, 4, 2, 5, 3]
  let nextSession = clone(session)

  names.forEach((name, index) => {
    const result = upsertPlayer(nextSession, {
      displayName: name,
      selectedRoles: roles[index],
      allowRebalance: true,
      selfScore: selfScores[index],
    })
    nextSession = result.session
  })

  const players = getActivePlayers(nextSession)
  players.forEach((player, index) => {
    const targets = getPeerTargets(nextSession, player.id, 5)
    const peerRatings = {}
    targets.forEach((target, offset) => {
      peerRatings[target.id] = clamp(selfScores[(index + offset + 1) % selfScores.length] + (offset % 2 === 0 ? 0 : -1), 1, 5)
    })

    nextSession = submitPlayerAssessment(nextSession, player.id, {
      displayName: player.displayName,
      selectedRoles: player.selectedRoles,
      allowRebalance: true,
      selfScore: selfScores[index],
      peerRatings,
    })
  })

  return nextSession
}
