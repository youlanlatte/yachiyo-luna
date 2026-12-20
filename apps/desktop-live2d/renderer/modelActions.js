(function expose(root) {
  function createModelActions({ getModel, getName, mutex, blocked, setFace, reset, clock = Date.now }) {
    let revision;
    let owner;
    let ownedExpression;
    let priorityState = {};
    let pending;
    const last = new Map();
    const byAsset = new Map();
    function changed() {
      revision = globalThis.crypto.randomUUID();
      pending = null;
      owner = null;
      ownedExpression = null;
      last.clear();
      byAsset.clear();
    }
    function motionName(entry) {
      return entry?.Name || entry?.File?.split('/').at(-1)?.replace(/\.motion3\.json$/i, '') || null;
    }
    function resources(manager) {
      const motions = Object.entries(manager.definitions).flatMap(([group, entries]) =>
        entries.flatMap((entry, index) => {
          if (!entry?.File && !entry?.Name) return [];
          const name = motionName(entry);
          return [{ group, name, index }];
        }));
      return { motions, expressions: (manager.expressionManager?.definitions || []).map(row => row.Name) };
    }
    function status(manager) {
      const motion = manager.state;
      const expressions = manager.expressionManager;
      const index = expressions?.expressions.indexOf(expressions.currentExpression);
      return { motionGroup: motion.currentGroup ?? null, motionIndex: motion.currentIndex ?? null,
        motion: motionName(manager.definitions[motion.currentGroup]?.[motion.currentIndex]),
        priority: motion.currentPriority, expression: expressions?.definitions[index]?.Name ?? null };
    }
    async function invoke({ method, params, requestId, expiresAt }) {
      const model = getModel();
      const manager = model?.internalModel?.motionManager;
      const fail = reason => ({ ok: false, reason });
      if (!manager) return fail('model_unavailable');
      const { motions, expressions } = resources(manager);
      if (method === 'live2d_list_actions') {
        return { ok: true, model: getName(), revision, groups: [...new Set(motions.map(row => row.group))],
          motions, expressions, state: status(manager) };
      }
      if (params.revision !== revision) return fail('model_changed');
      const motion = method === 'live2d_play_motion';
      const set = method === 'live2d_set_expression';
      const kind = motion ? 'motion' : 'expression';
      let target;
      if (motion) {
        const matches = motions.filter(row => row.name === params.motion && (!params.group || row.group === params.group));
        if (matches.length !== 1) return fail(matches.length ? 'ambiguous_motion' : 'unknown_motion');
        target = matches[0];
      } else if (set && !expressions.includes(params.expression)) return fail('unknown_expression');
      const rank = params.priority ?? (params.explicit ? 5 : 3);
      const owned = () => owner && owner.group === manager.state.currentGroup && owner.index === manager.state.currentIndex;
      const busy = () => blocked() || priorityState.recording || clock() < priorityState.criticalUntil ||
        (manager.state.currentPriority > 1 && !(owned() && (motion ? rank > owner.rank : rank >= owner.rank))) ||
        manager.state.reservePriority > 1 || (!motion && ownedExpression?.rank > rank);
      if (busy() || pending || mutex.snapshot().active) return fail('busy');
      const assetKey = JSON.stringify([kind,target?.group, target?.name ?? params.expression ?? null]);
      const recent = params.lease ? [last.get(kind),byAsset.get(assetKey)] : [last.get(kind)];
      if (recent.some(item => item && clock() - item.at < params.cooldownMs && !(params.explicit && !item.explicit))) return fail('cooldown');
      const deadline = Math.min(expiresAt, params.expires);
      pending = requestId;
      try {
        return await mutex.runExclusive(async () => {
          const valid = () => pending === requestId && params.revision === revision && model === getModel() && clock() < deadline && !busy();
          if (!valid()) return fail('interrupted');
          // Fetch only the definition selected from the loaded model; check ownership again after I/O.
          if (motion && !await manager.loadMotion(target.group, target.index)) return fail('motion_unavailable');
          if (set && !await manager.expressionManager.loadExpression(expressions.indexOf(params.expression))) return fail('expression_unavailable');
          if (!valid()) return fail('interrupted');
          let ok;
          if (motion) {
            const priority = owned() && rank > owner.rank ? 3 : 2;
            ok = await model.motion(target.group, target.index, priority);
            if (ok) owner = { ...target, rank, lease:params.lease };
          } else if (set) {
            ok = await model.expression(params.expression);
            if (ok) {
              ownedExpression = { value:manager.expressionManager.currentExpression, rank, lease:params.lease };
              setFace(params.expression);
            }
          } else {
            ok = reset().ok;
            ownedExpression = null;
            if (ok && manager.expressionManager) manager.expressionManager.currentExpression = manager.expressionManager.defaultExpression;
          }
          if (!ok) return fail('controller_declined');
          const record = { at: clock(), explicit: params.explicit };
          last.set(kind,record);
          if (byAsset.size >= 128) byAsset.delete(byAsset.keys().next().value);
          byAsset.set(assetKey,record);
          return { ok: true, state: status(manager) };
        });
      } finally { if (pending === requestId) pending = null; }
    }
    function releaseLease(lease) {
      if (lease == null || pending === lease) pending = null;
      const manager = getModel()?.internalModel?.motionManager;
      if (owner && (lease == null || owner.lease === lease) && manager?.state.currentGroup === owner.group && manager.state.currentIndex === owner.index &&
          !(manager.state.reservePriority > 1)) manager.stopAllMotions();
      if (lease == null || owner?.lease === lease) owner = null;
      const expressions = manager?.expressionManager;
      if (ownedExpression && (lease == null || ownedExpression.lease === lease)) {
        if (expressions?.currentExpression === ownedExpression.value && reset().ok)
          expressions.currentExpression = expressions.defaultExpression;
        ownedExpression = null;
      }
    }
    const yieldToInteraction = () => releaseLease(null);
    changed();
    return { invoke, changed, cancel(id) { if (pending === id) pending = null; },
      yieldToInteraction, releaseLease,
      transferMotion(from,to) { if (owner?.lease === from) owner.lease = to; },
      setPriority(value) {
        priorityState = value;
        if (value.recording || clock() < value.criticalUntil) yieldToInteraction();
      },
      releaseMotion() { owner = null; } };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { createModelActions };
  else root.Live2dModelActions = { createModelActions };
})(globalThis);
