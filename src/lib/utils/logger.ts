import { text } from '../core/json.js';
const LOG_LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

type Level = keyof typeof LOG_LEVELS;
type Meta = Record<string, unknown>;
function level(value: string | undefined): Level {
  return value === 'debug' || value === 'warn' || value === 'error' ? value : 'info';
}
const currentLevelNum =
  LOG_LEVELS[level(text(globalThis, 'process', 'env', 'LOG_LEVEL')?.toLowerCase())];

function serializeError(err: unknown) {
  if (err instanceof Error) {
    return {
      message: err.message,
      name: err.name,
      stack: err.stack,
    };
  }
  return err;
}

function createLogger(bindings: Meta = {}) {
  const log = (level: Level, metaOrMsg: Meta | string, msg?: string) => {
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
    debug: (metaOrMsg: Meta | string, msg?: string) => log('debug', metaOrMsg, msg),
    info: (metaOrMsg: Meta | string, msg?: string) => log('info', metaOrMsg, msg),
    warn: (metaOrMsg: Meta | string, msg?: string) => log('warn', metaOrMsg, msg),
    error: (metaOrMsg: Meta | string, msg?: string) => log('error', metaOrMsg, msg),
    child: (childBindings: Meta) => createLogger({ ...bindings, ...childBindings }),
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
