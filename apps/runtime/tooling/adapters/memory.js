const { ToolingError, ErrorCode } = require('../errors');

function withMemory(name) {
  return async (args, context) => {
    if (!context.memoryTurn?.permits(name)) throw new ToolingError(ErrorCode.PERMISSION_DENIED, 'Memory tool unavailable');
    try { return JSON.stringify(await context.memoryTurn.run(name,args)); }
    catch { throw new ToolingError(ErrorCode.VALIDATION_ERROR,'Memory request could not be completed'); }
  };
}

module.exports = {
  // Legacy configurations may still declare memory.write. It follows the same confirmation policy.
  'memory.write': withMemory('memory_suggest_save'),
  'memory.search': withMemory('memory_search'),
  'memory.get': withMemory('memory_get'),
  'memory.suggest': withMemory('memory_suggest_save')
};
