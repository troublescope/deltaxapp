const LOG_LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const currentLevelNum =
  LOG_LEVELS[
    (typeof process !== 'undefined' ? process.env?.LOG_LEVEL?.toLowerCase() : undefined) || 'info'
  ] ?? LOG_LEVELS.info;

function serializeError(err) {
  if (err instanceof Error) {
    return {
      message: err.message,
      name: err.name,
      stack: err.stack,
    };
  }
  return err;
}

function createLogger(bindings = {}) {
  const log = (level, metaOrMsg, msg) => {
    if (LOG_LEVELS[level] < currentLevelNum) return;

    const isMsgFirst = typeof metaOrMsg === 'string';
    const rawMeta = isMsgFirst ? {} : { ...metaOrMsg };
    const message = isMsgFirst ? metaOrMsg : msg;

    if ('err' in rawMeta) {
      rawMeta.err = serializeError(rawMeta.err);
    }

    const payload = {
      level,
      time: Date.now(),
      ...(message ? { msg: message } : {}),
      ...bindings,
      ...rawMeta,
    };

    const line = JSON.stringify(payload);
    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  };

  return {
    debug: (metaOrMsg, msg) => log('debug', metaOrMsg, msg),
    info: (metaOrMsg, msg) => log('info', metaOrMsg, msg),
    warn: (metaOrMsg, msg) => log('warn', metaOrMsg, msg),
    error: (metaOrMsg, msg) => log('error', metaOrMsg, msg),
    child: (childBindings) => createLogger({ ...bindings, ...childBindings }),
  };
}

/**
 * Lightweight JSON logger with level filtering and error serialization.
 *
 * @example
 * logger.info({ command: 'ping' }, 'dispatched command');
 * logger.error({ err }, 'failed to process message');
 */
export const logger = createLogger();
