import type { ChangedFile } from '../../src/domain/policies/fix-limits.ts';
import type { FixContext } from '../../src/domain/policies/no-gaming-policy.ts';
import { editAt } from './diff.ts';

// Real fixes from the night of 2026-12-21, for the rules that should have caught them.

export const MINUTE_TEST = 'src/test/java/org/jfree/data/time/MinuteTest.java';

/** Pull request #8 on icemberg/jfreechart: it fixed java:S9363 by changing the expected value too. */
export const PR_8: ChangedFile = editAt(
  MINUTE_TEST,
  341,
  [
    '        calendar.setTimeZone(TimeZone.getTimeZone("Europe/Frankfurt"));',
    '        assertEquals(987889559999L, m.getLastMillisecond(calendar));',
  ],
  [
    '        calendar.setTimeZone(TimeZone.getTimeZone("Europe/Berlin"));',
    '        assertEquals(987882359999L, m.getLastMillisecond(calendar));',
  ],
);

/** The test method of pull request #8 after the fix, as the file holds it. */
export const PR_8_TEXT = [
  'public class MinuteTest {',
  '    @Test',
  '    public void testGetLastMillisecondWithCalendar() {',
  '        Minute m = new Minute(45, 21, 21, 4, 2001);',
  '        GregorianCalendar calendar = new GregorianCalendar(Locale.GERMANY);',
  '        calendar.setTimeZone(TimeZone.getTimeZone("Europe/Berlin"));',
  '        assertEquals(987882359999L, m.getLastMillisecond(calendar));',
  '    }',
  '}',
].join('\n');

/** What NoGamingPolicy is told about a fix of an issue in `issuePath`. */
export function fixContext(
  issuePath: string,
  texts: Readonly<Record<string, string>> = {},
): FixContext {
  return { issuePath, testFileTexts: new Map(Object.entries(texts)) };
}
