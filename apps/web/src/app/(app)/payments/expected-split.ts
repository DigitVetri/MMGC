// Final review P-M6: the split a person was shown travels as JSON in a hidden field; a broken or missing value is a plain
// "show the split again" error, never a crash (both the counter payment and the back-dated post use this).
import { ValidationError } from '@mmgc/platform';

export function parseExpectedSplit(raw: string, message: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new ValidationError(message);
  }
}
