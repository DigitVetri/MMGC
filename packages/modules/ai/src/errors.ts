import { DomainError } from '@mmgc/platform';

/** Any AI failure (refusal, timeout, unreadable answer). Callers fall back to manual entry. */
export class AiError extends DomainError {
  constructor(message = 'The AI reader could not help with this. Enter the details by hand.') {
    super('AI', message);
  }
}
