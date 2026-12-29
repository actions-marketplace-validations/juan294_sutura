function uniqueUpdates(updates) {
  const byKey = new Map();
  for (const update of updates) {
    const prior = byKey.get(update.key);
    if (!prior) {
      byKey.set(update.key, update);
      continue;
    }
    const merged = {
      ...prior,
      class: prior.class === update.class ? prior.class : 'unclassified',
      cooling: prior.cooling || update.cooling,
      pullRequests: [...new Set([...(prior.pullRequests ?? []), ...(update.pullRequests ?? [])])],
    };
    if (update.eligibleAt && (!prior.eligibleAt || update.eligibleAt > prior.eligibleAt)) merged.eligibleAt = update.eligibleAt;
    byKey.set(update.key, merged);
  }
  return byKey;
}

export function skipReason(update, state) {
  if (state?.declined) return 'declined';
  if (state?.needsOwner || state?.failedAttempts >= 2) return 'needs-owner';
  if (state?.infrastructureHold) return 'infrastructure-hold';
  if (state?.pendingCandidate) return 'pending-candidate';
  if (!['routine', 'major'].includes(update.class)) return 'unclassified';
  if (update.cooling) return 'cooling';
}

export function planRun(inventory, updatesState, config, options = {}) {
  const { update: key, class: selectedClass, remainingUsd = config.budgets.dailyUsd ?? Infinity } = options;
  if (selectedClass !== undefined && !['routine', 'major'].includes(selectedClass)) throw new Error('Expected class routine or major');
  if (key !== undefined && (typeof key !== 'string' || !key)) throw new Error('Expected an update key');
  if (typeof remainingUsd !== 'number' || Number.isNaN(remainingUsd)) throw new Error('Expected a numeric remainingUsd');
  const plan = { routine: [], majors: [], queued: [], skipped: [] };
  if (inventory.status && inventory.status !== 'ok') {
    if (key) plan.skipped.push({ key, reason: inventory.status });
    return plan;
  }
  const byKey = uniqueUpdates(inventory.updates);
  if (key && !byKey.has(key)) plan.skipped.push({ key, reason: 'not-found' });
  const prDates = new Map((inventory.pullRequests ?? []).map(pr => [pr.number, Date.parse(pr.createdAt)]));
  const eligibleMajors = [];
  for (const update of byKey.values()) {
    if (key && key !== update.key) continue;
    if (selectedClass && selectedClass !== update.class) {
      if (key) plan.skipped.push({ key, reason: 'class-mismatch' });
      continue;
    }
    const reason = skipReason(update, updatesState[update.key]);
    if (reason) {
      plan.skipped.push({ key: update.key, reason });
    } else if (update.class === 'routine') {
      plan.routine.push(update);
    } else if (config.budgets.majorUsd <= 0 || remainingUsd < config.budgets.majorUsd) {
      plan.skipped.push({ key: update.key, reason: 'budget' });
    } else {
      let oldest = Infinity;
      for (const number of update.pullRequests ?? []) {
        const date = prDates.get(number);
        if (date < oldest) oldest = date;
      }
      eligibleMajors.push({ update, oldest });
    }
  }
  eligibleMajors.sort((a, b) => a.oldest - b.oldest || a.update.key.localeCompare(b.update.key, 'en'));
  const cap = key ? 1 : config.maxMajorsPerRun;
  for (const { update } of eligibleMajors) {
    if (plan.majors.length < cap) plan.majors.push(update);
    else plan.queued.push(update);
  }
  return plan;
}
