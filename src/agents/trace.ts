import { resolveDefaultTraceSink, type JsonObject, type TraceSink } from '@future-agi/omega-core';

/**
 * Omega's own trace of the night, as a JSON array in `file`. The path goes to Omega as OMEGA_TRACE_FILE in
 * an environment of its own, so no exporter that the real one configures is turned on. Omega does not
 * redact a trace, so every event goes through `redact` first.
 */
export function nightTrace(file: string, redact: (data: JsonObject) => JsonObject): TraceSink {
  const sink = resolveDefaultTraceSink({ OMEGA_TRACE_FILE: file });
  return { record: (event) => sink.record({ ...event, data: redact(event.data) }) };
}
