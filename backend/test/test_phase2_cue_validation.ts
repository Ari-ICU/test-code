import './assert-isolated';
import 'reflect-metadata';
import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { TranslationService } from '../src/translation/translation.service';
import { validateSubtitleCuesUpdate } from '../src/translation/cue-validator';
import { resetCachedAuthConfig } from '../src/security/security.config';
import { resetRateLimitsForTest } from '../src/security/security.middleware';

function httpPostJson(
  port: number,
  reqPath: string,
  headers: Record<string, string>,
  payload: unknown
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(payload);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: reqPath,
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(raw))
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: any = text;
          try {
            parsed = JSON.parse(text);
          } catch (_) {}
          resolve({ status: res.statusCode || 0, body: parsed });
        });
      }
    );
    req.on('error', reject);
    req.write(raw);
    req.end();
  });
}

async function runPhase2Tests() {
  const TEST_TOKEN = 'phase2-cue-validation-token-1234567890';
  process.env.STUDIO_AUTH_TOKEN = TEST_TOKEN;
  process.env.STUDIO_REQUIRE_AUTH_LOCAL = 'true';
  process.env.STUDIO_DISABLE_RATE_LIMIT = 'true';
  process.env.STUDIO_PERSIST_SESSIONS = 'false';
  resetCachedAuthConfig();
  resetRateLimitsForTest();

  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ ${msg}`);
  };

  console.log('\n[Phase 2 Subtitle Data Integrity Tests: M-01]');

  // 1. Unit tests on shared validator: invalid/missing/conflicting IDs
  {
    const missingId = validateSubtitleCuesUpdate([
      { startMs: 100, endMs: 1200, text: '你好', translatedText: 'សួស្តី' }
    ]);
    assert.strictEqual(missingId.valid, false);
    assert.strictEqual(missingId.errors[0].code, 'missing_id');

    for (const badId of ['1', 0, -5, 1.5, NaN, null]) {
      const res = validateSubtitleCuesUpdate([
        { subtitleId: badId, startMs: 100, endMs: 1200, text: '你好', translatedText: 'សួស្តី' }
      ]);
      assert.strictEqual(res.valid, false, `ID ${String(badId)} must be rejected`);
      assert.strictEqual(res.errors[0].code, 'invalid_id');
    }

    const conflict = validateSubtitleCuesUpdate([
      { originalId: 10, subtitleId: 11, startMs: 100, endMs: 1200, text: '你好', translatedText: 'សួស្តី' }
    ]);
    assert.strictEqual(conflict.valid, false);
    assert.strictEqual(conflict.errors[0].code, 'conflicting_id');
    pass('Missing, non-integer, string, negative, zero, and conflicting cue IDs are rejected without silent repair');
  }

  // 2. Duplicate IDs
  {
    const dup = validateSubtitleCuesUpdate([
      { subtitleId: 4, startMs: 100, endMs: 1000, text: '一', translatedText: 'មួយ' },
      { subtitleId: 4, startMs: 1200, endMs: 2200, text: '二', translatedText: 'ពីរ' }
    ]);
    assert.strictEqual(dup.valid, false);
    assert.ok(dup.errors.some((e) => e.code === 'duplicate_id'));
    pass('Duplicate cue IDs are rejected');
  }

  // 3. Invalid timestamps
  {
    const cases = [
      { subtitleId: 1, endMs: 1000, text: 'a' },
      { subtitleId: 1, startMs: 100, text: 'a' },
      { subtitleId: 1, startMs: '100', endMs: 1000, text: 'a' },
      { subtitleId: 1, startMs: -10, endMs: 1000, text: 'a' },
      { subtitleId: 1, startMs: 1000, endMs: 1000, text: 'a' },
      { subtitleId: 1, startMs: 2000, endMs: 1000, text: 'a' },
      { subtitleId: 1, startMs: NaN, endMs: 1000, text: 'a' }
    ];
    for (const c of cases) {
      const res = validateSubtitleCuesUpdate([c]);
      assert.strictEqual(res.valid, false, `Invalid timestamp case must fail: ${JSON.stringify(c)}`);
    }
    pass('Missing, non-numeric, negative, equal, and inverted timestamps are rejected');
  }

  // 4. Missing or wrong-type text / translatedText & payload limits
  {
    assert.strictEqual(
      validateSubtitleCuesUpdate([{ subtitleId: 1, startMs: 100, endMs: 900 }]).valid,
      false,
      'Missing text field must fail'
    );
    assert.strictEqual(
      validateSubtitleCuesUpdate([{ subtitleId: 1, startMs: 100, endMs: 900, text: 42 }]).valid,
      false,
      'Non-string text must fail'
    );
    assert.strictEqual(
      validateSubtitleCuesUpdate([{ subtitleId: 1, startMs: 100, endMs: 900, text: 'ok', translatedText: 99 }]).valid,
      false,
      'Non-string translatedText must fail'
    );
    assert.strictEqual(
      validateSubtitleCuesUpdate(
        [{ subtitleId: 1, startMs: 100, endMs: 900, text: 'a'.repeat(50), translatedText: 'b' }],
        { maxTextLength: 20 }
      ).valid,
      false,
      'Excessive text length must fail'
    );
    assert.strictEqual(
      validateSubtitleCuesUpdate(
        [
          { subtitleId: 1, startMs: 100, endMs: 500, text: 'a' },
          { subtitleId: 2, startMs: 600, endMs: 1000, text: 'b' }
        ],
        { maxCues: 1 }
      ).valid,
      false,
      'Excessive cue count must fail'
    );
    pass('Missing text, wrong text types, excessive cue counts, and oversized text are rejected');
  }

  // 5. AI Reviewer immutability & human-approval lock protection
  {
    const existing = [
      {
        index: 10,
        subtitleId: 10,
        originalId: 10,
        startMs: 500,
        endMs: 2000,
        text: '王林小心',
        translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!',
        humanApproved: true
      }
    ];
    // Mutating ID
    const mutId = validateSubtitleCuesUpdate(
      [{ index: 11, subtitleId: 11, originalId: 11, startMs: 500, endMs: 2000, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!' }],
      { existingCues: existing, actor: 'reviewer' }
    );
    assert.strictEqual(mutId.valid, false);
    assert.ok(mutId.errors.some((e) => e.code === 'reviewer_id_mutation'));

    // Mutating timestamp without authorization
    const mutTs = validateSubtitleCuesUpdate(
      [{ index: 10, subtitleId: 10, originalId: 10, startMs: 600, endMs: 2100, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!' }],
      { existingCues: existing, actor: 'reviewer', allowTimestampChanges: false }
    );
    assert.strictEqual(mutTs.valid, false);
    assert.ok(mutTs.errors.some((e) => e.code === 'reviewer_timestamp_mutation'));

    // Overwriting human-approved translation
    const mutApproved = validateSubtitleCuesUpdate(
      [{ index: 10, subtitleId: 10, originalId: 10, startMs: 500, endMs: 2000, text: '王林小心', translatedText: 'អត្ថបទថ្មី' }],
      { existingCues: existing, actor: 'reviewer' }
    );
    assert.strictEqual(mutApproved.valid, false);
    assert.ok(mutApproved.errors.some((e) => e.code === 'human_approval_protected'));
    pass('AI Reviewer cannot mutate IDs, unauthorized timestamps, or human-approved translations');
  }

  // 6. End-to-end API tests: POST /api/jobs/:jobId/update-cues
  const rootDir = path.resolve(__dirname, '..', '..');
  const uploadsDir = path.join(rootDir, 'data', 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const sampleSrt = path.join(uploadsDir, `phase2_sample_${Date.now()}.srt`);
  fs.writeFileSync(
    sampleSrt,
    '10\n00:00:01,000 --> 00:00:02,500\n王林小心\n\n5\n00:00:03,000 --> 00:00:04,500\n快撤\n',
    'utf8'
  );

  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'] });
  configureApp(app);
  const httpServer = app.getHttpServer();
  await app.listen(0, '127.0.0.1');
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };

  try {
    const loadRes = await httpPostJson(port, '/api/jobs/load-with-srt', authHeaders, {
      filePath: sampleSrt,
      fileName: path.basename(sampleSrt),
      srtPath: sampleSrt,
      targetLanguage: 'km'
    });
    assert.strictEqual(loadRes.status, 201);
    const jobId = loadRes.body.jobId;

    // Mark cue #10 as humanApproved with revisionHistory on server to confirm ordinary inline edit preserves metadata
    const ts = app.get(TranslationService);
    const job = ts.getJob(jobId);
    job.cues[0].humanApproved = true;
    job.cues[0].approvedCorrection = 'វ៉ាង លីន ប្រយ័ត្ន!';
    job.cues[0].revisionHistory = [{ agent: 'human', subtitleId: 10, text: 'វ៉ាង លីន ប្រយ័ត្ន!', timestamp: new Date().toISOString() }];

    // Invalid API payloads must return 400
    const badIdApi = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      cues: [{ startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'សួស្តី' }]
    });
    assert.strictEqual(badIdApi.status, 400);

    const dupIdApi = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      cues: [
        { subtitleId: 10, startMs: 1000, endMs: 2500, text: 'a', translatedText: 'ក' },
        { subtitleId: 10, startMs: 3000, endMs: 4500, text: 'b', translatedText: 'ខ' }
      ]
    });
    assert.strictEqual(dupIdApi.status, 400);

    const badTsApi = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      cues: [{ subtitleId: 10, startMs: 2500, endMs: 1000, text: 'a', translatedText: 'ក' }]
    });
    assert.strictEqual(badTsApi.status, 400);
    pass('POST /api/jobs/:jobId/update-cues rejects invalid IDs, duplicate IDs, and inverted timestamps (400)');

    // Valid update preserves non-sequential IDs [10, 5], order, and humanApproved metadata
    const validUpdate = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      revision: 5,
      cues: [
        { index: 10, subtitleId: 10, originalId: 10, startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!' },
        { index: 5, subtitleId: 5, originalId: 5, startMs: 3000, endMs: 4500, text: '快撤', translatedText: 'ឆាប់ដកថយ!' }
      ]
    });
    assert.strictEqual(validUpdate.status, 201);
    assert.strictEqual(validUpdate.body.stale, false);
    assert.strictEqual(validUpdate.body.revision, 5);
    assert.deepStrictEqual(
      ts.getJob(jobId).cues.map((c: any) => c.subtitleId),
      [10, 5],
      'Cue IDs and order must be preserved exactly without regeneration or reordering'
    );
    assert.strictEqual(ts.getJob(jobId).cues[0].humanApproved, true, 'humanApproved metadata must be preserved');
    assert.strictEqual(ts.getJob(jobId).cues[0].revisionHistory.length, 1, 'revisionHistory must be preserved');

    // Stale out-of-order revision (revision: 3 < 5) must NOT overwrite revision 5!
    const staleUpdate = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      revision: 3,
      cues: [
        { index: 10, subtitleId: 10, originalId: 10, startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'STALE_OVERWRITE' },
        { index: 5, subtitleId: 5, originalId: 5, startMs: 3000, endMs: 4500, text: '快撤', translatedText: 'STALE_OVERWRITE' }
      ]
    });
    assert.strictEqual(staleUpdate.status, 201);
    assert.strictEqual(staleUpdate.body.stale, true);
    assert.strictEqual(ts.getJob(jobId).cues[1].translatedText, 'ឆាប់ដកថយ!', 'Stale revision must not overwrite newer edit');
    pass('Valid cue updates preserve IDs, order, humanApproved metadata, and ignore stale out-of-order revisions');

    // Phase 5: Protect existing stable IDs and approval metadata from client tampering
    // 1. Existing ID cannot be changed (10 -> 99)
    const changedIdApi = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      cues: [
        { index: 99, subtitleId: 99, originalId: 99, startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!' },
        { index: 5, subtitleId: 5, originalId: 5, startMs: 3000, endMs: 4500, text: '快撤', translatedText: 'ឆាប់ដកថយ!' }
      ]
    });
    assert.strictEqual(changedIdApi.status, 400, 'Changing an existing subtitle ID must be rejected (400)');
    assert.ok(
      changedIdApi.body?.errors?.some((e: any) => e.code === 'id_mutation'),
      'Error must report id_mutation'
    );

    // 2. Existing ID cannot be dropped/removed ([10, 5] -> [10])
    const droppedIdApi = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      cues: [
        { index: 10, subtitleId: 10, originalId: 10, startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!' }
      ]
    });
    assert.strictEqual(droppedIdApi.status, 400, 'Removing an existing subtitle ID must be rejected (400)');

    // 3. Client payload cannot forge humanApproved=true on unapproved cue #5
    const forgeApproveApi = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      cues: [
        { index: 10, subtitleId: 10, originalId: 10, startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!' },
        { index: 5, subtitleId: 5, originalId: 5, startMs: 3000, endMs: 4500, text: '快撤', translatedText: 'ឆាប់ដកថយ!', humanApproved: true }
      ]
    });
    assert.strictEqual(forgeApproveApi.status, 400, 'Forging humanApproved=true via update-cues must be rejected (400)');
    assert.strictEqual(ts.getJob(jobId).cues[1].humanApproved, undefined);

    // 4. Client payload cannot unset humanApproved=false on approved cue #10
    const unapproveApi = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      cues: [
        { index: 10, subtitleId: 10, originalId: 10, startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!', humanApproved: false },
        { index: 5, subtitleId: 5, originalId: 5, startMs: 3000, endMs: 4500, text: '快撤', translatedText: 'ឆាប់ដកថយ!' }
      ]
    });
    assert.strictEqual(unapproveApi.status, 400, 'Unsetting humanApproved via update-cues must be rejected (400)');
    assert.strictEqual(ts.getJob(jobId).cues[0].humanApproved, true);

    // 5. Client payload cannot erase revisionHistory or forge approvedCorrection
    const eraseHistoryApi = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      cues: [
        { index: 10, subtitleId: 10, originalId: 10, startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!', revisionHistory: [] },
        { index: 5, subtitleId: 5, originalId: 5, startMs: 3000, endMs: 4500, text: '快撤', translatedText: 'ឆាប់ដកថយ!' }
      ]
    });
    assert.strictEqual(eraseHistoryApi.status, 400, 'Erasing revisionHistory must be rejected (400)');
    assert.strictEqual(ts.getJob(jobId).cues[0].revisionHistory.length, 1);

    const forgeCorrectionApi = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      cues: [
        { index: 10, subtitleId: 10, originalId: 10, startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!', approvedCorrection: 'FORGED' },
        { index: 5, subtitleId: 5, originalId: 5, startMs: 3000, endMs: 4500, text: '快撤', translatedText: 'ឆាប់ដកថយ!' }
      ]
    });
    assert.strictEqual(forgeCorrectionApi.status, 400, 'Forging approvedCorrection must be rejected (400)');
    assert.strictEqual(ts.getJob(jobId).cues[0].approvedCorrection, 'វ៉ាង លីន ប្រយ័ត្ន!');

    // 6. Normal editable update echoing unchanged metadata succeeds & strips unwhitelisted injected fields
    const echoedValidUpdate = await httpPostJson(port, `/api/jobs/${jobId}/update-cues`, authHeaders, {
      revision: 6,
      cues: [
        {
          index: 10,
          subtitleId: 10,
          originalId: 10,
          startMs: 1000,
          endMs: 2500,
          text: '王林小心',
          translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!',
          humanApproved: true,
          approvedCorrection: 'វ៉ាង លីន ប្រយ័ត្ន!',
          revisionHistory: ts.getJob(jobId).cues[0].revisionHistory,
          injectedEvilField: 'should_not_persist'
        },
        {
          index: 5,
          subtitleId: 5,
          originalId: 5,
          startMs: 3000,
          endMs: 4500,
          text: '快撤',
          translatedText: 'ឆាប់ដកថយឥឡូវនេះ!',
          geminiSuggestion: 'forged_suggestion'
        }
      ]
    });
    assert.strictEqual(echoedValidUpdate.status, 201, 'Valid update with unchanged echoed metadata must succeed');
    assert.strictEqual(ts.getJob(jobId).cues[1].translatedText, 'ឆាប់ដកថយឥឡូវនេះ!');
    assert.strictEqual(ts.getJob(jobId).cues[0].injectedEvilField, undefined, 'Unwhitelisted client fields must be stripped');
    assert.strictEqual(ts.getJob(jobId).cues[1].geminiSuggestion, undefined, 'Non-whitelisted agent fields must be stripped');
    assert.strictEqual(ts.getJob(jobId).cues[0].humanApproved, true);
    assert.strictEqual(ts.getJob(jobId).cues[0].revisionHistory.length, 1);

    // 7. Reviewer actor cannot bypass human approval or overwrite approved cues
    assert.throws(
      () =>
        ts.updateCues(
          jobId,
          [
            { index: 10, subtitleId: 10, originalId: 10, startMs: 1000, endMs: 2500, text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្ន!' },
            { index: 5, subtitleId: 5, originalId: 5, startMs: 3000, endMs: 4500, text: '快撤', translatedText: 'ឆាប់ដកថយ!', humanApproved: true }
          ],
          { actor: 'reviewer' }
        ),
      /Protected approval metadata/i,
      'Reviewer must not be allowed to set humanApproved'
    );
    pass('Phase 5: Existing IDs, humanApproved, approvedCorrection, revisionHistory, and whitelisted editable fields are strictly enforced');

    console.log(`\n✅ ALL ${passed} PHASE 2 SUBTITLE INTEGRITY TESTS PASSED!\n`);
  } finally {
    try {
      app.get(TranslationService).clearJobs();
    } catch (_) {}
    await app.close();
    try {
      if (fs.existsSync(sampleSrt)) fs.unlinkSync(sampleSrt);
    } catch (_) {}
  }
}

runPhase2Tests().catch((err) => {
  console.error('\n❌ PHASE 2 TESTS FAILED:', err);
  process.exit(1);
});
