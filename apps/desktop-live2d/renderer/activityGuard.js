(function expose(root) {
  async function runActivityReaction({ mutex, blocked, apply }) {
    const skipped = { ok: false, skipped: true };
    if (blocked() || mutex.snapshot().active) return skipped;
    return mutex.runExclusive(() => blocked() ? skipped : apply());
  }

  function activityBlocked({ modelLoaded, captureActive, dragging, resizeMode, sinceInteraction, queueRunning, motionPriority }) {
    return !modelLoaded || Boolean(captureActive || dragging || resizeMode || queueRunning ||
      sinceInteraction < 2000 || motionPriority > 1);
  }

  const api = { runActivityReaction, activityBlocked };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Live2dActivityGuard = api;
})(globalThis);
