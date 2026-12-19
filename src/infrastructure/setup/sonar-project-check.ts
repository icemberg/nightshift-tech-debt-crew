import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import { getJson, type HttpClient } from '../http/http-client.ts';
import { sonarRequest, type SonarConnection } from '../sonar/sonar-connection.ts';
import type { SetupCheck } from './setup-check.ts';

/** `api/components/show`: the project itself. */
export const componentSchema = z.object({
  component: z.object({
    key: z.string(),
    /** Missing until the first analysis has finished. */
    analysisDate: z.string().optional(),
  }),
});

/**
 * The token works and can see the project. It does not ask for the issues instead, because that answers
 * a project that does not exist with an empty list.
 */
export function sonarProjectCheck(http: HttpClient, connection: SonarConnection): SetupCheck {
  const { projectKey } = connection;
  return {
    name: 'SonarQube project',
    run: async () => {
      const request = sonarRequest(connection, 'sonar.component', '/api/components/show', {
        component: projectKey,
      });
      const { component } = await getJson(http, request, componentSchema).catch(
        (error: unknown) => {
          throw explained(error, projectKey);
        },
      );
      const { analysisDate } = component;
      return analysisDate === undefined
        ? `${projectKey}, not analysed yet, so it has no issues`
        : `${projectKey}, last analysed ${analysisDate}`;
    },
  };
}

function explained(error: unknown, projectKey: string): unknown {
  if (!(error instanceof PermanentError)) {
    return error;
  }
  if (error.code === 'HTTP_AUTH') {
    const message = `SONAR_TOKEN is not valid, or may not read ${projectKey}`;
    return new PermanentError('SONAR_AUTH', message, { cause: error });
  }
  if (error.code === 'HTTP_404') {
    const message = `SonarQube Cloud has no project ${projectKey} that SONAR_TOKEN can see`;
    return new PermanentError('SONAR_PROJECT_NOT_FOUND', message, { cause: error });
  }
  return error;
}
