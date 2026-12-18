const { usageStatus } = require('../usage/trackUsage');
const { setTimeout: delay } = require('node:timers/promises');

async function requestDecision(reasoner, {
  path, headers, payload, read, decide, signal, label, ErrorType, tracker, retryNetwork = false, redirect = 'manual'
}) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const caller = signal;
  caller?.addEventListener('abort', cancel, { once: true });
  if (caller?.aborted) cancel();
  const timer = setTimeout(cancel, reasoner.timeoutMs);
  const backoff = attempt => delay(reasoner.retryDelayMs * (attempt + 1), undefined, { signal: controller.signal });
  try {
    for (let attempt = 0; ; attempt++) {
      controller.signal.throwIfAborted();
      const usage = tracker.startAttempt();
      let response;
      try {
        response = await (reasoner.fetcher ?? fetch)(reasoner.baseUrl + path, {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload), signal: controller.signal,
          redirect
        });
      } catch (error) {
        usage.finish(usageStatus(caller, controller.signal.aborted));
        if (!retryNetwork || controller.signal.aborted || attempt >= reasoner.maxRetries ||
            !reasoner.isRetriableNetworkError(error)) throw error;
        await backoff(attempt);
        continue;
      }
      if (redirect === 'manual' && response.status >= 300 && response.status < 400) {
        usage.finish('error', response.status);
        await response.body?.cancel();
        throw new ErrorType(label + ' redirect rejected');
      }
      if (!response.ok) {
        usage.finish('error', response.status);
        await response.body?.cancel();
        if (attempt < reasoner.maxRetries && reasoner.isRetriableStatus(response.status)) {
          await backoff(attempt);
          continue;
        }
        throw new ErrorType(label + ' HTTP ' + response.status);
      }
      try {
        const result = await read(response, usage.observe);
        controller.signal.throwIfAborted();
        const decision = decide(result);
        usage.finish('success', response.status);
        return decision;
      } catch (error) {
        usage.finish(usageStatus(caller, controller.signal.aborted), response.status);
        throw error;
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new DOMException(caller?.aborted ? label + ' request cancelled' : label + ' request timed out',
        caller?.aborted ? 'AbortError' : 'TimeoutError');
    }
    // Never propagate upstream bodies, malformed JSON excerpts or request URLs.
    if (error instanceof ErrorType) throw error;
    throw new ErrorType(label + ' request failed');
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', cancel);
  }
}

module.exports = { requestDecision };
