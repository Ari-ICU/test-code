import assert from 'node:assert/strict';
import {
  CONTINUITY_FAILED_MESSAGE,
  getContinuityWarningMessage
} from '@/lib/continuityNotice';

function runContinuityNoticeTests() {
  // Failed review -> shows exact user-facing warning
  assert.equal(
    getContinuityWarningMessage({ status: 'failed', reviewed: 6, updated: 0, boundaries: 1, error: 'timeout' }),
    CONTINUITY_FAILED_MESSAGE
  );
  assert.equal(
    CONTINUITY_FAILED_MESSAGE,
    'Subtitles are ready. The continuity check couldn’t finish. Review names and forms of address where video segments join.'
  );

  // Successful review with no edits -> no warning
  assert.equal(
    getContinuityWarningMessage({ status: 'completed_no_changes', reviewed: 6, updated: 0, boundaries: 1 }),
    null
  );

  // Successful review with edits -> no warning
  assert.equal(
    getContinuityWarningMessage({ status: 'completed_with_edits', reviewed: 6, updated: 2, boundaries: 1 }),
    null
  );

  // Skipped / missing -> no warning
  assert.equal(getContinuityWarningMessage({ status: 'skipped', reviewed: 0, updated: 0, boundaries: 0 }), null);
  assert.equal(getContinuityWarningMessage(undefined), null);
  assert.equal(getContinuityWarningMessage(null), null);

  console.log('✅ Continuity review status notice tests passed!');
}

runContinuityNoticeTests();
