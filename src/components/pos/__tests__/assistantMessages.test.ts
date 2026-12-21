import { describe, expect, it } from 'vitest';
import { assistantNotice, assistantReasonNotice } from '../assistantMessages';

describe('assistant Arabic copy', () => {
  it('maps the codes the server sends to Arabic a cashier can act on', () => {
    for (const code of ['BRANCH_NOT_IN_PILOT', 'TOOL_CALL_LIMIT', 'AI_NOT_CONFIGURED', 'SESSION_REQUIRED']) {
      const notice = assistantNotice(code);
      expect(notice.title).not.toBe('');
      expect(notice.detail).not.toBe('');
      expect(notice.title).not.toBe(code);
    }
  });

  it('never shows a raw code, even for one it does not know', () => {
    const notice = assistantNotice('SOMETHING_NEW_FROM_THE_SERVER');
    expect(notice.title).not.toContain('SOMETHING_NEW');
    expect(notice.detail).not.toContain('SOMETHING_NEW');
  });

  it('handles a missing code', () => {
    expect(assistantNotice(null).title).not.toBe('');
    expect(assistantNotice(undefined).title).not.toBe('');
  });

  it('explains a turn that ran out of rounds or reached no answer', () => {
    expect(assistantReasonNotice('answered')).toBeNull();
    expect(assistantReasonNotice('rounds_exceeded')?.title).not.toBe('');
    expect(assistantReasonNotice('no_answer')?.title).not.toBe('');
  });

  it('says the assistant is not configured in Arabic, not an error', () => {
    expect(assistantNotice('AI_NOT_CONFIGURED').detail).toContain('مفتاح النموذج');
  });
});
