import { describe, expect, it } from 'vitest';

import {
  InfrastructureError,
  NightShiftError,
  PermanentError,
} from '../../../src/domain/errors.ts';

describe('PermanentError', () => {
  it('keeps its stable code and message', () => {
    const error = new PermanentError('SONAR_AUTH', 'SonarQube rejected the token');

    expect(error.code).toBe('SONAR_AUTH');
    expect(error.message).toBe('SonarQube rejected the token');
  });

  it('is an InfrastructureError, a NightShiftError and an Error', () => {
    const error = new PermanentError('SONAR_AUTH', 'rejected');

    expect(error).toBeInstanceOf(InfrastructureError);
    expect(error).toBeInstanceOf(NightShiftError);
    expect(error).toBeInstanceOf(Error);
  });

  it('names itself after its class', () => {
    expect(new PermanentError('SONAR_AUTH', 'rejected').name).toBe('PermanentError');
  });

  it('keeps the underlying cause', () => {
    const cause = new Error('HTTP 401');

    expect(new PermanentError('SONAR_AUTH', 'rejected', { cause }).cause).toBe(cause);
  });

  it('freezes a copy of its context', () => {
    const context = { variable: 'SONAR_TOKEN' };
    const error = new PermanentError('SONAR_AUTH', 'rejected', { context });

    context.variable = 'changed';

    expect(error.context).toEqual({ variable: 'SONAR_TOKEN' });
    expect(Object.isFrozen(error.context)).toBe(true);
  });

  it('has an empty context and no cause when none is given', () => {
    const error = new PermanentError('SONAR_AUTH', 'rejected');

    expect(error.context).toEqual({});
    expect(error.cause).toBeUndefined();
  });
});
