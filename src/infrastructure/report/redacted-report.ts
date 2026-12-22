import type { Report } from '../../domain/ports/report-publisher.ts';
import type { SecretRedactor } from '../logging/secret-redactor.ts';

/**
 * The report without secrets, in every text it holds. Do this before the text is escaped: an escape inside a
 * secret would hide it from the redactor.
 */
export function redactedReport(report: Report, redactor: SecretRedactor): Report {
  return redacted(report, redactor) as Report;
}

function redacted(value: unknown, redactor: SecretRedactor): unknown {
  if (typeof value === 'string') {
    return redactor.redact(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redacted(item, redactor));
  }
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(
        Object.entries(value).map(([name, item]) => [name, redacted(item, redactor)]),
      )
    : value;
}
